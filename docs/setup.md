# Setup

Do this once for each tool. The examples use `ledger`. For Google Ads, use `google-ads`.

You need a Cloudflare account with [Zero Trust](https://developers.cloudflare.com/cloudflare-one/setup/)
turned on. It's what signs you in.

## 1. Deploy it

```bash
npm install
npx wrangler login
cd workers/ledger
npm run deploy
```

The first deploy creates its storage and writes the IDs to `wrangler.jsonc`. Commit them, so
that later deploys use the same storage. They aren't secret.

At this point it refuses every request, because nobody can sign in or has a role yet.

## 2. Put it behind Cloudflare Access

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

1. In the top folder, copy `roles.example.json` to `roles.json`, and give each person's email a role.
   Git ignores this file, so nobody's email ends up in the repository.
2. Save it for every tool, or only for the ones you name:

   ```bash
   npm run roles
   npm run roles -- ledger
   ```

Do this again whenever you change the file. It replaces the old list right away. To remove someone,
take them out of `roles.json` and out of Access.

## 4. Give it its keys

See [ledger](ledger.md) or [Google Ads](google-ads.md).

## 5. Connect it

The address is the Worker's own, with `/mcp` at the end, such as
`https://bizloop-ledger.example.workers.dev/mcp`.

- **Claude:** in **Settings → Connectors**, add a custom connector with that address.
- **Claude Code:** `claude mcp add --transport http bizloop-ledger <address>`

Then ask "what needs attention in my ledger?"

## Later deploys

Run `npm run deploy` again. It updates the code first and the database second, so a new tool
can fail for a few seconds in between.

## If something's wrong

| What you see                                         | What it means                                                    |
| ---------------------------------------------------- | ---------------------------------------------------------------- |
| "This Worker must be protected by Cloudflare Access" | Step 2 isn't done, or Access doesn't cover this address          |
| "has no role here" or "Nobody has a role yet"        | Step 3 isn't done for this tool, or the email is different       |
| "can only read here", or a tool is missing           | The person's role can't change things in this tool               |
| "no such table"                                      | The database wasn't set up. Run `npm run deploy` again           |
| The client can't sign in                             | Managed OAuth is off, or the client's redirect URI isn't allowed |

`npx wrangler tail` shows a Worker's log as it runs.
