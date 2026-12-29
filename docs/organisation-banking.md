# Organisation payout banking

Banking details support **manual payments only**. No bank transfer or Paystack recipient is created. Amounts requested still need manual reconciliation against event finances before payment.

## Event organiser fee

In the all-workspaces view, a Super Admin can choose **Edit 4M fee** under **Income statement → Payout calculation**. Imported events have the same control under **Financial summary**. The default is 5%. Enter a percentage from 0 to 100 with up to two decimal places, review the balance and choose **Save fee**. A rate of 0% waives the fee.

The rate applies to the selected event’s current entry funds held by 4M, including previous collections. The fee is rounded once to cents. Direct organiser payments are excluded. Refund funding adjustments and completed payouts still apply. Changing the rate leaves existing requests and recorded transfers intact. Check any pending request against the updated balance before paying it.

The database checks the active Super Admin session, rejects stale edits and records the old and new rates in event activity. The rate is stored in basis points in `event_organiser_fees`, with read access limited to the event’s finance scope.

For an authorised rollout, apply `20261217061202_event_organiser_fees.sql` first, then deploy the generated `event-finance-summary` function and the Admin site in that order. The web client requires the summary to include the fee rate. Paystack subaccount payout rules are unchanged.

## Interface and design decisions

The supplied Club Settings and payout screenshots are the visual reference: existing dark panels, lime primary actions, the same typography, and responsive form spacing. Banking lives in its own private panel after the public profile. Refero's form guidance supplies explicit labels, inline errors, visible keyboard focus and clear submitting states. The payout modal confirms a masked destination; the event finance panel lets 4M super admins reveal the request snapshot for 60 seconds after authenticator verification.

## Access and storage

- Organisation owners/admins and 4M super admins can see bank name, last four digits and save date. Staff and event co-admin access do not grant banking access. Legacy owners must have an explicit owner/admin membership.
- Signed-in owners, organisation admins and 4M super admins can request a payout to the saved account without an authenticator. Review the amount and masked account, then choose **Send payout request**. The requester can notify 4M about their own pending request without a code.
- Saving, replacing, removing or revealing banking details and approving, settling or cancelling requests still require a TOTP verification within the last five minutes. Initial TOTP enrolment is supported in the UI. The backend checks live Auth users and sessions.
- Complete banking data is encrypted with pgcrypto AES-256 in the unexposed `banking_private` schema. The random encryption key is held in Supabase Vault. There are no client or service-role table grants, no RLS policies, and no public views. The only API is an authenticated, narrowly scoped RPC.
- Each payout stores an immutable encrypted banking snapshot. Existing requests keep their original destination when the organisation replaces or removes its saved account. An open payout must be settled or cancelled before another request can be made for the event. Cancel and submit a new request to change the destination.
- 4M super admins can reveal the current saved account in Club Settings after a fresh authenticator check. The payout workspace can reveal the original account for requests awaiting approval or payment. Both views write an audit entry and clear the details after 60 seconds, on tab hiding, on sign-out and on component teardown. RPC responses have `Cache-Control: no-store`. No banking data is saved in browser storage, emails, analytics or ordinary event audit logs.
- **Approve payout** moves the request to **Pending payouts**. After paying manually, enter the amount paid to move it to **Settled payouts**. The same amount is recorded in the event payout ledger and reduces the remaining balance. The request retains the original requested amount. A private audit records approvals, settlements and cancellations alongside banking changes and reveals. Restrict database access to trusted operators because database owners can decrypt stored details.

The existing `payment_*` fields on organisations/events are payment instructions intentionally used for entrant EFT payments. They are separate from private payout banking and are not reused or migrated by this feature.

## Release and verification

1. Apply `20261021111219_organisation_banking_details.sql` to the target Supabase project. The migration creates its Vault key internally; never print/export that key. Keep `banking_private` out of exposed schemas and replication/publication lists.
2. Ensure Auth TOTP enrolment/verification is enabled. Deploy the updated `send-email` function and frontend together: payout notifications now accept only a saved request ID and always go to the existing 4M payout administrator (`markstillerman@gmail.com`). Apply `20261124094626_super_admin_reveal_saved_banking.sql` before deploying the Club Settings reveal control.
3. Apply `20261220120000_organiser_payout_stages.sql` before deploying the payout stages. The migration preserves paid requests and uses their original requested amount as the recorded amount.
4. Apply `20261229163221_organiser_payout_request_without_mfa.sql` before deploying the updated Admin screens. Check request submission and notification with a password-only session and an existing saved account.
5. Run the SQL security integration test against a disposable local database with the prerequisite schema (the test rolls back). Run the JS tests and production build. Smoke-test access as org owner, unrelated org owner, staff, event co-admin, and 4M super admin. Check MFA expiry, stale versions, duplicate or retried requests, bank replacement during an open payout, reveal expiry, approval, settlement with a different amount, and cancellation.
6. Protect database backups and operator accounts with MFA. Retain payout snapshots only for the business's approved accounting retention period; removing saved banking is not deletion of historical payout evidence. A super admin hard-deleting an organisation or event removes its associated banking snapshots; keep any required accounting evidence before deleting those parent records. Key rotation requires re-encrypting both accounts and snapshots before retiring the old Vault key.

Local integration check (use a newly created, disposable PostgreSQL database only):

```sh
psql "$BANKING_TEST_DATABASE_URL" -v ON_ERROR_STOP=1 \
  -f tests/fixtures/banking-database.sql \
  -f supabase/migrations/20261021111219_organisation_banking_details.sql \
  -f supabase/migrations/20261124094626_super_admin_reveal_saved_banking.sql \
  -f supabase/migrations/20261220120000_organiser_payout_stages.sql \
  -f supabase/migrations/20261229163221_organiser_payout_request_without_mfa.sql \
  -f tests/organisationBanking.security.sql
node --test tests/organiserPayoutLimit.test.mjs tests/adminPayoutQueue.test.mjs tests/eventFinanceScreens.test.mjs tests/organisationBankingEmail.test.mjs tests/eventSettlement.test.mjs tests/eventCashReceipts.test.mjs tests/compedEntryEmail.test.mjs tests/eventFinanceExport.test.mjs tests/eventReceiptReport.test.mjs
npm run build
```

The local fixture substitutes only Supabase Auth state and Vault key retrieval; the migration's PostgreSQL permissions, RPC checks, AES encryption/decryption, snapshots, audit and payout ledger code run directly. It does not replace an end-to-end Supabase Auth/MFA smoke test before release.
