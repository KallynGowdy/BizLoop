import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import {
  CircleCheckIcon,
  CircleDashedIcon,
  CircleXIcon,
  type LucideIcon,
  TrendingUpIcon,
  TriangleAlertIcon,
} from 'lucide-react';
import { GoalDialog } from '@/components/goal-form';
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
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { callTool, meQuery, toolQuery } from '@/lib/api';
import { count, dashed, micros } from '@/lib/format';
import {
  type Goal,
  type GoalStatus,
  METRICS,
  type Metric,
} from '../../../src/google-ads/goal-types.ts';

const STATUS: Record<GoalStatus, { name: string; icon: LucideIcon }> = {
  not_started: { name: 'Not started', icon: CircleDashedIcon },
  no_data: { name: 'No results yet', icon: CircleDashedIcon },
  on_track: { name: 'On track', icon: TrendingUpIcon },
  off_track: { name: 'Off track', icon: TriangleAlertIcon },
  met: { name: 'Met', icon: CircleCheckIcon },
  missed: { name: 'Missed', icon: CircleXIcon },
};

export function Goals() {
  const canChange = useSuspenseQuery(meQuery).data.access['google-ads'] === 'write';
  const goals = useQuery(toolQuery<Goal[]>('list_marketing_goals'));
  const queries = useQueryClient();
  const remove = useMutation({
    mutationFn: (id: string) => callTool('delete_marketing_goal', { id }),
    onSettled: () => queries.invalidateQueries({ queryKey: ['tool', 'list_marketing_goals'] }),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Marketing goals</CardTitle>
        <CardDescription>What Claude works toward when it plans ads.</CardDescription>
        {canChange && (
          <CardAction>
            <GoalDialog>
              <Button size="sm">Add a goal</Button>
            </GoalDialog>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {remove.error && <Problem error={remove.error} />}
        {goals.error ? (
          <Problem error={goals.error} />
        ) : !goals.data ? (
          <Loading rows={2} />
        ) : goals.data.length ? (
          <ul className="divide-y">
            {goals.data.map((goal) => (
              <li
                key={goal.id}
                className="flex flex-wrap items-start justify-between gap-4 py-4 first:pt-0 last:pb-0"
              >
                <GoalDetails goal={goal} />
                {canChange && (
                  <div className="flex gap-2">
                    <GoalDialog goal={goal}>
                      <Button
                        size="sm"
                        variant="outline"
                        aria-label={`Change: ${goal.description}`}
                      >
                        Change
                      </Button>
                    </GoalDialog>
                    <Delete
                      goal={goal}
                      disabled={remove.isPending}
                      onConfirm={() => remove.mutate(goal.id)}
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <Empty>
            {canChange ? 'No goals yet. Add one, or ask Claude to.' : 'No goals have been set'}
          </Empty>
        )}
      </CardContent>
    </Card>
  );
}

function GoalDetails({ goal }: { goal: Goal }) {
  const { metric, target } = goal;
  const problem = goal.progress && 'error' in goal.progress ? goal.progress.error : null;
  const progress = goal.progress && !('error' in goal.progress) ? goal.progress : null;
  const status = progress?.status && STATUS[progress.status];
  const place = goal.campaign_id
    ? `Campaign “${progress?.campaign ?? goal.campaign_id}”`
    : goal.customer_id && `Ad account ${dashed(goal.customer_id)}`;
  const period = goal.from ? `${goal.from} to ${goal.to}` : metric && 'Every month';
  return (
    <div className="min-w-0 flex-1 basis-80 space-y-2 text-sm">
      <div className="font-medium break-words whitespace-pre-line">
        {goal.description}{' '}
        {status && (
          <Badge variant="outline">
            <status.icon aria-hidden /> {status.name}
          </Badge>
        )}
      </div>
      {metric && target !== null && (
        <>
          <div>
            {METRICS[metric].name}:{' '}
            {typeof progress?.value === 'number' && (
              <>
                <span className="font-medium tabular-nums">
                  {show(metric, progress.value, progress.currency)}
                </span>
                {', target '}
              </>
            )}
            {goal.aim}{' '}
            <span className="tabular-nums">{show(metric, target, progress?.currency)}</span>
          </div>
          {/* Only for what adds up. The others can't be part of the way there. */}
          {METRICS[metric].total && typeof progress?.value === 'number' && (
            <Progress
              className="max-w-md"
              aria-label={`${METRICS[metric].name} compared with the target`}
              value={Math.min(100, (progress.value / target) * 100)}
            />
          )}
        </>
      )}
      <div className="text-muted-foreground">{[place, period].filter(Boolean).join(' · ')}</div>
      {problem && <div className="break-words">Couldn't get the results: {problem}</div>}
    </div>
  );
}

function show(metric: Metric, value: number, currency: string | undefined): string {
  switch (METRICS[metric].unit) {
    case 'money':
      return micros(Math.round(value * 1_000_000), currency);
    case 'times':
      return `${count(value)}×`;
    case 'count':
      return count(value);
  }
}

function Delete({
  goal,
  disabled,
  onConfirm,
}: {
  goal: Goal;
  disabled: boolean;
  onConfirm: () => void;
}) {
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          size="sm"
          variant="outline"
          disabled={disabled}
          aria-label={`Delete: ${goal.description}`}
        >
          Delete
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete this goal?</AlertDialogTitle>
          <AlertDialogDescription className="break-words">
            {goal.description}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm}>Delete</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
