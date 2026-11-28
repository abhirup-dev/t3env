#!/usr/bin/env bun
import { mkdir, rename } from "node:fs/promises";
import { dirname } from "node:path";
import { parseArgs } from "node:util";
import { join } from "node:path";
import { build, collect, droppedLink, report, routes, sh, t3Argv, type Report, type Snapshot } from "./collect";
import { loadConfig, REPORTS_DIR, SNAPSHOT_PATH, webUrl } from "./config";

const HELP = `t3env: every T3 Code server you run, who is paired, and what expires next.

On the collecting machine (it reaches every server locally or over ssh; needs the config):
  t3env collect [--max-age HOURS]      read every server and store the snapshot (${SNAPSHOT_PATH});
                                       with --max-age, skip if the stored one is younger
  t3env status [--due DAYS] [--json]   collect, store, then show server state and sessions expiring within
                                       DAYS (7). Every collection rewrites the stored snapshot: it is always the
                                       last known state
  t3env pair SERVER [--label L] [--ttl 30m]
                                       mint a one-time pairing link for SERVER's web app (prints a secret)
  t3env share [--port 4790] [--host 127.0.0.1]
                                       hand out the stored snapshot, read-only, at /api/snapshot

Anywhere (no config needed):
  t3env serve --from URL [--port 4790] [--host 127.0.0.1] [--cache 60]
                                       the dashboard (/ and /overview); fetches URL's snapshot when a page
                                       asks, at most every --cache seconds, and keeps the last copy

Config: ~/.config/t3env/config.json (see config.example.json), or T3ENV_CONFIG.`;

export async function writeJson(value: unknown, path: string) {
  await mkdir(dirname(path), { recursive: true });
  await Bun.write(`${path}.tmp`, JSON.stringify(value, null, 2));
  await rename(`${path}.tmp`, path);
}

const days = (iso: string | null) => (iso ? (Date.parse(iso) - Date.now()) / 86_400_000 : Infinity);
const RECHECK_MS = 90_000;

const stored = () => Bun.file(SNAPSHOT_PATH).json().catch(() => null) as Promise<Snapshot | null>;

/** Reads every reachable server and rewrites the snapshot. A server it cannot reach (off, asleep, or failing)
 *  keeps its last successful read, marked with its age or the error, so the snapshot is the last known state. */
async function collectNow(): Promise<Snapshot> {
  const config = await loadConfig();
  const known = new Map<string, Report>();
  for (const s of config.servers) {
    const r = (await Bun.file(join(REPORTS_DIR, `${s.key}.json`)).json().catch(() => null)) as Report | null;
    if (r?.server === s.key) known.set(s.key, r);
  }
  const fresh = await collect(config);
  // T3 marks a link unreachable for a minute or two while it reconnects. When a link that was reachable in the
  // last read drops, read that server again after RECHECK_MS so a blip is not stored as an outage.
  const dropped = fresh.filter((r) => !r.error && droppedLink(known.get(r.server), r)).map((r) => r.server);
  if (dropped.length) {
    await Bun.sleep(RECHECK_MS);
    for (const { server, route } of await routes(config))
      if (dropped.includes(server.key)) fresh[fresh.findIndex((r) => r.server === server.key)] = await report(config, server, route === "local");
  }
  for (const r of fresh) {
    const prev = known.get(r.server);
    if (r.error && prev) known.set(r.server, { ...prev, error: r.error });
    else {
      known.set(r.server, r);
      if (!r.error) await writeJson(r, join(REPORTS_DIR, `${r.server}.json`));
    }
  }
  const snap = await build(config, known);
  await writeJson(snap, SNAPSHOT_PATH);
  return snap;
}

async function main(argv: string[]) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      due: { type: "string", default: "7" },
      "max-age": { type: "string" },
      label: { type: "string", default: "t3env pairing" },
      ttl: { type: "string", default: "30m" },
      port: { type: "string", default: "4790" },
      host: { type: "string", default: "127.0.0.1" },
      from: { type: "string" },
      cache: { type: "string", default: "60" },
      help: { type: "boolean", short: "h" },
    },
  });
  const [command, arg] = positionals;
  if (!command || values.help) return console.log(HELP);

  if (command === "serve") {
    if (!values.from) throw new Error("serve: --from URL is required (the collector's t3env share)");
    const { serve } = await import("./serve");
    return serve({ from: values.from, port: Number(values.port), host: values.host!, cacheSec: Number(values.cache) });
  }
  if (command === "share") {
    const { share } = await import("./serve");
    return share({ port: Number(values.port), host: values.host! });
  }

  if (command === "collect") {
    const maxAge = values["max-age"] ? Number(values["max-age"]) * 3_600_000 : 0;
    const prev = maxAge ? await stored() : null;
    if (prev && Date.now() - Date.parse(prev.generatedAt) < maxAge) return console.log(`${SNAPSHOT_PATH}: collected ${prev.generatedAt}, still fresh`);
    const snap = await collectNow();
    const states = snap.servers.map((s) => `${s.key} ${s.state}`).join(", ");
    return console.log(`${SNAPSHOT_PATH}: ${snap.sessions.length} sessions (${states})`);
  }

  if (command === "status") {
    const snap = await collectNow();
    if (values.json) return console.log(JSON.stringify(snap, null, 2));
    const label = (key: string) => snap.machines.find((m) => m.key === key)?.label ?? key;
    console.log(`Collected ${snap.generatedAt}\n`);
    for (const s of snap.servers) console.log(`${s.label.padEnd(10)} ${s.state}${s.error ? `: ${s.error}` : ""}`);
    const due = snap.sessions.filter((s) => days(s.expiresAt) <= Number(values.due)).sort((a, b) => days(a.expiresAt) - days(b.expiresAt));
    console.log(`\nExpiring within ${values.due} days: ${due.length}`);
    for (const s of due)
      console.log(`  ${label(s.server).padEnd(10)} ← ${label(s.device).padEnd(18)} ${s.client.padEnd(18)} ${(s.label ?? "").padEnd(28)} ${days(s.expiresAt).toFixed(1)}d`);
    const unknown = snap.sessions.filter((s) => s.deviceBy === "none").length;
    if (unknown) console.log(`\nSessions with no identifiable device: ${unknown}`);
    return;
  }

  if (command === "pair") {
    const config = await loadConfig();
    const found = (await routes(config)).find((r) => r.server.key === arg);
    if (!found) throw new Error(`pair: unknown server "${arg}" (${config.servers.map((s) => s.key).join(", ")})`);
    if (found.route !== "local" && found.route !== "ssh") throw new Error(`pair: cannot reach ${arg} (${found.route})`);
    const base = webUrl(config, found.server).replace(/\/$/, "");
    const q = (v: string) => `'${v.replaceAll("'", "'\\''")}'`;
    const out = await sh(t3Argv(found.server, `auth pairing create --ttl ${q(values.ttl!)} --label ${q(values.label!)} --base-url ${q(base)} --json`, found.route === "local"));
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
