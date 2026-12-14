import { createClient } from 'npm:@supabase/supabase-js@2';
import { createStagingDevicePushHandler } from './worker.mjs';

Deno.serve(createStagingDevicePushHandler({
  env: (key: string) => Deno.env.get(key),
  createClient,
  fetchProvider: fetch,
}));
