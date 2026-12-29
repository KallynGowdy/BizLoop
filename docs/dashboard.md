# Dashboard

Each business has a web dashboard on its own Worker, at `/app`, such as
`https://bizloop-acme.example.workers.dev/app`. There's nothing more to set up: it deploys with the
Worker, and [the same sign-in and roles](setup.md) cover it.

| Page               | What it shows                                                                                                       |
| ------------------ | ------------------------------------------------------------------------------------------------------------------- |
| **Overview**       | What needs attention, profit this month, income and expenses for 12 months, balances and the biggest expenses       |
| **Transactions**   | Search and filter them. Owners and accountants can also confirm or change the account of each one that needs review |
| **Google Ads**     | Each campaign's budget, cost, clicks and conversions, and the drafts that are waiting                               |
| **Connected apps** | The address for Claude, and what you've connected, with a button to disconnect it                                   |

People see only the areas that the business uses. Every role can see all of them, but only change what
the role allows.

The numbers come from the same tools that Claude uses, so the two always agree. Anything the dashboard
has no button for, such as publishing an ad draft or splitting a transaction, you can ask Claude to do.

If it says you've been signed out, reload the page to sign in again.
