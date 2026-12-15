// Keep directory lookups on the caller's normal Players access and return only shortcut fields.
export async function findDirectoryPlayers(client, term, signal) {
  const value = term.trim().replace(/\s+/g, ' ');
  if (value.length < 2) return [];
  const query = client.from('players').select('id,name,email');
  const literal = value.replace(/[\\%_]/g, '\\$&');
  if (/^#?\d{1,16}$/.test(value)) query.eq('id', value.replace(/^#/, ''));
  else if (value.includes('@')) query.ilike('email', '%' + literal + '%');
  else query.ilike('name', '%' + literal.split(' ').join('%') + '%');
  const { data, error } = await query.order('name').order('id').limit(8).abortSignal(signal);
  if (error) throw error;
  return data ?? [];
}
