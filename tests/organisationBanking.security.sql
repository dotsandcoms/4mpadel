-- Run with psql -v ON_ERROR_STOP=1 after the disposable fixture and migration.
-- All identities/data in this integration test are fictitious and rolled back.
BEGIN;
CREATE FUNCTION pg_temp.assert(ok boolean,label text) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF ok IS DISTINCT FROM true THEN RAISE EXCEPTION 'FAIL: %',label; END IF; END $$;
CREATE FUNCTION pg_temp.denied(action text, org uuid, data jsonb DEFAULT '{}'::jsonb) RETURNS boolean LANGUAGE plpgsql AS $$ BEGIN PERFORM public.organisation_banking(action,org,data); RETURN false; EXCEPTION WHEN OTHERS THEN RETURN true; END $$;
INSERT INTO auth.users(id,email,email_confirmed_at) VALUES
('00000000-0000-0000-0000-000000000001','owner@example.test',now()),
('00000000-0000-0000-0000-000000000002','other@example.test',now()),
('00000000-0000-0000-0000-000000000003','staff@example.test',now()),
('00000000-0000-0000-0000-000000000004','super@example.test',now()),
('00000000-0000-0000-0000-000000000005','custom@example.test',now());
INSERT INTO auth.sessions SELECT id,id,NULL,id FROM auth.users;
INSERT INTO auth.mfa_factors SELECT id,id,'totp','verified' FROM auth.users;
-- An organisation admin without any enrolled factor.
INSERT INTO auth.users(id,email,email_confirmed_at) VALUES ('00000000-0000-0000-0000-000000000006','admin@example.test',now());
INSERT INTO auth.sessions SELECT id,id,NULL,NULL FROM auth.users WHERE email='admin@example.test';
INSERT INTO public.organisations VALUES ('10000000-0000-0000-0000-000000000001','Test organisation','approved'),('10000000-0000-0000-0000-000000000002','Other organisation','approved');
INSERT INTO public.organisation_members VALUES
('10000000-0000-0000-0000-000000000001','owner@example.test','owner'),
('10000000-0000-0000-0000-000000000001','admin@example.test','admin'),
('10000000-0000-0000-0000-000000000001','staff@example.test','staff'),
('10000000-0000-0000-0000-000000000002','other@example.test','owner');
INSERT INTO public.admin_sidebar_permissions VALUES('super@example.test','super_admin'),('custom@example.test','custom');
INSERT INTO public.calendar(id,organisation_id,event_name) VALUES(1,'10000000-0000-0000-0000-000000000001','Test event'),(2,'10000000-0000-0000-0000-000000000002','Other event');
CREATE FUNCTION pg_temp.identity(n int,aal text DEFAULT 'aal2',age_seconds int DEFAULT 0) RETURNS void LANGUAGE sql AS $$
SELECT set_config('request.jwt.claims',jsonb_build_object('sub','00000000-0000-0000-0000-'||lpad(n::text,12,'0'),'session_id','00000000-0000-0000-0000-'||lpad(n::text,12,'0'),'aal',aal,'amr',jsonb_build_array(jsonb_build_object('method',CASE WHEN aal='aal1' THEN 'password' ELSE 'totp' END,'timestamp',extract(epoch FROM now())-age_seconds)))::text,true)::void $$;
SELECT pg_temp.assert(NOT has_function_privilege('anon','public.organisation_banking(text,uuid,jsonb)','EXECUTE'),'anonymous RPC denied');
SELECT pg_temp.assert(NOT has_table_privilege('authenticated','banking_private.accounts','SELECT'),'direct table SELECT denied');
SELECT pg_temp.assert(NOT has_table_privilege('service_role','banking_private.accounts','SELECT'),'service-role direct SELECT denied');
SELECT pg_temp.assert(NOT has_table_privilege('authenticated','vault.decrypted_secrets','SELECT'),'Vault key denied');
SELECT pg_temp.assert(NOT has_table_privilege('authenticated','banking_private.audit','INSERT'),'audit forgery denied');
SET LOCAL ROLE authenticated;
SELECT pg_temp.assert(pg_temp.denied('summary','10000000-0000-0000-0000-000000000001'),'missing identity denied');
SELECT pg_temp.identity(2);
SELECT pg_temp.assert(pg_temp.denied('summary','10000000-0000-0000-0000-000000000001'),'cross-organisation access denied');
SELECT pg_temp.identity(3);
SELECT pg_temp.assert(pg_temp.denied('summary','10000000-0000-0000-0000-000000000001'),'staff denied');
SELECT pg_temp.identity(5);
SELECT pg_temp.assert(pg_temp.denied('summary','10000000-0000-0000-0000-000000000001'),'custom platform admin denied');
SELECT pg_temp.identity(1,'aal1');
SELECT pg_temp.assert((public.organisation_banking('summary','10000000-0000-0000-0000-000000000001')->>'saved')='false','masked status without MFA');
CREATE TEMP TABLE bank_input AS SELECT '{"bank_name":"Test Bank","account_holder":"Test Org","account_number":"000123456789","branch_code":"001234","account_type":"current"}'::jsonb AS data;
SELECT pg_temp.assert(pg_temp.denied('save','10000000-0000-0000-0000-000000000001',(SELECT data FROM bank_input)),'aal1 banking change denied');
SELECT pg_temp.identity(1,'aal2',301);
SELECT pg_temp.assert(pg_temp.denied('save','10000000-0000-0000-0000-000000000001',(SELECT data FROM bank_input)),'expired MFA denied');
SELECT pg_temp.identity(1);
CREATE TEMP TABLE bank_summary AS SELECT public.organisation_banking('save','10000000-0000-0000-0000-000000000001',data) AS summary FROM bank_input;
SELECT pg_temp.assert((SELECT summary->>'last_four'='6789' AND NOT summary ? 'account_number' AND NOT summary ? 'account_holder' FROM bank_summary),'save returns masked fields only');
CREATE FUNCTION pg_temp.saved_account_version() RETURNS jsonb LANGUAGE sql AS $$
    SELECT jsonb_build_object('expected_version',summary->>'version') FROM pg_temp.bank_summary
