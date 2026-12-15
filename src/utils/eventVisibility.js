/**
 * Public event visibility — sanction filtering.
 *
 * Higher-tier organiser events stay private in draft or pending review.
 * Unranked, Bronze and Silver events can be approved automatically.
 * Legacy/admin-created events have sanction_status = 'approved' (column
 * default); null is tolerated defensively for pre-migration rows.
 *
 * Usage: const { data } = await withSanctionFilter(supabase.from('calendar').select('*'))...
 */
export const withSanctionFilter = (query) =>
    query.or('sanction_status.eq.approved,sanction_status.is.null');
