import { writeSnapshot } from "./cli";
import { snapshot, type Snapshot } from "./collect";
import { SNAPSHOT_PATH, type Config } from "./config";
import page from "./page.html" with { type: "text" };

/** Dashboard: serves the page and the latest snapshot, refreshing it every `everySec` and on POST /api/refresh. */
export async function serve(config: Config, port: number, everySec: number) {
  let latest: Snapshot | null = await Bun.file(SNAPSHOT_PATH).json().catch(() => null);
  let running: Promise<void> | null = null;
  let lastError: string | null = null;

  const refresh = () =>
    (running ??= snapshot(config)
      .then(async (snap) => {
        latest = snap;
        lastError = null;
        await writeSnapshot(snap);
      })
      .catch((err) => {
        lastError = String(err?.message ?? err);
        console.error(`t3env refresh: ${lastError}`);
      })
      .finally(() => (running = null)));

  refresh();
  setInterval(refresh, everySec * 1000);

  const json = (body: unknown) => Response.json(body, { headers: { "cache-control": "no-store" } });
  Bun.serve({
    hostname: "127.0.0.1",
    port,
    routes: {
      "/": new Response(page as unknown as string, { headers: { "content-type": "text/html; charset=utf-8" } }),
      "/api/snapshot": () => json({ snapshot: latest, refreshing: !!running, lastError }),
      "/api/refresh": {
        POST: async () => {
          await refresh();
          return json({ snapshot: latest, refreshing: false, lastError });
        },
      },
    },
    fetch: () => new Response("not found", { status: 404 }),
  });
  console.log(`t3env dashboard on http://127.0.0.1:${port}/ (refresh every ${everySec}s)`);
}
