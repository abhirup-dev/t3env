import { writeJson } from "./cli";
import { withViews } from "./classify";
import type { Snapshot } from "./collect";
import { SNAPSHOT_PATH } from "./config";
import overview from "./overview.html" with { type: "text" };
import page from "./page.html" with { type: "text" };

type Api = { snapshot: Snapshot | null; lastError: string | null };
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });
const html = (body: unknown) => new Response(body as string, { headers: { "content-type": "text/html; charset=utf-8" } });

/** On the collecting machine: hands out the stored snapshot, read-only. No dashboard, no collection. */
export function share(opts: { port: number; host: string }) {
  Bun.serve({
    hostname: opts.host,
    port: opts.port,
    routes: {
      "/api/snapshot": async () => {
        const snapshot = (await Bun.file(SNAPSHOT_PATH).json().catch(() => null)) as Snapshot | null;
        return json({ snapshot: snapshot && withViews(snapshot), lastError: snapshot ? null : `nothing collected yet (${SNAPSHOT_PATH})` } satisfies Api);
      },
    },
    fetch: () => new Response("not found", { status: 404 }),
  });
  console.log(`t3env sharing ${SNAPSHOT_PATH} at http://${opts.host}:${opts.port}/api/snapshot`);
}

/** The dashboard (/, /overview). It fetches the collector's snapshot when a page asks for it (at most once per
 *  `cacheSec`), and keeps the last copy to show while the collector is asleep. */
export async function serve(opts: { from: string; port: number; host: string; cacheSec: number }) {
  const from = opts.from.replace(/\/$/, "");
  let latest: Snapshot | null = await Bun.file(SNAPSHOT_PATH).json().catch(() => null);
  let fetchedAt = 0;
  let lastError: string | null = null;
  let inflight: Promise<void> | null = null;

  const pull = () =>
    (inflight ??= fetch(`${from}/api/snapshot`, { signal: AbortSignal.timeout(8_000) })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as Api;
        if (!body.snapshot) throw new Error(body.lastError ?? "no snapshot");
        if (body.snapshot.generatedAt !== latest?.generatedAt) await writeJson(body.snapshot, SNAPSHOT_PATH);
        latest = body.snapshot;
        lastError = null;
        fetchedAt = Date.now();
      })
      .catch((err) => {
        lastError = `collector unreachable (${String(err?.message ?? err)}); showing the last copy`;
      })
      .finally(() => (inflight = null)));

  Bun.serve({
    hostname: opts.host,
    port: opts.port,
    routes: {
      "/": html(page),
      "/overview": html(overview),
      "/api/snapshot": async () => {
        if (Date.now() - fetchedAt > opts.cacheSec * 1000) await pull();
        return json({ snapshot: latest && withViews(latest), lastError } satisfies Api);
      },
      "/api/refresh": {
        POST: async () => {
          await pull();
          return json({ snapshot: latest && withViews(latest), lastError } satisfies Api);
        },
      },
    },
    fetch: () => new Response("not found", { status: 404 }),
  });
  console.log(`t3env dashboard on http://${opts.host}:${opts.port}/ (data from ${from})`);
}
