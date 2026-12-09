# Signed-out review for a paid Staging tournament

Build the player-facing review with the run, playing day and fictional event ID from the paid fixture setup receipt. Supply the exact Staging URL and its public anon or publishable key through `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`.

~~~sh
npm run build:paid-rehearsal-public -- RUN YYYY-MM-DD EVENT_ID --project cefmzkwabdqqoagxhekc
~~~

The command writes a static directory under `.tmp` and prints its path. Use that directory as a separate preview artifact. Its hosting configuration only rewrites the fixture’s Calendar and tournament links. Use the preview’s HTTPS origin as `VITE_ADMIN_REHEARSAL_PUBLIC_ORIGIN` and the same event ID as `VITE_ADMIN_REHEARSAL_FIXED_PAIR_EVENT_ID` for the standalone Admin rehearsal build.

The signed-out page opens after the paid pair and complimentary teams have been verified and the fixture’s registration handoff has closed checkout. It uses the public draw, schedule, result and points readers. The Paystack test checkout runs in the separate Staging native client before the handoff.

Run the compiled browser check with `node --test tests/tournamentRehearsalPublicBrowser.test.mjs`. The test supplies fictional API responses for the exact event and blocks all external requests.
