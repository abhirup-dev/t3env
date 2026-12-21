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

// ---------- presentation: how a session is drawn, decided once for every page ----------

/** What the dashboard calls it. Presentation only: `kind` stays as it is (device inference and t3o's alerts key on it). */
export type Family = "browser" | "desktop-app" | "mobile-app" | "inbox" | "agent" | "peer" | "token";
/** Keys of the page's ICON map. */
export type Icon = "chrome" | "firefox" | "android" | "laptop" | "bot" | "inbox" | "unknown";

export type View = {
  family: Family;
  /** null: drawn as a link arrow, not an icon (T3 server links). */
  icon: Icon | null;
  /** Legend text for `icon`. */
  legend: string | null;
  /** Short tag in the table page. */
  tag: string;
  /** On the "who can view which server" lanes. */
  lane: boolean;
  /** Lane mark key: sessions sharing it are one mark. "unknown" for anything whose device is unknown. */
  laneKey: string | null;
  /** Lane mark name, after "<device> · " (or alone when laneKey is "unknown"). */
  laneName: string | null;
};

type Rule = { when: (s: Session) => boolean; view: (s: Session) => Omit<View, "laneKey"> & { laneSuffix?: string } };

/** First match wins. A new kind of client (another Android app, another inbox) is one rule here plus a test. */
const RULES: Rule[] = [
  { when: (s) => s.kind === "agent" && /plannotator/i.test(s.client),
    view: (s) => ({ family: "inbox", icon: "inbox", legend: "Inbox", tag: "inbox", lane: true, laneName: s.client, laneSuffix: "inbox" }) },
  { when: (s) => s.kind === "agent", view: () => ({ family: "agent", icon: "bot", legend: "agent", tag: "agent", lane: false, laneName: null }) },
  { when: (s) => s.kind === "peer", view: () => ({ family: "peer", icon: null, legend: null, tag: "T3 link", lane: false, laneName: null }) },
  { when: (s) => s.kind === "token", view: () => ({ family: "token", icon: "unknown", legend: "unidentified", tag: "token", lane: true, laneName: null }) },
  { when: (s) => s.kind === "desktop-app",
    view: () => ({ family: "desktop-app", icon: "laptop", legend: "T3 desktop app", tag: "app", lane: true, laneName: "T3 desktop", laneSuffix: "desktop" }) },
  { when: (s) => s.kind === "mobile-app",
    view: () => ({ family: "mobile-app", icon: "android", legend: "T3 Android app", tag: "app", lane: true, laneName: "T3 app", laneSuffix: "app" }) },
  { when: (s) => /firefox/i.test(s.client),
    view: (s) => ({ family: "browser", icon: "firefox", legend: "Firefox", tag: "browser", lane: true, laneName: s.client, laneSuffix: s.client }) },
  { when: () => true,
    view: (s) => ({ family: "browser", icon: "chrome", legend: "Chrome", tag: "browser", lane: true, laneName: s.client, laneSuffix: s.client }) },
];

export function presentOf(s: Session): View {
  const { laneSuffix, ...v } = RULES.find((r) => r.when(s))!.view(s);
  if (!v.lane) return { ...v, laneKey: null };
  // On the lanes every session from an unknown device shares one "Unidentified token" mark, drawn as a token.
  // Its own icon stays: an inbox there still shows its envelope on the right.
  if (v.family === "token" || s.device.startsWith("?")) return { ...v, laneKey: "unknown", laneName: "Unidentified token" };
  // A lane rule without a suffix still gets a key of its own, never "<device>/undefined".
  return { ...v, laneKey: `${s.device}/${laneSuffix ?? s.client}` };
}

/** Adds `view` to every session. Run after byActivity (the lane key needs the final device), and again when
 *  serving, so a snapshot from an older collector gets the current presentation. */
export function withViews<T extends { sessions: Session[] }>(snap: T): T & { sessions: (Session & { view: View })[] } {
  return { ...snap, sessions: snap.sessions.map((s) => ({ ...s, view: presentOf(s) })) };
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
