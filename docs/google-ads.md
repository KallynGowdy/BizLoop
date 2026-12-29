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

## What you can ask for

| To find out                        | For example                                                        |
| ---------------------------------- | ------------------------------------------------------------------ |
| What people searched for           | "Which searches cost money last month without a booking?"          |
| How keywords, ads and ad groups do | "Which keywords have a low quality score?"                         |
| How results change                 | "Compare this month with last, by week", or by day, hour or device |
| Why results changed                | "Who changed what in the last two weeks?" Google keeps 30 days     |
| What shows under the ads           | "Which links and callouts do our ads have, and can they show?"     |
| What Google suggests               | "What does Google recommend, and does it fit our goals?"           |
| What else people search for        | "Find keyword ideas for our workshops page, in Springfield"        |

Claude can draft these changes:

- **New search campaigns**, with their budget, bidding, locations, ad groups, keywords and ads in one
  draft. They show only on Google Search, and only to people in the locations you choose. Google makes
  every advertiser declare whether a campaign has political ads for the EU.
- **Ad groups and ads:** new ones, edits to responsive search ads, and turning them on or off.
- **Keywords:** add, pause or remove them, and exclude searches from an ad group or a whole campaign.
- **Money:** daily budgets, how a campaign bids, and the most to pay for a click if you set bids by hand.
- **Locations:** add, exclude or remove them.
- **Links and callouts under the ads:** add or remove them, for one campaign or the whole ad account.
  Callouts are short phrases such as "Free delivery". Google decides when to show them.

New campaigns, ad groups and ads start paused. **Turning on a new campaign starts everything in it.**
Links and callouts don't start paused: once published, they can show under any ads that are running. Other
kinds of campaigns, such as Performance Max, can be read, turned on or off, and given another budget, but
not created here.

`MAX_DAILY_BUDGET` is for each campaign, so several campaigns can spend more than that together. Google can
also spend up to twice a daily budget on one day, and evens it out over the month.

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

1. In [Google Cloud](https://console.cloud.google.com), create a project and turn on the **Google
   Ads API**. This needs no developer token: Google replaced those in September 2026, and now gives access to
   the project.
2. A new project works only with test ad accounts. On its
   [Google Ads API Overview page](https://console.cloud.google.com/google/ads-apis/overview), apply for
   **Explorer access** to use your real ones. Finding keyword ideas needs **Basic access**, and Google verifies
   your brand first. Everything else works without it.
3. Set up its OAuth consent screen, and publish it to **production**. While it's in testing,
   Google ends your sign-in after 7 days.
4. Create an OAuth client of the type **Desktop app**.
5. With your business's ID in place of `acme`:

   ```bash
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
