#!/usr/bin/env bun
import { mkdir, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { sh, snapshot, t3Argv, tailscale, type Snapshot } from "./collect";
import { loadConfig, SNAPSHOT_PATH, webUrl } from "./config";

const HELP = `t3env: every T3 Code server you run, who is paired, and what expires next.

  t3env status [--due DAYS] [--json]   collect now; show server state and sessions expiring within DAYS (7)
  t3env snapshot [--out PATH]          collect now and write the token-free snapshot JSON (${SNAPSHOT_PATH})
  t3env pair SERVER [--label L] [--ttl 30m]
                                       mint a one-time pairing link for SERVER's web app (prints a secret)
  t3env serve [--port 4790] [--every 3600] [--host 127.0.0.1] [--from URL]
                                       dashboard (/), overview diagram (/overview) and /api/snapshot; refreshes and
                                       rewrites the snapshot file. --from pulls another t3env's snapshot instead of
                                       collecting (no config needed); --every defaults to 300 then

Config: ~/.config/t3env/config.json (see config.example.json), or T3ENV_CONFIG.`;

export async function writeSnapshot(snap: Snapshot, path = SNAPSHOT_PATH) {
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(`${path}.tmp`, JSON.stringify(snap, null, 2));
  await rename(`${path}.tmp`, path);
}

const days = (iso: string | null) => (iso ? (Date.parse(iso) - Date.now()) / 86_400_000 : Infinity);

async function main(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      due: { type: "string", default: "7" },
      out: { type: "string" },
      label: { type: "string", default: "t3env pairing" },
      ttl: { type: "string", default: "30m" },
      port: { type: "string", default: "4790" },
      every: { type: "string" },
      host: { type: "string", default: "127.0.0.1" },
      from: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, arg] = positionals;
  if (!command || values.help) return console.log(HELP);
  if (command === "serve") {
    const { serve } = await import("./serve");
    const from = values.from;
    return serve({
      config: from ? undefined : await loadConfig(),
      from,
      port: Number(values.port),
      everySec: Number(values.every ?? (from ? 300 : 3600)),
      host: values.host!,
    });
  }
  const config = await loadConfig();

  if (command === "status" || command === "snapshot") {
    const snap = await snapshot(config);
    if (command === "snapshot") {
      await writeSnapshot(snap, values.out);
      return console.log(`${values.out ?? SNAPSHOT_PATH}: ${snap.sessions.length} sessions on ${snap.servers.length} servers`);
    }
    if (values.json) return console.log(JSON.stringify(snap, null, 2));
    const label = (key: string) => snap.machines.find((m) => m.key === key)?.label ?? key;
    for (const s of snap.servers) console.log(`${s.label.padEnd(10)} ${s.state}${s.error ? `: ${s.error}` : ""}`);
    const due = snap.sessions.filter((s) => days(s.expiresAt) <= Number(values.due)).sort((a, b) => days(a.expiresAt) - days(b.expiresAt));
    console.log(`\nExpiring within ${values.due} days: ${due.length}`);
    for (const s of due)
      console.log(`  ${label(s.server).padEnd(10)} ← ${label(s.device).padEnd(12)} ${s.client.padEnd(18)} ${(s.label ?? "").padEnd(28)} ${days(s.expiresAt).toFixed(1)}d`);
    const unknown = snap.sessions.filter((s) => s.deviceBy === "none").length;
    if (unknown) console.log(`\nSessions with no identifiable device: ${unknown}`);
    return;
  }

  if (command === "pair") {
    const server = config.servers.find((s) => s.key === arg);
    if (!server) throw new Error(`pair: unknown server "${arg}" (${config.servers.map((s) => s.key).join(", ")})`);
    const local = server.node.toLowerCase() === (await tailscale()).self;
    if (!local && !server.ssh) throw new Error(`pair: no ssh route to ${server.key}`);
    const base = webUrl(config, server).replace(/\/$/, "");
    const q = (v: string) => `'${v.replaceAll("'", "'\\''")}'`;
    const out = await sh(t3Argv(server, `auth pairing create --ttl ${q(values.ttl!)} --label ${q(values.label!)} --base-url ${q(base)} --json`, local));
    const link = JSON.stringify(JSON.parse(out)).match(/"(https:[^"]*\/pair#token=[^"]+)"/)?.[1];
    if (!link) throw new Error("pair: T3 returned no pairing link");
    return console.log(link);
  }

  throw new Error(`unknown command "${command}"\n\n${HELP}`);
}

if (import.meta.main) {
  main(Bun.argv.slice(2)).catch((err) => {
    console.error(`t3env: ${err.message ?? err}`);
    process.exit(1);
  });
}
