import { QueryClient, QueryClientProvider, useSuspenseQuery } from '@tanstack/react-query';
import {
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Link,
  Navigate,
  Outlet,
  type RouterHistory,
  RouterProvider,
} from '@tanstack/react-router';
import { Loading, Problem } from '@/components/states';
import { meQuery } from '@/lib/api';
import { cn } from '@/lib/utils';
import { Ads } from '@/pages/ads';
import { Apps } from '@/pages/apps';
import { Import } from '@/pages/import';
import { Overview } from '@/pages/overview';
import { People } from '@/pages/people';
import { type Filters, Transactions } from '@/pages/transactions';
import { isDate } from '../../src/ledger/values.ts';

const root = createRootRouteWithContext<{ queries: QueryClient }>()({
  loader: ({ context }) => context.queries.ensureQueryData(meQuery),
  component: Layout,
  notFoundComponent: () => <p>There's no such page.</p>,
});

const routes = root.addChildren([
  createRoute({ getParentRoute: () => root, path: '/', component: Start }),
  createRoute({
    getParentRoute: () => root,
    path: '/transactions',
    // Anyone can type an address, so what isn't valid is left out.
    validateSearch: (search: Record<string, unknown>): Filters => {
      const { from, to, account, text, review, uncategorized } = search;
      // Each has to be here, because the router keeps the ones that aren't as they were given.
      return {
        from: typeof from === 'string' && isDate(from) ? from : undefined,
        to: typeof to === 'string' && isDate(to) ? to : undefined,
        account: typeof account === 'string' && account ? account : undefined,
        // The router reads a search for 123 as a number.
        text: typeof text === 'string' || typeof text === 'number' ? String(text) : undefined,
        review: review === true || undefined,
        uncategorized: uncategorized === true || undefined,
      };
    },
    component: Transactions,
  }),
  createRoute({ getParentRoute: () => root, path: '/import', component: Import }),
  createRoute({ getParentRoute: () => root, path: '/ads', component: Ads }),
  createRoute({ getParentRoute: () => root, path: '/apps', component: Apps }),
  createRoute({ getParentRoute: () => root, path: '/people', component: People }),
]);

/** A business without a ledger starts with its ads. */
function Start() {
  const { access } = useSuspenseQuery(meQuery).data;
  return access.ledger === 'none' ? <Navigate to="/ads" replace /> : <Overview />;
}

function Layout() {
  const { business, email, role, access } = useSuspenseQuery(meQuery).data;
  const link = cn(
    'rounded-md px-3 py-1.5 text-sm text-muted-foreground hover:text-foreground',
    'focus-visible:ring-2 focus-visible:ring-ring',
    'data-[status=active]:bg-accent data-[status=active]:text-foreground',
  );
  return (
    <>
      <title>{`${business} – BizLoop`}</title>
      <header className="border-b">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
          <span className="font-semibold">{business}</span>
          <nav className="flex flex-wrap gap-1">
            {access.ledger !== 'none' && (
              <>
                <Link to="/" activeOptions={{ exact: true }} className={link}>
                  Overview
                </Link>
                <Link to="/transactions" activeOptions={{ includeSearch: false }} className={link}>
                  Transactions
                </Link>
                {access.ledger === 'write' && (
                  <Link to="/import" className={link}>
                    Import
                  </Link>
                )}
              </>
            )}
            {access['google-ads'] !== 'none' && (
              <Link to="/ads" className={link}>
                Google Ads
              </Link>
            )}
            <Link to="/apps" className={link}>
              Connected apps
            </Link>
            {role === 'owner' && (
              <Link to="/people" className={link}>
                People
              </Link>
            )}
          </nav>
          <span className="ml-auto text-sm text-muted-foreground">
            {email} ({role})
          </span>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-8">
        <Outlet />
      </main>
      {access.ledger !== 'none' && (
        <footer className="mx-auto flex max-w-6xl gap-4 px-4 pb-8 text-sm text-muted-foreground">
          <a href="/app/ledger.beancount" className="underline underline-offset-4">
            Download the ledger
          </a>
        </footer>
      )}
    </>
  );
}

function makeRouter(queries: QueryClient, history?: RouterHistory) {
  return createRouter({
    routeTree: routes,
    basepath: '/app',
    context: { queries },
    ...(history && { history }),
    defaultPendingComponent: () => (
      <div className="mx-auto max-w-6xl p-8">
        <Loading />
      </div>
    ),
    defaultErrorComponent: ({ error }) => (
      <div className="mx-auto max-w-6xl p-8">
        <Problem error={error instanceof Error ? error : new Error(String(error))} />
      </div>
    ),
  });
}

declare module '@tanstack/react-router' {
  interface Register {
    router: ReturnType<typeof makeRouter>;
  }
}

/** The whole dashboard. Tests give it a `history`, so that they can start on any page. */
export function createApp(history?: RouterHistory) {
  const queries = new QueryClient({
    // The Worker already retries what's safe to, and most errors here are meant to be read.
    defaultOptions: { queries: { staleTime: 30_000, retry: false } },
  });
  return (
    <QueryClientProvider client={queries}>
      <RouterProvider router={makeRouter(queries, history)} />
    </QueryClientProvider>
  );
}
