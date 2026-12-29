# BizLoop

AI-centric tools for managing your business.

Each tool is an [MCP](https://modelcontextprotocol.io) server that runs as its own
[Cloudflare Worker](https://developers.cloudflare.com/workers/), so you can use it from
Claude or any other MCP client. You deploy them to your own Cloudflare account, and your
data stays there.

| Tool                             | What it does                                                                                   |
| -------------------------------- | ---------------------------------------------------------------------------------------------- |
| [Ledger](docs/ledger.md)         | Double-entry books. Imports Stripe, banks and cards daily, and reports profit and taxes        |
| [Google Ads](docs/google-ads.md) | Reads campaigns and ads, drafts changes that Google checks, and publishes the ones you approve |

## Get started

1. Follow [docs/setup.md](docs/setup.md) to deploy a tool and connect it to Claude.
2. Follow the tool's own page to give it its keys.

To build another tool, see [docs/adding-a-tool.md](docs/adding-a-tool.md).

## How it's organized

- Each business you list in `businesses.json` has its own copy of each tool, with its own data, keys and
  roles. One command deploys them all.
- `workers/` has one folder for each tool. Each copy has its own D1 database, KV namespace and
  R2 bucket if it needs them, so a problem in one can't reach another's data.
- `packages/mcp-kit` has what they share: checking who's signed in, serving MCP, retrying
  requests and recording changes.

People sign in through Cloudflare Access, and each has a role: owner, accountant, marketing or
read-only. See [docs/setup.md](docs/setup.md#3-choose-who-can-do-what).

**This repository is public.** Your books, keys, account IDs and people's emails never go in it. They
belong in D1, R2, Worker secrets, and `businesses.json`, which Git ignores.

## Development

You need Node 22.18 or later.

```bash
npm install
npm run check
```

`npm run check` runs the linter, the type checker and the tests, which use made-up data and
need no keys or network. `npm run format` fixes formatting. To run a tool on your own computer:

```bash
cd workers/ledger
cp .dev.vars.example .dev.vars
npm run dev
```

It keeps its data in `.wrangler`, away from the real books, and signs you in as
`dev@localhost`. Its MCP address is `http://localhost:8787/mcp`.
