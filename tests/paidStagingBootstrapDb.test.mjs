import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

const version = spawnSync('psql', ['--version'], { encoding: 'utf8' }).stdout;
const available = Number(version?.match(/([0-9]+)\./)?.[1]) >= 16 && ['initdb', 'pg_ctl', 'createdb', 'psql'].every(command =>
    spawnSync(command, ['--version'], { stdio: 'ignore' }).status === 0);
const database = 'fourm_paid_staging_fixture_test';
const bootstrap = 'scripts/tournament-rehearsal/bootstrap-paid-staging-prerequisites.sql';
const shape = 'tests/tournament/paid-staging-bootstrap-schema.sql';

test('the paid Staging bootstrap is safe to retry and leaves all existing data intact', {
    skip: available ? false : 'Put PostgreSQL 16 or newer server tools on PATH to run the disposable fixture',
}, () => {
    const socket = mkdtempSync(join(tmpdir(), '4m-gold-'));
    const storage = join(socket, 'db');
    const env = { PATH: process.env.PATH, LC_ALL: 'C' };
    const disposable = { ...env, PGOPTIONS: '-c fourm.disposable_fixture=on' };
    const checked = (command, args, options = {}) => {
        const result = spawnSync(command, args, { env, encoding: 'utf8', timeout: 30000, ...options });
        if (result.status !== 0) throw new Error(result.stderr || result.error?.message || command + ' failed');
        return result.stdout.trim();
    };
    const psql = ['-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-h', socket, '-p', '5432'];
    const sql = query => checked('psql', [...psql, '-d', database, '-c', query]);
    const apply = ({ run = 'fixture', day = '2199-05-08', target = database, opts = disposable } = {}) =>
        JSON.parse(checked('psql', [...psql, '-d', target, '-v', 'paid_run=' + run, '-v', 'paid_day=' + day,
            '-f', bootstrap], { env: opts }));
    const snapshot = (where = {}) => sql(`
      select jsonb_build_object(
        'calendar', (select jsonb_agg(jsonb_build_array(c.xmin::text, to_jsonb(c)) order by id) from public.calendar c),
        'seasons', (select jsonb_agg(jsonb_build_array(s.xmin::text, to_jsonb(s)) order by year)
          from public.license_seasons s where ${where.season ?? 'true'}),
        'tiers', (select jsonb_agg(jsonb_build_array(t.xmin::text, to_jsonb(t)) order by code)
          from public.ranking_tiers t where ${where.tier ?? 'true'}),
        'points', (select jsonb_agg(jsonb_build_array(p.xmin::text, to_jsonb(p)) order by t.code, category, round_code)
          from public.ranking_points_table p join public.ranking_tiers t on p.tier_id = t.id where ${where.points ?? 'true'})
      )`);
    const rejectWithoutChanges = (options, expected) => {
        const before = snapshot();
        assert.throws(() => apply(options), expected);
        assert.equal(snapshot(), before);
    };
    const goldRules = () => JSON.parse(sql(`
      select jsonb_agg(jsonb_build_array(round_code, round_label, points, p.display_order) order by p.display_order)
      from public.ranking_points_table p join public.ranking_tiers t on p.tier_id = t.id
      where t.code = 'gold' and category = 1`));
    const receipt = { year: 2199, tier: 'gold', category: 1, createdSeason: true, createdTier: true, createdRules: 6, rules: 6 };
    let started = false;
    try {
        checked('initdb', ['-D', storage, '-A', 'trust', '--no-instructions', '--encoding=UTF8']);
        checked('pg_ctl', ['-D', storage, '-l', join(socket, 'server.log'), '-o', "-k " + socket + " -h ''", '-w', 'start']);
        started = true;
        checked('createdb', ['-h', socket, database]);
        const ranking = readFileSync('supabase/migrations/20260819_native_ranking_foundation.sql', 'utf8');
        for (const table of ['ranking_tiers', 'ranking_points_table']) {
            sql(ranking.match(new RegExp('CREATE TABLE IF NOT EXISTS public\\.' + table + ' \\([\\s\\S]*?\\n\\);'))[0]);
        }
        checked('psql', [...psql, '-d', database, '-f', shape]);
        const officialGold = [...ranking.matchAll(/\('gold',1,'([^']+)','([^']+)',(\d+),(\d+)\)/g)]
            .map(([, round, label, points, order]) => [round, label, Number(points), Number(order)]);
        const archive = { season: 'year = 2026', tier: "code = 'bronze'", points: "t.code = 'bronze'" };
        const before = snapshot(archive);

        rejectWithoutChanges({ target: 'postgres' }, /verified isolated 4M Staging database/);
        rejectWithoutChanges({ opts: env }, /verified isolated 4M Staging database/);
        rejectWithoutChanges({ run: 'Production / Event' }, /Choose a fictional run and playing day/);
        rejectWithoutChanges({ day: '2199-5-08' }, /Choose a fictional run and playing day/);
        rejectWithoutChanges({ day: '2201-01-01' }, /open registration window/);

        sql('alter function private.tm_staging_opt_in_scorer(bigint) rename to unavailable_scorer');
        rejectWithoutChanges({}, /Install the checked draw, scorer, finish and paid checkout/);
        sql('alter function private.unavailable_scorer(bigint) rename to tm_staging_opt_in_scorer');
        sql("alter table public.calendar drop column paystack_subaccount_checkout");
        rejectWithoutChanges({}, /Install the checked draw, scorer, finish and paid checkout/);
        sql('alter table public.calendar add column paystack_subaccount_checkout boolean not null default false');

        sql(`
          create function public.touch_fixture_archive() returns trigger language plpgsql as $$
          begin update public.calendar set event_name = 'Unexpected change' where id = 514; return new; end $$;
          create trigger unexpected_insert before insert on public.license_seasons
            for each row execute function public.touch_fixture_archive()`);
        rejectWithoutChanges({}, /Review the licence or points INSERT hooks/);
        sql(`
          drop trigger unexpected_insert on public.license_seasons;
          create rule unexpected_insert as on insert to public.ranking_points_table
            do also update public.calendar set event_name = 'Unexpected change' where id = 514`);
        rejectWithoutChanges({}, /Review the licence or points INSERT hooks/);
        sql('drop rule unexpected_insert on public.ranking_points_table');

        assert.deepEqual(apply(), receipt);
        assert.deepEqual(goldRules(), officialGold);
        assert.equal(sql(`select price = 250 and renewal_price = 200 and not sales_open and archived_at is null
          and coverage_starts_on = '2199-01-01' from public.license_seasons where year = 2199`), 't');
        assert.equal(snapshot(archive), before);
        const completed = snapshot();
        const reusedReceipt = { ...receipt, createdSeason: false, createdTier: false, createdRules: 0 };
        assert.deepEqual(apply(), reusedReceipt);
        assert.equal(snapshot(), completed);

        const goldCategoryOne = "tier_id = (select id from public.ranking_tiers where code = 'gold') and category = 1";
        sql(`
          delete from public.ranking_points_table where ${goldCategoryOne} and round_code = 'r32';
          insert into public.ranking_points_table (tier_id, category, round_code, round_label, points, display_order)
          select id, 2, 'winner', 'Category 2 winner', 300, 1 from public.ranking_tiers where code = 'gold'`);
        const preserved = { points: "not (t.code = 'gold' and p.category = 1 and p.round_code = 'r32')" };
        const partial = snapshot(preserved);
        assert.deepEqual(apply(), { ...reusedReceipt, createdRules: 1 });
        assert.deepEqual(goldRules(), officialGold);
        assert.equal(snapshot(preserved), partial);

        sql(`update public.ranking_points_table set points = 601 where ${goldCategoryOne} and round_code = 'finalist'`);
        rejectWithoutChanges({ day: '2198-05-08' }, /Gold category 1 points conflict/);
        sql(`update public.ranking_points_table set points = 600 where ${goldCategoryOne} and round_code = 'finalist'`);
        sql(`
          insert into public.ranking_points_table (tier_id, category, round_code, round_label, points, display_order)
          select id, 1, 'unofficial', 'Unofficial', 1, 7 from public.ranking_tiers where code = 'gold'`);
        rejectWithoutChanges({ day: '2198-05-08' }, /Gold category 1 points conflict/);
        sql(`delete from public.ranking_points_table where ${goldCategoryOne} and round_code = 'unofficial'`);
        sql(`update public.license_seasons set sales_open = true where year = 2199`);
        rejectWithoutChanges({}, /licence season conflicts/);
        sql(`update public.license_seasons set sales_open = false where year = 2199`);
        sql(`update public.ranking_tiers set is_active = false where code = 'gold'`);
        rejectWithoutChanges({ day: '2198-05-08' }, /Gold tier conflicts/);
        assert.equal(snapshot(archive), before);
    } finally {
        if (started) checked('pg_ctl', ['-D', storage, '-m', 'fast', '-w', 'stop']);
        rmSync(socket, { recursive: true, force: true });
    }
});
