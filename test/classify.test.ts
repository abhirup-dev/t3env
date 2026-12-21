import { expect, test } from "bun:test";
import { byActivity, classify, presentOf, withViews, type Lookup, type RawSession, type Session } from "../src/classify";

const lookup: Lookup = {
  ip: new Map([["100.0.0.1", "mac"], ["100.0.0.2", "vps"]]),
  env: new Map([["my-laptop", "mac"], ["vps", "vps"]]),
  os: new Map([["macos", ["mac"]], ["android", ["phone", "tablet"]]]),
};
const s = (method: string, client: RawSession["client"], subject?: string): RawSession => ({ sessionId: "x", method, subject, client });
const one = (r: RawSession) => {
  const { device, deviceBy, kind, client } = classify("vps", [r], lookup)[0]!;
  return { device, deviceBy, kind, client };
};

test("browser from a tailnet IP maps to that machine", () => {
  expect(one(s("browser-session-cookie", { ipAddress: "100.0.0.1", browser: "Firefox" }))).toEqual({ device: "mac", deviceBy: "ip", kind: "browser", client: "Firefox" });
});

test("a T3 server link behind the proxy maps by its environment label", () => {
  expect(one(s("bearer-access-token", { ipAddress: "127.0.0.1", label: "T3 Code · MY-LAPTOP", deviceType: "bot" }, "mcp-client")))
    .toEqual({ device: "mac", deviceBy: "peer", kind: "peer", client: "T3 server link" });
});

test("OS picks the device only when one machine has it", () => {
  expect(one(s("bearer-access-token", { ipAddress: "127.0.0.1", browser: "Electron", os: "macOS" }))).toMatchObject({ device: "mac", deviceBy: "os", kind: "desktop-app" });
  expect(one(s("bearer-access-token", { ipAddress: "127.0.0.1", os: "Android", deviceType: "mobile" }))).toMatchObject({ device: "?Android", deviceBy: "none", kind: "mobile-app" });
});

test("a DPoP token is the desktop app unless the client is mobile", () => {
  expect(one(s("dpop-access-token", { ipAddress: "127.0.0.1", os: "macOS" }))).toMatchObject({ kind: "desktop-app", client: "T3 desktop app" });
  expect(one(s("dpop-access-token", { ipAddress: "127.0.0.1", deviceType: "mobile", os: "Android", label: "Oppo T3 app" }))).toMatchObject({ kind: "mobile-app", client: "T3 Android app" });
});

test("agents on the server itself and unlabeled proxy tokens", () => {
  expect(one(s("bearer-access-token", { ipAddress: "127.0.0.1", label: "mcporter (t3)" }, "mcp-client"))).toEqual({ device: "vps", deviceBy: "local", kind: "agent", client: "mcporter (t3)" });
  expect(one(s("bearer-access-token", { ipAddress: "100.0.0.2", label: "Hermes Agent", deviceType: "bot" }, "mcp-client"))).toEqual({ device: "vps", deviceBy: "ip", kind: "agent", client: "Hermes Agent" });
  expect(one(s("bearer-access-token", { ipAddress: "127.0.0.1", deviceType: "unknown" }))).toEqual({ device: "?", deviceBy: "none", kind: "token", client: "unlabeled token" });
});

test("an unknown session takes the device of a same-kind session used at the same moment", () => {
  const base = { kind: "mobile-app" as const, client: "T3 Android app", label: null, method: "bearer-access-token", sessionId: "x", issuedAt: null, expiresAt: null };
  const out = byActivity([
    { ...base, server: "mac", device: "phone", deviceBy: "ip", lastUsedAt: "2026-11-28T08:51:32.360Z" },
    { ...base, server: "vps", device: "?Android", deviceBy: "none", lastUsedAt: "2026-11-28T08:51:31.470Z" },
    { ...base, server: "mojvm", device: "?Android", deviceBy: "none", lastUsedAt: "2026-11-28T07:00:00.000Z" },
  ]);
  expect(out.map((s) => [s.device, s.deviceBy])).toEqual([["phone", "ip"], ["phone", "activity"], ["?Android", "none"]]);
});

const sess = (over: Partial<Session>): Session => ({
  server: "mac", device: "mac", deviceBy: "ip", kind: "agent", client: "agent", label: null, method: "bearer-access-token",
  sessionId: "p", issuedAt: null, expiresAt: null, lastUsedAt: null, ...over,
});

