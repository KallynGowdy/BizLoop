import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query';
import { Empty, Loading, PageTitle, Problem } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { api, type ConnectedApp, meQuery } from '@/lib/api';
import { AREAS, type Area } from '../../../src/roles.ts';

const LEVELS = { none: 'no access', read: 'read', write: 'read and change' };
const appsQuery = queryOptions({
  queryKey: ['apps'],
  queryFn: () => api<ConnectedApp[]>('apps'),
});

export function Apps() {
  const me = useSuspenseQuery(meQuery).data;
  const queries = useQueryClient();
  const apps = useQuery(appsQuery);
  const disconnect = useMutation({
    mutationFn: (id: string) => api('apps/disconnect', { id }),
    onSuccess: () => queries.invalidateQueries({ queryKey: appsQuery.queryKey }),
  });
  const error = apps.error ?? disconnect.error;
  return (
    <div className="space-y-6">
      <PageTitle about="What you've connected, such as Claude. Other people don't see yours.">
        Connected apps
      </PageTitle>
      {error && <Problem error={error} />}
      <Card>
        <CardHeader>
          <CardTitle>Connect an app</CardTitle>
          <CardDescription>
            In Claude, add a custom connector with this address. You choose what it can do.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <code className="rounded bg-muted px-2 py-1 text-sm break-all">{me.mcp_url}</code>
        </CardContent>
      </Card>
      <Card>
        <CardContent>
          {!apps.data ? (
            !apps.error && <Loading />
          ) : apps.data.length ? (
            <ul className="divide-y">
              {apps.data.map((app) => (
                <li key={app.id} className="flex items-center justify-between gap-4 py-3">
                  <div className="text-sm">
                    <div className="font-medium">{app.name}</div>
                    <div className="text-muted-foreground">
                      {app.host}, since {app.since}
                    </div>
                    <div>
                      {(Object.keys(AREAS) as Area[])
                        .filter((area) => me.access[area] !== 'none')
                        .map((area) => `${AREAS[area]}: ${LEVELS[app.access[area]]}`)
                        .join(' · ')}
                    </div>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    aria-label={`Disconnect ${app.name}`}
                    disabled={disconnect.isPending}
                    onClick={() => disconnect.mutate(app.id)}
                  >
                    Disconnect
                  </Button>
                </li>
              ))}
            </ul>
          ) : (
            <Empty>You haven't connected any yet</Empty>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
