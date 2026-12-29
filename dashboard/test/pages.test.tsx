import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FakeWorker, open, transaction } from './helpers.tsx';

const links = async () =>
  within(await screen.findByRole('navigation'))
    .getAllByRole('link')
    .map((link) => link.textContent);

describe('what each person gets', () => {
  it.each([
    ['owner', true],
    ['accountant', true],
    ['marketing', false],
    ['read-only', false],
  ])('%s: can import is %s', async (role, canImport) => {
    new FakeWorker(role);
    open('/import');
    expect((await links()).includes('Import')).toBe(canImport);
    if (canImport) expect(await screen.findByLabelText('CSV file')).toBeTruthy();
    else
      expect(await screen.findByText(`Your role (${role}) can't add transactions.`)).toBeTruthy();
  });

  it('starts with ads if the business has no ledger', async () => {
    new FakeWorker('owner', { ledger: 'none', 'google-ads': 'write' });
    open('/');
    expect(await links()).toEqual(['Google Ads', 'Connected apps', 'People']);
    expect(await screen.findByRole('heading', { level: 1, name: 'Google Ads' })).toBeTruthy();
  });

  it('says so when the sign-in has run out', async () => {
    const worker = new FakeWorker();
    worker.tools.list_transactions = () => new Response('', { status: 401 });
    open('/transactions');
    expect(await screen.findByText('Signed out')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeTruthy();
  });
});

describe('the overview', () => {
  it('links to what is uncategorized', async () => {
    const worker = new FakeWorker();
    worker.tools.ledger_status = () => ({
      transactions: { total: 9, to_review: 0, uncategorized: 1 },
      attention: [],
      balances: [{ account: 'Assets:Stripe', matches: false, difference: '1.50' }],
      last_import: null,
    });
    const user = open('/');
    expect(await screen.findByText(/^Stripe differs .* \$1\.50$/)).toBeTruthy();
    await user.click(screen.getByRole('link', { name: '1 transaction without a category' }));
    await waitFor(() =>
      expect(worker.used('list_transactions')).toEqual([{ uncategorized: true, limit: 50 }]),
    );
  });
});

describe('transactions', () => {
  it('ignores what is not valid in the address', async () => {
    const worker = new FakeWorker();
    open('/transactions?from=2026-02-30&to=2026-12-01&text=123&review=yes&uncategorized=1');
    await screen.findByText('No transactions match');
    expect(worker.used('list_transactions')).toEqual([
      { to: '2026-12-01', text: '123', limit: 50 },
    ]);
  });

  it('gives several uncategorized ones an account, but never one that is not shown', async () => {
    const worker = new FakeWorker();
    let all = [transaction('1', 'Host A'), transaction('2', 'Host B'), transaction('3', 'Paper')];
    worker.tools.list_transactions = ({ text }) => ({
      transactions: all.filter((t) => t.payee.includes(String(text ?? ''))),
      more: false,
    });
    worker.tools.categorize_transactions = ({ items }) => {
      const done = (items as { id: string }[]).map(({ id }) => id);
      all = all.filter(({ id }) => !done.includes(id));
      return 'Changed';
    };
    const user = open('/transactions?uncategorized=true');
    await user.click(await screen.findByRole('button', { name: 'Select all 3 shown' }));
    expect(screen.getByText('3 selected')).toBeTruthy();
    await user.type(screen.getByRole('searchbox'), 'Host');
    expect(await screen.findByText('2 selected')).toBeTruthy();

    const set = screen.getByRole('button', { name: 'Set account' });
    expect(set).toHaveProperty('disabled', true);
    const select = screen.getByLabelText('Account for the selected transactions');
    expect(within(select).queryByRole('option', { name: 'Uncategorized' })).toBeNull();
    await user.selectOptions(select, 'Expenses:Hosting');
    await user.click(set);
    await screen.findByText('No transactions match');
    expect(worker.used('categorize_transactions')).toEqual([
      {
        items: [
          { id: '1', account: 'Expenses:Hosting' },
          { id: '2', account: 'Expenses:Hosting' },
        ],
      },
    ]);
  });

  it('keeps what was selected if it could not be saved', async () => {
    const worker = new FakeWorker();
    worker.tools.list_transactions = () => ({ transactions: [transaction('1', 'A')], more: false });
    worker.tools.categorize_transactions = () => {
      throw new Error('Closed: Expenses:Hosting');
    };
    const user = open('/transactions?uncategorized=true');
    await user.click(await screen.findByRole('checkbox', { name: 'Select A, 2026-12-10' }));
    await user.selectOptions(
      screen.getByLabelText('Account for the selected transactions'),
      'Expenses:Hosting',
    );
    await user.click(screen.getByRole('button', { name: 'Set account' }));
    expect(await screen.findByText('Closed: Expenses:Hosting')).toBeTruthy();
    expect(screen.getByText('1 selected')).toBeTruthy();
  });

  it('can fix a Stripe sale, which has a fee too', async () => {
    const worker = new FakeWorker();
    const postings = [
      { account: 'Assets:Stripe', amount: '9.70' },
      { account: 'Expenses:StripeFees', amount: '0.30' },
      { account: 'Income:Uncategorized', amount: '-10.00' },
    ];
    worker.tools.list_transactions = () => ({
      transactions: [transaction('1', 'Stripe', { postings })],
      more: false,
    });
    worker.tools.categorize_transactions = () => 'Changed 1';
    const user = open('/transactions');
    const select = await screen.findByLabelText('Account for Stripe');
    expect(select).toHaveProperty('value', 'Income:Uncategorized');
    expect(screen.getByText('Besides Stripe fees -$0.30')).toBeTruthy();
    // It has to go somewhere first.
    const confirm = screen.getByRole('button', { name: 'Confirm' });
    expect(confirm).toHaveProperty('disabled', true);
    await user.selectOptions(select, 'Income:Sales');
    await user.click(confirm);
    await waitFor(() =>
      expect(worker.used('categorize_transactions')).toEqual([
        { items: [{ id: '1', account: 'Income:Sales' }] },
      ]),
    );
  });

  it.each(['marketing', 'read-only'])(
    'shows %s everything, but nothing to change',
    async (role) => {
      const worker = new FakeWorker(role);
      worker.tools.list_transactions = () => ({
        transactions: [transaction('1', 'A')],
        more: false,
      });
      open('/transactions?uncategorized=true');
      expect(await screen.findByText('Needs review')).toBeTruthy();
      expect(screen.queryByRole('checkbox')).toBeNull();
      expect(screen.queryByRole('button', { name: /Confirm|Set account|Select/ })).toBeNull();
    },
  );
});

describe('importing a file', () => {
  const found = {
    rows: 3,
    from: '2025-12-31',
    to: '2026-12-12',
    money_in: '1250.00',
    money_out: '-5.50',
    new: 1,
    examples: [{ date: '2026-12-11', description: 'Coffee', amount: '-4.50' }],
    known: 1,
    too_early: 1,
    start_date: '2026-01-01',
  };
  const csv = (name = 'bank.csv') => new File(['Date'], name, { type: 'text/csv' });
  const CARD = 'Liabilities:CreditCard';

  // The made-up browser thinks the file is still missing, so clicking the button does nothing.
  const check = () =>
    fireEvent.submit(
      screen.getByRole('button', { name: 'Check the file' }).closest('form') as HTMLFormElement,
    );

  async function choose(worker: FakeWorker) {
    worker.answerImport = (form) =>
      Response.json(form.get('save') === 'yes' ? { added: 1 } : found);
    const user = open('/import');
    await user.selectOptions(await screen.findByLabelText('Bank or card'), CARD);
    await user.upload(screen.getByLabelText('CSV file'), csv());
    check();
    return user;
  }

  it('offers only banks and cards that are open', async () => {
    new FakeWorker();
    open('/import');
    const options = within(await screen.findByLabelText('Bank or card')).getAllByRole('option');
    expect(options.map((option) => option.textContent)).toEqual([
      'Choose an account',
      'Bank: Checking',
      'Credit card',
    ]);
  });

  it('shows what would be added, and saves only when told to', async () => {
    const worker = new FakeWorker();
    worker.tools.ledger_status = () => ({ transactions: { uncategorized: 2 } });
    const user = await choose(worker);
    expect(await screen.findByText('1 transaction to add to Credit card')).toBeTruthy();
    for (const text of ['2025-12-31 to 2026-12-12', '$1,250.00', '-$5.50', 'Coffee', '-$4.50']) {
      expect(screen.getByText(text)).toBeTruthy();
    }
    expect(screen.getByText('Left out, from before 2026-01-01')).toBeTruthy();
    expect(worker.uploads.map((form) => form.get('save'))).toEqual([null]);

    await user.click(screen.getByRole('button', { name: 'Add 1 transaction' }));
    expect(await screen.findByText('Added 1 transaction')).toBeTruthy();
    expect(await screen.findByText('Choose a category for 2 transactions')).toBeTruthy();
    const [checked, added] = worker.uploads;
    expect([checked?.get('account'), added?.get('account')]).toEqual([CARD, CARD]);
    expect(added?.get('save')).toBe('yes');
    // It can't be added a second time by mistake.
    expect(screen.queryByRole('button', { name: /^Add/ })).toBeNull();
  });

  it('has to be checked again after choosing another file or account', async () => {
    const user = await choose(new FakeWorker());
    await screen.findByRole('button', { name: 'Add 1 transaction' });
    await user.upload(screen.getByLabelText('CSV file'), csv('other.csv'));
    expect(screen.queryByRole('button', { name: /^Add/ })).toBeNull();
    check();
    await screen.findByRole('button', { name: 'Add 1 transaction' });
    await user.selectOptions(screen.getByLabelText('Bank or card'), 'Assets:Bank:Checking');
    expect(screen.queryByRole('button', { name: /^Add/ })).toBeNull();
  });

  it('says why a file was refused', async () => {
    const worker = new FakeWorker();
    await choose(worker);
    await screen.findByRole('button', { name: 'Add 1 transaction' });
    worker.answerImport = () => new Response("Row 3 can't be read", { status: 400 });
    check();
    expect(await screen.findByText("Row 3 can't be read")).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Add/ })).toBeNull();
  });
});
