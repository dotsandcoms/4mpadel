import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.95.3';
import { createCompetitionHandoverHandler } from './handler.mjs';
import { readRankedinClassSetupEvidence, readRankedinHandoverEvidence, readRankedinHandoverGuestEvidence, readRankedinHandoverRoster } from './provider.mjs';

const publishableKeys = JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') || '{}');
const secretKeys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') || '{}');
Deno.serve(createCompetitionHandoverHandler({
    createClient,
    url: Deno.env.get('SUPABASE_URL') || '',
    key: publishableKeys.default || Deno.env.get('SUPABASE_ANON_KEY') || '',
    serviceKey: secretKeys.default || Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '',
    readEvidence: readRankedinHandoverEvidence,
    readRoster: readRankedinHandoverRoster,
    readGuest: readRankedinHandoverGuestEvidence,
    readClassSetup: readRankedinClassSetupEvidence,
}));
