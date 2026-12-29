import { screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { FakeWorker, open } from './helpers.tsx';

const at = { changed_at: '2026-12-01T12:00:00Z', changed_by: 'someone@example.com' };

function worker() {
  const made = new FakeWorker();
  made.people = [
    { email: 'books@example.com', role: 'accountant', ...at },
    { email: 'someone@example.com', role: 'owner', ...at },
  ];
  return made;
}

it('adds someone, and clears the form only if it worked', async () => {
  const made = worker();
  const user = open('/people');
  const email = await screen.findByLabelText('Email');
  await user.type(email, 'Ads@example.com');
  // Nobody gets a role that wasn't chosen.
  await user.click(screen.getByRole('button', { name: 'Add' }));
  expect(made.changes).toEqual([]);

  made.refusal = 'ads@example.com already has a role';
  await user.selectOptions(screen.getByLabelText('Role'), 'marketing');
  await user.click(screen.getByRole('button', { name: 'Add' }));
  expect(await screen.findByText(made.refusal)).toBeTruthy();
  expect(email).toHaveProperty('value', 'Ads@example.com');

  made.refusal = undefined;
  await user.click(screen.getByRole('button', { name: 'Add' }));
  expect(await screen.findByText('Added ads@example.com (marketing).')).toBeTruthy();
  expect(email).toHaveProperty('value', '');
  expect(made.changes.at(-1)).toEqual([
    'people/add',
    { email: 'Ads@example.com', role: 'marketing' },
  ]);
});

it('changes a role only once it is saved, and never your own', async () => {
  const made = worker();
  const user = open('/people');
  await user.selectOptions(await screen.findByLabelText('Role of books@example.com'), 'read-only');
  expect(made.changes).toEqual([]);
  await user.click(screen.getByRole('button', { name: 'Save the role of books@example.com' }));
  await waitFor(() =>
    expect(made.changes).toEqual([
      ['people/change', { email: 'books@example.com', role: 'read-only' }],
    ]),
  );
  expect(screen.queryByLabelText('Role of someone@example.com')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Remove someone@example.com' })).toBeNull();
});

it('asks before it removes someone', async () => {
  const made = worker();
  const user = open('/people');
  const remove = async (answer: string) => {
    await user.click(await screen.findByRole('button', { name: 'Remove books@example.com' }));
    const dialog = await screen.findByRole('alertdialog');
    await user.click(within(dialog).getByRole('button', { name: answer }));
  };
  await remove('Cancel');
  expect(made.changes).toEqual([]);
  await remove('Remove');
  expect(await screen.findByText('Removed books@example.com.')).toBeTruthy();
  expect(made.changes).toEqual([['people/remove', { email: 'books@example.com' }]]);
});

it('shows the history, older changes when asked, and a new one right away', async () => {
  const made = worker();
  const change = { at: '2026-12-01T12:00:00Z', who: 'someone@example.com' };
  const all = [
    { ...change, id: 3, email: 'a@example.com', before: 'marketing', role: null },
    { ...change, id: 2, email: 'a@example.com', before: 'read-only', role: 'marketing' },
    { ...change, id: 1, email: 'a@example.com', before: null, role: 'read-only' },
  ];
  made.answerHistory = (before) => {
    const older = all.filter(({ id }) => before === null || id < Number(before));
    return { changes: older.slice(0, 2), more: older.length > 2 };
  };
  const user = open('/people');
  const lines = async () =>
    within(await screen.findByRole('list', { name: 'History' }))
      .getAllByRole('listitem')
      .map((item) => item.firstChild?.textContent);
  const newest = [
    'Removed a@example.com, who was marketing',
    'Changed a@example.com from read-only to marketing',
  ];
  expect(await lines()).toEqual(newest);
  await user.click(screen.getByRole('button', { name: 'Show older changes' }));
  await screen.findByText('Added a@example.com as read-only');
  expect(await lines()).toEqual([...newest, 'Added a@example.com as read-only']);
  expect(screen.queryByRole('button', { name: 'Show older changes' })).toBeNull();

  all.unshift({
    ...change,
    id: 4,
    email: 'books@example.com',
    before: 'accountant',
    role: 'owner',
  });
  await user.selectOptions(screen.getByLabelText('Role of books@example.com'), 'owner');
  await user.click(screen.getByRole('button', { name: 'Save the role of books@example.com' }));
  expect(
    await screen.findByText('Changed books@example.com from accountant to owner'),
  ).toBeTruthy();
});

it.each(['accountant', 'marketing', 'read-only'])('is not for %s', async (role) => {
  new FakeWorker(role);
  open('/people');
  expect(await screen.findByText('Only an owner can see or change this.')).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'People' })).toBeNull();
});
