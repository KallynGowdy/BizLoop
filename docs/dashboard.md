# Dashboard

Each business has a web dashboard on its own Worker, at `/app`, such as
`https://bizloop-acme.example.workers.dev/app`. There's nothing more to set up: it deploys with the
Worker, and [the same sign-in and roles](setup.md) cover it.

| Page               | What it shows                                                                                                                                                                                  |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Overview**       | What needs attention, profit this month, income and expenses for 12 months, balances and the biggest expenses                                                                                  |
| **Transactions**   | Search and filter them. Owners and accountants can also give uncategorized ones an account, one or many at a time, and confirm the ones that need review                                       |
| **Import**         | Add transactions from a bank's or card's [CSV file](ledger.md#csv-files), after checking what would be added. Only for owners and accountants                                                  |
| **Google Ads**     | Marketing goals and how they're going, each campaign's budget, cost, clicks and conversions, and each draft's exact changes. Owners and marketing can set goals, and publish or discard drafts |
| **People**         | Who has which role. Owners add and remove people here, and see who changed what. [Nobody else sees it](setup.md#people-and-roles)                                                              |
| **Connected apps** | The address for Claude, and what you've connected, with a button to disconnect it                                                                                                              |

People see only the areas that the business uses. Every role can see all of them, but only change what
the role allows.

The numbers come from the same tools that Claude uses, so the two always agree. Anything the dashboard
has no button for, such as drafting an ad or splitting a transaction, you can ask Claude to do.

**Publishing a draft changes the live ad account, and can spend money.** The dashboard shows what Google had
when it was drafted next to what it would become, and asks once more. If the account has changed since the draft
was made, nothing is published. If it says a draft may have been published, check the ad account before
you draft it again.

If it says you've been signed out, reload the page to sign in again.