$$;
SELECT pg_temp.assert(pg_temp.denied('reveal_saved_account','10000000-0000-0000-0000-000000000001',pg_temp.saved_account_version()),'org owner cannot reveal a saved account even with MFA');
SELECT pg_temp.identity(5);
SELECT pg_temp.assert(pg_temp.denied('reveal_saved_account','10000000-0000-0000-0000-000000000001',pg_temp.saved_account_version()),'custom platform admin cannot reveal a saved account');
SELECT pg_temp.identity(4,'aal1');
SELECT pg_temp.assert(pg_temp.denied('reveal_saved_account','10000000-0000-0000-0000-000000000001',pg_temp.saved_account_version()),'saved account reveal requires AAL2');
SELECT pg_temp.identity(4,'aal2',301);
SELECT pg_temp.assert(pg_temp.denied('reveal_saved_account','10000000-0000-0000-0000-000000000001',pg_temp.saved_account_version()),'saved account reveal requires fresh MFA');
SELECT pg_temp.identity(4);
SELECT pg_temp.assert(pg_temp.denied('reveal_saved_account','10000000-0000-0000-0000-000000000001'),'saved account reveal requires the displayed version');
SELECT pg_temp.assert(pg_temp.denied('reveal_saved_account','10000000-0000-0000-0000-000000000002'),'a missing saved account cannot be revealed');
SELECT pg_temp.assert(
    public.organisation_banking('reveal_saved_account','10000000-0000-0000-0000-000000000001',pg_temp.saved_account_version())
        = '{"bank_name":"Test Bank","account_holder":"Test Org","account_number":"000123456789","branch_code":"001234","account_type":"current"}'::jsonb,
    'super admin can view only the saved banking fields before any payout request'
);
RESET ROLE;
SELECT pg_temp.assert(NOT EXISTS (SELECT FROM banking_private.payout_requests),'saved account reveal creates no payout request');
SELECT pg_temp.assert(NOT EXISTS (SELECT FROM public.calendar WHERE organiser_interim_payments IS NOT NULL),'saved account reveal never records a payment');
SELECT pg_temp.assert(
    (SELECT count(*)=1 FROM banking_private.audit
     WHERE action='saved_account_revealed' AND request_id IS NULL
       AND organisation_id='10000000-0000-0000-0000-000000000001'
       AND actor_id='00000000-0000-0000-0000-000000000004'),
    'saved account reveal is audited against the organisation and acting super admin'
);
SET LOCAL ROLE authenticated;
SELECT pg_temp.identity(1);
SELECT pg_temp.assert(pg_temp.denied('save','10000000-0000-0000-0000-000000000001','{"bank_name":"Stale"}'),'stale account write denied');
SELECT pg_temp.assert(pg_temp.denied('request','10000000-0000-0000-0000-000000000001',jsonb_build_object('event_id',2,'amount',500,'request_id','20000000-0000-0000-0000-000000000001','expected_version',(SELECT summary->>'version' FROM bank_summary))),'cross-org event request denied');
CREATE TEMP TABLE payout_input AS SELECT pg_temp.saved_account_version() ||
    '{"event_id":1,"amount":500,"request_id":"20000000-0000-0000-0000-000000000001"}'::jsonb AS data;
