import {
  infiniteQueryOptions,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  useSuspenseQuery,
} from '@tanstack/react-query';
import { useState } from 'react';
import { Empty, Loading, PageTitle, Problem } from '@/components/states';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { api, meQuery, type PersonWithRole, type RoleChange, type RoleHistory } from '@/lib/api';
import { AREAS, type Area, ROLES, type Role } from '../../../src/roles.ts';

const ROLE_NAMES = Object.keys(ROLES) as Role[];
const peopleQuery = queryOptions({
  queryKey: ['people'],
  queryFn: () => api<PersonWithRole[]>('people'),
});

/** Its key starts like the one above, so that both are read again after a change. */
const historyQuery = infiniteQueryOptions({
  queryKey: [...peopleQuery.queryKey, 'history'],
  queryFn: ({ pageParam }) =>
    api<RoleHistory>(`people/history${pageParam === null ? '' : `?before=${pageParam}`}`),
  initialPageParam: null as number | null,
  getNextPageParam: ({ changes, more }) => (more ? changes.at(-1)?.id : undefined),
});

interface Change {
  action: 'add' | 'change' | 'remove';
  email: string;
  role?: Role;
}

export function People() {
  const { role } = useSuspenseQuery(meQuery).data;
  return (
    <div className="max-w-3xl space-y-6">
      <PageTitle about="Who can use this business, and what they can change. Everyone here can read everything.">
        People
      </PageTitle>
      {role === 'owner' ? <Manage /> : <Empty>Only an owner can see or change this.</Empty>}
    </div>
  );
}

function Manage() {
  const me = useSuspenseQuery(meQuery).data;
  const queries = useQueryClient();
  const people = useQuery(peopleQuery);
  const change = useMutation({
    mutationFn: ({ action, ...person }: Change) => api(`people/${action}`, person),
    // Also after an error, which can mean that another owner changed something.
    onSettled: () => queries.invalidateQueries({ queryKey: peopleQuery.queryKey }),
  });
  const error = people.error ?? change.error;
  return (
    <>
      {error && <Problem error={error} />}
      {change.isSuccess && (
        <p role="status" className="text-sm font-medium">
          {said(change.variables)}
        </p>
      )}
      <Add disabled={change.isPending} onAdd={change.mutateAsync} />
      <Card>
        <CardHeader>
          <CardTitle>Roles</CardTitle>
          <CardDescription>
            A change counts right away, also for the apps that someone has connected.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {people.data ? (
            <ul className="divide-y">
              {people.data.map((person) => (
                <Row
                  // Starts over once the role has changed.
                  key={`${person.email} ${person.role}`}
                  person={person}
                  isMe={person.email === me.email}
                  disabled={change.isPending}
                  onChange={change.mutate}
                />
              ))}
            </ul>
          ) : (
            !people.error && <Loading />
          )}
        </CardContent>
      </Card>
      <History />
      <WhatRolesDo />
    </>
  );
}

