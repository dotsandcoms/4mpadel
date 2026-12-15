export async function verifyPlayerEditAccess(client, context) {
  const current = () => {
    if (context && (!context.isCurrent?.() || (context.scopeId !== undefined && context.scopeId !== 'all'))) {
      throw new Error('The editing context changed. Close and reopen the profile.');
    }
  };
  current();
  if (context?.actingFor) {
    await verifyPlayerAccountAccess(client, { ...context, isCurrent: () => context.isCurrent() });
  }
  const { data, error } = await client.auth.getUser();
  current();
  if (error || !data?.user?.email) throw new Error('Sign in before editing a player.');
  if (context && (!context.userId || context.userId !== data.user.id || (context.userEmail && context.userEmail !== data.user.email))) {
    throw new Error('The signed-in account changed. Close and reopen the profile.');
  }
  // ILIKE must treat underscores and percent signs in an email as literals.
  const email = data.user.email.replace(/[\\%_]/g, '\\$&');
  const { data: grant, error: grantError } = await client.from('admin_sidebar_permissions').select('role,allowed_tabs').ilike('email', email).maybeSingle();
  if (grantError || !(grant?.role === 'super_admin' || grant?.allowed_tabs?.includes('players'))) {
    throw new Error('A verified Players admin grant is required to edit profiles here.');
  }
  current();
  if (context) {
    const { data: final, error: finalError } = await client.auth.getUser();
    current();
    if (finalError || final?.user?.id !== context.userId || final.user.email !== data.user.email) {
      throw new Error('The signed-in account changed. Close and reopen the profile.');
    }
  }
  return data.user;
}

export async function verifyPlayerAccountAccess(client, { userId, scopeId, isCurrent = () => true } = {}) {
  const current = () => { if (!isCurrent()) throw new Error('The account context changed. Reopen this action.'); };
  current();
  if (!userId || scopeId !== 'all') throw new Error('Player account actions require All 4M Padel scope.');
  const { data, error } = await client.auth.getUser();
  current();
  if (error || data?.user?.id !== userId || !data.user.email) throw new Error('Your signed-in account changed. Reopen this action.');
  const { data: active, error: activeError } = await client.rpc('account_is_active');
  current();
  if (activeError || active !== true) throw new Error('An active signed-in account is required.');
  const { data: allowed, error: accessError } = await client.rpc('is_super_admin', { user_email: data.user.email });
  current();
  if (accessError || allowed !== true) throw new Error('A currently authorised super admin is required.');
  const { data: verified, error: verifyError } = await client.auth.getUser();
  current();
  if (verifyError || verified?.user?.id !== userId || verified.user.email !== data.user.email) throw new Error('Your signed-in account changed. Reopen this action.');
}
