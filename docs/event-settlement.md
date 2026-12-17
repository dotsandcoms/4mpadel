# Event Manager settlement

Open **Event Manager → Financial view** in the Super Admin workspace. The view covers finance-managed events, including Bronze, across all organisations. Dashboard filters only affect the dashboard. The six cards and footer use all matching events across pages. A dash means the amount has not been verified.

**Still owed** totals positive balances due from 4M. Direct collections are included in collected revenue and excluded from amounts 4M owes. Fees use the recorded event rate. Overpayments need review and never cancel another organiser’s balance. Upcoming and live balances are included so that the figures reconcile with event statements.

## Completion and payment

- The event stage and elapsed calendar days use the final playing date in Johannesburg, falling back to the start date. The last day is live until a finish or valid explicit completion. The dashboard’s **Open events** list tracks administrative closure separately.
- Resolve scores, draws and ties. For public native tournaments, finalise the divisions and finish the tournament in Results. Eligible ranking handoffs must be recorded. For an imported draw, sync the published RankedIn standings. Empty, unverified or mismatched results keep payment on hold. When there is no active native draw, confirm final results and use **Mark complete** in Event Manager.
- An active Super Admin must check results and ranking points and select **Sign off tournament** for each SAPA event. This includes Bronze and Key Event. Blank, None and FIP event tiers are treated as non-SAPA. When the system has no per-match data or ranking handoff, the reviewer must verify the official records externally. Changes to the reviewed evidence require fresh sign-off.
- **Pay organiser** opens the existing payout workspace for a linked manual event, or the event statement for an imported or unlinked event. Reconcile outstanding entries, refunds and exceptions before paying. Bank transfers happen outside the app. Record a transfer once, either against its pending request or as a recorded payment.
- The database checks pending requests, marking paid, and ledger additions or revisions. A blocked request can still be cancelled. Unranked advance requests retain the existing first-request cap. SAPA events cannot use advance requests or automatic subaccount splits.

## Release checks

The forward migration depends on the existing banking, split routing, tournament finish, ranking handoff, RankedIn cache and activity services. Check for active SAPA subaccount routes on the authorised target before rollout.

```sql
select c.id, c.event_name, c.start_date, c.end_date, r.paused
from private.event_paystack_routes r
join public.calendar c on c.id = r.event_id
where lower(btrim(coalesce(c.sapa_status,''))) not in ('','none','fip event');
```

Review any matching routes, open checkouts and prior transfers with Finance. New splits on those routes will fail. The migration leaves existing payment destinations, references and refunds intact. Resolve ongoing collection arrangements before enabling the guard. It cannot recall money already sent or prevent an external bank transfer.

After separate release authorisation, apply the new migration, publish the updated `event-finance-summary` function, then release Admin. Verify an unsigned SAPA event, an imported event, an unranked event and a pending request in staging. Use test data for the sign-off and payment checks.

For local verification run `npm run check:web`, `npm run test:data-api` and `npm run test:data-api:db`. Run `psql -X -h /private/tmp -p 55443 -d fourm_data_api_grant_test -f tests/eventSettlementSignoff.sql` on the empty disposable database described in [Data API grants](data-api-grants.md). The transactional test runs the actual migration with small fixtures standing in for existing services. It rolls back all changes.
