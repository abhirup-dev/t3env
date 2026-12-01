import { expect, test } from "bun:test";
import { byActivity, classify, type Lookup, type RawSession } from "../src/classify";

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
