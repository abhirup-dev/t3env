// Turns T3's raw session records into "which device, which client" rows. Pure; tested in test/.

export type RawSession = {
  sessionId: string;
  method: string;
  subject?: string;
  client?: { label?: string | null; ipAddress?: string; userAgent?: string; deviceType?: string; os?: string | null; browser?: string | null };
  issuedAt?: string;
  expiresAt?: string;
  lastConnectedAt?: string;
};

export type Kind = "browser" | "desktop-app" | "mobile-app" | "peer" | "agent" | "token";
/** How the device was worked out: a tailnet IP, a T3 server's link label, a local agent on loopback,
 *  the client's OS, activity at the same moment as a known session, or not at all.
 *  "local", "os" and "activity" are guesses. */
export type DeviceBy = "ip" | "peer" | "local" | "os" | "activity" | "none";

export type Session = {
  server: string;
  device: string;
  deviceBy: DeviceBy;
  kind: Kind;
  client: string;
  label: string | null;
  method: string;
  sessionId: string;
  // No `connected`: `t3 auth session list` runs outside the server, so T3 always reports it false there.
  issuedAt: string | null;
  expiresAt: string | null;
  lastUsedAt: string | null;
};

export type Lookup = {
  /** tailnet IP -> machine key */
  ip: Map<string, string>;
  /** lower-cased T3 environment label (e.g. "my-laptop") -> server key */
  env: Map<string, string>;
  /** lower-cased OS -> machine keys with that OS */
  os: Map<string, string[]>;
};

const PEER = "T3 Code · ";
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

export function kindOf(s: RawSession): { kind: Kind; client: string } {
  const c = s.client ?? {};
  const label = c.label ?? null;
  if (s.method === "browser-session-cookie") return { kind: "browser", client: c.browser ?? "Browser" };
  if (label?.startsWith(PEER)) return { kind: "peer", client: "T3 server link" };
  // Mobile first: newer Android app sessions also use DPoP tokens.
  if (c.deviceType === "mobile" || /android|ios/i.test(c.os ?? "")) return { kind: "mobile-app", client: `T3 ${c.os ?? "mobile"} app` };
  if (c.browser === "Electron" || s.method === "dpop-access-token") return { kind: "desktop-app", client: "T3 desktop app" };
  if (s.subject === "mcp-client" || c.deviceType === "bot") return { kind: "agent", client: label ?? "agent" };
  return { kind: "token", client: label ?? "unlabeled token" };
}

export function deviceOf(server: string, s: RawSession, lookup: Lookup): { device: string; deviceBy: DeviceBy } {
  const c = s.client ?? {};
  const ip = c.ipAddress ?? "";
  // Through `tailscale serve` T3 sees 127.0.0.1, so only a real tailnet IP identifies the device.
  const byIp = lookup.ip.get(ip);
  if (byIp) return { device: byIp, deviceBy: "ip" };
  if (c.label?.startsWith(PEER)) {
    const peer = lookup.env.get(c.label.slice(PEER.length).toLowerCase());
    if (peer) return { device: peer, deviceBy: "peer" };
  }
  // An agent token on loopback with no other clue is almost always a local process (mcporter, Hermes).
  if (LOOPBACK.has(ip) && (s.subject === "mcp-client" || c.deviceType === "bot") && !c.os) return { device: server, deviceBy: "local" };
  const os = (c.os ?? "").toLowerCase();
  if (os) {
    const same = lookup.os.get(os) ?? [];
    return same.length === 1 ? { device: same[0]!, deviceBy: "os" } : { device: `?${c.os}`, deviceBy: "none" };
  }
  return { device: LOOPBACK.has(ip) || !ip ? "?" : `?${ip}`, deviceBy: "none" };
}

export function classify(server: string, raw: RawSession[], lookup: Lookup): Session[] {
  return raw.map((s) => ({
    server,
    ...deviceOf(server, s, lookup),
    ...kindOf(s),
    label: s.client?.label ?? null,
    method: s.method,
    sessionId: s.sessionId,
    issuedAt: s.issuedAt ?? null,
    expiresAt: s.expiresAt ?? null,
    lastUsedAt: s.lastConnectedAt ?? null,
  }));
}

/** A client polling several servers touches them within seconds: give an unknown session the device of an
 *  identified session of the same kind used at (nearly) the same moment, if exactly one device matches. */
export function byActivity(sessions: Session[], windowMs = 5_000): Session[] {
  const known = sessions.filter((s) => !s.device.startsWith("?") && s.lastUsedAt);
  return sessions.map((s) => {
    if (s.deviceBy !== "none" || !s.lastUsedAt) return s;
    const t = Date.parse(s.lastUsedAt);
    const devices = new Set(
      known.filter((k) => k.kind === s.kind && k.server !== s.server && Math.abs(Date.parse(k.lastUsedAt!) - t) <= windowMs).map((k) => k.device),
    );
    return devices.size === 1 ? { ...s, device: [...devices][0]!, deviceBy: "activity" } : s;
  });
}
