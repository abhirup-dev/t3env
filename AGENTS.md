# t3env

Bun + TypeScript, no runtime dependencies. `README.md` describes the CLI, config and snapshot schema.

- `src/classify.ts` is pure; change device/kind rules there and cover them in `test/classify.test.ts`.
- `src/collect.ts` talks to machines (tailscale, ssh, `t3 ... --json`). Never call a `t3` command that prints a
  secret from here; only `pair` in `src/cli.ts` does, and only to stdout.
- `src/page.html` is the whole dashboard (vanilla JS, light/dark). It only reads `/api/snapshot`.
- The repo is public: machine names, tailnets and ssh routes live in the user's config, never in the repo.
- Check: `bun test && bunx tsc --noEmit`.
