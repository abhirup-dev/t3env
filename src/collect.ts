import { byActivity, classify, presentOf, type Lookup, type RawSession, type Session, type View } from "./classify";
import { webUrl, type Config, type Server } from "./config";

export type ServerState = {
  key: string;
  label: string;
  url: string;
  /** ok: read in the last collection (within STALE_MS); stale: last read is older (shown, with its age);
   *  offline: no recent report and Tailscale says the node is off (e.g. the other side of a dual boot);
   *  unreported: never read; error: the last attempt failed (its last good read is still shown). */
  state: "ok" | "stale" | "offline" | "unreported" | "error";
  reportedAt?: string;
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
  /** T3 keeps `status` "reachable" after a failed attempt; health also calls a link stale when it has a lastError
   * or was last reached over 3 days ago. */
  health: "ok" | "stale" | "unreachable";
  access: string | null;
  expiresAt: string | null;
  lastReachedAt: string | null;
  lastError: string | null;
};
export type Snapshot = { version: 1; generatedAt: string; machines: Machine[]; servers: ServerState[]; sessions: (Session & { view?: View })[]; links: Link[] };

export type RawLink = { environmentId: string; label: string; status: string; access?: string; expiresAt?: string; lastReachedAt?: string; lastError?: string | null };
/** What one machine sends about its own T3 server: T3's records as T3 printed them (no tokens in them). */
export type Report = {
  version: 1;
  server: string;
  reportedAt: string;
  descriptor: { label?: string; serverVersion?: string } | null;
  sessions: RawSession[];
  links: RawLink[];
  error?: string;
};
type Peer = { name: string; host: string; ips: string[]; online: boolean; os: string };

const STALE_MS = 3 * 3600_000;
const LINK_STALE_MS = 3 * 864e5;

/** True when a link that was reachable in the previous read of this server is not reachable now. */
export function droppedLink(prev: Pick<Report, "links"> | undefined, next: Pick<Report, "links">): boolean {
  return next.links.some((l) => l.status !== "reachable" && prev?.links.find((p) => p.environmentId === l.environmentId)?.status === "reachable");
}

export function linkHealth(l: { status: string; lastReachedAt?: string | null; lastError?: string | null }): Link["health"] {
  if (l.status !== "reachable") return "unreachable";
  const reached = l.lastReachedAt ? Date.parse(l.lastReachedAt) : 0;
  return Date.now() - reached > LINK_STALE_MS || l.lastError ? "stale" : "ok";
}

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

/** Runs `t3 <args>` on a server, here or over ssh. Never pass a command that prints a secret, except from `pair`. */
export function t3Argv(server: Server, args: string, local: boolean): string[] {
  const cmd = `${server.t3 ?? '"$HOME"/.local/bin/t3'} ${args}${server.baseDir ? ` --base-dir ${server.baseDir}` : ""}`;
  return local ? ["sh", "-c", cmd] : ["ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=5", server.ssh!, cmd];
}

/** How this machine reaches a server: "local", "ssh", or why not (offline per Tailscale, no ssh route). */
export async function routes(config: Config, onlyLocal = false) {
  const ts = await tailscale();
  return config.servers.map((server) => {
    const node = server.node.toLowerCase();
    const route = node === ts.self ? "local" : onlyLocal ? "skip" : ts.peers.get(node)?.online === false ? "offline" : server.ssh ? "ssh" : "no-route";
    return { server, route };
  });
}

/** Reads every server this machine can reach. The caller keeps the last good read of the others. */
export async function collect(config: Config, onlyLocal = false): Promise<Report[]> {
  const reachable = (await routes(config, onlyLocal)).filter((r) => r.route === "local" || r.route === "ssh");
  return Promise.all(reachable.map(({ server, route }) => report(config, server, route === "local")));
}

/** Reads one T3 server: its descriptor, sessions and server-to-server links. */
export async function report(config: Config, server: Server, local: boolean): Promise<Report> {
  const base: Report = { version: 1, server: server.key, reportedAt: new Date().toISOString(), descriptor: null, sessions: [], links: [] };
  try {
    const [descriptor, sessions, links] = await Promise.all([
      fetch(webUrl(config, server) + ".well-known/t3/environment", { signal: AbortSignal.timeout(8_000) })
        .then((r) => r.json() as Promise<any>)
        .then((d) => ({ label: d.label, serverVersion: d.serverVersion }))
        .catch(() => null),
      sh(t3Argv(server, "auth session list --json", local)).then((o) => JSON.parse(o) as RawSession[]),
      sh(t3Argv(server, "environment list --json", local)).then((o) => JSON.parse(o) as RawLink[]),
    ]);
    return { ...base, descriptor, sessions, links };
  } catch (err) {
    return { ...base, error: String((err as Error).message ?? err) };
  }
}

/** Merges the latest report from each server into one snapshot, naming devices with this machine's Tailscale. */
export async function build(config: Config, reports: Map<string, Report>): Promise<Snapshot> {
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

  const states: ServerState[] = config.servers.map((server) => {
    const r = reports.get(server.key);
    const state: ServerState = { key: server.key, label: server.label, url: webUrl(config, server), state: "ok" };
    const online = ts.peers.get(node(server.node))?.online;
    if (!r) return { ...state, state: online === false ? "offline" : "unreported" };
    const fresh = Date.now() - Date.parse(r.reportedAt) < STALE_MS;
    return {
      ...state,
      state: r.error ? "error" : fresh ? "ok" : online === false ? "offline" : "stale",
      reportedAt: r.reportedAt,
      ...(r.error ? { error: r.error } : {}),
      ...(r.descriptor?.label ? { envLabel: r.descriptor.label } : {}),
      ...(r.descriptor?.serverVersion ? { version: r.descriptor.serverVersion } : {}),
    };
  });

  const lookup: Lookup = { ip: new Map(), env: new Map(), os: new Map() };
  for (const m of all) {
    for (const ip of ts.peers.get(node(m.node))?.ips ?? []) lookup.ip.set(ip, m.key);
    lookup.env.set(node(m.node), m.key);
    if (m.os) lookup.os.set(m.os.toLowerCase(), [...(lookup.os.get(m.os.toLowerCase()) ?? []), m.key]);
  }
  for (const s of states) if (s.envLabel) lookup.env.set(s.envLabel.toLowerCase(), s.key);

  const used = [...reports.values()].filter((r) => config.servers.some((s) => s.key === r.server));
  const sessions = byActivity(used.flatMap((r) => classify(r.server, r.sessions, lookup))).map((s) => ({ ...s, view: presentOf(s) }));
  const seen = new Set(sessions.map((s) => s.device));
  return {
    version: 1,
    generatedAt: new Date().toISOString(),
    // the servers, plus only the tailnet devices some session comes from
    machines: all.filter((m) => m.server || seen.has(m.key)),
    servers: states,
    sessions,
    links: used.flatMap((r) =>
      r.links.map((l) => ({
        from: r.server,
        to: lookup.env.get(l.label.toLowerCase()) ?? `?${l.label}`,
        toLabel: l.label,
        status: l.status,
        health: linkHealth(l),
        access: l.access ?? null,
        expiresAt: l.expiresAt ?? null,
        lastReachedAt: l.lastReachedAt ?? null,
        lastError: l.lastError ?? null,
      })),
    ),
  };
}
