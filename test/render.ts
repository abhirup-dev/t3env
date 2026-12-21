// Runs a dashboard page's <script> against a snapshot with a stub DOM, and returns what it wrote into each element.
// No browser: enough to check what each panel and legend draws.

type El = { innerHTML: string; textContent: string; title: string; hidden: boolean; disabled: boolean; onclick: unknown; attrs: Record<string, string>; setAttribute(k: string, v: string): void };

export async function renderPage(html: string, snapshot: unknown, now = Date.parse("2026-12-21T13:00:00Z")): Promise<Record<string, string>> {
  const script = html.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  if (!script) throw new Error("no <script> in page");
  const els = new Map<string, El>();
  const el = (id: string): El => {
    if (!els.has(id)) els.set(id, { innerHTML: "", textContent: "", title: "", hidden: false, disabled: false, onclick: null, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; } });
    return els.get(id)!;
  };
  const document = { getElementById: el, querySelectorAll: () => [], addEventListener: () => {} };
  const fetch = async () => ({ ok: true, json: async () => ({ snapshot, lastError: null }) });
  const RealDate = Date;
  const FixedDate = class extends RealDate { static now() { return now; } } as DateConstructor;
  let done!: () => void;
  const rendered = new Promise<void>((r) => (done = r));
  // load() is async and not exported: wait for its fetch().json() to settle, then one more tick for render().
  const wrapped = async (...a: unknown[]) => { const res = await fetch(); return { ...res, json: async () => { const j = await res.json(); queueMicrotask(() => setTimeout(done, 0)); return j; } }; };
  new Function("document", "fetch", "Date", "setInterval", script)(document, wrapped, FixedDate, () => 0);
  await rendered;
  return Object.fromEntries([...els].map(([id, e]) => [id, e.innerHTML || e.textContent]));
}
