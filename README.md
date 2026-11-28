# t3env

One view of every T3 Code server you run across your machines: which
devices and clients are paired with each one, and which sessions expire next.

- **CLI** collects sessions (`t3 auth session list`) and server-to-server links (`t3 environment list`) from each
  server, locally or over ssh, and works out which device each session comes from.
- **Dashboard** (`t3env serve`) shows a device × server matrix, upcoming expiries and link health at `/`, and a
  one-screen overview at `/overview`, made to embed in a home dashboard: who can view which server, placed by days
  of access left, beside the server-to-server delegation network. It refreshes hourly and on demand, and writes the
  same snapshot JSON the CLI does.

Everything shown is read fresh from T3 (`auth session list`, `environment list`, the environment descriptor) and
Tailscale (which device an IP belongs to, who is online). t3env keeps no state of its own: the snapshot file is the
last run, overwritten whole. Nothing it stores or serves contains a token. `t3env pair` is the one command that
prints a secret.

## Use

```sh
bun install
cp config.example.json ~/.config/t3env/config.json   # then describe your machines
bun src/cli.ts status            # server state + sessions expiring within 7 days
bun src/cli.ts snapshot          # write ~/.local/state/t3env/snapshot.json
bun src/cli.ts pair vps --label "Laptop Firefox"   # one-time pairing link for vps's web app
bun src/cli.ts serve --port 4790 # dashboard on 127.0.0.1:4790
bun src/cli.ts serve --from https://collector:4790   # elsewhere: serve the collector's snapshot, no config or ssh
```

Only a machine with ssh to every server can collect. Another one (say, an always-on box hosting the dashboard)
runs with `--from`, pulls the collector's `/api/snapshot` every 5 minutes, and keeps serving the last copy while the
collector sleeps.

Requirements: Bun, the `tailscale` CLI, and ssh access to each remote server (`ssh` in the config). Servers whose
Tailscale node is offline show as `offline`, not as errors.

## Config

`~/.config/t3env/config.json` (or `T3ENV_CONFIG`):

| Field | Meaning |
|---|---|
| `tailnet` | your tailnet domain, e.g. `example.ts.net` |
| `servers[]` | `key`, `label`, `node` (Tailscale name); `ssh` for remote ones; `baseDir`/`t3` when T3 is not in `~/.t3` / `~/.local/bin/t3`; `port` if the web app is not on 8443 |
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
- `servers`: `{ key, label, url, state: ok|offline|unprobed|error, error?, envLabel?, version? }`
- `sessions`: `{ server, device, deviceBy: ip|peer|local|os|activity|none, kind: browser|desktop-app|mobile-app|peer|agent|token, client, label, method, sessionId, connected, issuedAt, expiresAt, lastUsedAt }`
- `links`: `{ from, to, toLabel, status, access, expiresAt, lastReachedAt, lastError }`

## License

MIT
