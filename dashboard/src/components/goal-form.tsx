import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { type ReactNode, useState } from 'react';
import { Problem } from '@/components/states';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { adAccountsQuery } from '@/lib/ad-accounts';
import { callTool, toolQuery } from '@/lib/api';
import { dashed } from '@/lib/format';
import { type Goal, METRICS, type Metric } from '../../../src/google-ads/goal-types.ts';

/** Adds a goal, or changes one. `children` is the button that opens it. */
export function GoalDialog({ goal, children }: { goal?: Goal; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>{children}</DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{goal ? 'Change goal' : 'Add a goal'}</DialogTitle>
          <DialogDescription>
            Claude reads this before it plans ads. It changes nothing in the ad account.
          </DialogDescription>
        </DialogHeader>
        {/* It isn't there while the dialog is closed, so it starts fresh each time. */}
        <GoalForm goal={goal} onSaved={() => setOpen(false)} />
      </DialogContent>
    </Dialog>
  );
}

function GoalForm({ goal, onSaved }: { goal?: Goal | undefined; onSaved: () => void }) {
  const [description, setDescription] = useState(goal?.description ?? '');
  const [metric, setMetric] = useState<Metric | ''>(goal?.metric ?? '');
  const [target, setTarget] = useState(goal?.target?.toString() ?? '');
  const [chosen, setChosen] = useState(goal?.customer_id ?? '');
  const [campaign, setCampaign] = useState(goal?.campaign_id ?? '');
  const [dated, setDated] = useState(Boolean(goal?.from));
  const [from, setFrom] = useState(goal?.from ?? '');
  const [to, setTo] = useState(goal?.to ?? '');

  const accounts = useQuery(adAccountsQuery);
  const choices = withSaved(accounts.data ?? [], goal?.customer_id, dashed);
  const customer = chosen || choices[0]?.id;
  const campaigns = useQuery({
    ...toolQuery<{ campaign: { id: string; name: string } }[]>('query_ads', {
      customer_id: customer,
      query: `SELECT campaign.id, campaign.name FROM campaign
        WHERE campaign.status != 'REMOVED' ORDER BY campaign.name`,
      limit: 1000,
    }),
    enabled: Boolean(metric && customer),
  });
  const campaignChoices = withSaved(
    (campaigns.data ?? []).map((row) => row.campaign),
    customer === goal?.customer_id ? goal?.campaign_id : null,
    (id) => `Campaign ${id}`,
  );

  const queries = useQueryClient();
  const save = useMutation({
    mutationFn: () =>
      callTool('set_marketing_goal', {
        ...(goal && { id: goal.id }),
        description,
        // A goal that Claude wrote in words can be about an account or campaign too.
        ...(metric
          ? {
              metric,
              target: Number(target),
              customer_id: customer,
              ...(campaign && { campaign_id: campaign }),
            }
          : !goal?.metric && {
              ...(goal?.customer_id && { customer_id: goal.customer_id }),
              ...(goal?.campaign_id && { campaign_id: goal.campaign_id }),
            }),
        ...(dated && { from, to }),
      }),
    onSuccess: async () => {
      await queries.invalidateQueries({ queryKey: ['tool', 'list_marketing_goals'] });
      onSaved();
    },
  });
  const error = save.error ?? (metric ? (accounts.error ?? campaigns.error) : null);

  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <Field name="What do you want, and why?">
        <Textarea
          required
          maxLength={1000}
          value={description}
          onChange={(event) => setDescription(event.target.value)}
          placeholder="Fill the spring workshops, mostly with new customers"
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field name="Measure it by">
          <NativeSelect
            className="w-full"
            value={metric}
            onChange={(event) => setMetric(event.target.value as Metric | '')}
          >
            <NativeSelectOption value="">Nothing, only words</NativeSelectOption>
            {Object.entries(METRICS).map(([id, { name }]) => (
              <NativeSelectOption key={id} value={id}>
                {name}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        {metric && (
          <Field name={targetName(metric)}>
            <Input
              required
              type="number"
              min={0.01}
              step={0.01}
              value={target}
              onChange={(event) => setTarget(event.target.value)}
            />
          </Field>
        )}
      </div>
      {metric && (
        <div className="grid gap-4 sm:grid-cols-2">
          {choices.length > 1 && (
            <Field name="Ad account">
              <NativeSelect
                className="w-full"
                value={customer}
                onChange={(event) => {
                  setChosen(event.target.value);
                  setCampaign('');
                }}
              >
                {choices.map(({ id, name }) => (
                  <NativeSelectOption key={id} value={id}>
                    {name}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </Field>
          )}
          <Field name="Campaign">
            <NativeSelect
              className="w-full"
              value={campaign}
              onChange={(event) => setCampaign(event.target.value)}
            >
              <NativeSelectOption value="">The whole ad account</NativeSelectOption>
              {campaignChoices.map(({ id, name }) => (
                <NativeSelectOption key={id} value={id}>
                  {name}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
        </div>
      )}
      <Field name="When">
        <NativeSelect
          value={dated ? 'dates' : 'month'}
          onChange={(event) => setDated(event.target.value === 'dates')}
        >
          <NativeSelectOption value="month">{metric ? 'Every month' : 'Always'}</NativeSelectOption>
          <NativeSelectOption value="dates">Between two dates</NativeSelectOption>
        </NativeSelect>
      </Field>
      {dated && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field name="From">
            <Input
              required
              type="date"
              value={from}
              onChange={(event) => setFrom(event.target.value)}
            />
          </Field>
          <Field name="To">
            <Input
              required
              type="date"
              min={from}
              value={to}
              onChange={(event) => setTo(event.target.value)}
            />
          </Field>
        </div>
      )}
      {error && <Problem error={error} />}
      <DialogFooter>
        <DialogClose asChild>
          <Button type="button" variant="outline">
            Cancel
          </Button>
        </DialogClose>
        <Button type="submit" disabled={save.isPending || Boolean(metric && !customer)}>
          {save.isPending ? 'Saving' : 'Save'}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** Keeps what's saved as a choice, even if Google doesn't list it any more. */
function withSaved(
  choices: { id: string; name: string }[],
  saved: string | null | undefined,
  name: (id: string) => string,
) {
  if (!saved || choices.some((choice) => choice.id === saved)) return choices;
  return [{ id: saved, name: name(saved) }, ...choices];
}

function targetName(metric: Metric): string {
  const { aim, unit } = METRICS[metric];
  const start = aim === 'at least' ? 'At least' : 'At most';
  if (unit === 'times') return `${start} (4 is 4 back for each 1 spent)`;
  return unit === 'money' ? `${start}, in the account's currency` : start;
}

function Field({ name, children }: { name: string; children: ReactNode }) {
  return (
    // biome-ignore lint/a11y/noLabelWithoutControl: the control is one of the children
    <label className="flex flex-col gap-1 text-sm">
      <span className="text-muted-foreground">{name}</span>
      {children}
    </label>
  );
}
