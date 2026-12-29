# Setup

You need a Cloudflare account with [Zero Trust](https://developers.cloudflare.com/cloudflare-one/setup/)
turned on. It's what signs you in.

Each business has its own copy of each tool, with its own address, database, keys and roles.
Nothing is shared between them, so one business's books can't end up in another's. Steps 2, 4 and 5
are done once for each copy. After that, one command updates them all.

## 1. List your businesses and deploy

```bash
npm install
npx wrangler login
cp businesses.example.json businesses.json
```

In `businesses.json`, give each business:

- **An ID**, such as `acme`. It's part of the address and of the database's name, so **don't change it
  later**: the business would start again with empty books.
- **A name**, which Claude, Plaid's sign-in page and the exported books show.
- **Roles**, which say who can do what. See [step 3](#3-choose-who-can-do-what).
- **The tools it uses**, `ledger` and `google-ads`, each with its settings. Leave out a tool to not
  have it. The settings and their defaults are under `vars` in `workers/<tool>/wrangler.jsonc`.

Git ignores this file, because the repository is public. **Keep a copy of it somewhere safe.**

```bash
npm run deploy                    # every business
npm run deploy -- acme            # one business
npm run deploy -- acme ledger     # one of its tools
```

At this point they refuse every request, because nobody can sign in yet.

## 2. Put it behind Cloudflare Access

The Workers are named like `bizloop-acme-ledger`. For each one:

1. In the Cloudflare dashboard, open **Workers & Pages**, choose the Worker, and open its
   **Access** tab.
2. Choose **Protect this Worker behind Access**, then **All traffic**.
3. Choose who can sign in. They also need a role, which is the next step.
4. Go to **Zero Trust → Access controls → Applications**, edit the application this made, and
   open its advanced settings. Turn on **Managed OAuth**, which lets MCP clients sign in.
5. Under **Allowed redirect URIs**, add the clients you use:
   - Claude on the web, desktop and mobile: `https://claude.ai/api/mcp/auth_callback` and
     `https://claude.com/api/mcp/auth_callback`
   - Claude Code: turn on **Allow localhost clients**

Access signs you in again when its grant runs out. One or two weeks is a good length for
**Grant session duration**.

## 3. Choose who can do what

| Role         | Ledger          | Google Ads      |
| ------------ | --------------- | --------------- |
| `owner`      | Read and change | Read and change |
| `accountant` | Read and change | Read            |
| `marketing`  | Read            | Read and change |
| `read-only`  | Read            | Read            |

**Every role can read everything**, including all of your books. Anyone without a role is refused,
even if Access lets them in.

Roles are separate for each business, so someone can be an accountant for one and have no access to
another. They're in `businesses.json`, and `npm run deploy` saves them. To change only them:

```bash
npm run roles              # every business
npm run roles -- acme      # one business
```

It replaces the old list right away. To remove someone, take them out of `businesses.json` and out of
Access.

## 4. Give it its keys

Each business has its own keys, saved as secrets of its own Workers. Deploying doesn't change them. See [ledger](ledger.md) or [Google Ads](google-ads.md).

`npm run wrangler -- <business> <tool> ...` runs any Wrangler command for one business's copy.

## 5. Connect it

The address is the Worker's own, with `/mcp` at the end, such as
`https://bizloop-acme-ledger.example.workers.dev/mcp`.

- **Claude:** in **Settings → Connectors**, add a custom connector with that address. Put the business in
  its name, such as "Acme ledger".
- **Claude Code:** `claude mcp add --transport http acme-ledger <address>`

Then ask "what needs attention in Acme's ledger?"

## Later deploys

Run `npm run deploy` again. It updates every business, the code first and the database
second, so a new tool
can fail for a few seconds in between.

## Deploy automatically

`.github/workflows/deploy.yml` checks and then deploys every business each time something is merged to
`main`. Set it up once, in the repository's settings on GitHub:

1. In Cloudflare, under **Account API tokens**, create a token from the **Edit Cloudflare Workers**
   template. Add permission to edit **D1**, and limit it to your account.
2. In GitHub, under **Settings → Environments**, create an environment named `production`.
   - Under **Deployment branches and tags**, allow only `main`. Otherwise, anyone who can push a branch
     could use the token.
   - Turn on **Required reviewers** and add yourself, so that each deploy waits for you.
3. Add these to the environment's secrets, not the repository's:
   - `CLOUDFLARE_API_TOKEN`: the token. **It can read and change every business's books**, so don't
     keep it anywhere else.
   - `BUSINESSES_JSON`: everything in your `businesses.json`. With the
     [GitHub CLI](https://cli.github.com): `gh secret set BUSINESSES_JSON --env production < businesses.json`
   - `CLOUDFLARE_ACCOUNT_ID`, if the token can use more than one account.

**Set `BUSINESSES_JSON` again each time you change `businesses.json`**, or the next deploy brings back the
old settings. It never changes roles, so that an old copy can't let someone back in. Save those with
`npm run roles`, also after a new business's first deploy.

The repository is public, and so are its logs, so the workflow doesn't show what Wrangler said. If a
deploy fails, it gives Cloudflare's error codes. Run `npm run deploy` on your own computer to see the
rest. It's safe to run again.

## Adding a business

Add it to `businesses.json` (and `BUSINESSES_JSON`, if you deploy automatically), run `npm run deploy -- <business>`, and do steps 2, 4 and 5 for it.

Cloudflare's free plan allows 5 scheduled jobs and 10 databases in an account. A business with both
tools uses 1 and 2 of them, so it has room for 5 businesses. Taking a business out of the file doesn't
delete its Workers or its data.

## If you deployed before there were businesses

Add `"existing": true` to the business that those Workers belong to. It keeps using `bizloop-ledger` and
`bizloop-google-ads`, with the same address, keys and data. Only one business can have this. Keep the
storage IDs that Wrangler wrote to `wrangler.jsonc`; other businesses never use them.

## If something's wrong

| What you see                                         | What it means                                                    |
| ---------------------------------------------------- | ---------------------------------------------------------------- |
| "This Worker must be protected by Cloudflare Access" | Step 2 isn't done, or Access doesn't cover this address          |
| "has no role here" or "Nobody has a role yet"        | Step 3 isn't done for this tool, or the email is different       |
| "can only read here", or a tool is missing           | The person's role can't change things in this tool               |
| "no such table"                                      | The database wasn't set up. Run `npm run deploy` again           |
| The client can't sign in                             | Managed OAuth is off, or the client's redirect URI isn't allowed |

`npm run wrangler -- acme ledger tail` shows a Worker's log as it runs.
