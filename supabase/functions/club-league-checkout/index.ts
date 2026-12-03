import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { createClubLeagueCheckoutHandler } from '../_shared/club-league-checkout.mjs';
import { assertPaystackPayment, resolvePaystackVerifySecrets, verifyPaystackReference } from '../_shared/paystack.ts';

const url = Deno.env.get('SUPABASE_URL')!;
const admin = createClient(url, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!);

Deno.serve(createClubLeagueCheckoutHandler({
    async readActor(authorization: string) {
        const client = createClient(url, Deno.env.get('SUPABASE_ANON_KEY')!, {
            global: { headers: { Authorization: authorization } },
        });
        const { data, error } = await client.auth.getUser();
        return error ? null : data.user;
    },
    async rpc(name: string, args: Record<string, unknown>) {
        const { data, error } = await admin.rpc(name, args);
        if (error) throw error;
        return data;
    },
    functionOrigin: url,
    checkoutMode: Deno.env.get('CLUB_LEAGUE_PAYSTACK_MODE') || 'live',
    settlementMode: Deno.env.get('PAYSTACK_ORGANISATION_SETTLEMENT_MODE') || 'live',
    refundFundingConfirmed: Deno.env.get('PAYSTACK_ORGANISATION_REFUND_FUNDING') === 'confirmed',
    getSecrets: resolvePaystackVerifySecrets,
    fetchGateway: fetch,
    verifyGateway: verifyPaystackReference,
    assertBinding: assertPaystackPayment,
}));
