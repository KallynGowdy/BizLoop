import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { type Draft, DraftChanges } from '@/components/draft-changes';
import { Empty, Loading, Problem } from '@/components/states';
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
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { callTool, meQuery, SignedOut, ToolError, toolQuery } from '@/lib/api';

type Action = 'publish' | 'discard';

export function Drafts() {
  const canChange = useSuspenseQuery(meQuery).data.access['google-ads'] === 'write';
  const queries = useQueryClient();
  const drafts = useQuery(toolQuery<Draft[]>('list_ad_drafts'));
  // Kept here and not with each draft, because a draft that was refused leaves the list.
  const act = useMutation({
    mutationFn: ({ action, id }: { action: Action; id: number }) => run(action, id),
    // Also after an error, which can change a draft's status too.
    onSettled: () => queries.invalidateQueries({ queryKey: ['tool'] }),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Drafts</CardTitle>
        <CardDescription>
          Changes that haven't been published. Ask Claude to draft one.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {act.error && <Problem error={act.error} />}
        {act.isSuccess && (
          <p role="status" className="text-sm font-medium">
            {act.variables.action === 'publish' ? 'Published' : 'Discarded'} draft{' '}
            {act.variables.id}.
          </p>
        )}
        {drafts.error ? (
          <Problem error={drafts.error} />
        ) : !drafts.data ? (
          <Loading rows={2} />
        ) : drafts.data.length ? (
          <ul className="divide-y">
            {drafts.data.map((draft) => (
              <li key={draft.id} className="space-y-3 py-4 first:pt-0 last:pb-0">
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div className="text-sm">
                    <div className="font-medium break-words">
                      {draft.summary}{' '}
                      {draft.status !== 'draft' && (
                        <Badge variant="outline">
                          {draft.status === 'publishing' ? 'Being published' : 'Not sure'}
                        </Badge>
                      )}
                    </div>
                    <div className="text-muted-foreground">
                      Draft {draft.id}, by {draft.created_by} on{' '}
                      {new Date(draft.created_at).toLocaleDateString()}
                    </div>
                  </div>
                  {canChange && (
                    <div className="flex gap-2">
                      <Confirm
                        draft={draft}
                        action="discard"
                        disabled={act.isPending}
                        onConfirm={() => act.mutate({ action: 'discard', id: draft.id })}
                      >
                        This changes nothing in the ad account.
                      </Confirm>
                      {draft.status === 'draft' && (
                        <Confirm
                          draft={draft}
                          action="publish"
                          disabled={act.isPending}
                          onConfirm={() => act.mutate({ action: 'publish', id: draft.id })}
                        >
                          This changes the live ad account right away, and can spend money.
                        </Confirm>
                      )}
                    </div>
                  )}
                </div>
                {draft.status !== 'draft' && (
                  <p className="text-sm">
                    {draft.status === 'publishing'
                      ? 'If it stays like this, it may or may not have been published. '
                      : "Google's answer didn't arrive, so it may or may not have been published. "}
                    Check the ad account before you draft it again.
                  </p>
                )}
                <DraftChanges draft={draft} />
              </li>
            ))}
          </ul>
        ) : (
          <Empty>No drafts</Empty>
        )}
      </CardContent>
    </Card>
  );
}

async function run(action: Action, id: number): Promise<void> {
  try {
    await callTool(`${action}_ad_draft`, { draft_id: id });
  } catch (error) {
    if (error instanceof ToolError || error instanceof SignedOut || action === 'discard') {
      throw error;
    }
    throw new Error(
      `The answer didn't arrive, so draft ${id} may or may not have been published. Check the ad ` +
        'account before you draft it again.',
    );
  }
}

function Confirm({
  draft,
  action,
  disabled,
  onConfirm,
  children,
}: {
  draft: Draft;
  action: Action;
  disabled: boolean;
  onConfirm: () => void;
  children: ReactNode;
}) {
  const name = action === 'publish' ? 'Publish' : 'Discard';
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          size="sm"
          variant={action === 'publish' ? 'default' : 'outline'}
          disabled={disabled}
          aria-label={`${name} draft ${draft.id}`}
        >
          {name}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent className="max-h-[85vh] overflow-y-auto">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {name} draft {draft.id}?
          </AlertDialogTitle>
          <AlertDialogDescription>{children}</AlertDialogDescription>
        </AlertDialogHeader>
        <DraftChanges draft={draft} />
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>{name}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
