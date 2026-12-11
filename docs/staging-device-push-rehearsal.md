# One-device tournament push rehearsal

The push test runs on 4M Padel Staging project `cefmzkwabdqqoagxhekc`. It
sends one fixed synthetic message to the fictional payer's one approved device
for an event enrolled through the [paid Staging rehearsal](paid-staging-preflight.md).
The shared broadcast queue and Staging worker veto stay in place. The app
confirms visible receipt separately from the Expo ticket and receipt.

## Prepare the isolated iPhone app

1. Complete the approved Staging paid adapter and fictional event setup. Use
   that receipt's event ID and payer Auth ID. The player's email is the fixture
   address ending in `-001@example.test`.
2. Set up a separate Expo project and iPhone push credentials for the rehearsal's
   separate app identity. Use Expo slug `4m-padel-staging-push`, iOS bundle
   `com.fourmpadel.app.stagingpush` and scheme `fourmpadel-staging-push`. The
   installed app displays **4M Padel Staging**. Enable push security on that
   Expo project and use its authorized server-side Expo access token for delivery. [Expo iPhone setup](https://docs.expo.dev/push-notifications/push-notifications-setup/) · [Expo push security](https://docs.expo.dev/push-notifications/sending-notifications/#additional-security)
3. Configure the separate Expo project's existing internal `preview` build
   environment and match these public values on the local checkout when
   preparing the build.

| Setting | Rehearsal value |
| --- | --- |
| `EXPO_PUBLIC_STAGING_PUSH_REHEARSAL` | `1` |
| `EXPO_PUBLIC_STAGING_PUSH_EAS_PROJECT_ID` | Separate Expo project UUID |
| `EXPO_PUBLIC_STAGING_PUSH_AUTH_ID` | Fictional payer's Auth UUID |
| `EXPO_PUBLIC_STAGING_PUSH_EMAIL` | Exact fictional payer email |
| `EXPO_PUBLIC_PAID_STAGING_EVENT_ID` | Exact enrolled event ID |
| `EXPO_PUBLIC_SUPABASE_URL` | `https://cefmzkwabdqqoagxhekc.supabase.co` |
| `EXPO_PUBLIC_SUPABASE_ANON_KEY` | Staging public API key |

Leave `EXPO_PUBLIC_EAS_PROJECT_ID` unset or set it to the same separate Expo
UUID. The standard internal phone workflow records the source and verifies
the installer. Run the build only after approval to produce the internal iOS
preview from the reviewed and pushed source.

~~~sh
npm run app:preview -- --platform ios --build
~~~

## Pin and register the test device

Sign in as the fictional payer on the separate app. Open **Profile → Account &
settings → Preferences & security → Staging push rehearsal**. Choose
**Get device fingerprint** and accept the push permission to obtain the
displayed SHA-256 fingerprint. Review the fingerprint on the actual test phone. Keep the Expo token itself on the
device. The fingerprint selects that one device and can be shared with the
operator who configures the isolated rehearsal.

After approval of the audited Staging database and Edge changes, set
`FOURM_STAGING_PUSH_TOKEN_SHA256` and connect with the verified Staging
`FOURM_REHEARSAL_DATABASE_URL`. An optional `FOURM_REHEARSAL_CA_FILE` supplies
the certificate chain. The CLI verifies the target and applies the reviewed
installer. The default invocation without options is a local plan.

~~~sh
node scripts/staging-device-push.mjs EVENT_ID PAYER_AUTH_ID EXPO_PROJECT_ID --configure --project cefmzkwabdqqoagxhekc
~~~

Deploy the checked `staging-device-push` function from `mobile/supabase` to that
same project. Its route authenticates the recipient through Supabase Auth or
the operator through a dedicated secret. Keep the installation limited to one
database singleton and use these server-side settings.

| Setting | Rehearsal value |
| --- | --- |
| `FOURM_STAGING_PUSH_EVENT_ID` | Exact enrolled event ID |
| `FOURM_STAGING_PUSH_RECIPIENT_AUTH_ID` | Exact fictional payer Auth UUID |
| `FOURM_STAGING_PUSH_EXPO_PROJECT_ID` | Separate Expo project UUID |
| `FOURM_STAGING_PUSH_TOKEN_SHA256` | Approved fingerprint from the test phone |
| `FOURM_STAGING_PUSH_OPERATOR_SECRET` | Dedicated 43–128 character base64url secret |
| `FOURM_STAGING_PUSH_EXPO_ACCESS_TOKEN` | Server-only Expo access token for the isolated project |

Return to the phone and choose **Register pinned device** from the rehearsal screen.
The registration operation contacts Staging Auth and saves the token only
when the fingerprint matches. Keep private secrets out of the app build.

## Send once and verify

Set `FOURM_STAGING_PUSH_SUPABASE_ANON_KEY` to the Staging public key and
`FOURM_STAGING_PUSH_OPERATOR_SECRET` to the same server secret. The CLI binds
every action to the exact expected event, Auth account and Expo project. Check
for the `registered` state before the approved send.

~~~sh
node scripts/staging-device-push.mjs EVENT_ID PAYER_AUTH_ID EXPO_PROJECT_ID --status --project cefmzkwabdqqoagxhekc
node scripts/staging-device-push.mjs EVENT_ID PAYER_AUTH_ID EXPO_PROJECT_ID --send --project cefmzkwabdqqoagxhekc --confirm
node scripts/staging-device-push.mjs EVENT_ID PAYER_AUTH_ID EXPO_PROJECT_ID --status --project cefmzkwabdqqoagxhekc --check-receipt
~~~

Expo ticket acceptance and `receipt_ok` record acceptance by Expo and the
phone push service respectively. Verify the displayed notification and tap
destination on the physical phone separately. The test opens the enrolled event.
The rehearsal screen records **Received** and **Opened** on that device. If a
send response is lost or ends in `uncertain`, check the saved status and inspect
the phone. The durable
claim makes replays harmless even when the provider's response was lost.
Record the source revision, event ID, Expo project UUID, installer, state and
observed phone outcome in the private rehearsal receipt. [Expo delivery semantics](https://docs.expo.dev/push-notifications/sending-notifications/#push-receipts)
