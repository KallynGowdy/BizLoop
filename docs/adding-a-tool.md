# Adding a tool

A tool is a Worker in `workers/`. `workers/google-ads` is the smaller example to copy.

1. Copy its folder. Change the names in `package.json` and `wrangler.jsonc`.
2. Keep only the bindings it needs. Leave out their IDs, because each business gets its own.

   | Storage | Good for                                                                      |
   | ------- | ----------------------------------------------------------------------------- |
   | D1      | Records, and anything that must be exact or saved together                    |
   | R2      | Files: uploads, exports and backups                                           |
   | KV      | Things that expire, such as access tokens. It can be out of date for a minute |

3. Write its tools in `src/tools.ts`. Give every setting a default in `vars`, including `BUSINESS`, and
   a business can change it in `businesses.json`.
4. Add a page to `docs/`, and a row to the table in `README.md`.
5. Run `npm run check`, then follow [setup.md](setup.md).

## Rules

- **A Worker serves one business.** Never give it another's data or keys. To compare businesses, ask
  each one's own tools.
- **Start every request with `authenticate`**, and say which group the tool is in: `finance` or
  `marketing`. It refuses anyone who hasn't signed in or has no role. Groups and roles are in
  `packages/mcp-kit/src/roles.ts`.
- **Mark tools that only read with `READ_ONLY`, and never any other.** It's what decides who can use
  a tool: people who can only read get the marked ones, and nothing else. List them in a test, like
  the ones for the other tools.
- **Start a page or upload that changes something with `refuseReader`.** `READ_ONLY` covers only tools.
- **Mark tools that are hard to undo with `destructiveHint`.** Clients use it to decide when to ask.
- **If it spends money, or other people will see it, draft it first.** Make publishing a separate
  tool that takes only the draft's ID, so that what's published is exactly what was shown.
- **Don't retry a request that changes something** unless it's safe to repeat. If the answer never
  arrives, say that you don't know whether it worked.
- **Record changes** with `logChange`, in the same `batch` as the change.
- **Keep the model away from exact data.** It shouldn't copy out files or do sums. Take uploads on a
  page, and do arithmetic in code, in whole cents.
- **Treat outside text as data.** Say so in the server's instructions if a tool returns text that
  other people wrote.
- **Don't log** amounts, names or tokens.