test("the Plannotator agent is the inbox: an envelope on its own lane", () => {
  expect(presentOf(sess({ client: "Plannotator T3 Code", label: "Plannotator T3 Code", device: "mac" }))).toMatchObject({
    family: "inbox", icon: "inbox", legend: "Inbox", tag: "inbox", lane: true, laneKey: "mac/inbox", laneName: "Plannotator T3 Code",
  });
});

test("another agent is a bot, off the lanes", () => {
  expect(presentOf(sess({ client: "mcporter (t3)", label: "mcporter (t3)", device: "vps", server: "vps" }))).toMatchObject({
    family: "agent", icon: "bot", lane: false, laneKey: null,
  });
});

test("a T3 server link is an arrow, not an icon, off the lanes", () => {
  expect(presentOf(sess({ kind: "peer", client: "T3 server link", method: "bearer-access-token", label: "T3 Code · MAC" }))).toMatchObject({
    family: "peer", icon: null, lane: false, laneKey: null, tag: "T3 link",
  });
});

test("a desktop app is a laptop on its device's desktop lane", () => {
  expect(presentOf(sess({ kind: "desktop-app", client: "T3 desktop app", device: "mac", method: "dpop-access-token" }))).toMatchObject({
    family: "desktop-app", icon: "laptop", lane: true, laneKey: "mac/desktop", laneName: "T3 desktop",
  });
});

test("a mobile app is an Android on its device's app lane", () => {
  expect(presentOf(sess({ kind: "mobile-app", client: "T3 Android app", device: "phone", method: "dpop-access-token" }))).toMatchObject({
    family: "mobile-app", icon: "android", lane: true, laneKey: "phone/app",
  });
});

test("browsers get their own icon and lane, per client", () => {
  expect(presentOf(sess({ kind: "browser", client: "Firefox", device: "mac", method: "browser-session-cookie" }))).toMatchObject({
    family: "browser", icon: "firefox", lane: true, laneKey: "mac/Firefox", laneName: "Firefox",
  });
  expect(presentOf(sess({ kind: "browser", client: "Chrome", device: "mac", method: "browser-session-cookie" }))).toMatchObject({
    family: "browser", icon: "chrome", lane: true, laneKey: "mac/Chrome",
  });
});

test("a session on an unknown device joins the unidentified lane mark, whatever its kind, and keeps its own icon", () => {
  const unknown = { lane: true, laneKey: "unknown", laneName: "Unidentified token" };
  expect(presentOf(sess({ kind: "browser", client: "Firefox", device: "?203.0.113.5", deviceBy: "none", method: "browser-session-cookie" }))).toMatchObject({ ...unknown, icon: "firefox" });
  expect(presentOf(sess({ kind: "mobile-app", client: "T3 Android app", device: "?Android", deviceBy: "none", method: "dpop-access-token" }))).toMatchObject({ ...unknown, icon: "android" });
  // An inbox there keeps its envelope (the right panel draws it), while its lane mark is the unidentified one.
  expect(presentOf(sess({ kind: "agent", client: "Plannotator T3 Code", device: "?", deviceBy: "none" }))).toMatchObject({ ...unknown, family: "inbox", icon: "inbox" });
});

test("a token session is the unidentified token, whatever its device", () => {
  expect(presentOf(sess({ kind: "token", client: "unlabeled token", device: "vps", deviceBy: "local" }))).toMatchObject({
    family: "token", icon: "unknown", lane: true, laneKey: "unknown", laneName: "Unidentified token",
  });
});

test("withViews keeps every original field and adds a view", () => {
  const original = sess({ client: "Plannotator T3 Code", label: "Plannotator T3 Code", sessionId: "abc", expiresAt: "2027-01-15T00:00:00Z" });
  const snap = { version: 1 as const, generatedAt: "2026-12-21T12:00:00Z", machines: [], servers: [], links: [], sessions: [original] };
  const out = withViews(snap);
  expect(out.generatedAt).toBe(snap.generatedAt);
  expect(out.sessions).toHaveLength(1);
  const { view, ...rest } = out.sessions[0]!;
  expect(rest).toEqual(original);
  expect(view).toEqual(presentOf(original));
  expect(view.laneKey).toBe("mac/inbox");
});
