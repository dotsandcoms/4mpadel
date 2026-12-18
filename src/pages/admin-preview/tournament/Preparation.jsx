import { useAdminMobile } from '../useAdminMobile';
import RecordTable from '../RecordTable.jsx';
import { useTableSort } from '../useTableSort.jsx';
import SearchableDropdown from '../../../components/SearchableDropdown';
import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Users, ChevronRight, ArrowUp, ArrowDown, Download } from 'lucide-react';
import { NATIVE_SAPA_SEED_SOURCES, nativeSapaSeedCategory } from '../competition/sapa-main-ranking-edition.ts';
import HostRotationSchedule from './HostRotationSchedule';
import HostRotationResults from './HostRotationResults';
import HostGroupQualification from './HostGroupQualification';
import { GroupTieReview } from './GroupTieReview.jsx';
import { GroupReopening } from './GroupReopening.jsx';
import UnstartedDrawReopening from './UnstartedDrawReopening.jsx';
import { TournamentDrawPublication } from '../DrawPublication.jsx';
import DrawBracketPreview from './DrawBracketPreview';
import AdminPlayerProfileModal from './PlayerProfile';
import RegistrationLicenseBadge from './RegistrationLicenseBadge';
import { formatRegistrationLicenseLabel } from './utils/registrationLicense';
import { firstRoundDrawSlots } from '../../../utils/drawPreviewEditing.js';
import { validCourtNumbers, venueCourts } from '../../../utils/timedRoundRobin.js';
import { changeCompetitionFormat, isTimedRoundRobin, matchFormatLabel } from '../../../utils/matchFormat.js';
import { MatchFormatField, RoundFormatFields } from '../../../components/admin/MatchFormatFields.jsx';
import { nextPowerOfTwo } from '../../../utils/nativeDrawGenerator.admin.js';
import { qualificationRuleLabels, qualificationRules, qualificationSize } from '../../../utils/drawQualification.admin.js';
import { placementRangeOptions, backDrawExplanation } from '../../../utils/drawBackplates.admin.js';
import { downloadDivisionList } from './utils/tournament/exports';
import { FORMATS, needsFreshDraw, PUBLISHED, tournamentWorkflow } from './utils/tournament/workflow';
import { canOpenGroupQualification, divisionEntries, generateDivisionDraw, moveDivisionPreviewMatch, swapDivisionPreviewPositions } from './utils/tournament/draws';
import { listRankingCategories } from './utils/playerRankingSelection';
import { registrationIssues, registrationPaymentCovered, tournamentDivisionRequiresLicence } from './utils/drawPlayerReview';
import { tournamentDivisionColors as divisionColorMap } from './utils/tournament/colors';
import { addTournamentEntryHref, isTournamentEntryOpen, manageTournamentEntryHref } from '../hostTournamentEntries.js';

function EntryLicenceBadges({ entry, eventId, profiles }) {
    const badge = email => <RegistrationLicenseBadge
        license={formatRegistrationLicenseLabel(email, eventId, profiles.get(email?.trim().toLowerCase()))} />;
    return <div className="tm-entry-licences">
        <div><span className="muted">Player</span>{badge(entry.email)}</div>
        {(entry.partner_name || entry.partner_email) && <div><span className="muted">Partner</span>{badge(entry.partner_email)}</div>}
    </div>;
}

