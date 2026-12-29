/** Changes people make to the ledger. Each is recorded with what was there before. */
import { logChange } from '@bizloop/mcp-kit';
import {
  checkTransaction,
  findTransactions,
  insertTransactions,
  type NewTransaction,
  type Posting,
  requireAccounts,
  type Transaction,
} from './books.ts';
import { sum } from './values.ts';

export async function addTransaction(
  db: D1Database,
  who: string,
  given: Pick<NewTransaction, 'date' | 'payee' | 'narration' | 'postings'>,
): Promise<Transaction> {
  const transaction: Transaction = {
    ...given,
    id: crypto.randomUUID(),
    needs_review: false,
    review: null,
    import_id: null,
    source_account: null,
    meta: {},
  };
  checkTransaction(transaction);
  await requireAccounts(
    db,
    given.postings.map((p) => p.account),
  );
  await db.batch([
    ...insertTransactions(db, [transaction]),
    logChange(db, who, 'add_transaction', transaction),
  ]);
  return transaction;
}

export async function updateTransaction(
  db: D1Database,
  who: string,
  id: string,
  given: Partial<Pick<Transaction, 'payee' | 'narration' | 'needs_review' | 'postings'>>,
): Promise<Transaction> {
  const before = await getTransaction(db, id);
  const after: Transaction = {
    ...before,
    ...given,
    postings: given.postings ? keepServiceDates(given.postings, before.postings) : before.postings,
  };
  checkTransaction(after);
  await requireAccounts(
    db,
    after.postings.map((p) => p.account),
    before.postings.map((p) => p.account),
  );
  const source = before.source_account;
  if (source && amountIn(before, source) !== amountIn(after, source)) {
    throw new Error(
      `This was imported from ${source}, so its amount there can't change. ` +
        'Change the other postings, or add a separate transaction',
    );
  }
  // Rewrites it, which also replaces its postings.
  const [removed] = await db.batch([
    db.prepare('DELETE FROM transactions WHERE id = ?').bind(id),
    ...insertTransactions(db, [after]),
    logChange(db, who, 'update_transaction', { before, after }),
  ]);
  if (!removed) throw new Error('Nothing was changed');
  return after;
}

/** Moves the other side of simple transactions to an account, and marks them reviewed. */
export async function categorize(
  db: D1Database,
  who: string,
  items: { id: string; account: string }[],
): Promise<void> {
  await requireAccounts(
    db,
    items.map((item) => item.account),
  );
  const statements = [];
  for (const { id, account } of items) {
    const before = await getTransaction(db, id);
    const others = before.postings
      .map((posting, position) => ({ ...posting, position }))
      .filter((posting) => posting.account !== before.source_account);
    const [other] = others;
    if (!before.source_account || !other || others.length > 1) {
      throw new Error(
        `Nothing was changed: ${id} has more than one posting that could move. ` +
          'Use update_transaction for it',
      );
    }
    if (account === before.source_account) {
      throw new Error(`Nothing was changed: ${id} was imported from ${account}`);
    }
    statements.push(
      db
        .prepare('UPDATE postings SET account = ? WHERE transaction_id = ? AND position = ?')
        .bind(account, id, other.position),
      db.prepare('UPDATE transactions SET needs_review = 0 WHERE id = ?').bind(id),
      logChange(db, who, 'categorize_transactions', { id, before: other.account, after: account }),
    );
  }
  await db.batch(statements);
}

export async function deleteTransaction(db: D1Database, who: string, id: string): Promise<void> {
  const before = await getTransaction(db, id);
  if (before.import_id) {
    throw new Error(
      "An imported transaction can't be deleted, or it would be imported again. If it was " +
        'personal, move it to Equity:OwnerDraws',
    );
  }
  await db.batch([
    db.prepare('DELETE FROM transactions WHERE id = ?').bind(id),
    logChange(db, who, 'delete_transaction', before),
  ]);
}

async function getTransaction(db: D1Database, id: string): Promise<Transaction> {
  const [transaction] = await findTransactions(db, { id });
  if (!transaction) throw new Error(`There's no transaction ${id}`);
  return transaction;
}

function amountIn(transaction: Transaction, account: string): number {
  return sum(transaction.postings.filter((p) => p.account === account).map((p) => p.cents));
}

/** A posting whose amount is the same still covers the same time, even in another account. */
function keepServiceDates(postings: Posting[], before: Posting[]): Posting[] {
  const left = before.filter((posting) => posting.service_end);
  return postings.map((posting) => {
    const index = left.findIndex((old) => old.cents === posting.cents);
    const [old] = index < 0 ? [] : left.splice(index, 1);
    return {
      ...posting,
      service_start: old?.service_start ?? null,
      service_end: old?.service_end ?? null,
    };
  });
}
