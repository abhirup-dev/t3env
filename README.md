# t3env

One view of every T3 Code server you run across your machines: which
devices and clients are paired with each one, and which sessions expire next.

Two parts:

- **CLI, on one collecting machine** that reaches every server (locally or over ssh). Each run reads every server's
  sessions (`t3 auth session list`), server-to-server links (`t3 environment list`) and descriptor, works out which
  device each session comes from (via Tailscale), and rewrites the stored snapshot. A server it cannot reach keeps
  its last good read, marked with its age, so the snapshot is always the last known state.
- **Dashboard, anywhere** (`t3env serve --from <collector>`). It holds no config and runs no ssh. When a page is
  opened or refreshed it fetches the collector's stored snapshot (via `t3env share`, read-only), and shows its
  last copy while the collector is asleep. `/` is a device × server matrix with expiries and link health;
  `/overview` is one screen made to embed in a home dashboard: who can view which server, placed by days of access
  left, beside the server-to-server delegation network.

Nothing it stores or serves contains a token. `t3env pair` is the one command that prints a secret.

```mermaid
flowchart LR
  subgraph collector[Collecting machine]
    CLI["t3env collect / status"] -->|ssh| T3[(each T3 server)]
    CLI --> SNAP[(snapshot.json)]
    SNAP --> SHARE["t3env share"]
  end
  SHARE -->|on page load| DASH["t3env serve --from …"]
```

## Use

On the collecting machine:

```sh
bun install
cp config.example.json ~/.config/t3env/config.json   # then describe your servers
bun src/cli.ts status            # collect now, then server state + sessions expiring within 7 days
bun src/cli.ts collect --max-age 12   # for a timer: collect if the stored snapshot is older than 12 h
bun src/cli.ts pair vps --label "Laptop Firefox"   # one-time pairing link for vps's web app
bun src/cli.ts share --port 4790 # read-only /api/snapshot for the dashboard
```

Wherever the dashboard runs: `bun src/cli.ts serve --from https://collector:4790 --port 4790`.

Requirements on the collector: Bun, the `tailscale` CLI, and ssh to each remote server (`ssh` in the config).
Servers whose Tailscale node is offline show as `offline` with their last known sessions, not as errors.

## Config

`~/.config/t3env/config.json` (or `T3ENV_CONFIG`):

| Field | Meaning |
|---|---|
| `tailnet` | your tailnet domain, e.g. `example.ts.net` |
| `servers[]` | `key`, `label`, `node` (Tailscale name); `ssh` destination for remote ones; `baseDir`/`t3` when T3 is not in `~/.t3` / `~/.local/bin/t3`; `port` if the web app is not on 8443 |
| `devices[]` | optional: rename a tailnet device that only connects (`key`, `label`, `node`). Without it, devices are keyed by their Tailscale machine name and labelled with their host name |

In the overview a device's colour follows the OS Tailscale reports (macOS blue, Android orange, Linux teal,
Windows purple); a second device with the same OS gets another shade.

## How a session gets its device

T3 records the client's IP, but anything that arrives through `tailscale serve` shows as `127.0.0.1`. So, in order:

1. a tailnet IP → that machine (`ip`);
2. a T3 server link labelled `T3 Code · <environment>` → that server (`peer`);
3. an agent token on loopback → the server itself (`local`, a guess);
4. the client's OS, when exactly one tailnet machine runs it (`os`, a guess);
5. a session of the same kind on another server, identified and used within 5 seconds of this one → that
   device (`activity`, a guess: one client polling several servers);
6. otherwise unknown (`none`), e.g. `?Android` when several Android devices exist.

## Snapshot schema (v1)

`{ version, generatedAt, machines[], servers[], sessions[], links[] }`

- `machines`: `{ key, label, node, os, online, server }`: the servers, plus each tailnet device some session comes from
- `servers`: `{ key, label, url, state: ok|stale|offline|unreported|error, reportedAt?, error?, envLabel?, version? }` (`reportedAt`: when this server was last read)
- `sessions`: `{ server, device, deviceBy: ip|peer|local|os|activity|none, kind: browser|desktop-app|mobile-app|peer|agent|token, client, label, method, sessionId, issuedAt, expiresAt, lastUsedAt }`. There is no live "connected" flag: `t3 auth session list` runs outside the server and always reports false, so `lastUsedAt` is the best signal.
- `links`: `{ from, to, toLabel, status, health: ok|stale|unreachable, access, expiresAt, lastReachedAt, lastError }`.
  T3 keeps `status` "reachable" after a failed attempt, so use `health`: stale means a `lastError` or last reached
  over 3 days ago. T3 also reports a link unreachable for a minute or two while it reconnects, so when a link that
  was reachable drops, collection reads that server again after 90 seconds before storing it.
- `lastUsedAt` is null for agents and server links: T3 records use only for sessions made from a pairing link, not
  for MCP (OAuth) clients.
- A bearer session's IP is where its pairing link was redeemed. Through `tailscale serve` that is `127.0.0.1`, so a
  loopback IP does not mean the client runs on the server.

## License

MIT
