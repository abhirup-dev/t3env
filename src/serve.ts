import { writeSnapshot } from "./cli";
import { snapshot, type Snapshot } from "./collect";
import { SNAPSHOT_PATH, type Config } from "./config";
import overview from "./overview.html" with { type: "text" };
import page from "./page.html" with { type: "text" };

type State = { snapshot: Snapshot | null; refreshing: boolean; lastError: string | null; source?: string };

/** Where snapshots come from: collected here, or pulled from another t3env's /api/snapshot. */
type Source = { refresh: () => Promise<void>; forward?: () => Promise<void> };

/** Dashboard (/), the overview diagram (/overview) and the latest snapshot (/api/snapshot).
 *  Collect mode needs a config and the ssh routes; pull mode (`from`) only needs the other t3env's URL. */
export async function serve(opts: { config?: Config; from?: string; port: number; everySec: number; host: string }) {
  let latest: Snapshot | null = await Bun.file(SNAPSHOT_PATH).json().catch(() => null);
  let running: Promise<void> | null = null;
  let lastError: string | null = null;

  const keep = async (snap: Snapshot | null) => {
    if (!snap) throw new Error("source has no snapshot yet");
    latest = snap;
    lastError = null;
    await writeSnapshot(snap);
  };
  const base = opts.from?.replace(/\/$/, "");
  const pull = async (method = "GET") => {
    const res = await fetch(`${base}/api/${method === "POST" ? "refresh" : "snapshot"}`, { method, signal: AbortSignal.timeout(120_000) });
    if (!res.ok) throw new Error(`${base}: HTTP ${res.status}`);
    const body = (await res.json()) as State;
    await keep(body.snapshot);
    if (body.lastError) lastError = `source: ${body.lastError}`;
  };
  const source: Source = base
    ? { refresh: () => pull(), forward: () => pull("POST") }
    : { refresh: async () => keep(await snapshot(opts.config!)) };

  const run = (fn: () => Promise<void>) =>
    (running ??= fn()
      .catch((err) => {
        lastError = String(err?.message ?? err);
        console.error(`t3env refresh: ${lastError}`);
      })
      .finally(() => (running = null)));

  run(source.refresh);
  setInterval(() => run(source.refresh), opts.everySec * 1000);

  const html = (body: unknown) => new Response(body as string, { headers: { "content-type": "text/html; charset=utf-8" } });
  const state = (): State => ({ snapshot: latest, refreshing: !!running, lastError, ...(base ? { source: base } : {}) });
  const json = (body: unknown) => Response.json(body, { headers: { "cache-control": "no-store" } });
  Bun.serve({
    hostname: opts.host,
    port: opts.port,
    routes: {
      "/": html(page),
      "/overview": html(overview),
      "/api/snapshot": () => json(state()),
      "/api/refresh": {
        POST: async () => {
          await run(source.forward ?? source.refresh);
          return json(state());
        },
      },
    },
    fetch: () => new Response("not found", { status: 404 }),
  });
  console.log(`t3env on http://${opts.host}:${opts.port}/ (${base ? `pulling ${base}` : "collecting"} every ${opts.everySec}s)`);
}