function Add({
  disabled,
  onAdd,
}: {
  disabled: boolean;
  onAdd: (change: Change) => Promise<unknown>;
}) {
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<Role | ''>('');
  return (
    <Card>
      <CardHeader>
        <CardTitle>Add someone</CardTitle>
        <CardDescription>
          Use the email that they sign in with. Cloudflare Access has to let them in too, which you
          set in Cloudflare. They aren't sent anything, so give them this page's address.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="flex flex-wrap items-end gap-3 text-sm"
          onSubmit={(event) => {
            event.preventDefault();
            if (!role) return;
            onAdd({ action: 'add', email, role }).then(
              () => {
                setEmail('');
                setRole('');
              },
              // It's shown above, and what was typed stays.
              () => {},
            );
          }}
        >
          <label htmlFor="email" className="min-w-56 flex-1 space-y-1">
            <span>Email</span>
            <Input
              id="email"
              type="email"
              autoComplete="off"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
            />
          </label>
          <label htmlFor="role" className="space-y-1">
            <span>Role</span>
            <NativeSelect
              id="role"
              required
              value={role}
              onChange={(event) => setRole(event.target.value as Role)}
            >
              <NativeSelectOption value="" disabled>
                Choose a role
              </NativeSelectOption>
              <RoleOptions />
            </NativeSelect>
          </label>
          <Button type="submit" disabled={disabled}>
            Add
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

function Row({
  person: { email, role, changed_at, changed_by },
  isMe,
  disabled,
  onChange,
}: {
  person: PersonWithRole;
  isMe: boolean;
  disabled: boolean;
  onChange: (change: Change) => void;
}) {
  const [chosen, setChosen] = useState(role);
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-3 text-sm">
      <div className="min-w-0">
        <div className="font-medium break-all">
          {email}
          {isMe && ' (you)'}
        </div>
        <div className="text-muted-foreground">
          Set by {changed_by} on {new Date(changed_at).toLocaleDateString()}
        </div>
      </div>
      {isMe ? (
        <div className="sm:text-right">
          <div>{role}</div>
          <div className="text-muted-foreground">Only another owner can change yours</div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <NativeSelect
            aria-label={`Role of ${email}`}
            value={chosen}
            disabled={disabled}
            onChange={(event) => setChosen(event.target.value as Role)}
          >
            <RoleOptions />
          </NativeSelect>
          {chosen !== role && (
            <Button
              size="sm"
              aria-label={`Save the role of ${email}`}
              disabled={disabled}
              onClick={() => onChange({ action: 'change', email, role: chosen })}
            >
              Save
            </Button>
          )}
          <AlertDialog>
            <AlertDialogTrigger asChild>
              <Button
                size="sm"
                variant="outline"
                aria-label={`Remove ${email}`}
                disabled={disabled}
              >
                Remove
              </Button>
            </AlertDialogTrigger>
            <AlertDialogContent>
              <AlertDialogHeader>
                <AlertDialogTitle>Remove {email}?</AlertDialogTitle>
                <AlertDialogDescription>
                  They lose access right away, and the apps they connected are disconnected. What
                  they've done stays in the books.
                </AlertDialogDescription>
              </AlertDialogHeader>
              <AlertDialogFooter>
                <AlertDialogCancel>Cancel</AlertDialogCancel>
                <AlertDialogAction onClick={() => onChange({ action: 'remove', email })}>
                  Remove
                </AlertDialogAction>
              </AlertDialogFooter>
            </AlertDialogContent>
          </AlertDialog>
        </div>
      )}
    </li>
  );
}

function History() {
  const { data, error, hasNextPage, isFetchingNextPage, fetchNextPage } =
    useInfiniteQuery(historyQuery);
  const changes = data?.pages.flatMap((page) => page.changes);
  return (
    <Card>
      <CardHeader>
        <CardTitle>History</CardTitle>
        <CardDescription>
          Who added, changed or removed someone. The newest is first.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {changes?.length === 0 && <Empty>Nothing has changed yet</Empty>}
        {changes && changes.length > 0 && (
          <ul aria-label="History" className="divide-y text-sm">
            {changes.map((change) => (
              <li key={change.id} className="py-3 first:pt-0">
                <div className="break-words">{happened(change)}</div>
                <div className="break-words text-muted-foreground">
                  By {change.who} on{' '}
                  {new Date(change.at).toLocaleString(undefined, {
                    dateStyle: 'medium',
                    timeStyle: 'short',
                  })}
                </div>
              </li>
            ))}
          </ul>
        )}
        {error ? <Problem error={error} /> : !changes && <Loading />}
        {hasNextPage && (
          <Button
            variant="outline"
            size="sm"
            disabled={isFetchingNextPage}
            onClick={() => fetchNextPage()}
          >
            Show older changes
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

function happened({ email, before, role }: RoleChange): string {
  if (role === null) return `Removed ${email}, who was ${before}`;
  if (before === null) return `Added ${email} as ${role}`;
  return `Changed ${email} from ${before} to ${role}`;
}

function RoleOptions() {
  return ROLE_NAMES.map((name) => (
    <NativeSelectOption key={name} value={name}>
      {name}
    </NativeSelectOption>
  ));
}

function WhatRolesDo() {
  const { access } = useSuspenseQuery(meQuery).data;
  const changes = (role: Role) =>
    (ROLES[role] as readonly Area[])
      .filter((area) => access[area] !== 'none')
      .map((area) => AREAS[area]);
  return (
    <Card>
      <CardHeader>
        <CardTitle>What each role can change</CardTitle>
      </CardHeader>
      <CardContent>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
          {ROLE_NAMES.map((role) => (
            <div key={role} className="contents">
              <dt className="font-medium">{role}</dt>
              <dd className="text-muted-foreground">
                {[...changes(role), ...(role === 'owner' ? ['People'] : [])].join(', ') ||
                  'Nothing'}
              </dd>
            </div>
          ))}
        </dl>
      </CardContent>
    </Card>
  );
}

function said({ action, email, role }: Change): string {
  const who = email.trim().toLowerCase();
  if (action === 'remove') return `Removed ${who}.`;
  return action === 'add' ? `Added ${who} (${role}).` : `${who} is now ${role}.`;
}
