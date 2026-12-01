import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { nationalsScaleSql } from './nationals-scale.mjs';
import { rankGroupQualifiers } from '../../src/utils/drawQualification.js';
import { generateRankedElimination } from '../../src/pages/admin-preview/tournament/utils/tournament/draws.js';
import { sampleTournament } from '../../sandbox/tournament-manager/data.js';
import { generateTournamentSchedule } from '../../src/utils/tournament/scheduling.js';
import { generateDivisionDraw, generateElimination } from '../../src/utils/tournament/draws.js';
const d=sampleTournament(), p=generateTournamentSchedule(d,d.settings);
const q=x=>x==null?'NULL':"'"+String(typeof x==='object'?JSON.stringify(x):x).replaceAll("'","''")+"'";
const sql=[];
const insert=(table,rows,keys)=>rows.forEach(r=>sql.push(`INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map(k=>q(r[k])).join(',')});`));
insert('auth.users',[{id:'00000000-0000-4000-8000-000000000001',email:'admin@example.test'},{id:'00000000-0000-4000-8000-000000000002',email:'results@example.test'},{id:'00000000-0000-4000-8000-000000000003',email:'outsider@example.test'}],['id','email']);
insert('calendar',[d.event],['id','event_name','start_date','end_date','venue','is_manual']);
insert('tournament_divisions',d.divisions,['id','event_id','name','sort_order','is_active']);
insert('players',d.players,['id','name','email','license_type','points']);
const fixtureSeason = Number(d.event.start_date.slice(0, 4));
insert('annual_licenses', d.players.filter(player => player.license_type === 'full').map(player => ({
    player_id: player.id, season_year: fixtureSeason, valid_from: fixtureSeason + '-01-01',
})), ['player_id', 'season_year', 'valid_from']);
insert('event_registrations',d.registrations,['id','event_id','division_id','full_name','email','partner_name','partner_email','payment_status','status']);
insert('event_play_days',d.playDays.map(x=>({...x,event_id:d.event.id})),['id','event_id','play_date','start_time','end_time','courts_count','minimum_break_minutes','match_duration_minutes','is_active']);
insert('draws',d.draws,['id','event_id','division_id','draw_kind','format','status','scoring_rules']);
insert('draw_entries',d.entries,['id','draw_id','source_registration_id','team_name','player_one_name','player_two_name','player_one_id','player_two_id','snapshot','seed_number']);
insert('draw_matches',d.matches,['id','draw_id','stage','round_code','round_label','round_number','bracket_position','entry_one_id','entry_two_id','winner_entry_id','status','result_type']);
for (const m of d.matches) sql.push(`UPDATE draw_matches SET winner_to_match_id=${q(m.winner_to_match_id)},winner_to_slot=${q(m.winner_to_slot)} WHERE id=${q(m.id)};`);
sql.push(`SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false);`);
sql.push(`SELECT tm_set_access(${d.event.id},'results@example.test',ARRAY['results']);`);
sql.push(`SELECT tm_snapshot(${d.event.id}) IS NOT NULL AS snapshot_ok;`);
sql.push(`SELECT tm_save_schedule(${d.event.id},0,tm_source_fingerprint(${d.event.id}),${q(p.assignments)}::jsonb,${q(p.fixtures)}::jsonb,${q(p.settings)}::jsonb)->>'revision' AS draft_revision;`);
sql.push(`DO $$ BEGIN IF EXISTS(SELECT 1 FROM draw_matches WHERE scheduled_start IS NOT NULL) THEN RAISE EXCEPTION 'Private draft leaked'; END IF; END $$;`);
sql.push(`SELECT tm_publish_schedule(${d.event.id},1);`);
sql.push(`DO $$ BEGIN IF (SELECT count(*) FROM draw_matches WHERE scheduled_start IS NOT NULL)<>21 THEN RAISE EXCEPTION 'Incomplete publication'; END IF; END $$;`);
const f=d.matches.find(m=>m.entry_one_id&&m.entry_two_id);
sql.push(`SET ROLE authenticated; SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000002',false);`);
sql.push(`DO $$ DECLARE s jsonb; BEGIN s:=tm_snapshot(${d.event.id}); IF s->'registrations'<>'[]'::jsonb OR s->'confirmations'<>'[]'::jsonb OR s->'schedule'<>'null'::jsonb OR EXISTS(SELECT 1 FROM jsonb_array_elements(s->'entries') e WHERE e?'seed_number' OR e?'snapshot') THEN RAISE EXCEPTION 'Results operator data leak'; END IF; END $$;`);
sql.push(`SELECT pg_temp.expect_denied('SELECT tm_publish_schedule(${d.event.id},1)'); SELECT pg_temp.expect_denied('SELECT tm_set_access(${d.event.id},''outsider@example.test'',ARRAY[''access''])');`);
sql.push(`SELECT tm_record_result(${d.event.id},${q(f.id)},(SELECT updated_at FROM draw_matches WHERE id=${q(f.id)}),' {"kind":"live"}'::jsonb);`);
sql.push(`SELECT tm_record_result(${d.event.id},${q(f.id)},(SELECT updated_at FROM draw_matches WHERE id=${q(f.id)}),${q({kind:'played',winner:f.entry_one_id,sets:[[6,3],[6,4]]})}::jsonb);`);
sql.push(`SELECT pg_temp.expect_denied(${q(`SELECT tm_record_result(${d.event.id},${q(f.id)},(SELECT updated_at FROM draw_matches WHERE id=${q(f.id)}),${q({kind:'walkover',winner:f.entry_two_id,reason:'correction'})}::jsonb)`)});`);
sql.push(`SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000003',false); SELECT pg_temp.expect_denied('SELECT tm_snapshot(${d.event.id})'); RESET ROLE;`);
sql.push(`DO $$ BEGIN IF NOT EXISTS(SELECT 1 FROM draw_matches WHERE id=${q(f.winner_to_match_id)} AND (entry_one_id=${q(f.entry_one_id)} OR entry_two_id=${q(f.entry_one_id)})) THEN RAISE EXCEPTION 'Winner did not advance'; END IF; END $$;`);
// Exercise real player/format/seed confirmation and private draw persistence on a draft division.
const v=d.divisions[1],c=d.confirmations[1];
sql.push(`SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000001',false); UPDATE draws SET status='draft' WHERE division_id=${q(v.id)}; UPDATE draw_matches SET scheduled_start=NULL,scheduled_end=NULL,status='pending' WHERE draw_id=${q(d.draws[1].id)};`);
const editRow=d.registrations.find(r=>r.division_id===v.id);
sql.push(`SELECT tm_save_registration(${d.event.id},${q(v.id)},${q(editRow.id)},${q(editRow)},(SELECT md5(to_jsonb(r)::text) FROM event_registrations r WHERE id=${q(editRow.id)})); SELECT tm_save_division(${d.event.id},NULL,'Inactive test division',false);`);
sql.push(`SELECT tm_confirm(${d.event.id},${q(v.id)},'players','{"excluded":[],"exceptions":{}}',0); SELECT tm_confirm(${d.event.id},${q(v.id)},'format',${q(c.configuration)},1); SELECT tm_confirm(${d.event.id},${q(v.id)},'seeds',${q({seeds:c.review.seeds})},2);`);
const draft=generateDivisionDraw(d,v.id,c.configuration,c.review);
sql.push(`SELECT tm_save_draw(${d.event.id},${q(v.id)},3,${q(draft)}); SELECT tm_publish_draw(${d.event.id},${q(d.draws[1].id)},(SELECT updated_at FROM draws WHERE id=${q(d.draws[1].id)}));`);
// Group standings, qualifier materialisation, and preservation of reserved court slots.
const gd=structuredClone(d), draw=gd.draws[1];
const config={...c.configuration,format:'group_knockout',groups:2,advancers:2};
const groupDraft=generateDivisionDraw(gd,v.id,config,c.review);
Object.assign(draw,{format:'group_knockout',group_count:2,advancers_per_group:2,scoring_rules:config});
gd.divisions=gd.divisions.map(x=>({...x,is_active:x.id===v.id}));
gd.draws=[draw];gd.matches=groupDraft.matches.map(m=>({...m,draw_id:draw.id}));gd.entries=groupDraft.entries.map(e=>({...e,draw_id:draw.id}));
const groupPlan=generateTournamentSchedule(gd,gd.settings);
sql.push(`UPDATE draws SET status='draft' WHERE id=${q(draw.id)}; SELECT tm_confirm(${d.event.id},${q(v.id)},'format',${q(config)},3); SELECT tm_confirm(${d.event.id},${q(v.id)},'seeds',${q({seeds:c.review.seeds})},4); SELECT tm_save_draw(${d.event.id},${q(v.id)},5,${q(groupDraft)});`);
sql.push(`UPDATE tournament_divisions SET is_active=(id=${q(v.id)}); DELETE FROM tournament_schedules; SELECT tm_save_schedule(${d.event.id},0,tm_source_fingerprint(${d.event.id}),${q(groupPlan.assignments)},${q(groupPlan.fixtures)},${q(groupPlan.settings)})->>'revision'; SELECT tm_publish_draw(${d.event.id},${q(draw.id)},(SELECT updated_at FROM draws WHERE id=${q(draw.id)})); SELECT tm_publish_schedule(${d.event.id},1);`);
for(const m of gd.matches) {
 const one=gd.entries.find(e=>e.id===m.entry_one_id),two=gd.entries.find(e=>e.id===m.entry_two_id),winner=one.seed_number<two.seed_number?one:two;
 m.status='completed';m.winner_entry_id=winner.id;
 sql.push(`SELECT tm_record_result(${d.event.id},${q(m.id)},(SELECT updated_at FROM draw_matches WHERE id=${q(m.id)}),${q({kind:'played',winner:winner.id,sets:winner===one?[[6,0],[6,0]]:[[0,6],[0,6]]})});`);
}
gd.standings=groupDraft.groups.flatMap(g=>gd.entries.filter(e=>e.group_id===g.id).sort((a,b)=>a.seed_number-b.seed_number).map((e,i)=>({draw_id:draw.id,group_id:g.id,entry_id:e.id,position:i+1,requires_manual_resolution:false})));
const elimination=generateElimination(gd,draw);
sql.push(`SELECT tm_qualify(${d.event.id},${q(draw.id)},(SELECT updated_at FROM draws WHERE id=${q(draw.id)}),${q(elimination)}); DO $$ BEGIN IF (SELECT count(*) FROM draw_matches WHERE draw_id=${q(draw.id)} AND stage='knockout' AND scheduled_start IS NOT NULL)<>3 THEN RAISE EXCEPTION 'Reserved elimination slots were lost'; END IF; END $$;`);
sql.push("SELECT 'Tournament integration assertions passed' AS result;");
// The deployed native JS implementation serves as the independent reference
// for the SQL ranking calculator. Use unequal groups and a custom lots tie.
const hostId = number => '71110000-0000-4000-8000-' + String(number).padStart(12, '0');
sql.push('CREATE TEMPORARY TABLE ranked_fixture_reference(mode text PRIMARY KEY,payload jsonb);');
for (const example of [
    { mode: 'all', drawNumber: 310, offset: 1000 },
    { mode: 'best_placed', drawNumber: 311, offset: 2000 },
]) {
    const drawId = hostId(example.drawNumber);
    const id = number => hostId(example.offset + number);
    const groups = ['Large group', 'Small group'].map((name, index) => ({ id: id(index + 1), name }));
    const entries = [1, 2, 3, 4, 5].map((n, index) => ({
        id: id(10 + n), draw_id: drawId, group_id: groups[n < 4 ? 0 : 1].id,
        team_name: 'Team ' + n, seed_number: n,
    }));
    const matches = [[1, 2, 6, 1], [1, 3, 6, 2], [2, 3, 6, 0], [4, 5, 6, 4]].map(([one, two], index) => ({
        id: id(31 + index), draw_id: drawId, group_id: groups[one < 4 ? 0 : 1].id,
        entry_one_id: entries[one - 1].id, entry_two_id: entries[two - 1].id,
        winner_entry_id: entries[one - 1].id, status: index === 1 ? 'retired' : 'completed',
        result_summary: index === 1 ? [2, 0] : null,
    }));
    const matchSets = [[6,1],[6,2],[6,0],[6,4]].map(([one,two],index) => ({
        match_id: matches[index].id, set_number:1, entry_one_games:one, entry_two_games:two,
    }));
    const input = { ...example, drawId, groups, entries, matches, matchSets, places: 1, extras: 1 };
    const ranked = rankGroupQualifiers(input);
    const lotRules = ['won','unsupported','won','draw'];
    const lotOrdered = rankGroupQualifiers({ ...input, rules: lotRules }).advancing.map(row=>row.id);
    const bracket = generateRankedElimination(ranked.advancing, { id: drawId, scoring_rules: {} });
    const payload = { drawId, groups, entries, matches, matchSets, lotRules, lotOrdered, bracket,
        ranked: ranked.advancing.map(row=>row.id) };
    if (example.mode === 'best_placed') {
        const entryIds = [id(12)];
        const overridden = rankGroupQualifiers({ ...input, overrideIds: entryIds });
        const placementDividers = rankGroupQualifiers({ ...input, extras: 2 }).advancing;
        payload.finishingPlaces = {
            ranked: placementDividers.map(row => row.id),
            bracket: generateRankedElimination(placementDividers, {
                id: drawId, scoring_rules: { plate_mode: 'double', playoff_mode: 'top4' },
            }),
        };
        payload.override = {
            ranked: overridden.advancing.map(row => row.id),
            bracket: generateRankedElimination(overridden.advancing, { id: drawId, scoring_rules: {} }),
            request: { candidate_ids: ranked.comparison.map(row => row.entry_id), entry_ids: entryIds, reason: '  Checked with both group referees  ' },
        };
    }
    sql.push(`INSERT INTO ranked_fixture_reference VALUES (${q(example.mode)},${q(payload)});`);
}
sql.push('create temporary table finishing_place_reference(teams integer, plate jsonb, playoff text, qualifies uuid[], bracket jsonb);');
for (const count of [2, 3, 4, 5, 8, 9, 16, 17, 32]) {
    const qualifiers = Array.from({ length: count }, (_, i) => ({ id: hostId(4000 + i), seed_number: i + 1 }));
    const modes = ['none', 'double', 'triple', 'all', [], ['places_3_4'], ['places_7_8', 'places_13_16']];
    for (const plate of modes) for (const playoff of count < 5 ? ['none','top4'] : ['none','top4','top8']) {
        const matches = generateRankedElimination(qualifiers, { scoring_rules: { plate_mode: plate, playoff_mode: playoff } });
        const ids = 'array[' + qualifiers.map(row => q(row.id) + '::uuid').join(',') + ']';
        sql.push(`INSERT INTO finishing_place_reference VALUES (${count},${q(JSON.stringify(plate))},${q(playoff)},${ids},${q(matches)});`);
    }
}
// Publish each replay as one file so a concurrent psql run cannot read parts
// of two independently generated brackets.
function writeSqlFixture(path, contents) {
    const pendingPath = path + '.' + process.pid + '.tmp';
    try {
        writeFileSync(pendingPath, contents);
        renameSync(pendingPath, path);
    } finally {
        rmSync(pendingPath, { force: true });
    }
}

const nationals = nationalsScaleSql();
writeSqlFixture('tests/tournament/fixtures.generated.sql', sql.join('\n') + '\n');
writeSqlFixture('tests/tournament/nationals.generated.sql', nationals + '\n');
