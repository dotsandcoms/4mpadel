# Compiled paid Staging checkout

The internal rehearsal compilation uses the exact Supabase URL, its public client key, and the fictional event ID returned by the paid fixture setup. The native app derives test checkout mode from these compiled inputs. A configured rehearsal stops at startup if the URL or event ID is invalid. An authenticated Staging payer still uses the event access code. The Staging-only Edge handlers independently verify the project, player, checkout receipt, and Paystack test key.

Use an isolated local build environment. Keep these values out of the existing EAS preview and production environments.

| Public compilation input | Value |
| --- | --- |
| EXPO_PUBLIC_SUPABASE_URL | The exact HTTPS Supabase origin for project cefmzkwabdqqoagxhekc |
| EXPO_PUBLIC_SUPABASE_ANON_KEY | The public anon or publishable key for that Staging project |
| EXPO_PUBLIC_PAID_STAGING_EVENT_ID | The decimal event ID from the paid rehearsal fixture receipt |

For a local iOS bundle check, supply those variables in the process environment and run from mobile with its lockfile dependencies installed.

~~~sh
EXPO_NO_DOTENV=1 EXPO_OFFLINE=1 ./node_modules/.bin/expo export --platform ios --output-dir /tmp/4m-paid-staging-ios
~~~

This compiles a JavaScript bundle. A physical-device rehearsal still needs an authorised internal build with appropriately isolated signing and configuration, the reviewed backend packages, a confirmed fictional payer, and Paystack test mode. Keep the event access code in the private tester handoff. Store the Paystack test secret and Supabase service-role credentials server-side. The compiled event binding is public.
