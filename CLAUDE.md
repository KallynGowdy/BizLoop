# BizLoop

An MCP server for running a business, on a Cloudflare Worker. Each business has its own. Start with
`README.md`. Before adding or changing a tool, read the rules in `docs/adding-a-tool.md`.

- This repository is public. Never commit real transactions, customers, account or product IDs,
  or keys, including in tests and examples. Use made-up ones.
- Run `npm run check` before you commit. `npm run format` fixes formatting.
- Tests run in the Workers runtime with real local D1, KV and R2, and a made-up network. A test that
  reaches the real network fails. The dashboard's, in `dashboard/test`, run in jsdom with a made-up Worker.
- Never edit a migration that's been merged. Add a new one.
- `READ_ONLY` on a tool is a permission, not a hint: it lets every role, and every connected app that
  can read, use the tool. Never put it on one that changes anything.
- `dashboard/` is built into `dist/dashboard.json`, which the Worker serves. Never give the Worker
  static `assets`: it would no longer be told who signed in (`ctx.access`).
- Money is whole cents in an integer. Never use a fraction of a dollar in arithmetic.
- `docs/` is for the person running this. Update it when you change how something is set up or used.
