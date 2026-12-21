import { expect, test } from "bun:test";
import { withViews } from "../src/classify";
import type { Snapshot } from "../src/collect";
import { renderPage } from "./render";

const fixture = JSON.parse(await Bun.file(`${import.meta.dir}/fixtures/snapshot.json`).text()) as Snapshot;
const overviewHtml = await Bun.file(`${import.meta.dir}/../src/overview.html`).text();
const pageHtml = await Bun.file(`${import.meta.dir}/../src/page.html`).text();

const INBOX_GLYPH = "m22 7-8.991";
const BOT_GLYPH = "M12 8V4H8";

test("overview draws the envelope for the Plannotator inbox in lanes, network, and both keys", async () => {
  const out = await renderPage(overviewHtml, withViews(fixture));
  for (const id of ["lanes", "net", "vkey", "dkey"]) expect(out[id]).toContain(INBOX_GLYPH);
});

test("overview draws the bot for the other agent in the network", async () => {
  const out = await renderPage(overviewHtml, withViews(fixture));
  expect(out.net).toContain(BOT_GLYPH);
});

test("overview's view key names Inbox and Firefox", async () => {
  const out = await renderPage(overviewHtml, withViews(fixture));
  expect(out.vkey).toContain("Inbox");
  expect(out.vkey).toContain("Firefox");
});

test("page's matrix shows the inbox tag and the Plannotator client", async () => {
  const out = await renderPage(pageHtml, withViews(fixture));
  expect(out.matrix).toContain("inbox");
  expect(out.matrix).toContain("Plannotator T3 Code");
});

test("an inbox on an unknown device leaves the unidentified lane mark a token, and keeps its envelope on the right", async () => {
  const snap = structuredClone(fixture);
  const inbox = snap.sessions.find((s) => /plannotator/i.test(s.client))!;
  snap.sessions.unshift({ ...inbox, server: "vps", device: "?", deviceBy: "none", sessionId: "unknown-inbox" });
  const out = await renderPage(overviewHtml, withViews(snap));
  expect(out.vkey).toContain("unidentified");
  expect(out.net).toContain(INBOX_GLYPH);
  expect(out.dkey).not.toContain("unidentified");
  expect(out.pop).not.toContain("Use not recorded");
});

test("both pages render a raw snapshot without withViews (old snapshots)", async () => {
  await expect(renderPage(overviewHtml, fixture)).resolves.toBeDefined();
  await expect(renderPage(pageHtml, fixture)).resolves.toBeDefined();
});
