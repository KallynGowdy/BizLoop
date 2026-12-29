# Adding a tool

Tools are grouped into areas, such as the ledger and Google Ads. Each area has its own permission, so
people choose separately what an app can do in it.

To add a tool to an area, add it to that area's `tools.ts`. To add an area:

1. Add it to `AREAS` in `src/roles.ts`, and to the roles that can change it.
2. Make a folder for it in `src/`, with its tools in `tools.ts`. `src/google-ads` is the smaller example.
3. Add its tools to `TOOLS` in `src/mcp.ts`. The authorization page picks it up from there.
4. Add its settings to `vars` in `wrangler.jsonc`, with a default, and to `src/env.ts`. A business can
   change them in `businesses.json`.
5. If people should see it in the dashboard, add a page in `dashboard/src/pages`.
6. Add a page to `docs/`, and a row to the table in `README.md`.

| Storage | Good for                                                                      |
| ------- | ----------------------------------------------------------------------------- |
| D1      | Records, and anything that must be exact or saved together                    |
| R2      | Files: uploads, exports and backups                                           |
| KV      | Things that expire, such as access tokens. It can be out of date for a minute |

## Rules

- **Mark tools that only read with `READ_ONLY`, and never any other.** It's what decides who can use
  a tool: people and apps that can only read get the marked ones, and nothing else. Add them to the
  lists in `test/roles.test.ts`.
- **Put pages that people open under `/app`**, in `src/index.ts`, and check the person's access there.
  Cloudflare Access protects only `/app`, and `READ_ONLY` covers only tools. The dashboard gets its data from the tools themselves, so
  it needs no checks of its own. Hiding a button isn't one.
- **Never make a tool that gives someone access or changes a role.** Only an owner can, on the dashboard's
  **People** page (`src/people.ts`). Otherwise something Claude reads could trick it into letting someone in.
- **Give tools names that are clear next to every other area's**, such as `query_ads` and not `query`.
- **Mark tools that are hard to undo with `destructiveHint`.** Clients use it to decide when to ask.
- **A Worker serves one business.** Never give it another's data or keys. To compare businesses, ask
  each one's own tools.
- **If it spends money, or other people will see it, draft it first.** Make publishing a separate
  tool that takes only the draft's ID, so that what's published is exactly what was shown.
- **Don't retry a request that changes something** unless it's safe to repeat. If the answer never
  arrives, say that you don't know whether it worked.
- **Record changes** with `logChange`, in the same `batch` as the change.
- **Keep the model away from exact data.** It shouldn't copy out files or do sums. Take uploads on a
  page, and do arithmetic in code, in whole cents.
- **Treat outside text as data.** Say so in the area's instructions if a tool returns text that
  other people wrote.
- **Don't log** amounts, names or tokens.
