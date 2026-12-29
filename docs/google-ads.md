# Google Ads

Reads your campaigns, ads, keywords and results, and changes them once you agree.

## How changes work

1. Claude **drafts** a change. Google checks it, including its ad policies, and nothing happens in
   your account.
2. Claude shows you what's there now and what would change.
3. Once you agree, Claude **publishes** the draft.

A draft can be published only once, and only if what it changes is still as it was when it was
drafted. New ads start paused. In the business's
`settings` in `businesses.json`, set `MAX_DAILY_BUDGET` to the highest daily budget you'd ever want for that business, because it refuses anything higher.

Publishing is a separate tool, so your MCP client can ask you each time. **Don't set
`publish_ad_draft` to run without asking.**

You can publish a draft from Claude or from the [dashboard](dashboard.md).

It can create and edit responsive search ads, turn ads, ad groups and campaigns on or off, change
daily budgets, and add keywords. It can read everything.

## Marketing goals

Tell Claude what your marketing is for, such as "I want 30 bookings a month for under $15 each", and ask
it to save that as goals. Or add them on the **Google Ads** page of the [dashboard](dashboard.md). Then ask
things like "which goals are off track, and what would you change?" Claude is told to read the goals before
it plans any ads.

A goal is a sentence in your own words. It can also have a number to reach:

| Measure             | The target is the | On track means                            |
| ------------------- | ----------------- | ----------------------------------------- |
| Conversions, clicks | Least you want    | At an even pace, counting the days so far |
| Spend               | Most you want     | At an even pace, counting the days so far |
| Cost per conversion | Most you want     | The result so far is at or below it       |
| Return on ad spend  | Least you want    | The result so far is at or above it       |

It's for a whole ad account or one campaign, and either for each calendar month or between two dates. The
results come from Google. Conversions depend on conversion tracking in your ad account, and some are
counted days later.

**A goal never lets Claude publish anything.** Every change still needs its own draft and your agreement.
A spend goal isn't a limit either: `MAX_DAILY_BUDGET` is. Owners and marketing can set goals, and everyone
can see them. A business can have 20.

## Keys

1. In a Google Ads [manager account](https://ads.google.com/home/tools/manager-accounts/), open
   **Admin → API Center** and apply for a developer token. A new token may work only with test
   accounts until Google approves it.
2. In [Google Cloud](https://console.cloud.google.com), create a project and turn on the **Google
   Ads API**.
3. Set up its OAuth consent screen, and publish it to **production**. While it's in testing,
   Google ends your sign-in after 7 days.
4. Create an OAuth client of the type **Desktop app**.
5. With your business's ID in place of `acme`:

   ```bash
   npm run wrangler -- acme secret put GOOGLE_ADS_DEVELOPER_TOKEN
   npm run sign-in -- acme
   ```

   `sign-in` asks for the OAuth client's ID and secret, opens Google's sign-in, and saves the
   result as secrets.

6. If you reach your ad account through a manager account, save the manager's ID too:

   ```bash
   npm run wrangler -- acme secret put GOOGLE_ADS_LOGIN_CUSTOMER_ID
   ```

## More than one business

If the same Google sign-in or manager account can reach several businesses' ads, set `CUSTOMER_IDS`
in each business's `settings` in `businesses.json`, then deploy. It refuses to read or change
any other ad account. Left empty, it can use every account the sign-in can reach.

## API versions

The version is in `src/google-ads/google.ts`. Google retires each one about a year after its release, so check
its [sunset dates](https://developers.google.com/google-ads/api/docs/sunset-dates) now and then.