const nativeEditionDate = new Intl.DateTimeFormat('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const formatSeedEditionDate = date => nativeEditionDate.format(new Date(date));
const nativeEditionLabel = category => category === 'women' ? '4M SAPA Main · Women' : '4M SAPA Main · Men';
const nativeEntryLabels = { unranked: 'Unranked', unmatched: 'Profile not matched', ambiguous: 'Multiple profile matches' };
const platformPlayersNeedReview = error => error?.cause?.details === 'TM_NATIVE_SEED_PLAYER_REVIEW_REQUIRED';
const reviewPlayersMessage = canReviewPlayers => canReviewPlayers
    ? 'Confirm the player list again so the 4M edition uses the current entries and licence checks.'
    : 'An operator with Players access must confirm the current entries and licence checks.';

function clearNativeSeeding(review) {
    const { native_seeding: _nativeSeeding, ...working } = review;
    return { ...working, seeds: [] };
}

export default function Preparation({ data, workspace, selectedDivision, client, act, busy, saving, error, go, hostEvent }) {
    const mobile = useAdminMobile();
    const divisionId = selectedDivision || data.divisions[0]?.id || '';
    const selectDivision = id => { if (selectedDivision !== id) go(workspace, id); };
    const division = data.divisions.find(d => d.id === divisionId);
    const confirmation = data.confirmations.find(c => c.division_id === divisionId);
    const draw = data.draws.find(d => d.division_id === divisionId && d.draw_kind === 'main');
    const colours = divisionColorMap(data.divisions, data.settings.divisionColors);
    const [editingDivision, setEditingDivision] = useState(Boolean(selectedDivision));
    const [reopenedDrawId, setReopenedDrawId] = useState(null);
    const panelKey = [workspace, data.event.id, divisionId, confirmation?.revision, confirmation?.players_valid, draw?._review_token || draw?.updated_at].join(':');
    const panel = division && <DivisionPanel key={panelKey} {...{ data, workspace, division, confirmation, draw, client, act, busy, saving, error, go, hostEvent }}
        reopenedDrawId={reopenedDrawId} onDrawReopened={setReopenedDrawId} />;
    return <div className="tm-stack">
        <div className="tm-between"><div><h2>{({ players: 'Players', divisions: 'Classes / Divisions', draws: 'Draws' })[workspace]}</h2><p className="muted">{({ players: (data.hostDrawPreparation ? 'Review entries and eligibility for this draw.' : 'Manage entries, payments and eligibility. Confirm your player lists.'), divisions: 'Set up divisions, match rules and seed order.', draws: data.privateSchedulePlanning ? 'Save a private draw for each division, then plan courts in Schedule.' : 'Create, preview and publish the draw for each division.' })[workspace]}</p></div>{(workspace === 'players' || (workspace === 'draws' && mobile)) && <label className="tm-field">Division<SearchableDropdown className="tm-input" value={divisionId} onChange={e => selectDivision(data.divisions.find(d => String(d.id) === e.target.value).id)}>{data.divisions.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</SearchableDropdown></label>}</div>
        {!division ? <div className="tm-empty">{data.hostDrawPreparation ? 'This event has no active divisions to prepare.' : 'Add divisions in Event Details to begin.'}</div> : workspace === 'divisions' ? <>
            <div className="tm-division-cards">{data.divisions.map(d => {
                const saved = data.confirmations.find(c => c.division_id === d.id)?.configuration;
                const existing = data.draws.find(draw => draw.division_id === d.id && draw.draw_kind === 'main');
                const rules = saved || existing?.scoring_rules;
                const format = saved?.format || existing?.format;
                const matchFormat = rules && matchFormatLabel({ ...rules, format });
                return <article className={'tm-division-card ' + (editingDivision && divisionId === d.id ? 'selected' : '')} style={{ '--division-color': colours.get(d.id)?.color }} key={d.id}>
                    <Users size={21} /><div className="tm-division-name"><h3>{d.name}</h3><small>{data.registrations.filter(r => r.division_id === d.id && r.status !== 'withdrawn').length} entries</small>{data.capabilities.includes('settings') && <DivisionColourPicker key={d.id + colours.get(d.id)?.color} name={d.name} color={colours.get(d.id)?.color} busy={busy} onSave={color => act(async () => {
                        if ([...colours.values()].some(other => other.id !== d.id && other.color.toLowerCase() === color.toLowerCase())) throw new Error('Another division already uses that colour. Choose a different shade.');
                        await client.saveSettings(data, { ...data.settings, divisionColors: { ...data.settings.divisionColors, [d.id]: color } }, []);
                    }, 'Division colour saved')} />}</div>
                    <div><small>Format</small><p>{FORMATS[format] || 'To be configured'}</p></div><div><small>Match format</small><p>{format?.includes('americano') ? 'Rally points' : matchFormat || 'To be configured'}</p></div>
                    <button className="tm-button quiet" aria-expanded={editingDivision && divisionId === d.id} onClick={() => { if (selectedDivision === d.id) setEditingDivision(open => !open); else selectDivision(d.id); }}>{editingDivision && divisionId === d.id ? 'Close' : 'Edit'}<ChevronRight size={13} /></button>
                </article>;
            })}</div>{editingDivision && panel}<div className="tm-notice info">{data.hostDrawPreparation ? 'Confirm the format and seeds for each division.' : 'Each division has its own format and seeds. The schedule combines all active divisions.'}</div>
        </> : workspace === 'draws' ? <div className="tm-draw-layout">{!mobile && <aside className="tm-division-rail" aria-label="Select draw division"><p className="eyebrow">Select division</p>{data.divisions.map(d => <button key={d.id} className={'tm-division-choice ' + (divisionId === d.id ? 'selected' : '')} style={{ '--division-color': colours.get(d.id)?.color }} aria-pressed={divisionId === d.id} onClick={() => selectDivision(d.id)}><strong>{d.name}</strong><small>{data.registrations.filter(r => r.division_id === d.id && r.status !== 'withdrawn').length} entries</small></button>)}</aside>}{panel}</div> : panel}
    </div>;
}

function GroupPositions({ preview, busy, onChange }) {
    const swap = (one, two) => {
        const other = id => id === one ? two : id === two ? one : id;
        const entries = new Map(preview.entries.map(entry => [entry.id, entry]));
        // Swap complete pairs in the existing circle-method slots. Preserve the
        // entry identity, original seed, registration and ranking evidence.
        onChange({ ...preview,
            entries: preview.entries.map(slot => ({ ...entries.get(other(slot.id)), group_id: slot.group_id, group_key: slot.group_key })),
            matches: preview.matches.map(match => ({ ...match,
                entry_one_id: other(match.entry_one_id), entry_two_id: other(match.entry_two_id) })),
        });
    };
    return <section className="tm-stack" aria-label="Group positions">
        <div><h3>Arrange group positions</h3>
            <p className="muted">Select another pair to swap places. Matchups update below. Seeds stay with each pair.</p></div>
        <div className="tm-field-row tm-stage-times">{preview.groups.map(group => <div className="tm-stack" key={group.id}>
            <strong>{group.name}</strong>
            {preview.entries.filter(entry => entry.group_id === group.id).map((entry, i) =>
                <label className="tm-field" key={i}>Position {i + 1}
                    <select className="tm-input" disabled={busy} aria-label={group.name + ' position ' + (i + 1)}
                        value={entry.id} onChange={e => swap(entry.id, e.target.value)}>
                        {preview.groups.map(g => <optgroup label={g.name} key={g.id}>
                            {preview.entries.filter(pair => pair.group_id === g.id).map(pair =>
                                <option key={pair.id} value={pair.id}>{pair.team_name}</option>)}
                        </optgroup>)}
                    </select>
                </label>)}
        </div>)}</div>
    </section>;
}

function DivisionPanel({ data, workspace, division, confirmation, draw, client, act, busy, saving, error, go, hostEvent, reopenedDrawId, onDrawReopened }) {
    const drawTable = useTableSort([
      ['Round', 'round_label'], ['Team 1', row => row.entry_one?.team_name], ['Team 2', row => row.entry_two?.team_name],
    ]);
    const seedsTable = useTableSort([
      ['Seed', 'index'], ['Team', row => row.entry.team_name], ['Ranking points', row => row.entry.seeding_value], ['Move team'],
    ]);
    const hostPreparation = data.hostDrawPreparation === true;
    const canEditRegistrations = !hostPreparation;
    const playersTable = useTableSort([
      ['Include', row => !review.excluded.includes(row.id)], ['Player', 'full_name'], ['Partner', 'partner_name'],
      ['Payment', 'payment_status'], ['License', row => licenceRequired
        ? [row.email, row.partner_email].map(email => formatRegistrationLicenseLabel(email, data.event.id, profiles.get(email?.trim().toLowerCase())))
        : 'Not required'],
      ['Checks / exception reason', row => [registrationIssues(row, profiles, data.event, division).join(' · ') || 'Verified', review.exceptions[row.id]]],
      ...(canEditRegistrations ? [['Actions']] : []),
    ], { onChange: () => setPage(0) });
    const [review, setReview] = useState(confirmation?.review || { excluded: [], exceptions: {}, seeds: [] });
    const savedSource = confirmation?.configuration?.ranking_source || draw?.scoring_rules?.ranking_source || division.seeding_ranking_source || 'active';
    const [config, setConfig] = useState({ format: 'knockout', groups: 1, group_seeding: 'snake', advancers: 2, points: 24, sets_to_win: 2, courts: 1, plate_mode: 'none', playoff_mode: 'none', ...(draw ? { ...draw.scoring_rules, format: draw.scoring_rules?.americano?.variant === 'team' ? 'team_americano' : draw.format, groups: draw.group_count || 1, advancers: draw.advancers_per_group || 2 } : {}), ...confirmation?.configuration,
        // A new confirmation may have switched a custom draft back to standard scoring.
        match_format: (confirmation?.configuration ?? draw?.scoring_rules)?.match_format, ranking_source: savedSource });
    const [editing, setEditing] = useState(null);
    const [profile, setProfile] = useState(null);
    const [preview, setPreview] = useState(null);
    const [localError, setLocalError] = useState('');
    const [reviewed, setReviewed] = useState(false);
    const [query, setQuery] = useState('');
    const [issuesOnly, setIssuesOnly] = useState(false);
    const [page, setPage] = useState(0);
    const [pageSize, setPageSize] = useState(8);
    const [editionBusy, setEditionBusy] = useState(false);
    const [editionIssue, setEditionIssue] = useState(null);
    const editionRequest = useRef(null);
    useEffect(() => () => { editionRequest.current = null; }, []);
    const profiles = new Map(data.players.map(p => [p.email?.trim().toLowerCase(), p]));
    const licenceRequired = tournamentDivisionRequiresLicence(division);
    const rows = data.registrations.filter(r => r.division_id === division.id && r.status !== 'withdrawn');
    const filteredRows = rows.filter(r => [r.full_name, r.partner_name, r.email, r.partner_email].join(' ').toLowerCase().includes(query.toLowerCase()) && (!issuesOnly || registrationIssues(r, profiles, data.event, division).length));
    const currentPage = Math.min(page, Math.max(0, Math.ceil(filteredRows.length / pageSize) - 1));
    const locked = draw && PUBLISHED.includes(draw.status);
    const addHostEntryHref = hostPreparation && hostEvent && !locked && isTournamentEntryOpen(division, hostEvent.registrationClosesAt)
        ? addTournamentEntryHref(data.event.id, division.id) : null;
    const rotationFormat = ['americano', 'team_americano'].includes(config.format);
    const hostRotation = hostPreparation && locked && draw?.format === 'americano' && Boolean(draw.scoring_rules?.americano);
    const privateRotation = hostPreparation && draw?.status === 'draft' && draw.format === 'americano' && !preview
        && Boolean(draw.scoring_rules?.americano);
    const category = nativeSapaSeedCategory(config.ranking_source);
    const nativeSource = Boolean(category) && !rotationFormat;
    const playersConfirmed = Boolean(confirmation?.players_confirmed_at) && confirmation?.players_valid !== false;
    const canReviewPlayers = hostPreparation || data.capabilities.includes('players');
    const playerListNeedsReview = Boolean(confirmation?.players_confirmed_at) && confirmation.players_valid === false;
    const currentEdition = nativeSource && (playersConfirmed || locked) && review.native_seeding?.category === category ? review.native_seeding : null;
    const editionIsWorkingCopy = Boolean(currentEdition?.reviewToken);
    const seedingSummary = !nativeSource ? null : currentEdition
        ? nativeEditionLabel(category) + ' · ' + formatSeedEditionDate(currentEdition.edition)
        : nativeEditionLabel(category);
    const nativeControlsAvailable = typeof client.reviewNativeSeeding === 'function' && typeof client.confirmNativeSeeding === 'function';
    const entries = divisionEntries(data, division.id, nativeSource && !currentEdition ? { ...review, native_seeding: null } : review, config.ranking_source);
    const editionByEntry = new Map((currentEdition?.entries || []).map(entry => [entry.registrationId, entry]));
    const colours = divisionColorMap(data.divisions, data.settings.divisionColors);
    const clearEdition = () => {
        editionRequest.current = null;
        setEditionBusy(false);
        setEditionIssue(null);
        setReview(clearNativeSeeding);
    };
    const setField = (key, value) => {
        if (key === 'ranking_source' || key === 'format' && (category || review.native_seeding)) clearEdition();
        setConfig(current => key === 'format' ? changeCompetitionFormat(current, value) : { ...current, [key]: value });
    };
    const loadEdition = async () => {
        if (editionRequest.current || !playersConfirmed || !nativeControlsAvailable || locked) return;
        const request = {};
        editionRequest.current = request;
        setEditionBusy(true);
        setEditionIssue(null);
        try {
            const result = await client.reviewNativeSeeding(data, division.id, config.ranking_source, confirmation.revision);
            if (editionRequest.current === request) setReview(current => ({ ...current, seeds: [], native_seeding: result }));
        } catch (issue) {
            if (editionRequest.current === request) {
                const playerReview = !hostPreparation && platformPlayersNeedReview(issue);
                setEditionIssue({ playerReview, message: issue.message || 'The 4M edition could not be reviewed.' });
            }
        } finally {
            if (editionRequest.current === request) {
                editionRequest.current = null;
                setEditionBusy(false);
            }
        }
    };
    const ownEntries = preview?.entries || data.entries.filter(e => e.draw_id === draw?.id);
    const playersWithoutProfiles = !preview && draw?.status === 'draft' && division.ranking_tier_id
        && ['knockout', 'group_knockout'].includes(draw.format)
        ? ownEntries.flatMap(entry => [
            { key: entry.id + ':1', id: entry.player_one_id, name: entry.player_one_name },
            { key: entry.id + ':2', id: entry.player_two_id, name: entry.player_two_name },
        ].filter(player => !player.id && player.name)) : [];
    const numberedCourts = venueCourts(preview ? config : draw);
    const groups = preview?.groups || data.scheduleGroups?.filter(group => group.draw_id === draw?.id) || [];
    const groupOrder = new Map(groups.map((group, i) => [group.id, i]));
    const matchRows = preview?.matches || data.matches.filter(m => m.draw_id === draw?.id);
    if (groups.length && !preview) matchRows.sort((a, b) => groupOrder.get(a.group_id) - groupOrder.get(b.group_id)
        || a.round_number - b.round_number || a.bracket_position - b.bracket_position);
    const previewMatches = (rotationFormat ? [] : matchRows).map(m => ({ ...m, key: m.key || m.id, entry_one: ownEntries.find(e => e.id === m.entry_one_id), entry_two: ownEntries.find(e => e.id === m.entry_two_id) }));
    const tableMatches = previewMatches.filter(match => match.stage !== 'knockout');
    const generate = () => { try { setPreview(generateDivisionDraw(data, division.id, config, review)); setLocalError(''); setReviewed(false); } catch (e) { setLocalError(e.message); } };
    const updatePreview = revised => { setPreview(revised); setReviewed(false); };
    const formatConfirmed = Boolean(confirmation?.format_confirmed_at);
    const nativeSourceChanged = (nativeSource || nativeSapaSeedCategory(savedSource)) && config.ranking_source !== savedSource;
    const seedsConfirmed = Boolean(confirmation?.seeds_confirmed_at) && confirmation?.seeds_valid !== false && !nativeSourceChanged
        && (!nativeSource || Boolean(currentEdition && !editionIssue?.playerReview && !editionIsWorkingCopy && review.seeds?.length === entries.length));
    const canOpenDraws = data.capabilities.includes('draws');
    const workflow = tournamentWorkflow(data);
    const scheduleFirst = workflow.privatePlanning && !rotationFormat;
    const canPlanCourts = data.capabilities.includes('schedule') && workflow.canPlanSchedule;
    const remaining = workflow.planningBlockers[0];
    const needsCourtHours = !data.playDays?.some(day => day.is_active);
    const ready = playersConfirmed && formatConfirmed && (rotationFormat || seedsConfirmed);
    const needsFreshDraft = needsFreshDraw(draw, confirmation)
        || (draw?.status === 'draft' && isTimedRoundRobin(config) && !isTimedRoundRobin(draw))
        || (scheduleFirst && draw?.status === 'draft' && data.privateScheduleBlockers.some(block =>
            String(block.divisionId) === String(division.id) && block.reason === 'refresh-draft'));
    const replacesPlannedMatches = preview && data.schedule && data.matches.some(match => match.draw_id === draw?.id && data.schedule.assignments?.[match.id]);
    const canSwapSaved = canOpenDraws && ready && !needsFreshDraft && !preview && draw?.status === 'draft'
        && draw.format === 'knockout' && !draw.published_at && typeof client.reviewOpeningPairing === 'function';
    const staleCourtPlan = canPlanCourts && data.schedule && data.schedule.source_fingerprint !== data.sourceFingerprint;
    const seededCount = Math.min(entries.length, config.seeded_team_count ?? Math.min(8, entries.length));
    const seedOptions = [...new Set([0, ...Array.from({ length: 9 }, (_, i) => 2 ** i).filter(n => n <= entries.length), entries.length, seededCount])].sort((a, b) => a - b);
    const qualification = locked ? draw.scoring_rules?.qualification : config.qualification;
    const groupMode = qualification?.mode ?? 'fixed';
    const groupCount = Number(config.groups);
    const places = Number(config.advancers);
    const extras = Number(qualification?.extras ?? 1);
    const groupSizes = Number.isInteger(groupCount) && groupCount > 0 && groupCount <= entries.length
        ? Array.from({ length: groupCount }, (_, index) => Math.floor(entries.length / groupCount) + Number(index < entries.length % groupCount)) : [];
    const groupSize = qualificationSize(groupSizes, groupMode, places, extras);
    const eliminationSize = config.format === 'group_knockout' ? groupSize.bracket : nextPowerOfTwo(entries.length);
    const validCourts = !isTimedRoundRobin(config) || !config.match_format.courts || validCourtNumbers(config.match_format.courts);
    const qualificationReady = validCourts && (config.format !== 'group_knockout' || groupMode === 'fixed'
        || (groupSize.total >= 2 && (groupMode === 'all' || (groupMode === 'best_placed'
            && groupCount * places >= 2 && groupSizes.every(size => size >= 2)
            && Number.isInteger(places) && places > 0 && places <= Math.min(...groupSizes)
            && Number.isInteger(extras) && extras >= 1 && extras <= groupSize.candidates))));
    const updateQualification = change => setConfig(current => ({
        ...current,
        ...(change.mode === 'all' ? { advancers: Math.max(2, Number(current.advancers) || 2) } : {}),
        qualification: {
            ...current.qualification,
            ...(change.mode === 'best_placed' ? { extras: Math.max(1, Number(current.qualification?.extras) || 1) } : {}),
            ...change,
        },
    }));
    const backHelp = backDrawExplanation(config.plate_mode, eliminationSize);
    const seedDirty = editionIsWorkingCopy || nativeSourceChanged || JSON.stringify(review.seeds) !== JSON.stringify(confirmation?.review?.seeds || [])
        || seededCount !== (confirmation?.configuration?.seeded_team_count ?? Math.min(8, entries.length));
    const exportList = seeded => downloadDivisionList({ event: data.event, division, entries, rows, review, seededCount, seeded, confirmedAt: seeded ? confirmation?.seeds_confirmed_at : confirmation?.players_confirmed_at, dirty: seeded ? seedDirty : JSON.stringify(review) !== JSON.stringify(confirmation?.review || { excluded: [], exceptions: {}, seeds: [] }) });
    const changeSeed = (from, to) => { const order = entries.map(e => e.source_registration_id); const [id] = order.splice(from, 1); order.splice(to, 0, id); setReview(r => ({ ...r, seeds: order })); };
    const seedControlsDisabled = locked || busy || !playersConfirmed || editionBusy || nativeSource && !editionIsWorkingCopy;
    const rankingCategories = listRankingCategories(data.players);
    const confirmSeeds = async () => {
        const configuration = { ...config, seeded_team_count: seededCount };
        const seeds = entries.map(entry => entry.source_registration_id);
        let playerReview = false;
        const saved = await act(async () => {
            if (nativeSource) {
                try {
                    await client.confirmNativeSeeding(data, division.id, configuration, seeds, confirmation.revision, currentEdition.reviewToken);
                } catch (issue) {
                    playerReview = !hostPreparation && platformPlayersNeedReview(issue);
                    throw issue;
                }
                return;
            }
            if (hostPreparation) { await client.confirmFormatAndSeeds(data, division.id, configuration, seeds); return; }
            await client.confirm(data, division.id, 'format', configuration);
            try { const fresh = await client.load(data.event.id); await client.confirm(fresh, division.id, 'seeds', { seeds }); }
            catch (error) { throw new Error('The format settings were saved, but seed confirmation did not finish. Refresh and review before confirming again. ' + error.message); }
        }, 'Seed order and seeded-team count confirmed');
        if (nativeSource && saved === false) {
            setReview(current => {
                if (config.ranking_source === savedSource && confirmation?.configuration?.format === config.format
                    && confirmation.review?.native_seeding) return confirmation.review;
                return clearNativeSeeding(current);
            });
            setEditionIssue({ playerReview, message: 'Refresh the tournament and review the 4M edition again before confirming.' });
        }
    };
    return <div className="tm-stack">
        {localError && <div role="alert" className="tm-notice">{localError}</div>}
        <div className="tm-between"><h3><span className="tm-dot" style={{ background: colours.get(division.id)?.color }} />{division.name} <small>· {rows.length} registrations</small></h3>{locked && <span className="tm-status done">Published · preparation locked</span>}</div>
        <div className="tm-actions"><button className="tm-button quiet" onClick={() => exportList(false)}><Download size={14} />Team members PDF</button>{!config.format.includes('americano') && <button className="tm-button quiet" disabled={nativeSource && !currentEdition} onClick={() => exportList(true)}><Download size={14} />Seedings PDF</button>}</div>
        {workspace === 'players' && <>
            <section className="tm-panel tm-stack">
                <div className="tm-between"><h3>Player list</h3>{canEditRegistrations && <button className="tm-button primary" disabled={locked || busy} onClick={() => setEditing({})}>Add player / team</button>}
                    {addHostEntryHref && (busy ? <button className="tm-button primary" disabled>Add player / team</button>
                        : <Link className="tm-button primary" to={addHostEntryHref}>Add player / team</Link>)}
                </div>
                <div className="tm-between"><input className="tm-input tm-search" aria-label="Search players" placeholder="Search player, partner or email…" value={query} onChange={e => { setQuery(e.target.value); setPage(0); }} /><label className="tm-check"><input type="checkbox" checked={issuesOnly} onChange={e => { setIssuesOnly(e.target.checked); setPage(0); }} />Needs attention only</label></div>
                <div className="tm-table-wrap tm-player-table"><RecordTable sort={playersTable}>{playersTable.order(filteredRows).slice(currentPage * pageSize, (currentPage + 1) * pageSize).map(r => {
                    const issues = registrationIssues(r, profiles, data.event, division);
                    return <tr key={r.id}><td><input type="checkbox" aria-label={'Include ' + r.full_name} disabled={locked || busy} checked={!review.excluded.includes(r.id)} onChange={e => setReview(old => ({ ...old, excluded: e.target.checked ? old.excluded.filter(id => id !== r.id) : [...old.excluded, r.id] }))} /></td><td>{canEditRegistrations ? <button className="tm-table-link" onClick={() => setProfile(r)}>{r.full_name}</button>
                        : hostEvent && !busy ? <Link className="tm-table-link" to={manageTournamentEntryHref(data.event.id, division.id, r.id)}
                            aria-label={`Manage entry for ${r.full_name}`}>{r.full_name}</Link> : r.full_name}</td><td className="muted">{r.partner_name || 'Partner not listed'}</td><td><span className={'tm-status ' + (registrationPaymentCovered(r.payment_status) ? 'done' : 'warn')}>{r.payment_status || 'Unknown'}</span></td><td>{licenceRequired ? <EntryLicenceBadges entry={r} eventId={data.event.id} profiles={profiles} /> : <span className="muted">Not required</span>}</td><td>{issues.length ? <><small>{issues.join(' · ')}</small><input aria-label={'Exception reason for ' + r.full_name} className="tm-input" style={{ display: 'block', marginTop: 8, width: '100%' }} placeholder="Reason this entrant may participate…" disabled={locked || busy} value={review.exceptions[r.id] || ''} onChange={e => setReview(old => ({ ...old, exceptions: { ...old.exceptions, [r.id]: e.target.value } }))} /></> : <span className="tm-status done"><CheckCircle2 size={12} />Verified</span>}</td>{canEditRegistrations && <td><button className="tm-button quiet" disabled={locked || busy} onClick={() => setEditing(r)}>Edit</button></td>}</tr>;
                })}</RecordTable></div>
                {!filteredRows.length && <p className="muted">{rows.length ? 'No players match your filters.' : 'No registrations in this division yet.'}</p>}
                <div className="tm-between tm-pagination"><small>Showing {filteredRows.length ? currentPage * pageSize + 1 : 0}–{Math.min((currentPage + 1) * pageSize, filteredRows.length)} of {filteredRows.length} entries</small><div className="tm-actions"><button className="tm-button quiet" disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Previous</button><span>{currentPage + 1} / {Math.max(1, Math.ceil(filteredRows.length / pageSize))}</span><button className="tm-button quiet" disabled={(currentPage + 1) * pageSize >= filteredRows.length} onClick={() => setPage(currentPage + 1)}>Next</button><SearchableDropdown className="tm-input" aria-label="Entries per page" value={pageSize} onChange={e => { setPageSize(Number(e.target.value)); setPage(0); }}>{[8, 20, 40].map(size => <option key={size} value={size}>{size} per page</option>)}</SearchableDropdown></div></div>
                <div className="tm-between tm-player-summary"><div><h3>Division summary · {division.name}</h3><p className="muted">{rows.length} entries · {rows.filter(r => r.payment_status === 'paid').length} paid · {rows.filter(r => registrationIssues(r, profiles, data.event, division).length).length} need review</p><small>Exceptions allow participation; they never mark an entry paid.</small></div><button className="tm-button primary" disabled={busy || locked || !rows.length} onClick={() => act(() => client.confirm(data, division.id, 'players', review), 'Player list confirmed')}>Confirm player list</button></div>
                {playerListNeedsReview && <div className="tm-notice">Registrations changed after confirmation. Review this list again.</div>}
            </section>
        </>}
        {workspace === 'divisions' && <>
            <section className="tm-panel tm-stack"><h3>Format & match rules</h3><div className="tm-field-row">
                <label className="tm-field">Competition format<SearchableDropdown className="tm-input" disabled={locked || busy} value={config.format} onChange={e => setField('format', e.target.value)}>{Object.entries(FORMATS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</SearchableDropdown></label>
                <MatchFormatField config={config} teamCount={entries.length} singleDivision={data.divisions.length === 1} onChange={setConfig} disabled={locked || busy} />
                {config.format.startsWith('group') && !isTimedRoundRobin(config) && <><label className="tm-field">Groups<input type="number" min={1} className="tm-input" value={config.groups} disabled={locked || busy} onChange={e => setField('groups', Number(e.target.value))} /></label><label className="tm-field">Group seeding<SearchableDropdown className="tm-input" disabled={locked || busy} value={config.group_seeding} onChange={e => setField('group_seeding', e.target.value)}><option value="snake">Seeded snake</option><option value="random_pots">Random within seed pots</option></SearchableDropdown></label></>}
                {rotationFormat && <>{config.format === 'americano' && <label className="tm-field">Rounds<input type="number" min={1} max={63} className="tm-input" placeholder="Full rotation" value={config.rounds ?? ''} disabled={locked || busy} onChange={e => setField('rounds', e.target.value === '' ? null : Number(e.target.value))} /></label>}<label className="tm-field">Combined rally points<input className="tm-input" type="number" min={1} value={config.points} disabled={locked || busy} onChange={e => setField('points', Number(e.target.value))} /></label><label className="tm-field">Rotation courts<input className="tm-input" type="number" min={1} value={config.courts || 1} disabled={locked || busy} onChange={e => setField('courts', Number(e.target.value))} /></label></>}
            </div>
            <RoundFormatFields config={config} bracketSize={eliminationSize} onChange={setConfig} disabled={locked || busy} />
            {config.format === 'group_knockout' && <GroupQualificationFields
                mode={groupMode} places={places} extras={extras} result={groupSize} groupSizes={groupSizes}
                rules={qualificationRules(qualification?.rules)} disabled={locked || busy}
                change={updateQualification} changePlaces={value => setField('advancers', value)} />}
            {['knockout', 'group_knockout'].includes(config.format) && <details className="tm-backdraw-help" open><summary>Back draws & placement matches</summary><p className="muted">Back draws give teams more matches after a loss. Placement matches decide finishing positions beyond the champion and runner-up.</p><div className="tm-grid">
                <label className="tm-field">Back draw<SearchableDropdown className="tm-input" disabled={locked || busy} value={Array.isArray(config.plate_mode) ? 'custom' : config.plate_mode || 'none'} onChange={e => setField('plate_mode', e.target.value === 'custom' ? [] : e.target.value)}><option value="none">None · main draw only</option><option value="double">Double plate · Main + Silver</option><option value="triple">Triple plate · Main + Silver + Bronze</option><option value="all">Full placement · every position</option><option value="custom">Choose placement ranges</option></SearchableDropdown><span className="tm-notice info" aria-live="polite"><strong>{backHelp.title}</strong><span style={{ display: 'block', marginTop: 8 }}>{backHelp.description}</span><small>{backHelp.example}</small></span></label>
                <label className="tm-field">Placement playoff<SearchableDropdown className="tm-input" value={config.playoff_mode || 'none'} disabled={locked || busy} onChange={e => setField('playoff_mode', e.target.value)}><option value="none">No separate playoff</option><option value="top4">Top 4 · third-place playoff</option>{eliminationSize >= 8 && <option value="top8">Top 8 · place every quarter-finalist</option>}</SearchableDropdown><span className="muted">Top 4 settles third and fourth place. Top 8 settles all eight quarter-finalists.</span></label>
            </div>{Array.isArray(config.plate_mode) && <fieldset className="tm-panel"><legend>Back draw · places to play for</legend><p className="muted">Select finishing ranges. Required feeder matches are included automatically. More ranges require more court time.</p><div className="tm-field-row">{placementRangeOptions(eliminationSize).map(range => <label className="tm-check" key={range}><input type="checkbox" disabled={locked || busy} checked={config.plate_mode.includes(range)} onChange={e => setField('plate_mode', e.target.checked ? [...config.plate_mode, range] : config.plate_mode.filter(r => r !== range))} />Places {range.split('_').slice(1).join('–')}</label>)}</div></fieldset>}</details>}{nativeSource ? <p className="muted">Confirm seeds to save these format settings with the reviewed 4M edition.</p> : <div><button className="tm-button primary" disabled={busy || locked || !qualificationReady || (hostPreparation && rotationFormat && !confirmation?.players_valid)} onClick={() => act(() => client.confirm(data, division.id, 'format', category ? { ...config, ranking_source: 'active' } : config), 'Format and rules confirmed')}>Confirm format</button></div>}</section>
            <section className="tm-panel tm-stack">
                <div className="tm-between">
                    <h3>Seed order</h3>
                    <span className={'tm-status ' + (seedsConfirmed && !seedDirty ? 'done' : '')}>
                        {rotationFormat ? 'Not required' : !playersConfirmed && !locked ? 'Player list required'
                            : seedDirty ? 'Unsaved changes' : seedsConfirmed ? 'Confirmed' : 'Needs confirmation'}
                    </span>
                </div>
                {rotationFormat ? <p className="muted">This format uses a rotation rather than knockout seeds.</p> : <>
                    {!playersConfirmed && !locked && <div className="tm-notice tm-stack">
                        <p>{playerListNeedsReview
                            ? 'The player list changed. Confirm it again before seeding.'
                            : 'Confirm the player list for this division before seeding.'}</p>
                        {canReviewPlayers && <div className="tm-actions">
                            <button className="tm-button primary" type="button" disabled={busy} onClick={() => go('players', division.id)}>
                                Review player list <ArrowRight size={14} aria-hidden="true" />
                            </button>
                        </div>}
                    </div>}
                    <label className="tm-field">Ranking source
                        <SearchableDropdown className="tm-input" disabled={locked || busy || !playersConfirmed} value={config.ranking_source}
                            onChange={event => setField('ranking_source', event.target.value)}>
                            <option value="active">Active player profile ranking</option>
                            {Object.entries(NATIVE_SAPA_SEED_SOURCES).map(([source, category]) =>
                                <option key={source} value={source}>{nativeEditionLabel(category)}</option>)}
                            {rankingCategories.map(item => <option key={item.source} value={item.source}>{item.organisation} · {item.age_group}</option>)}
                            {config.ranking_source !== 'active' && !category && !rankingCategories.some(item => item.source === config.ranking_source) &&
                                <option value={config.ranking_source}>Saved division ranking source</option>}
                        </SearchableDropdown>
                    </label>
                    {nativeSource && <NativeSeedEditionReview edition={currentEdition} issue={editionIssue} working={editionIsWorkingCopy}
                        busy={busy || editionBusy} loading={editionBusy} canReview={playersConfirmed && nativeControlsAvailable}
                        locked={locked} onReview={loadEdition} onReviewPlayers={editionIssue?.playerReview && canReviewPlayers
                            ? () => go('players', division.id) : undefined} />}
                    <label className="tm-field">Number of seeded teams
                        <SearchableDropdown className="tm-input" disabled={seedControlsDisabled} value={seededCount}
                            onChange={event => setField('seeded_team_count', Number(event.target.value))}>
                            {seedOptions.map(n => <option key={n} value={n}>{n ? n + ' seeded teams' : 'None · random draw'}</option>)}
                        </SearchableDropdown>
                    </label>
                    {(!nativeSource || currentEdition) && <>
                        <div className="tm-notice info">
                            <strong>{seededCount} seeded · {entries.length - seededCount} unseeded</strong>
                            <p>{config.format === 'knockout'
                                ? seededCount === 0 ? 'No teams are protected. All teams are randomly placed.'
                                    : seededCount === 1 ? 'Seed 1 is fixed at the top of the draw. The other teams are randomly placed.'
                                        : 'Seeds 1 and 2 are placed in opposite halves. Seeds 3–4 and 5–8 are shuffled within their protected groups when those seeds are selected. The top four cannot meet before the semifinals and the top eight cannot meet before the quarterfinals.'
                                : 'Seeded teams are spread across groups. Teams within each seed group are shuffled. Knockout round protection does not apply to the group stage.'}</p>
                            <p>Unseeded teams are randomly placed in the remaining positions. Change a position or use the arrows below to move a team.</p>
                        </div>
                        <p className="muted">Confirm seeds saves the team order, ranking source and seeded-team count together.</p>
                    </>}
                    <div className="tm-table-wrap"><RecordTable sort={seedsTable}>{seedsTable.order(entries.map((entry, index) => ({ entry, index }))).map(({ entry, index }) => <tr key={entry.id}>
                            <td><SearchableDropdown className="tm-input" aria-label={'Seed for ' + entry.team_name} value={index}
                                disabled={seedControlsDisabled} onChange={event => changeSeed(index, Number(event.target.value))}>
                                {entries.map((_, index) => <option key={index} value={index}>{index + 1}</option>)}
                            </SearchableDropdown></td>
                            <td>{entry.team_name}</td>
                            <td>
                                {entry.seeding_value ?? '—'}
                                {nativeSource && editionByEntry.get(entry.source_registration_id)?.players.map((player, index) =>
                                    nativeEntryLabels[player.status] && <div key={index}><small>{entry[index === 0 ? 'player_one_name' : 'player_two_name']} · {nativeEntryLabels[player.status]} · 0 points</small></div>)}
                                {(!nativeSource || currentEdition) && <div><small>{index < seededCount ? 'Seeded' : 'Unseeded'}</small></div>}
                            </td>
                            <td><div className="tm-actions">
                                <button className="tm-button quiet tm-icon-button" aria-label={'Move ' + entry.team_name + ' up'}
                                    disabled={seedControlsDisabled || index === 0} onClick={() => changeSeed(index, index - 1)}><ArrowUp size={15} /></button>
                                <button className="tm-button quiet tm-icon-button" aria-label={'Move ' + entry.team_name + ' down'}
                                    disabled={seedControlsDisabled || index === entries.length - 1} onClick={() => changeSeed(index, index + 1)}><ArrowDown size={15} /></button>
                            </div></td>
                        </tr>)}</RecordTable></div>
                    <button className="tm-button primary" disabled={seedControlsDisabled || !qualificationReady}
                        onClick={confirmSeeds}>Confirm seeds</button>
                </>}
            </section>
        </>}
        {workspace === 'draws' && <>
            {draw?.id === reopenedDrawId && draw?.status === 'draft' && needsFreshDraft && <section className="tm-panel tm-stack" aria-label="Correct the reopened draw">
                <h3>Correct the reopened draw</h3>
                <p className="muted">Check the setup, then generate and save a fresh preview. Rebuild the affected court bookings and publish the draw and schedule again.</p>
                <div className="tm-actions">
                    {canReviewPlayers && <button type="button" className="tm-button quiet" disabled={busy} onClick={() => go('players', division.id)}>Review player list <ArrowRight size={14} aria-hidden="true" /></button>}
                    {data.capabilities.includes('seeds') && <button type="button" className="tm-button quiet" disabled={busy} onClick={() => go('divisions', division.id)}>Review format and seeds <ArrowRight size={14} aria-hidden="true" /></button>}
                </div>
            </section>}
            <section className="tm-panel tm-draw-summary" aria-label="Draw setup summary">{[
                ['Player list', rows.length + ' registrations', playersConfirmed ? 'Confirmed' : 'Needs confirmation'],
                ['Tournament format', isTimedRoundRobin(config) ? 'Round robin · ' + matchFormatLabel(config) : FORMATS[config.format] || 'Not configured', formatConfirmed ? 'Confirmed' : 'Needs confirmation'],
                ['Seeding', rotationFormat ? 'Rotation format' : seedingSummary || entries.length + ' ranked entries', rotationFormat ? 'Not required' : seedsConfirmed ? 'Confirmed' : 'Needs confirmation'],
            ].map(([label, value, status], index) => <div className="tm-draw-setting" key={label}><span aria-hidden="true">{index + 1}</span><div><small>{label}</small><h3>{value}</h3><small className={status === 'Confirmed' ? 'tm-confirmed' : ''}>{status}</small></div></div>)}</section>
            <UnstartedDrawReopening {...{ data, draw, client, act, busy }} onReopened={onDrawReopened} />
            <section className="tm-panel tm-stack"><div className="tm-between"><div><h3>{FORMATS[config.format] || FORMATS[draw?.format]}</h3><p className="muted">{draw ? 'Saved draw: ' + draw.status : 'Generate a preview when preparation is confirmed.'}</p></div><div className="tm-actions">{!locked && <button className={preview || (draw && scheduleFirst && !needsFreshDraft) ? 'tm-button quiet' : 'tm-button primary'} disabled={busy || !ready} onClick={generate}>{draw ? 'Regenerate draw preview' : 'Generate draw preview'}</button>}{preview && <button className="tm-button primary" disabled={busy} onClick={() => act(() => client.saveDraw(data, division.id, preview), 'Private draw saved')}>Save draft</button>}</div></div>
                {preview && <p className="tm-notice info" role="status">Preview only. Check the matchups below, then save the draft to keep your changes private.</p>}
                {!preview && ready && needsFreshDraft && <p className="tm-notice" role="alert">
                    The setup changed after this draw was saved. Regenerate the preview, check the matchups and save the new draft before scheduling.
                </p>}
                {!preview && ready && !needsFreshDraft && scheduleFirst && draw?.status === 'draft' &&
                    <div className={'tm-notice tm-between' + (canPlanCourts && !needsCourtHours && !staleCourtPlan ? ' info' : '')} role="status">
                        <div><strong>Private draw saved</strong>
                            <p>{!canPlanCourts ? remaining?.message || 'A schedule manager can plan courts for this event.'
                                : needsCourtHours ? 'Select at least one playing day and save court hours to continue.'
                                : staleCourtPlan ? 'The schedule needs updating. Review pinned bookings and rebuild the draft.'
                                : data.schedule ? 'Review the timetable in Schedule. You can publish there when you’re ready.'
                                : 'Next, set match times and generate a private schedule. Players won’t see the draw or receive alerts.'}</p></div>
                        {canPlanCourts ? <button className="tm-button primary" onClick={() => go(needsCourtHours && data.capabilities.some(c => ['settings', 'host_schedule_settings'].includes(c)) ? 'details' : 'schedule', division.id)}>
                            {needsCourtHours ? 'Set court availability' : data.schedule ? 'Review schedule' : 'Plan courts privately'} <ArrowRight size={14} />
                        </button> : remaining && remaining.divisionId !== division.id && <button className="tm-button primary" onClick={() => go('draws', remaining.divisionId)}>Open next draw</button>}
                    </div>}
                <RoundFormatFields config={config} bracketSize={eliminationSize} />
                {isTimedRoundRobin(config) && <p className="tm-notice info">
                    One group. Each pair plays every other pair once. If games are level after 30 minutes, one golden point decides the winner.
                    Standings use wins, then game difference, then head-to-head.
                    {numberedCourts && !locked && ' Court numbers show the proposed schedule until bookings are saved.'}
                </p>}
                {!ready && !locked && <div className="tm-notice tm-stack" role="alert"><p>{!playersConfirmed ? 'Start by confirming who will play in this division.' : !formatConfirmed ? 'Confirm the competition format and match rules.' : 'Confirm the seed order to generate the draw.'}</p>
                    <div className="tm-actions">{!playersConfirmed && canReviewPlayers && <button className="tm-button quiet" onClick={() => go('players', division.id)}>Review player list <ArrowRight size={12} /></button>}{(!formatConfirmed || (!rotationFormat && !seedsConfirmed)) && data.capabilities.includes('seeds') && <button className={playersConfirmed ? 'tm-button primary' : 'tm-button quiet'} onClick={() => go('divisions', division.id)}>Review format and seeds <ArrowRight size={12} /></button>}</div></div>}
                {replacesPlannedMatches && <p className="tm-notice">This preview replaces scheduled fixtures. Rebuild the private court plan after saving the draw.</p>}
                {preview?.groups?.length > 0 && <GroupPositions preview={preview} busy={busy} onChange={updatePreview} />}
                {preview?.format === 'knockout' && <EditOpeningPositions matches={previewMatches} busy={busy}
                    onSwap={(from, to) => updatePreview(swapDivisionPreviewPositions(preview, from, to))}
                    onMove={(from, to) => updatePreview(moveDivisionPreviewMatch(preview, from, to))} />}
                {canSwapSaved && <EditSavedOpeningPositions matches={previewMatches} busy={busy} hasCourtPlan={Boolean(data.schedule)}
                    loadReview={() => client.reviewOpeningPairing(data, draw)}
                    onSave={(review, first, second) => act(() => client.swapOpeningPairing(data, draw, review, first, second), 'Opening positions saved in the private draw.')} />}
                {previewMatches.length > 0 && <DrawBracketPreview matches={previewMatches}
                    title={division.name + (preview ? ' · Draw preview' : locked ? ' · Published draw' : ' · Private draw')} />}
                {tableMatches.length > 0 && <div className="tm-table-wrap"><RecordTable sort={drawTable}>
                    {drawTable.order(tableMatches).map(m => <tr key={m.id}>
                        <td>{groupOrder.has(m.group_id) && <strong>{groups[groupOrder.get(m.group_id)].name} · </strong>}{m.round_label}
                            {numberedCourts && <> · {m.court_name || numberedCourts[m.bracket_position - 1]}</>}</td>
                        <td>{m.entry_one?.team_name || 'Awaiting qualifier'}</td>
                        <td>{m.entry_two?.team_name || 'Awaiting qualifier'}</td>
                    </tr>)}
                </RecordTable></div>}
                {!hostRotation && (preview?.rotation || draw?.scoring_rules?.americano) && <RotationPreview state={preview?.rotation || draw.scoring_rules.americano} />}
                {draw?.status === 'draft' && !preview && ready && !needsFreshDraft && <>
                    {playersWithoutProfiles.length > 0 && <details className="tm-notice">
                        <summary>{playersWithoutProfiles.length} {playersWithoutProfiles.length === 1 ? 'player needs' : 'players need'} a 4M profile link before points can be awarded</summary>
                        <ul>{playersWithoutProfiles.map(player => <li key={player.key}>{player.name}</li>)}</ul>
                        {canReviewPlayers && <button type="button" className="tm-button quiet" disabled={busy}
                            onClick={() => go('players', division.id)}>Review player list</button>}
                    </details>}
                    {!scheduleFirst && <>
                    {client.drawPublication ? <TournamentDrawPublication {...{ client, data, draw, division, busy, act }} /> :
                        <label className="tm-check"><input type="checkbox" checked={reviewed} onChange={e => setReviewed(e.target.checked)} />{rotationFormat ? 'I have checked the players and rotation.' : 'I have checked the entrants, byes and matchups.'}</label>}
                    <div className="tm-actions">
                        {!client.drawPublication && <button className="tm-button primary" disabled={busy || !reviewed || (hostPreparation && !data.event.is_visible)} onClick={() => act(() => client.publishDraw(data, draw), 'Draw published')}>Publish draw</button>}
                        {canPlanCourts && <button className="tm-button quiet" onClick={() => go('schedule', division.id)}>{staleCourtPlan ? 'Review court bookings' : 'Plan courts privately'} <ArrowRight size={14} /></button>}
                    </div>
                    {staleCourtPlan && <p className="muted">Review the court bookings before publishing the timetable.</p>}
                    {hostPreparation && !data.event.is_visible && <p className="muted">Make the event public before publishing its draw.</p>}
                    </>}
                </>}
                {client.drawPublication && ['published', 'in_progress'].includes(draw?.status) &&
                    <TournamentDrawPublication {...{ client, data, draw, division, busy, act }} />}
                {locked && !hostRotation && <div className="tm-actions">
                    {data.capabilities.includes('schedule') && <button className="tm-button primary" onClick={() => go('schedule', division.id)}>Open schedule <ArrowRight size={14} /></button>}
                    {data.capabilities.some(c => ['results', 'corrections'].includes(c)) && <button className="tm-button quiet" onClick={() => go('results', division.id)}>Open results <ArrowRight size={14} /></button>}
                </div>}
            </section>
        </>}
        {workspace === 'players' && playersConfirmed && review === confirmation?.review && canOpenDraws && <div className="tm-actions">
            {!locked && (!formatConfirmed || (!rotationFormat && !seedsConfirmed)) && data.capabilities.includes('seeds')
                ? <button className="tm-button primary" onClick={() => go('divisions', division.id)}>
                    {formatConfirmed ? 'Review seeds' : 'Review format and seeds'} <ArrowRight size={14} aria-hidden="true" />
                </button>
                : <button className="tm-button quiet" onClick={() => go('draws', division.id)}>Back to draw <ArrowRight size={14} /></button>}
        </div>}
        {workspace === 'divisions' && ready && canOpenDraws && <div><button className="tm-button primary" onClick={() => go('draws', division.id)}>Open draw <ArrowRight size={14} /></button></div>}
        {workspace === 'draws' && (privateRotation || (hostRotation && data.event.is_visible && draw.status !== 'completed'))
            && <HostRotationSchedule {...{ data, draw, client, act, busy }} />}
        {workspace === 'draws' && hostRotation && <HostRotationResults {...{ data, draw, client, act, busy, saving, error }} />}
        {workspace === 'draws' && (hostPreparation || data.capabilities.includes('corrections'))
            && <GroupTieReview {...{ data, draw, client, act, busy }} />}
        {workspace === 'draws' && <GroupReopening {...{ data, draw, client, act, busy }} />}
        {workspace === 'draws' && canOpenGroupQualification(data, draw) && <HostGroupQualification {...{ data, draw, client, act, busy }} />}
        {profile && <AdminPlayerProfileModal registration={profile} initialProfile={profiles.get(profile.email?.trim().toLowerCase())} eventId={data.event.id} eventRegistrations={data.registrations} onClose={() => setProfile(null)} />}
        {editing && <RegistrationDialog registration={editing} busy={busy} saving={saving} error={error} onClose={() => setEditing(null)} onSave={async payload => { const ok = await act(() => client.saveRegistration(data, division.id, editing, payload), 'Registration saved; player list needs reconfirmation'); if (ok) setEditing(null); return ok; }} />}
    </div>;
}

function GroupQualificationFields({ mode, places, extras, result, groupSizes, rules, disabled, change, changePlaces }) {
    const moveRule = (index, offset) => {
        const reordered = [...rules];
        [reordered[index], reordered[index + offset]] = [reordered[index + offset], reordered[index]];
        change({ rules: reordered });
    };
    return <fieldset className="tm-panel tm-stack">
        <legend>Elimination qualification</legend>
        <div className="tm-field-row">
            <label className="tm-field">Teams advancing
                <SearchableDropdown className="tm-input" value={mode} disabled={disabled} onChange={event => change({ mode: event.target.value })}>
                    <option value="fixed">Top teams per group</option>
                    <option value="all">All teams in ranked order</option>
                    <option value="best_placed">Top teams plus best-placed teams</option>
                </SearchableDropdown>
            </label>
            {mode !== 'all' && <label className="tm-field">Qualifiers per group
                <input type="number" className="tm-input" min={1} max={groupSizes.length ? Math.min(...groupSizes) : undefined}
                    value={places} disabled={disabled} onChange={event => changePlaces(Number(event.target.value))} />
            </label>}
            {mode === 'best_placed' && <label className="tm-field">Extra best-placed teams
                <input type="number" className="tm-input" min={1} max={Math.max(1, result.candidates)}
                    value={extras} disabled={disabled} onChange={event => change({ extras: Number(event.target.value) })} />
            </label>}
        </div>
        {mode !== 'fixed' && <details className="tm-backdraw-help">
            <summary>Cross-group tiebreak order</summary>
            <ol className="tm-list">{rules.map((rule, index) => <li className="tm-list-item" key={rule}>
                <span>{index + 1}. {qualificationRuleLabels[rule]}</span>
                {rule !== 'draw' && <div className="tm-actions">
                    <button type="button" className="tm-button quiet tm-icon-button" aria-label={`Move ${qualificationRuleLabels[rule]} up`}
                        disabled={disabled || index === 0} onClick={() => moveRule(index, -1)}><ArrowUp size={15} /></button>
                    <button type="button" className="tm-button quiet tm-icon-button" aria-label={`Move ${qualificationRuleLabels[rule]} down`}
                        disabled={disabled || index >= rules.length - 2} onClick={() => moveRule(index, 1)}><ArrowDown size={15} /></button>
                </div>}
            </li>)}</ol>
        </details>}
        {groupSizes.length > 0 && <p className="muted" aria-live="polite">
            {mode === 'best_placed' && groupSizes.some(size => size < 2) ? 'Use at least two teams in each group for best-placed qualification.'
                : mode === 'best_placed' && groupSizes.length * places < 2 ? 'Select at least two automatic places before choosing best-placed teams.'
                : mode === 'best_placed' && (extras < 1 || extras > result.candidates)
                    ? `Choose up to ${result.candidates} eligible extra teams or advance fewer teams per group.`
                : `${result.total} teams advance to a ${result.bracket}-slot bracket.`}
        </p>}
    </fieldset>;
}

function NativeSeedEditionReview({ edition, working, issue, busy, loading, canReview, locked, onReview, onReviewPlayers }) {
    const playerIssues = edition?.entries.some(entry => entry.players.some(player => ['unmatched', 'ambiguous'].includes(player.status)));
    return <div className="tm-notice info tm-stack" aria-label="SAPA Main edition review">
        <p role="status">{loading ? 'Loading the 4M edition…' : edition ? <>
            <strong>{working ? 'Edition ready to confirm' : 'Confirmed edition'}</strong>{' · '}
            <time dateTime={edition.edition}>{formatSeedEditionDate(edition.edition)}</time>
        </> : 'Review the published 4M edition to load ranking points.'}</p>
        {playerIssues && <p>Unmatched players and multiple profile matches contribute zero points. Check the player list or adjust the seed order before confirming.</p>}
        {issue && <p role="alert">{issue.playerReview ? reviewPlayersMessage(Boolean(onReviewPlayers)) : issue.message}</p>}
        {edition && !working && !locked && <p>Review the latest edition to change the seed order or seeded-team count.</p>}
        {!locked && <div>{onReviewPlayers ? <button type="button" className="tm-button" onClick={onReviewPlayers}>
            Review player list <ArrowRight size={14} aria-hidden="true" />
        </button> : <button type="button" className="tm-button" disabled={busy || !canReview} onClick={onReview}>
            {edition ? 'Review latest 4M edition' : 'Review 4M edition'}
        </button>}</div>}
    </div>;
}

function OpeningChoice({ label, value, onChange, disabled, placeholder, options }) {
    return <label className="tm-field">{label}
        <SearchableDropdown className="tm-input" value={value} disabled={disabled} onChange={event => onChange(event.target.value)}>
            <option value="">{placeholder}</option>
            {options.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
        </SearchableDropdown>
    </label>;
}

function EditSavedOpeningPositions({ matches, busy, hasCourtPlan, loadReview, onSave }) {
    const table = useTableSort([
      ['Position', 'position'], ['Before', row => teamName(row)], ['After', row => teamName(afterSwap(row))],
    ]);
    const [state, setState] = useState(null);
    const [from, setFrom] = useState('');
    const [to, setTo] = useState('');
    const [swap, setSwap] = useState(null);
    const [error, setError] = useState('');
    const slots = firstRoundDrawSlots(matches.map(match => ({ ...match, key: match.id })));
    if (slots.length < 2) return null;

    const open = async () => {
        setState({ loading: true });
        setError('');
        setSwap(null);
        try { setState({ review: await loadReview() }); }
        catch (issue) { setState({ error: issue.message }); }
    };
    const close = () => { setState(null); setFrom(''); setTo(''); setSwap(null); setError(''); };
    if (!state) return <div><button type="button" className="tm-button" disabled={busy} onClick={open}>Edit saved positions</button></div>;

    const teamName = slot => slot.entry?.team_name || 'Bye';
    const afterSwap = slot => slot === swap[0] ? swap[1] : swap[0];
    const options = slots.map(slot => ({ id: String(slot.position), label: `${slot.position} · ${teamName(slot)}` }));
    const validate = () => {
        const first = slots.find(slot => String(slot.position) === from);
        const second = slots.find(slot => String(slot.position) === to);
        if (!first || !second || first === second) return;
        if (!first.entry && !second.entry) { setError('Choose at least one position with a team.'); return; }
        const changes = new Map([[first.position, second.entry], [second.position, first.entry]]);
        const hasTeam = key => slots.some(slot => slot.matchKey === key && (changes.has(slot.position) ? changes.get(slot.position) : slot.entry));
        if (![first, second].every(slot => hasTeam(slot.matchKey))) { setError('Each opening match needs at least one team.'); return; }
        setSwap([first, second]);
        setError('');
    };
    const save = async () => {
        const reviewedSlots = swap.map(slot => state.review.slots.find(row => row.matchId === slot.matchKey && row.side === slot.slotIndex + 1));
        await onSave(state.review, ...reviewedSlots);
        close();
    };
    return <section className="tm-panel tm-stack" aria-label="Edit saved opening positions">
        <div className="tm-between"><h3>Edit saved opening positions</h3>
            <button type="button" className="tm-button quiet" disabled={busy || state.loading} onClick={close}>Close position editor</button></div>
        {state.loading && <p role="status">Loading the current opening positions…</p>}
        {state.error && <><p className="tm-notice" role="alert">{state.error}</p><div><button type="button" className="tm-button" disabled={busy} onClick={open}>Retry review</button></div></>}
        {state.review && <>
            {swap ? <>
                <div className="tm-table-wrap"><RecordTable sort={table} caption={<caption className="tm-sr-only">Opening positions before and after the swap</caption>}>{table.order(swap).map(slot => <tr key={slot.position}><th scope="row">{slot.position}</th><td>{teamName(slot)}</td><td>{teamName(afterSwap(slot))}</td></tr>)}</RecordTable></div>
                <p className="muted">Seed numbers stay with their teams. Swapping positions can change which seeds meet. Byes update with the swap.</p>
                {hasCourtPlan && <p className="tm-notice">Review the court bookings after saving this swap.</p>}
                <div className="tm-actions"><button type="button" className="tm-button quiet" disabled={busy} onClick={() => setSwap(null)}>Change positions</button>
                    <button type="button" className="tm-button primary" disabled={busy} onClick={save}>Save swap</button></div>
            </> : <>
                <p className="muted">Choose two opening positions to swap in the private draw.</p>
                <div className="tm-grid">{[['First position', from, setFrom], ['Second position', to, setTo]].map(([label, value, set]) =>
                    <OpeningChoice key={label} label={label} value={value} onChange={position => { set(position); setError(''); }}
                        disabled={busy} placeholder="Choose an opening position" options={options} />)}</div>
                <div><button type="button" className="tm-button primary" disabled={busy || !from || !to || from === to} onClick={validate}>Review swap</button></div>
            </>}
            {error && <p className="tm-notice" role="alert">{error}</p>}
        </>}
    </section>;
}

function EditOpeningPositions({ matches, busy, onSwap, onMove }) {
    const slots = firstRoundDrawSlots(matches);
    const openingMatches = matches.filter(match => match.stage === 'knockout' && match.round_number === 1)
        .sort((a, b) => a.bracket_position - b.bracket_position);
    const [moving, setMoving] = useState(false);
    const [from, setFrom] = useState('');
    const [to, setTo] = useState('');
    const [message, setMessage] = useState(null);
    const options = moving
        ? openingMatches.map(match => ({ id: match.key,
            label: `Match ${match.bracket_position} · ${match.entry_one?.team_name || 'Bye'} vs ${match.entry_two?.team_name || 'Bye'}` }))
        : slots.map(({ position, entry }) => ({ id: String(position), label: `${position} · ${entry?.team_name || 'Bye'}` }));
    const selectAction = move => {
        setMoving(move);
        setFrom('');
        setTo('');
        setMessage(null);
    };
    const field = (label, value, setValue) => <OpeningChoice label={label} value={value} disabled={busy}
        onChange={next => { setValue(next); setMessage(null); }} options={options}
        placeholder={moving ? 'Choose an opening match' : 'Choose an opening position'} />;
    const apply = () => {
        try {
            if (moving) {
                onMove(from, to);
                setMessage({ text: 'Opening pairing moved in the preview.' });
            } else {
                onSwap(slots.find(slot => slot.position === Number(from)), slots.find(slot => slot.position === Number(to)));
                setMessage({ text: 'Opening positions swapped in the preview.' });
            }
        } catch (error) {
            setMessage({ error: true, text: error.message });
        }
    };
    return <details className="tm-panel"><summary>Edit opening positions</summary><div className="tm-stack">
        {openingMatches.length > 1 && <div className="tm-actions" role="group" aria-label="Opening-round edit">
            <label className="tm-check"><input type="radio" name="opening-round-edit" checked={!moving} disabled={busy} onChange={() => selectAction(false)} />Swap two positions</label>
            <label className="tm-check"><input type="radio" name="opening-round-edit" checked={moving} disabled={busy} onChange={() => selectAction(true)} />Move a pairing</label>
        </div>}
        <p className="muted">{moving ? 'Move the whole pairing. The matches in between shift one position.' : 'Swap two teams, or move a team to a bye.'} Review the bracket before saving the draft.</p>
        <div className="tm-grid">
            {field(moving ? 'Pairing to move' : 'First position', from, setFrom)}
            {field(moving ? 'New position' : 'Second position', to, setTo)}
        </div>
        <div><button type="button" className="tm-button" disabled={busy || !from || !to || from === to} onClick={apply}>
            {moving ? 'Move pairing' : 'Swap positions'}
        </button></div>
        {message && <p className="tm-notice" role={message.error ? 'alert' : 'status'}>{message.text}</p>}
    </div></details>;
}

function RegistrationDialog({ registration, busy, saving, error, onClose, onSave }) {
    const dialog = useRef(null);
    const [fields, setFields] = useState({ full_name: '', email: '', partner_name: '', partner_email: '', ...registration });
    const [failed, setFailed] = useState(false);
    useEffect(() => { const node = dialog.current; const previous = document.activeElement; node.showModal(); return () => { node.close(); previous?.focus(); }; }, []);
    return <dialog className="tm-dialog" ref={dialog} onCancel={event => { if (saving) event.preventDefault(); else onClose(); }} aria-labelledby="registration-title"><form className="tm-stack" onSubmit={async e => { e.preventDefault(); setFailed(!await onSave(fields)); }}>
        <div className="tm-between"><h2 id="registration-title">{registration.id ? 'Edit registration' : 'Add player / team'}</h2><button className="tm-button quiet" type="button" disabled={saving} onClick={onClose}>Close</button></div>
        {['full_name', 'email', 'partner_name', 'partner_email'].map(key => <label className="tm-field" key={key}>{{ full_name: 'Player name', email: 'Player email', partner_name: 'Partner name (optional)', partner_email: 'Partner email (optional)' }[key]}<input className="tm-input" type={key.includes('email') ? 'email' : 'text'} required={['full_name', 'email'].includes(key)} value={fields[key] || ''} onChange={e => setFields(f => ({ ...f, [key]: e.target.value }))} /></label>)}
        {failed && <p role="alert" className="tm-notice">{error || 'Registration could not be saved.'}</p>}
        <p className="muted">New entries begin with payment pending. Changes require the player list and seeds to be confirmed again.</p><button type="submit" className="tm-button primary" disabled={busy}>Save registration</button>
    </form></dialog>;
}
function RotationPreview({ state }) {
    const table = useTableSort([
      ['Round', 'round'], ['Pair 1', row => row.one.map(id => names.get(id))], ['Pair 2', row => row.two.map(id => names.get(id))],
    ]);
    const names = new Map(state.players.map(p => [p.id, p.name]));
    return <div className="tm-table-wrap"><RecordTable sort={table}>{table.order(state.fixtures).map(f => <tr key={f.id}><td>{f.round}</td><td>{f.one.map(id => names.get(id)).join(' / ')}</td><td>{f.two.map(id => names.get(id)).join(' / ')}</td></tr>)}</RecordTable></div>;
}

function DivisionColourPicker({ name, color, busy, onSave }) {
    const [value, setValue] = useState(/^#[0-9a-f]{6}$/i.test(color) ? color : '#64d7fb');
    return <div className="tm-colour-picker"><label><input type="color" aria-label={'Colour for ' + name} value={value} disabled={busy} onChange={e => setValue(e.target.value)} />Colour</label>{value !== color && <button className="tm-button quiet" disabled={busy} onClick={() => onSave(value)}>Save colour</button>}</div>;
}
