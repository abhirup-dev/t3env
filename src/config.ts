import { homedir } from "node:os";
import { join } from "node:path";

/** A machine running a T3 Code server. The collecting machine reads it locally or over `ssh`. */
export type Server = {
  key: string;
  label: string;
  node: string; // Tailscale machine name
  ssh?: string; // ssh destination from the collecting machine, e.g. "vps" or "me@desktop"
  baseDir?: string; // T3 data dir when it is not the default (~/.t3)
  t3?: string; // t3 binary on that machine; default "$HOME/.local/bin/t3"
  port?: number; // HTTPS port tailscale serve exposes the web app on; default 8443
};

/** Optional: rename a tailnet device that connects but runs no server. Without an entry, a device is named by
 *  Tailscale (its host name) and keyed by its Tailscale machine name. */
export type Device = { key: string; label: string; node: string };

export type Config = { tailnet: string; servers: Server[]; devices: Device[] };

export const CONFIG_PATH = process.env.T3ENV_CONFIG ?? join(homedir(), ".config/t3env/config.json");
export const STATE_DIR = process.env.T3ENV_STATE ?? join(homedir(), ".local/state/t3env");
export const SNAPSHOT_PATH = join(STATE_DIR, "snapshot.json");
/** The last successful read of each server, so an unreachable one still shows its last known state. */
export const REPORTS_DIR = join(STATE_DIR, "reports");

export async function loadConfig(path = CONFIG_PATH): Promise<Config> {
  const file = Bun.file(path);
  if (!(await file.exists())) throw new Error(`no config at ${path} (copy config.example.json there)`);
  const config = (await file.json()) as Config;
  if (!config.tailnet || !Array.isArray(config.servers)) throw new Error(`${path}: needs "tailnet" and "servers"`);
  config.devices ??= [];
  return config;
}

export const webUrl = (config: Config, server: Server) =>
  `https://${server.node.toLowerCase()}.${config.tailnet}:${server.port ?? 8443}/`;
