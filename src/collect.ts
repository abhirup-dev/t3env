import { byActivity, classify, type Lookup, type RawSession, type Session } from "./classify";
import { webUrl, type Config, type Server } from "./config";

export type ServerState = {
  key: string;
  label: string;
  url: string;
  /** ok: inventoried; offline: Tailscale says the node is off (e.g. the other side of a dual boot);
   *  unprobed: no ssh route configured; error: online but the inventory failed. */
  state: "ok" | "offline" | "unprobed" | "error";
  error?: string;
  envLabel?: string;
  version?: string;
};
export type Machine = { key: string; label: string; node: string; os: string | null; online: boolean | null; server: boolean };
export type Link = {
  from: string;
  to: string;
  toLabel: string;
  status: string;
  access: string | null;
  expiresAt: string | null;
  lastReachedAt: string | null;
  lastError: string | null;
};
export type Snapshot = { version: 1; generatedAt: string; machines: Machine[]; servers: ServerState[]; sessions: Session[]; links: Link[] };

type RawLink = { environmentId: string; label: string; status: string; access?: string; expiresAt?: string; lastReachedAt?: string; lastError?: string | null };
type Peer = { name: string; host: string; ips: string[]; online: boolean; os: string };

export async function sh(argv: string[], timeoutMs = 20_000): Promise<string> {
  const proc = Bun.spawn(argv, { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  const [out, err, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
  clearTimeout(timer);
  if (code !== 0) throw new Error(err.trim().split("\n").pop()?.slice(0, 200) || `exit ${code}`);
  return out;
}

export async function tailscale(): Promise<{ self: string; peers: Map<string, Peer> }> {
  const status = JSON.parse(await sh(["tailscale", "status", "--json"]));
  const peers = new Map<string, Peer>();
  for (const p of [status.Self, ...Object.values(status.Peer ?? {})] as any[]) {
    const name = String(p.DNSName).split(".")[0]!.toLowerCase();
    peers.set(name, { name, host: p.HostName || name, ips: p.TailscaleIPs ?? [], online: !!p.Online, os: p.OS ?? "" });
  }
  return { self: String(status.Self.DNSName).split(".")[0]!.toLowerCase(), peers };
}

/** Runs `t3 <args> --json` on a server, here or over ssh. Never pass a command that prints a secret. */
export function t3Argv(server: Server, args: string, local: boolean): string[] {
  const cmd = `${server.t3 ?? '"$HOME"/.local/bin/t3'} ${args}${server.baseDir ? ` --base-dir ${server.baseDir}` : ""}`;
  return local ? ["sh", "-c", cmd] : ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=5", server.ssh!, cmd];
}

export async function snapshot(config: Config): Promise<Snapshot> {
  const ts = await tailscale();
  const node = (n: string) => n.toLowerCase();
  // Servers come from the config; every other tailnet device is a possible client, named by Tailscale unless the
  // config renames it.
  const named = [...config.servers.map((s) => ({ ...s, server: true })), ...config.devices.map((d) => ({ ...d, server: false }))];
  const taken = new Set(named.map((m) => node(m.node)));
  const everyone = [
    ...named,
    ...[...ts.peers.values()].filter((p) => !taken.has(p.name)).map((p) => ({ key: p.name, label: p.host, node: p.name, server: false })),
  ];
  const all: Machine[] = everyone.map((m) => {
    const peer = ts.peers.get(node(m.node));
    return { key: m.key, label: m.label, node: m.node, os: peer?.os || null, online: peer ? peer.online : null, server: m.server };
  });

  const raw = await Promise.all(
    config.servers.map(async (server) => {
      const state: ServerState = { key: server.key, label: server.label, url: webUrl(config, server), state: "ok" };
      const local = node(server.node) === ts.self;
      if (!local && ts.peers.get(node(server.node))?.online === false) return { state: { ...state, state: "offline" as const }, sessions: [], links: [] };
      if (!local && !server.ssh) return { state: { ...state, state: "unprobed" as const }, sessions: [], links: [] };
      try {
        const [descriptor, sessions, links] = await Promise.all([
          fetch(state.url + ".well-known/t3/environment", { signal: AbortSignal.timeout(8_000) }).then((r) => r.json() as Promise<any>),
          sh(t3Argv(server, "auth session list --json", local)).then((o) => JSON.parse(o) as RawSession[]),
          sh(t3Argv(server, "environment list --json", local)).then((o) => JSON.parse(o) as RawLink[]),
        ]);
        return { state: { ...state, envLabel: descriptor.label, version: descriptor.serverVersion }, sessions, links };
      } catch (err) {
        return { state: { ...state, state: "error" as const, error: String((err as Error).message ?? err) }, sessions: [], links: [] };
      }
    }),
  );

  const lookup: Lookup = { ip: new Map(), env: new Map(), os: new Map() };
  for (const m of all) {
    for (const ip of ts.peers.get(node(m.node))?.ips ?? []) lookup.ip.set(ip, m.key);
    lookup.env.set(node(m.node), m.key);
    if (m.os) lookup.os.set(m.os.toLowerCase(), [...(lookup.os.get(m.os.toLowerCase()) ?? []), m.key]);
  }
  for (const r of raw) if (r.state.envLabel) lookup.env.set(r.state.envLabel.toLowerCase(), r.state.key);

  const sessions = byActivity(raw.flatMap((r) => classify(r.state.key, r.sessions, lookup)));
  const seen = new Set(sessions.map((s) => s.device));
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    // the servers, plus only the tailnet devices some session comes from
    machines: all.filter((m) => m.server || seen.has(m.key)),
    servers: raw.map((r) => r.state),
    sessions,
    links: raw.flatMap((r) =>
      r.links.map((l) => ({
        from: r.state.key,
        to: lookup.env.get(l.label.toLowerCase()) ?? `?${l.label}`,
        toLabel: l.label,
        status: l.status,
        access: l.access ?? null,
        expiresAt: l.expiresAt ?? null,
        lastReachedAt: l.lastReachedAt ?? null,
        lastError: l.lastError ?? null,
      })),
    ),
  };
}
