import { supabase } from './supabase';
import type { EntryBalance } from './events';
import { checkedEntryBalanceSummary } from './entry-balance-contract';

export async function fetchEntryBalances(eventId: number): Promise<EntryBalance[]> {
  const before = await supabase.auth.getSession();
  if (before.error || !before.data.session?.user?.id) throw new Error('Sign in to review your entry balance.');
  const { data, error } = await supabase.functions.invoke('native-entry-balance', { body: { action: 'summary', eventId } });
  const after = await supabase.auth.getSession();
  if (after.error || before.data.session.user.id !== after.data.session?.user?.id) throw new Error('The signed-in account changed. Reopen your entry.');
  if (error || data?.error || !Array.isArray(data?.balances)) throw new Error('Could not check your entry balance. Pull down to retry.');
  return checkedEntryBalanceSummary(data);
}
