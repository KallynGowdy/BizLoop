# BizLoop

AI-centric tools for managing your business.

Each business you run gets one [MCP](https://modelcontextprotocol.io) server, on its own
[Cloudflare Worker](https://developers.cloudflare.com/workers/). You connect it to Claude or
another MCP client once, and choose what that app can do. It also has a
[web dashboard](docs/dashboard.md). It all runs in your own Cloudflare account, and your data stays
there.

| Area                             | What it does                                                                                              |
| -------------------------------- | --------------------------------------------------------------------------------------------------------- |
| [Ledger](docs/ledger.md)         | Double-entry books. Imports Stripe, banks and cards daily or from CSV files, and reports profit and taxes |
| [Google Ads](docs/google-ads.md) | Works toward your marketing goals: reads results, drafts changes, and publishes the ones you approve      |

## Get started

Follow [docs/setup.md](docs/setup.md) to deploy it and connect it to Claude. To add your own tools, see
[docs/adding-a-tool.md](docs/adding-a-tool.md).

## How it's organized

- `src/ledger` and `src/google-ads` have the tools. The rest of `src/` signs people in, connects apps and
  serves the tools they're allowed to use.
- `dashboard/` is the web dashboard, with React, [TanStack](https://tanstack.com) and
  [shadcn/ui](https://ui.shadcn.com). It becomes part of the same Worker.
- Each business in `businesses.json` has its own Worker, D1 database, KV namespaces and R2 bucket. One
  command deploys them all.

## Who can do what

- **A person's role is the most they can do**: owner, accountant, marketing or read-only. Owners
  set them in the dashboard, and Cloudflare Access signs people in.
- **An app gets the part of that they choose** when they connect it: nothing, read, or read and change, in
  each area.

**This repository is public.** Your books, keys, account IDs and people's emails never go in it. They
belong in D1, R2, Worker secrets, and `businesses.json`, which Git ignores.

## Development

You need Node 22.18 or later.

```bash
npm install
npm run check
```

`npm run check` runs the linter, the type checker and the tests, and builds the
dashboard. The tests, for the Worker in `test/` and the dashboard in `dashboard/test/`, use made-up data and need no keys or network. `npm run format` fixes formatting. To run it on your own computer:

```bash
cp .dev.vars.example .dev.vars
npm run dev
```

It keeps its data in `.wrangler`, away from the real books, and signs you in as
`dev@localhost`, an owner. Its MCP address is `http://localhost:8787/mcp`, and the dashboard is at
`http://localhost:8787/app`. To see changes to the dashboard as you make them, also run
`npm run dev:dashboard`, and open the address it gives.

To try another role, change yours and reload:

```bash
npx wrangler d1 execute DB --local --command "UPDATE people SET role = 'marketing'"
```
