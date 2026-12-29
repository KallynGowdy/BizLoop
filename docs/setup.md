# Setup

You need a Cloudflare account with [Zero Trust](https://developers.cloudflare.com/cloudflare-one/setup/)
turned on. It's what signs you in.

Each business has its own Worker, with its own address, database, keys and people, and is one connector
in Claude. Nothing is shared between businesses, so one's books can't end up in another's. Do steps 2, 3
and 4 once for each business. After that, one command updates them all.

## 1. List your businesses and deploy

```bash
npm install
npx wrangler login
cp businesses.example.json businesses.json
```

In `businesses.json`, give each business:

- **An ID**, such as `acme`. It's part of the address and of the database's name, so **don't change it
  later**: the business would start again with empty books.
- **`name`**, which Claude, Plaid's sign-in page and the exported books show.
- **`areas`**, only if it doesn't use all of them: `["ledger"]` or `["google-ads"]`.
- **`settings`**. They're explained, with their defaults, under `vars` in `wrangler.jsonc`.

Git ignores this file, because the repository is public. **Keep a copy of it somewhere safe.**

```bash
npm run deploy                    # every business
npm run deploy -- acme            # one business
```

Then make yourself the owner, with the email that you'll sign in with:

```bash
npm run owner -- acme you@example.com
```

Everyone else is added [in the dashboard](#people-and-roles). At this point it still refuses everyone,
because nobody can sign in yet.

## 2. Turn on sign-in

Cloudflare Access signs people in on the pages under `/app`. Everything else has to stay open, because
Claude itself connects there. It's refused unless it has a token that someone made for it under `/app`.

1. In the Cloudflare dashboard, go to **Zero Trust → Access → Applications** and add a **self-hosted**
   application.
2. Give it the Worker's address, such as `bizloop-acme.example.workers.dev`, and the path `app`.
   **Don't leave the path empty**, or Claude can't connect.
3. Add a policy that allows the people who should be able to sign in, such as everyone whose email ends
   in your company's domain. They also need a role, so signing in isn't enough to see anything.
4. Open `https://bizloop-acme.example.workers.dev/app`. After you sign in, it shows the
   [dashboard](dashboard.md), with the business's name and your role.

## 3. Give it its keys

Each business has its own keys, saved as secrets of its own Worker. Deploying doesn't change them. See
[ledger](ledger.md) and [Google Ads](google-ads.md).

`npm run wrangler -- <business> ...` runs any Wrangler command for one business.

## 4. Connect it to Claude

The address is the Worker's own, with `/mcp` at the end, such as
`https://bizloop-acme.example.workers.dev/mcp`.

- **Claude:** in **Settings → Connectors**, add a custom connector with that address. Give it the
  business's name.
- **Claude Code:** `claude mcp add --transport http acme <address>`

You sign in, and then **choose what Claude can do** in each area: nothing, read, or read and change. It
starts with read. You can't give it more than your role allows, and each person connects their own.

Then ask "what needs attention in Acme's ledger?"

To see what you've connected, or to disconnect something, open **Connected apps** in the dashboard. To change what an app can do,
connect it again. After 30 days an app has to be connected again.

Only Claude and apps on your own computer can connect. To allow another, add its site to `APP_HOSTS` in
that business's `settings`, after the ones that are there. Anyone can name their app "Claude", so this,
and the site that the page shows, is what keeps access from going to someone else.

## People and roles

Owners add people, change their roles and remove them in the dashboard, under **People**. Each business
has its own, and anyone without a role is refused.

| Role         | Ledger          | Google Ads      | People          |
| ------------ | --------------- | --------------- | --------------- |
| `owner`      | Read and change | Read and change | Read and change |
| `accountant` | Read and change | Read            | –               |
| `marketing`  | Read            | Read and change | –               |
| `read-only`  | Read            | Read            | –               |

**Every role can read everything**, including all of the books.

- **Cloudflare Access has to let a person in too.** The dashboard can't change that. If your policy lists
  each email, add theirs there. If it allows your company's domain, only people from outside need it.
- **A change counts right away**, also for apps that are already connected. Removing someone also
  disconnects their apps. Take them out of Access too, if it lists them.
- **Every change is kept** in the history on that page, with who made it.
- **You can't change your own role**, so a business always has an owner. To hand it over, make someone
  else an owner, and they can remove you.
- **Claude can't do this**, not even for an owner, so nothing it reads can trick it into letting someone in.

If no owner can sign in any more, `npm run owner -- acme you@example.com` makes you one. Whoever can
deploy the Worker can do this.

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
old settings. After a new business's first deploy, run `npm run owner` for it on your own computer.

The repository is public, and so are its logs, so the workflow doesn't show what Wrangler said. If a
deploy fails, it gives Cloudflare's error codes. Run `npm run deploy` on your own computer to see the
rest. It's safe to run again.

## Adding a business

Add it to `businesses.json` (and `BUSINESSES_JSON`, if you deploy automatically), run
`npm run deploy -- <business>` and `npm run owner -- <business> <your email>`, and do steps 2, 3 and 4 for it.

Cloudflare's free plan allows 5 scheduled jobs in an account, and each business with a ledger uses one.
Taking a business out of the file doesn't delete its Worker or its data.

## If you deployed before it was one Worker

The ledger and Google Ads used to be separate Workers. To keep a business's books, address and keys, add
the ledger's Worker to it in `businesses.json`, such as `"worker": "bizloop-acme-ledger"` (or
`"bizloop-ledger"`). Then:

1. Deploy, and enter the Google Ads keys again, because they were on the other Worker.
2. In Access, delete the application that covers the whole Worker, and do step 2 above.
3. Connect it to Claude again, and delete the old Google Ads connector and Worker. Its drafts aren't moved.

## If your roles were in businesses.json

They're in each business's own database now, and start empty:

1. Take `roles` out of `businesses.json` (and set `BUSINESSES_JSON` again, if you deploy automatically).
2. Deploy, and run `npm run owner -- acme you@example.com` for each business. **Until then nobody can use
   it**, including apps that are connected.
3. Add everyone else in the dashboard, under **People**. Apps they connected before keep working.
4. Delete the old secret: `npm run wrangler -- acme secret delete ROLES`

## If something's wrong

| What you see                                       | What it means                                                  |
| -------------------------------------------------- | -------------------------------------------------------------- |
| "This page must be protected by Cloudflare Access" | Step 2 isn't done, or its address or path is different         |
| "has no role here"                                 | Ask an owner to add you, with the email you sign in with       |
| "Nobody has a role yet"                            | Run `npm run owner -- acme you@example.com`                    |
| Claude can't connect, and never shows the page     | Access covers the whole Worker instead of only the path `app`  |
| "This app can't be connected"                      | Its site isn't in `APP_HOSTS`                                  |
| A tool is missing                                  | The role doesn't allow it, or it wasn't chosen when connecting |
| "no such table"                                    | The database wasn't set up. Run `npm run deploy` again         |

`npm run wrangler -- acme tail` shows a Worker's log as it runs.
