import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useState } from 'react';
import { Empty, Loading, PageTitle, Problem } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { Table, TableBody, TableCell, TableRow } from '@/components/ui/table';
import { type Account, api, type LedgerStatus, meQuery, toolQuery } from '@/lib/api';
import { count, dollars, label } from '@/lib/format';
import { type ExportCheck, takesExports } from '../../../src/ledger/shared.ts';

const LINK = 'underline underline-offset-4';

export function Import() {
  const { access, role } = useSuspenseQuery(meQuery).data;
  return (
    <div className="max-w-2xl space-y-6">
      <PageTitle about="Add transactions from a file that you downloaded from your bank or card.">
        Import a CSV file
      </PageTitle>
      {access.ledger === 'write' ? (
        <Upload />
      ) : (
        <Empty>Your role ({role}) can't add transactions.</Empty>
      )}
    </div>
  );
}

function Upload() {
  const queries = useQueryClient();
  const accounts = useQuery(toolQuery<Account[]>('list_accounts'));
  const [chosen, setChosen] = useState('');
  const [file, setFile] = useState<File>();
  const banks = (accounts.data ?? []).filter(takesExports);
  // With only one, there's nothing to choose.
  const account = chosen || (banks.length === 1 ? (banks[0]?.name ?? '') : '');
  const send = <T,>(save: boolean) => {
    const form = new FormData();
    form.set('account', account);
    if (file) form.set('file', file);
    if (save) form.set('save', 'yes');
    return api<T>('import', form);
  };
  const check = useMutation({ mutationFn: () => send<ExportCheck>(false) });
  const add = useMutation({
    mutationFn: () => send<{ added: number }>(true),
    onSettled: () => queries.invalidateQueries({ queryKey: ['tool'] }),
  });
  // What was checked must be what's added, so any change starts over.
  const startOver = () => {
    check.reset();
    add.reset();
  };

  if (accounts.error) return <Problem error={accounts.error} />;
  if (!accounts.data) return <Loading />;
  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>Choose a file</CardTitle>
          <CardDescription>
            Bluevine's transaction export works as it is. Other files need the columns Date,
            Description, and Amount, with money coming in as positive, or Debit and Credit. It's
            fine to include days you've added before: nothing is added twice.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <form
            className="space-y-4 text-sm"
            onSubmit={(event) => {
              event.preventDefault();
              add.reset();
              check.mutate();
            }}
          >
            <label htmlFor="account" className="block space-y-1">
              <span>Bank or card</span>
              <NativeSelect
                id="account"
                required
                value={account}
                disabled={add.isPending}
                onChange={(event) => {
                  setChosen(event.target.value);
                  startOver();
                }}
              >
                <NativeSelectOption value="" disabled>
                  Choose an account
                </NativeSelectOption>
                {banks.map(({ name }) => (
                  <NativeSelectOption key={name} value={name}>
                    {label(name)}
                  </NativeSelectOption>
                ))}
              </NativeSelect>
            </label>
            <label htmlFor="file" className="block space-y-1">
              <span>CSV file</span>
              <Input
                id="file"
                type="file"
                accept=".csv,text/csv"
                required
                disabled={add.isPending}
                onChange={(event) => {
                  setFile(event.target.files?.[0]);
                  startOver();
                }}
              />
            </label>
            <Button
              type="submit"
              variant={check.data ? 'outline' : 'default'}
              disabled={check.isPending || add.isPending}
            >
              {check.isPending ? 'Checking' : 'Check the file'}
            </Button>
          </form>
        </CardContent>
      </Card>
      {check.error && <Problem error={check.error} />}
      {check.data && !add.isSuccess && (
        <Checked
          found={check.data}
          account={account}
          adding={add.isPending}
          onAdd={() => add.mutate()}
        />
      )}
      {add.error && <Problem error={add.error} />}
      {add.data && <Added added={add.data.added} />}
    </>
  );
}

function Checked({
  found,
  account,
  adding,
  onAdd,
}: {
  found: ExportCheck;
  account: string;
  adding: boolean;
  onAdd: () => void;
}) {
  const facts: [string, string][] = [
    ['Dates', `${found.from} to ${found.to}`],
    ['Money in', dollars(found.money_in)],
    ['Money out', dollars(found.money_out)],
    ['Already in the ledger', count(found.known)],
    ['New', count(found.new)],
  ];
  if (found.too_early) {
    facts.push([`Left out, from before ${found.start_date}`, count(found.too_early)]);
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          {found.new ? `${transactions(found.new)} to add to ${label(account)}` : 'Nothing to add'}
        </CardTitle>
        <CardDescription>
          {found.new
            ? "Check this first, because imported transactions can't be deleted. Nothing has been added yet."
            : 'Everything in this file is in the ledger already, or is from before your books start.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <Table>
          <TableBody>
            {facts.map(([name, value]) => (
              <TableRow key={name}>
                <TableCell className="pl-0 text-muted-foreground">{name}</TableCell>
                <TableCell className="pr-0 text-right tabular-nums">{value}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {found.examples.length > 0 && (
          <div>
            <p className="text-muted-foreground">
              {found.new > found.examples.length ? 'The first few new ones' : 'The new ones'}
            </p>
            <Table>
              <TableBody>
                {found.examples.map(({ date, description, amount }, index) => (
                  <TableRow key={index}>
                    <TableCell className="pl-0 align-top">{date}</TableCell>
                    <TableCell className="break-words whitespace-normal">{description}</TableCell>
                    <TableCell className="pr-0 text-right align-top tabular-nums">
                      {dollars(amount)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
        {found.new > 0 && (
          <Button disabled={adding} onClick={onAdd}>
            {adding ? 'Adding' : `Add ${transactions(found.new)}`}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

function Added({ added }: { added: number }) {
  const status = useQuery(toolQuery<LedgerStatus>('ledger_status')).data;
  const unclear = status?.transactions.uncategorized ?? 0;
  return (
    <Card role="status">
      <CardHeader>
        <CardTitle>Added {transactions(added)}</CardTitle>
        <CardDescription>
          {unclear ? (
            <Link to="/transactions" search={{ uncategorized: true }} className={LINK}>
              Choose a category for {transactions(unclear)}
            </Link>
          ) : (
            <Link to="/transactions" className={LINK}>
              See your transactions
            </Link>
          )}
        </CardDescription>
      </CardHeader>
    </Card>
  );
}

function transactions(number: number): string {
  return `${count(number)} transaction${number === 1 ? '' : 's'}`;
}
