export type EntryBalanceResult = {
  registrationId: string;
  known: boolean;
  paid: number | null;
  price: number | null;
  due: number | null;
  division?: string;
  reviewedDivisionMove?: true;
  canPayBalance?: boolean;
  paymentReference?: string;
};

export type EntryBalanceQuote = EntryBalanceResult & { eventId: number; eventName: string; division: string; total: number | null };

const amount = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
export const entryBalanceReference = (value: unknown): value is string => typeof value === 'string' && /^MBAL-[a-f0-9]{48}$/.test(value);

export function entryBalanceCheckoutUrl(value: unknown): string | null {
  if (typeof value === 'string') {
    try {
      const target = new URL(value);
      if (target.origin === 'https://checkout.paystack.com' && !target.username && !target.password && target.pathname.length > 1) return target.href;
    } catch { /* A failed parse is an invalid payment destination. */ }
  }
  return null;
}

export function verifiedEntryBalanceUrl(value: unknown): string {
  const target = entryBalanceCheckoutUrl(value);
  if (target) return target;
  throw new Error('Invalid payment destination. Check the saved payment before trying again.');
}

export function canPayReviewedDivisionBalance(balance?: EntryBalanceResult | null) {
  return balance?.reviewedDivisionMove === true && balance.canPayBalance === true
    && balance.known && amount(balance.paid) && balance.paid > 0 && amount(balance.price) && amount(balance.due) && balance.due > 0
    && Math.round(balance.price * 100) - Math.round(balance.paid * 100) === Math.round(balance.due * 100);
}

export function checkedEntryBalanceSummary(data: { balances?: unknown }): EntryBalanceResult[] {
  if (!Array.isArray(data?.balances)) throw new Error('Could not check your entry balances. Try again.');
  const entries = data.balances as EntryBalanceResult[];
  if (entries.some(row => !row || typeof row.registrationId !== 'string'
      || (row.reviewedDivisionMove !== undefined && (row.reviewedDivisionMove !== true || !uuid(row.registrationId)
        || typeof row.canPayBalance !== 'boolean' || typeof row.known !== 'boolean'
        || (row.paid !== null && !amount(row.paid)) || (row.price !== null && !amount(row.price)) || (row.due !== null && !amount(row.due))
        || (row.canPayBalance && !canPayReviewedDivisionBalance(row)))))
      || entries.some(row => row.paymentReference !== undefined && (!row.reviewedDivisionMove || !entryBalanceReference(row.paymentReference)))
      || new Set(entries.map(row => row.registrationId)).size !== entries.length) {
    throw new Error('Could not verify your entry balances. Try again.');
  }
  return entries;
}

export function checkedEntryBalanceQuote(value: unknown, registrationId?: string, eventId?: number): EntryBalanceQuote {
  const quote = value as EntryBalanceQuote | null;
  if (!quote || !uuid(quote.registrationId) || (registrationId && quote.registrationId !== registrationId)
      || !Number.isSafeInteger(quote.eventId) || quote.eventId <= 0 || (eventId && quote.eventId !== eventId)
      || typeof quote.eventName !== 'string' || typeof quote.division !== 'string' || typeof quote.known !== 'boolean'
      || (quote.price !== null && !amount(quote.price)) || (quote.paid !== null && !amount(quote.paid))
      || (quote.due !== null && !amount(quote.due)) || quote.total !== quote.due
      || (quote.known && (!amount(quote.price) || !amount(quote.paid) || !amount(quote.due)))
      || (quote.paymentReference !== undefined && (!quote.reviewedDivisionMove || !entryBalanceReference(quote.paymentReference)))
      || (quote.reviewedDivisionMove !== undefined && (quote.reviewedDivisionMove !== true || typeof quote.canPayBalance !== 'boolean'
        || (quote.canPayBalance && !canPayReviewedDivisionBalance(quote))))) {
    throw new Error('The balance review did not match this entry. Refresh before trying again.');
  }
  return quote;
}