SELECT pg_temp.identity(3,'aal1');
SELECT pg_temp.assert(pg_temp.denied('request','10000000-0000-0000-0000-000000000001',(SELECT data FROM payout_input)),'staff cannot request a payout');
SELECT pg_temp.identity(1,'aal1');
SELECT pg_temp.assert(pg_temp.denied('remove','10000000-0000-0000-0000-000000000001',pg_temp.saved_account_version()),'removing a saved account still requires MFA');
SELECT pg_temp.assert(pg_temp.denied('request','10000000-0000-0000-0000-000000000001',(SELECT data || jsonb_build_object('expected_version',gen_random_uuid()) FROM payout_input)),'stale destination denied without MFA');
SELECT pg_temp.assert(
    public.organisation_banking('request','10000000-0000-0000-0000-000000000001',(SELECT data FROM payout_input)) = '{"request_id":"20000000-0000-0000-0000-000000000001"}'::jsonb,
    'an owner can submit a request with a password-only session'
);
SELECT pg_temp.assert(
    public.organisation_banking('notification',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001"}')->>'amountRequested' = '500.00',
    'the requester can notify 4M without MFA'
);
SELECT pg_temp.identity(6,'aal1');
SELECT pg_temp.assert(pg_temp.denied('notification',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001"}'),'another organisation admin cannot send this notification');
SELECT pg_temp.identity(4,'aal1');
SELECT pg_temp.assert(pg_temp.denied('notification',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001"}'),'a super admin acting for someone else still needs MFA');
SELECT pg_temp.assert(pg_temp.denied('resolve',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001","status":"cancelled"}'),'cancelling still requires MFA');
SELECT pg_temp.identity(1,'aal2',301);
SELECT public.organisation_banking('request','10000000-0000-0000-0000-000000000001',(SELECT data FROM payout_input));
SELECT pg_temp.identity(1);
SELECT pg_temp.assert(pg_temp.denied('request','10000000-0000-0000-0000-000000000001',jsonb_build_object('event_id',1,'amount',400,'request_id','20000000-0000-0000-0000-000000000002','expected_version',(SELECT summary->>'version' FROM bank_summary))),'duplicate pending request denied');
SELECT pg_temp.assert(pg_temp.denied('reveal',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001"}'),'owner cannot reveal full banking');
SELECT pg_temp.assert(pg_temp.denied('list_payouts',NULL),'owner cannot list the platform payout queue');
SELECT pg_temp.assert(pg_temp.denied('approve',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001"}'),'owner cannot approve a payout');
SELECT pg_temp.assert(pg_temp.denied('settle',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001","amount":480.25}'),'owner cannot settle a payout');
SELECT pg_temp.assert(NOT (public.organisation_banking('notification',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001"}') ? 'account_number'),'email metadata has no banking');
CREATE TEMP TABLE previous_bank_version AS SELECT pg_temp.saved_account_version() AS data;
UPDATE bank_summary SET summary=public.organisation_banking('save','10000000-0000-0000-0000-000000000001',jsonb_build_object('expected_version',summary->>'version','bank_name','Replacement Bank','account_holder','New Holder','account_number','999987654321','branch_code','009876','account_type','savings'));
SELECT pg_temp.assert((public.organisation_banking('list','10000000-0000-0000-0000-000000000001')->'requests'->0->>'account_changed')='true','replacement marks existing snapshot');
SELECT pg_temp.identity(4,'aal2',301);
SELECT pg_temp.assert(pg_temp.denied('reveal',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001"}'),'super admin also needs fresh MFA');
SELECT pg_temp.assert(pg_temp.denied('approve',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001"}'),'approval requires fresh MFA');
SELECT pg_temp.assert(
    (public.organisation_banking('list_payouts')->'requests'->0) @>
    '{"status":"pending","organisation_name":"Test organisation","event_name":"Test event","amount":500}'::jsonb
      AND (public.organisation_banking('list_payouts','10000000-0000-0000-0000-000000000002')->'requests')='[]'::jsonb,
    'super admin can list masked payout stages without a fresh challenge and scope the view to one organisation'
);
SELECT pg_temp.identity(4);
SELECT pg_temp.assert((public.organisation_banking('reveal',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001"}')->>'account_number')='000123456789','snapshot remains original including leading zeros');
SELECT pg_temp.assert(pg_temp.denied('settle',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001","amount":480.25}'),'settlement requires approval');
SELECT pg_temp.assert(pg_temp.denied('resolve',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001","status":"paid"}'),'old mark-paid action cannot skip approval');
SELECT pg_temp.assert(
    public.organisation_banking('approve',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001"}') @>
    '{"request_id":"20000000-0000-0000-0000-000000000001","status":"approved"}'::jsonb,
    'approval is recorded against the request'
);
SELECT public.organisation_banking('approve',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001"}');
RESET ROLE;
SELECT pg_temp.assert((SELECT organiser_interim_payments IS NULL FROM public.calendar WHERE id=1),'approval does not record a payment');
SET LOCAL ROLE authenticated;
SELECT pg_temp.identity(1,'aal1');
SELECT pg_temp.assert(pg_temp.denied('notification',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001"}'),'requester cannot notify after approval');
SELECT pg_temp.assert(
    (public.organisation_banking('list','10000000-0000-0000-0000-000000000001')->'requests'->0) @>
    '{"status":"approved","amount":500,"paid_amount":null}'::jsonb,
    'organisation owner can see an approved payout before settlement'
);
SELECT pg_temp.assert(pg_temp.denied('request','10000000-0000-0000-0000-000000000001',
    jsonb_build_object('event_id',1,'amount',400,'request_id','20000000-0000-0000-0000-000000000002',
        'expected_version',(SELECT summary->>'version' FROM bank_summary))),'approved payout prevents a duplicate request');
SELECT pg_temp.identity(4,'aal2',301);
SELECT pg_temp.assert(pg_temp.denied('settle',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001","amount":480.25}'),'settlement requires fresh MFA');
SELECT pg_temp.identity(4);
SELECT pg_temp.assert((public.organisation_banking('reveal',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001"}')->>'account_number')='000123456789','approved payout retains the original snapshot');
SELECT pg_temp.assert(pg_temp.denied('resolve',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001","status":"paid"}'),'old mark-paid action cannot omit actual amount');
SELECT pg_temp.assert(pg_temp.denied('settle',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001"}'),'settlement requires the amount paid');
SELECT pg_temp.assert(pg_temp.denied('settle',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001","amount":480.251}'),'fractional cents are invalid');
RESET ROLE;
UPDATE public.calendar SET organiser_interim_payments='[{"id":"20000000-0000-0000-0000-000000000001","amount":490}]' WHERE id=1;
SET LOCAL ROLE authenticated;
SELECT pg_temp.assert(pg_temp.denied('settle',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001","amount":480.25}'),'a mismatched linked ledger row blocks settlement');
SELECT pg_temp.assert(
    (public.organisation_banking('list_payouts')->'requests'->0->>'status')='approved',
    'blocked settlement leaves the payout approved'
);
RESET ROLE;
UPDATE public.calendar SET organiser_interim_payments=NULL WHERE id=1;
SET LOCAL ROLE authenticated;
SELECT pg_temp.assert(
    public.organisation_banking('settle',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001","amount":480.25}') @>
    '{"request_id":"20000000-0000-0000-0000-000000000001","status":"paid","paid_amount":480.25,
      "interim_payments":[{"request_id":"20000000-0000-0000-0000-000000000001","amount":480.25}]}'::jsonb,
    'settlement records the amount paid on the request and the ledger'
);
SELECT public.organisation_banking('settle',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001","amount":480.25}');
SELECT pg_temp.assert(pg_temp.denied('settle',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001","amount":490}'),'a retry may not overwrite the settled amount');
SELECT pg_temp.assert(
    (public.organisation_banking('list_payouts')->'requests'->0) @> '{"status":"paid","amount":500,"paid_amount":480.25}'::jsonb
      AND public.organisation_banking('list_payouts')->'requests'->0->>'resolved_at' IS NOT NULL,
    'settled row preserves the original requested amount and settlement date'
);
SELECT pg_temp.assert(pg_temp.denied('reveal',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001"}'),'paid request cannot reveal');
SELECT pg_temp.assert(pg_temp.denied('reveal_saved_account','10000000-0000-0000-0000-000000000001',(SELECT data FROM previous_bank_version)),'account replacement invalidates the previous version for reveal');
SELECT pg_temp.assert(
    (public.organisation_banking('reveal_saved_account','10000000-0000-0000-0000-000000000001',pg_temp.saved_account_version())->>'account_number')='999987654321',
    'super admin can view the current saved account after a payout is paid'
);
SELECT pg_temp.assert(pg_temp.denied('resolve',NULL,'{"request_id":"20000000-0000-0000-0000-000000000001","status":"paid"}'),'repeat payment recording denied');
SELECT pg_temp.identity(6,'aal1');
SELECT public.organisation_banking('request','10000000-0000-0000-0000-000000000001',jsonb_build_object(
    'event_id',1,'amount',400,'request_id','20000000-0000-0000-0000-000000000002','expected_version',(SELECT summary->>'version' FROM bank_summary)));
SELECT pg_temp.assert(public.organisation_banking('notification',NULL,'{"request_id":"20000000-0000-0000-0000-000000000002"}')->>'eventId'='1',
    'an admin without an authenticator can submit and notify 4M');
SELECT pg_temp.identity(4);
SELECT public.organisation_banking('approve',NULL,'{"request_id":"20000000-0000-0000-0000-000000000002"}');
SELECT pg_temp.assert(public.organisation_banking('resolve',NULL,'{"request_id":"20000000-0000-0000-0000-000000000002","status":"cancelled"}') @>
    '{"status":"cancelled","paid_amount":null}'::jsonb,'approved payout can be cancelled without recording payment');
SELECT pg_temp.assert(pg_temp.denied('settle',NULL,'{"request_id":"20000000-0000-0000-0000-000000000002","amount":400}'),'cancelled payout cannot be settled');
SELECT pg_temp.identity(1);
SELECT public.organisation_banking('remove','10000000-0000-0000-0000-000000000001',jsonb_build_object('expected_version',(SELECT summary->>'version' FROM bank_summary)));
SELECT pg_temp.assert(pg_temp.denied('request','10000000-0000-0000-0000-000000000001','{"event_id":1,"amount":500,"request_id":"20000000-0000-0000-0000-000000000003"}'),'request without saved bank denied');
RESET ROLE;
SELECT pg_temp.assert((SELECT jsonb_array_length(organiser_interim_payments)=1 AND (organiser_interim_payments->0->>'amount')::numeric=480.25 FROM public.calendar WHERE id=1),'manual payment ledger updated exactly once');
SELECT pg_temp.assert((SELECT count(*)=2 FROM banking_private.payout_requests),'retry is idempotent');
SELECT pg_temp.assert((SELECT bool_and(position('000123456789' in encode(encrypted_details,'escape'))=0) FROM banking_private.payout_requests),'ciphertext has no plaintext account number');
SELECT pg_temp.assert((SELECT count(*)=13 FROM banking_private.audit),'all sensitive actions audited exactly once');
UPDATE auth.mfa_factors SET status='unverified' WHERE user_id='00000000-0000-0000-0000-000000000001';
SET LOCAL ROLE authenticated;
SELECT pg_temp.identity(1);
SELECT pg_temp.assert(pg_temp.denied('save','10000000-0000-0000-0000-000000000001'),'revoked MFA factor denied');
RESET ROLE;
DELETE FROM auth.sessions WHERE user_id='00000000-0000-0000-0000-000000000001';
SET LOCAL ROLE authenticated;
SELECT pg_temp.identity(1);
SELECT pg_temp.assert(pg_temp.denied('summary','10000000-0000-0000-0000-000000000001'),'revoked session denied');
RESET ROLE;
DELETE FROM public.organisations WHERE id='10000000-0000-0000-0000-000000000001';
SELECT pg_temp.assert((SELECT count(*)=0 FROM banking_private.payout_requests),'hard-deleting an organisation removes confidential snapshots');
ROLLBACK;
SELECT 'Banking security integration tests passed' AS result;
