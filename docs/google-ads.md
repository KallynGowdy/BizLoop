# Google Ads

Reads your campaigns, ads, keywords and results, and changes them once you agree.

## How changes work

1. Claude **drafts** a change. Google checks it, including its ad policies, and nothing happens in
   your account.
2. Claude shows you what's there now and what would change.
3. Once you agree, Claude **publishes** the draft.

A draft can be published only once, and only if what it changes is still as it was when it was
drafted. New ads start paused. Set `MAX_DAILY_BUDGET` in `workers/google-ads/wrangler.jsonc` to
the highest daily budget you'd ever want, because it refuses anything higher.

Publishing is a separate tool, so your MCP client can ask you each time. **Don't set
`publish_draft` to run without asking.**

It can create and edit responsive search ads, turn ads, ad groups and campaigns on or off, change
daily budgets, and add keywords. It can read everything.

## Keys

1. In a Google Ads [manager account](https://ads.google.com/home/tools/manager-accounts/), open
   **Admin → API Center** and apply for a developer token. A new token may work only with test
   accounts until Google approves it.
2. In [Google Cloud](https://console.cloud.google.com), create a project and turn on the **Google
   Ads API**.
3. Set up its OAuth consent screen, and publish it to **production**. While it's in testing,
   Google ends your sign-in after 7 days.
4. Create an OAuth client of the type **Desktop app**.
5. In `workers/google-ads`:

   ```bash
   npx wrangler secret put GOOGLE_ADS_DEVELOPER_TOKEN
   npm run sign-in
   ```

   `sign-in` asks for the OAuth client's ID and secret, opens Google's sign-in, and saves the
   result as secrets.

6. If you reach your ad account through a manager account, save the manager's ID too:

   ```bash
   npx wrangler secret put GOOGLE_ADS_LOGIN_CUSTOMER_ID
   ```

## API versions

The version is in `src/google.ts`. Google retires each one about a year after its release, so check
its [sunset dates](https://developers.google.com/google-ads/api/docs/sunset-dates) now and then.
