export async function verifyPlayerEditAccess(client, context) {
  const current = () => {
    if (context && (!context.isCurrent?.() || (context.scopeId !== undefined && context.scopeId !== 'all'))) {
      throw new Error('The editing context changed. Close and reopen the profile.');
    }
  };
  current();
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
