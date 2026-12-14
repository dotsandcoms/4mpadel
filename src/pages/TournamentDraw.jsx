import React, { useState, useEffect, useMemo } from 'react';
import { useParams, useNavigate, useLocation, Link, Navigate } from 'react-router-dom';
import { SEOHead } from '@burkcorp/reactmath';
import { motion, AnimatePresence } from 'framer-motion';
import { ArrowLeft, Loader2, ChevronDown, GitBranch, Search, X, Trophy, Filter, Calendar } from 'lucide-react';
import Navbar from '../components/Navbar';
import { supabase } from '../supabaseClient';
import { useRankedin } from '../hooks/useRankedin';
import KnockoutBracket from '../components/KnockoutBracket';
import { getDefaultEventBackground } from '../utils/imageUtils';
import { getPublicEventImage } from '../utils/publicEventImage.js';
import NativeTournamentDraw from './NativeTournamentDraw';
import { requiresRankedinPublication } from '../utils/rankedinDrawPublication';
import { loadPublicDrawSection, loadPublicDrawSource, nativeCompetitionPath, rankedInPublicEventsEnabled, unarchivedEventMessage } from '../utils/publicEventArchive.js';
import { isPublicDrawEvent } from '../../mobile/src/lib/event-draws';
import { kitKatCompetitionPath } from '../utils/kitKatLeagueData.js';
import { rankedinBracketName } from '../utils/rankedinBracket.js';

function TournamentDraw() {
    const { id } = useParams();
    const { pathname, search } = useLocation();
    return <TournamentDrawPage key={pathname} idOrSlug={id} pathname={pathname} search={search} />;
}

function TournamentDrawPage({ idOrSlug, pathname, search }) {
    const navigate = useNavigate();
    const isNativePreview = pathname.startsWith('/draws-preview/');
    const isNativePublic = pathname.startsWith('/native-draws/');
    const { getTournamentClasses, getDrawsForClass, getTournamentDetails, getTournamentMatches, loading: apiLoading, error } = useRankedin();

    const [resolvedId, setResolvedId] = useState(null);
    const [lookupLoading, setLookupLoading] = useState(true);
    const [classes, setClasses] = useState([]);
    const [selectedClassId, setSelectedClassId] = useState('');
    const [selectedDrawId, setSelectedDrawId] = useState('');
    const [drawData, setDrawData] = useState(null);
    const [tournamentDetails, setTournamentDetails] = useState(null);
    const [dbEvent, setDbEvent] = useState(null);
    const [archive, setArchive] = useState(null);
    const [unarchived, setUnarchived] = useState(false);
    const [kitKat, setKitKat] = useState(false);
    const [matchesUnavailable, setMatchesUnavailable] = useState(false);
    const [sectionIndex, setSectionIndex] = useState(0);
    const [archiveDrawLoading, setArchiveDrawLoading] = useState(false);

    // New State for Results & Matches
    const isMobile = typeof window !== 'undefined' ? window.innerWidth < 1024 : false;
    const initialTab = pathname.includes('/results') ? 'matches' : (isMobile ? 'match-list' : 'brackets');
    const [activeTab, setActiveTab] = useState(initialTab);
    const [searchTerm, setSearchTerm] = useState('');
    const [matches, setMatches] = useState([]);
    const [divisionFilter, setDivisionFilter] = useState('All');

    useEffect(() => {
        let active = true;
        void loadPublicDrawSource(supabase, idOrSlug, isNativePreview || isNativePublic).then(resolution => {
            if (!active) return;
            setDbEvent(resolution.event);
            setArchive(resolution.archive);
            setUnarchived(Boolean(resolution.unarchived));
            setKitKat(Boolean(resolution.kitKat));
            if (resolution.archive) {
                const firstClass = resolution.archive.payload[0];
                setClasses(resolution.archive.payload);
                setSelectedClassId(firstClass?.Id ?? '');
                setTournamentDetails({ eventName: resolution.event.event_name || 'Tournament Draw' });
            }
            setResolvedId(resolution.providerId);
            setLookupLoading(false);
        });
        return () => { active = false; };
    }, [idOrSlug, isNativePreview, isNativePublic]);

    const loading = lookupLoading || apiLoading || archiveDrawLoading;

    // Initial fetch for tournament details
    useEffect(() => {
        if (!rankedInPublicEventsEnabled || !resolvedId || archive) return;
        const fetchTournamentDetails = async () => {
            const details = await getTournamentDetails(resolvedId);
            if (details) setTournamentDetails(details);
        };
        fetchTournamentDetails();
    }, [resolvedId, archive, getTournamentDetails]);

    // Initial fetch for the classes mapping to this tournament ID
    useEffect(() => {
        if (!rankedInPublicEventsEnabled || !resolvedId || archive) return;
        const fetchClasses = async () => {
            const data = await getTournamentClasses(resolvedId);
            setClasses(data || []);
            if (data && data.length > 0) {
                setSelectedClassId(data[0].Id);
            }
        };
        fetchClasses();
    }, [resolvedId, archive, getTournamentClasses]);

    // When class changes, default to the last draw (Knockout if available)
    useEffect(() => {
        if (!selectedClassId || classes.length === 0) return;
        const activeClass = classes.find(c => c.Id.toString() === selectedClassId.toString());
        if (activeClass && activeClass.TournamentDraws && activeClass.TournamentDraws.length > 0) {
            setSelectedDrawId(activeClass.TournamentDraws[activeClass.TournamentDraws.length - 1].Id.toString());
        } else {
            setSelectedDrawId('');
            setDrawData(null);
            setArchiveDrawLoading(false);
        }
    }, [selectedClassId, classes]);

    useEffect(() => {
        if (!resolvedId) return;
        let active = true;
        const fallback = () => getTournamentMatches({ tournamentId: resolvedId });
        void loadPublicDrawSection(supabase, dbEvent, resolvedId, archive, 'matches', fallback).then(data => {
            if (!active) return;
            setMatches(data ?? []);
            setMatchesUnavailable(Boolean(archive && data === null));
        });
        return () => { active = false; };
    }, [dbEvent, resolvedId, archive, getTournamentMatches]);

    useEffect(() => {
        if (!selectedClassId || !selectedDrawId || classes.length === 0) return;
        const activeClass = classes.find(c => String(c.Id) === String(selectedClassId));
        const draw = activeClass?.TournamentDraws?.find(d => String(d.Id) === String(selectedDrawId));
        if (!draw) return;
        const selection = { classId: String(selectedClassId), stage: Number(draw.Stage ?? 0), strength: Number(draw.Strength ?? 0) };
        let active = true;
        setDrawData(null);
        setSectionIndex(0);
        setArchiveDrawLoading(Boolean(archive));
        const fallback = () => getDrawsForClass(selectedClassId, selection.stage, selection.strength);
        void loadPublicDrawSection(supabase, dbEvent, resolvedId, archive, 'draw', fallback, selection).then(data => {
            if (!active) return;
            setDrawData(data);
            setArchiveDrawLoading(false);
        });
        return () => { active = false; };
    }, [dbEvent, resolvedId, archive, selectedClassId, selectedDrawId, classes, getDrawsForClass]);

    // Derived State for filtering (Matches tab)
    const uniqueDivisions = useMemo(() => {
        const divs = matches.map(m => m.TournamentClassName).filter(Boolean);
        return ['All', ...new Set(divs)].sort();
    }, [matches]);

    const filteredMatches = useMemo(() => {
        let result = matches;
        if (searchTerm) {
            const term = searchTerm.toLowerCase();
            result = result.filter(m => 
                (m.Challenger?.Name?.toLowerCase().includes(term) || m.Challenger?.Player2Name?.toLowerCase().includes(term)) ||
                (m.Challenged?.Name?.toLowerCase().includes(term) || m.Challenged?.Player2Name?.toLowerCase().includes(term)) ||
                m.TournamentClassName?.toLowerCase().includes(term)
            );
        }
        if (divisionFilter !== 'All') {
            result = result.filter(m => m.TournamentClassName === divisionFilter);
        }
        return result;
    }, [matches, searchTerm, divisionFilter]);

    // Rendering Helpers for Matches Table (Original results UI)
    const renderParticipant = (participant, isWinner) => {
        if (!participant) return null;
        return (
            <div className="flex flex-col min-w-0">
                <span className={`font-bold text-sm tracking-tight truncate ${isWinner ? 'text-white' : 'text-gray-400'}`}>
                    {participant.Name}
                </span>
                {participant.Player2Name && (
                    <span className={`font-bold text-sm tracking-tight truncate -mt-1 ${isWinner ? 'text-white' : 'text-gray-400'}`}>
                        {participant.Player2Name}
                    </span>
                )}
                <span className="text-[9px] text-gray-600 font-medium uppercase tracking-tighter opacity-0 group-hover:opacity-100 transition-opacity">
                    Rankedin #{participant.Id}
                </span>
            </div>
        );
    };

    const renderScore = (m) => {
        const isPlayed = m.MatchResult?.IsPlayed;
        const score = m.MatchResult?.Score;
        
        const hasWinnerWithoutPlay = !isPlayed && typeof m.MatchResult?.IsFirstParticipantWinner === 'boolean';
        const isCancelled = m.Cancellation !== null && m.Cancellation !== undefined;
        
        if (hasWinnerWithoutPlay || isCancelled) {
            return (
                <div className="flex flex-col items-end transition-opacity">
                    <span className="px-2.5 py-0.5 rounded-full bg-orange-500 text-white text-[10px] font-bold tracking-wide">
                        Walkover
                    </span>
                </div>
            );
        }
        
        if (!isPlayed || !score) {
            return (
                <div className="flex flex-col items-end opacity-50 group-hover:opacity-100 transition-opacity">
                    <span className="text-[9px] font-black text-amber-500 uppercase tracking-widest whitespace-nowrap">Scheduled</span>
                    <span className="text-[8px] text-gray-500 font-bold uppercase truncate max-w-[80px]">{m.Court || 'No Court'}</span>
                </div>
            );
        }
        const winnerId = m.MatchResult?.WinnerParticipantId || m.MatchResult?.Score?.WinnerParticipantId;
        let p1Wins = false;
        let p2Wins = false;

        if (winnerId) {
            p1Wins = (m.Challenger?.Id == winnerId || m.Challenger?.EventParticipantId == winnerId || m.Challenger?.Player1Id == winnerId);
            p2Wins = (m.Challenged?.Id == winnerId || m.Challenged?.EventParticipantId == winnerId || m.Challenged?.Player1Id == winnerId);
        } else {
            p1Wins = score.IsFirstParticipantWinner;
            p2Wins = !p1Wins;
        }

        return (
            <div className="flex flex-col items-end gap-1">
                <div className="flex items-center gap-1.5 h-8">
                    <span className={`text-[13px] font-black h-8 w-8 flex items-center justify-center rounded-lg border ${p1Wins ? 'bg-padel-green text-black border-padel-green shadow-[0_0_10px_rgba(154,233,0,0.3)]' : 'bg-white/5 text-white border-white/5'}`}>
                        {score.FirstParticipantScore ?? '-'}
                    </span>
                    <span className={`text-[13px] font-black h-8 w-8 flex items-center justify-center rounded-lg border ${p2Wins ? 'bg-padel-green text-black border-padel-green shadow-[0_0_10px_rgba(154,233,0,0.3)]' : 'bg-white/5 text-white border-white/5'}`}>
                        {score.SecondParticipantScore ?? '-'}
                    </span>
                </div>
                {score.DetailedScoring && score.DetailedScoring.length > 0 && (
                    <div className="flex gap-1.5 pr-0.5">
                        {score.DetailedScoring.map((s, i) => (
                            <span key={i} className="text-[10px] text-gray-500 font-bold">
                                {s.FirstParticipantScore}-{s.SecondParticipantScore}
                            </span>
                        ))}
                    </div>
                )}
            </div>
        );
    };

    const activeClass = classes.find(c => c.Id.toString() === selectedClassId.toString());
    const availableDraws = activeClass?.TournamentDraws || [];
    const publicationRequired = requiresRankedinPublication(resolvedId);
    const awaitingPublication = publicationRequired && !classes.some(c => c.IsPublished === true && c.TournamentDraws?.length > 0);

    if ((!dbEvent && (isNativePreview || isNativePublic || (!lookupLoading && !resolvedId)))
        || (dbEvent && isNativePublic && !rankedInPublicEventsEnabled && (!dbEvent.is_manual || !isPublicDrawEvent(dbEvent)))) {
        return <main className="pt-page"><div className="pt-shell"><div className="pt-loading" role="status">{lookupLoading ? <><Loader2 size={22} className="animate-spin" />Loading tournament…</> : <><p>This tournament could not be found.</p><Link to="/calendar">Back to events</Link></>}</div></div></main>;
    }
    if (dbEvent && (isNativePreview || isNativePublic)) {
        return <NativeTournamentDraw key={dbEvent.id} event={dbEvent} preview={isNativePreview}
            allowRankedin={isNativePreview || rankedInPublicEventsEnabled} />;
    }
    if (kitKat) {
        const tab = pathname.startsWith('/results/') || new URLSearchParams(search).get('tab') === 'results' ? 'results' : 'draws';
        return <Navigate replace to={kitKatCompetitionPath(tab)} />;
    }
    if (unarchived) {
        const eventPath = `/calendar/${encodeURIComponent(dbEvent.slug || dbEvent.event_id_text || dbEvent.id)}`;
        return <main className="pt-page"><div className="pt-shell"><div className="pt-loading" role="status">
            <h1>{dbEvent.event_name || 'Tournament'}</h1><p>{unarchivedEventMessage}</p><Link to={eventPath}>Event details</Link>
        </div></div></main>;
    }
    if (dbEvent?.is_manual && !resolvedId) {
        const requestedTab = new URLSearchParams(search).get('tab')?.toLowerCase();
        const tab = requestedTab === 'results' || requestedTab === 'draws'
            ? requestedTab : pathname.startsWith('/results/') ? 'results' : 'draws';
        return <Navigate replace to={nativeCompetitionPath(dbEvent, tab)} />;
    }

    return (
        <>
            <SEOHead
                title={`${tournamentDetails?.eventName || 'Tournament'} Draw | 4M Padel`}
                description="View live tournament draws and knockout brackets."
            />


            <main className="min-h-screen bg-[#0a0a0a] pb-20">
                {/* Hero */}
                <div className="relative h-[20vh] md:h-[30vh] min-h-[250px] w-full overflow-hidden bg-slate-900 flex items-center justify-center">
                    {!lookupLoading && <img
                        src={archive ? getDefaultEventBackground(dbEvent) : dbEvent ? getPublicEventImage(dbEvent) : `https://rankedin-prod-cdn-adavg8d3dwfegkbd.z01.azurefd.net/images/upload/tournament/${resolvedId}.png`}
                        alt="Tournament Hero"
                        className="absolute inset-0 w-full h-full object-cover opacity-60 contrast-125 saturate-50"
                        onError={(e) => { e.target.src = 'https://images.unsplash.com/photo-1554068865-c7211fa4d4ab?q=80&w=1470&auto=format&fit=crop'; }}
                    />}
                    <div className="absolute inset-0 bg-gradient-to-b from-black/80 via-black/40 to-[#0a0a0a]" />

                    <div className="relative z-10 w-full overflow-hidden select-none pointer-events-none translate-y-1/4">
                        <motion.h1
                            initial={{ opacity: 0, y: 20 }}
                            animate={{ opacity: 1, y: 0 }}
                            className="text-[80px] md:text-[180px] font-black text-white/[0.07] uppercase leading-none whitespace-nowrap text-center tracking-tighter"
                        >
                            {tournamentDetails ? tournamentDetails.eventName.split(' ').slice(0, 3).join(' ') : 'Draw'}
                        </motion.h1>
                    </div>

                    <div className="absolute top-24 left-6 z-20">
                        <button
                            onClick={() => navigate(-1)}
                            className="bg-white/10 backdrop-blur-md text-padel-green p-2 rounded-full hover:bg-padel-green hover:text-black transition-colors"
                        >
                            <ArrowLeft className="w-6 h-6" />
                        </button>
                    </div>

                    <div className="absolute bottom-10 left-0 w-full px-6 flex flex-col items-center text-center">
                        <div className="flex items-center gap-2 mb-3">
                            <span className="flex items-center gap-1.5 text-[10px] font-bold text-padel-green bg-padel-green/10 border border-padel-green/20 px-3 py-1 rounded-full uppercase tracking-widest">
                                <GitBranch className="w-3 h-3" />
                                {awaitingPublication ? 'Draw not available' : archive ? 'Archived draw' : 'Live Draw'}
                            </span>
                        </div>
                        <motion.h1
                            initial={{ opacity: 0, scale: 0.95 }}
                            animate={{ opacity: 1, scale: 1 }}
                            className="text-4xl md:text-5xl lg:text-6xl font-black text-white tracking-tighter uppercase font-display max-w-5xl"
                        >
                            {tournamentDetails ? tournamentDetails.eventName : 'Tournament Draw'}
                        </motion.h1>
                    </div>
                </div>

                <div className="container mx-auto px-4 md:px-6 max-w-7xl pt-12">
                    {awaitingPublication ? (
                        <div className="rounded-3xl border border-white/5 bg-[#0B1221] py-20 text-center text-gray-400">
                            {loading ? 'Checking draw availability...' : 'Draw not available'}
                        </div>
                    ) : (
                    <>
                    {/* Tab Switcher */}
                    <div className="flex justify-center mb-12">
                        <div className="inline-flex bg-[#131C2F]/80 p-1.5 rounded-3xl border border-white/5 shadow-2xl backdrop-blur-xl">
                            {[
                                { id: 'match-list', label: 'Match List' },
                                { id: 'brackets', label: 'Bracket' },
                                { id: 'matches', label: 'Matches' }
                            ].map((tab) => (
                                <button
                                    key={tab.id}
                                    onClick={() => setActiveTab(tab.id)}
                                    className={`px-8 md:px-12 py-3 rounded-2xl text-xs font-black uppercase tracking-[0.2em] transition-all duration-500 relative ${
                                        activeTab === tab.id 
                                            ? 'text-black z-10' 
                                            : 'text-gray-500 hover:text-white'
                                    }`}
                                >
                                    {activeTab === tab.id && (
                                        <motion.div
                                            layoutId="activeTabGlow"
                                            className="absolute inset-0 bg-padel-green rounded-2xl -z-10 shadow-[0_0_20px_rgba(154,233,0,0.4)]"
                                            transition={{ type: "spring", bounce: 0.2, duration: 0.6 }}
                                        />
                                    )}
                                    {tab.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    <AnimatePresence mode="wait">
                        {activeTab === 'matches' ? (
                            <motion.div
                                key="matches"
                                initial={{ opacity: 0, y: 20 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={{ opacity: 0, y: -20 }}
                                className="space-y-8"
                            >
                                {/* Results/Matches Filters - ORIGINAL UI */}
                                <div className="flex flex-col md:flex-row items-center gap-4 bg-[#131C2F]/80 backdrop-blur-xl border border-white/5 rounded-[2rem] p-4 shadow-2xl">
                                    <div className="relative group flex-1 w-full">
                                        <Search size={18} className="absolute left-5 top-1/2 -translate-y-1/2 text-gray-500 group-focus-within:text-padel-green transition-colors" />
                                        <input
                                            type="text"
                                            placeholder="Search players or classes..."
                                            value={searchTerm}
                                            onChange={(e) => setSearchTerm(e.target.value)}
                                            className="w-full bg-[#0B1221] border border-white/10 text-white rounded-2xl pl-14 pr-12 py-4 focus:outline-none focus:border-padel-green focus:ring-1 focus:ring-padel-green/30 transition-all font-bold text-sm"
                                        />
                                        {searchTerm && (
                                            <button onClick={() => setSearchTerm('')} className="absolute right-5 top-1/2 -translate-y-1/2 text-gray-500 hover:text-white"><X size={18} /></button>
                                        )}
                                    </div>

                                    <div className="relative w-full md:w-72">
                                        <Filter size={18} className="absolute left-5 top-1/2 -translate-y-1/2 text-padel-green pointer-events-none" />
                                        <select
                                            value={divisionFilter}
                                            onChange={(e) => setDivisionFilter(e.target.value)}
                                            className="w-full bg-[#0B1221] border border-white/10 text-white rounded-2xl pl-14 pr-12 py-4 focus:outline-none focus:border-padel-green focus:ring-1 focus:ring-padel-green/30 transition-all appearance-none cursor-pointer font-bold text-sm"
                                        >
                                            {uniqueDivisions.map(div => (
                                                <option key={div} value={div}>{div === 'All' ? 'All Divisions' : div}</option>
                                            ))}
                                        </select>
                                        <ChevronDown size={18} className="absolute right-5 top-1/2 -translate-y-1/2 text-gray-500 pointer-events-none" />
                                    </div>
                                </div>

                                <div className="space-y-4">
                                    {loading && (
                                        <div className="flex flex-col items-center justify-center py-40">
                                            <Loader2 className="w-12 h-12 text-padel-green animate-spin mb-6" />
                                            <p className="text-gray-500 font-black uppercase tracking-[0.2em] text-xs">Syncing match data...</p>
                                        </div>
                                    )}

                                    {!loading && filteredMatches.length === 0 && (
                                        <div className="py-40 text-center bg-[#131C2F]/40 rounded-[2.5rem] border border-white/5">
                                            <Search className="w-16 h-16 text-gray-700 mx-auto mb-6" />
                                            <p className="text-white font-bold text-xl mb-2">{matchesUnavailable ? 'Archived matches are unavailable.' : 'No matches found'}</p>
                                            {!matchesUnavailable && <p className="text-gray-500 text-sm">Try adjusting your search or filters.</p>}
                                        </div>
                                    )}

                                    {!loading && filteredMatches.length > 0 && (
                                        <div className="flex flex-col gap-4">
                                            {/* Desktop Table Headers */}
                                            <div className="hidden lg:grid lg:grid-cols-12 items-center px-10 py-4 text-[10px] font-black text-gray-500 uppercase tracking-[0.2em] border-b border-white/5 mb-4">
                                                <div className="col-span-11 grid grid-cols-11 items-center gap-4">
                                                    <div className="col-span-4 pl-4">Participants</div>
                                                    <div className="col-span-1 text-center font-normal opacity-50">vs</div>
                                                    <div className="col-span-4 pl-4 text-right pr-12">Participants</div>
                                                    <div className="col-span-2">Match Info</div>
                                                </div>
                                                <div className="col-span-1 text-right pr-4">Result</div>
                                            </div>

                                            {filteredMatches.map((m, idx) => {
                                                const isPlayed = m.MatchResult?.IsPlayed;
                                                const score = m.MatchResult?.Score;
                                                const winnerId = m.MatchResult?.WinnerParticipantId || m.MatchResult?.Score?.WinnerParticipantId;
                                                const hasWinnerWithoutPlay = !isPlayed && typeof m.MatchResult?.IsFirstParticipantWinner === 'boolean';
                                                const isCancelled = m.Cancellation !== null && m.Cancellation !== undefined;
                                                const isWalkover = hasWinnerWithoutPlay || isCancelled;
                                                
                                                let p1Wins = false;
                                                let p2Wins = false;

                                                if (winnerId) {
                                                    p1Wins = (m.Challenger?.Id == winnerId || m.Challenger?.EventParticipantId == winnerId || m.Challenger?.Player1Id == winnerId);
                                                    p2Wins = (m.Challenged?.Id == winnerId || m.Challenged?.EventParticipantId == winnerId || m.Challenged?.Player1Id == winnerId);
                                                } else {
                                                    p1Wins = score?.IsFirstParticipantWinner;
                                                    p2Wins = !p1Wins && m.MatchResult?.IsPlayed;
                                                }

                                                return (
                                                    <motion.div
                                                        key={m.Id || idx}
                                                        initial={{ opacity: 0, y: 10 }}
                                                        animate={{ opacity: 1, y: 0 }}
                                                        transition={{ delay: idx * 0.03 }}
                                                        className="group bg-[#131C2F]/40 hover:bg-[#131C2F] border border-white/5 rounded-3xl p-6 lg:px-6 lg:py-2.5 transition-all duration-300 shadow-lg"
                                                    >
                                                        {/* Mobile View */}
                                                        <div className="flex flex-col lg:hidden">
                                                            {/* Header */}
                                                            <div className="flex justify-between items-start pb-3 mb-3 border-b border-white/5">
                                                                <div className="flex flex-col flex-1 pr-2">
                                                                    <span className="text-[10px] text-padel-green font-bold uppercase tracking-widest leading-none mb-1.5">{m.TournamentClassName}</span>
                                                                    <span className="text-[9px] text-gray-500 font-medium leading-none">{m.Date ? new Date(m.Date).toLocaleDateString('en-GB') : 'TBD'} • {m.TournamentDrawName || m.Draw}{m.Court ? ` • ${m.Court}` : ''}</span>
                                                                </div>
                                                                {isWalkover ? (
                                                                     <span className="bg-orange-500 text-[9px] font-bold text-white px-2 py-0.5 rounded-full uppercase tracking-widest shadow-lg shrink-0">Walkover</span>
                                                                ) : (!isPlayed && !score?.FirstParticipantScore && !score?.SecondParticipantScore) ? (
                                                                    <div className="flex flex-col items-end shrink-0">
                                                                        <span className="text-[10px] font-black text-amber-500 uppercase tracking-widest leading-none mb-1">Scheduled</span>
                                                                        {!m.Court && <span className="text-[8px] text-gray-500 font-bold uppercase leading-none">No Court</span>}
                                                                    </div>
                                                                ) : null}
                                                            </div>
                                                            
                                                            {/* Players and Scores */}
                                                            <div className="flex flex-col gap-3">
                                                                <div className="flex items-center justify-between">
                                                                    <div className="flex flex-col flex-1 min-w-0 pr-3 border-l-2 border-transparent pl-2">
                                                                        <span className={`text-sm font-bold truncate leading-tight ${p1Wins ? 'text-white' : 'text-gray-400'}`}>
                                                                            {m.Challenger?.Name}
                                                                        </span>
                                                                        {m.Challenger?.Player2Name && (
                                                                            <span className={`text-sm font-bold truncate leading-tight ${p1Wins ? 'text-white' : 'text-gray-400'}`}>
                                                                                {m.Challenger.Player2Name}
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                    <span className={`text-lg font-black w-8 text-right shrink-0 ${p1Wins ? 'text-padel-green drop-shadow-[0_0_8px_rgba(154,233,0,0.5)]' : 'text-gray-500'}`}>
                                                                        {score?.FirstParticipantScore ?? '-'}
                                                                    </span>
                                                                </div>
                                                                
                                                                <div className="flex items-center justify-between">
                                                                    <div className="flex flex-col flex-1 min-w-0 pr-3 border-l-2 border-transparent pl-2">
                                                                        <span className={`text-sm font-bold truncate leading-tight ${p2Wins ? 'text-white' : 'text-gray-400'}`}>
                                                                            {m.Challenged?.Name}
                                                                        </span>
                                                                        {m.Challenged?.Player2Name && (
                                                                            <span className={`text-sm font-bold truncate leading-tight ${p2Wins ? 'text-white' : 'text-gray-400'}`}>
                                                                                {m.Challenged.Player2Name}
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                    <span className={`text-lg font-black w-8 text-right shrink-0 ${p2Wins ? 'text-padel-green drop-shadow-[0_0_8px_rgba(154,233,0,0.5)]' : 'text-gray-500'}`}>
                                                                        {score?.SecondParticipantScore ?? '-'}
                                                                    </span>
                                                                </div>
                                                            </div>

                                                            {/* Detailed Sets */}
                                                            {score?.DetailedScoring && score.DetailedScoring.length > 0 && (
                                                                <div className="flex gap-3 pt-3 mt-3 border-t border-white/5 overflow-x-auto no-scrollbar justify-start">
                                                                    {score.DetailedScoring.map((s, i) => (
                                                                        <div key={i} className="flex flex-col items-center shrink-0">
                                                                            <span className="text-[8px] text-gray-500 font-black uppercase tracking-widest mb-0.5">Set {i + 1}</span>
                                                                            <span className="text-[11px] text-gray-400 font-bold tracking-wider">
                                                                                {s.FirstParticipantScore}-{s.SecondParticipantScore}
                                                                            </span>
                                                                        </div>
                                                                    ))}
                                                                </div>
                                                            )}
                                                        </div>

                                                        {/* Desktop View */}
                                                        <div className="hidden lg:grid lg:grid-cols-12 items-center gap-0 w-full">
                                                            <div className="col-span-11 grid grid-cols-11 items-center gap-4 text-left">
                                                                <div className="col-span-4 flex items-center justify-end pr-4 text-right">
                                                                    {renderParticipant(m.Challenger, p1Wins)}
                                                                </div>
                                                                <div className="col-span-1 flex justify-center">
                                                                    <span className="text-[10px] font-black text-gray-700 italic px-2 py-0.5 bg-white/5 rounded-full border border-white/5">vs</span>
                                                                </div>
                                                                <div className="col-span-4 flex items-center pl-4">
                                                                    {renderParticipant(m.Challenged, p2Wins)}
                                                                </div>
                                                                <div className="col-span-2 flex flex-col items-start gap-0.5 border-l border-white/5 pl-4 overflow-hidden">
                                                                    <span className="text-[10px] font-black text-padel-green truncate w-full uppercase tracking-tighter">{m.TournamentClassName}</span>
                                                                    <span className="text-[9px] text-gray-500 font-bold">{m.TournamentDrawName || m.Draw}{m.Court ? ` • ${m.Court}` : ''}</span>
                                                                </div>
                                                            </div>
                                                            <div className="col-span-1 flex items-center justify-end">
                                                                {renderScore(m)}
                                                            </div>
                                                        </div>
                                                    </motion.div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            </motion.div>
                        ) : (
                            <motion.div
                                key={activeTab}
                                initial={{ opacity: 0, y: 20 }}
                                animate={{ opacity: 1, y: 0 }}
                                exit={{ opacity: 0, y: -20 }}
                                className="space-y-8"
                            >
                                {/* Controls for Brackets/Match List */}
                                <div className="flex flex-col md:flex-row md:items-end justify-between mb-8 gap-6">
                                    <div className="flex flex-col sm:flex-row gap-4">
                                        <motion.div initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} className="relative min-w-[200px]">
                                            <label className="block text-xs font-bold text-gray-400 uppercase tracking-widest mb-2">Select Class</label>
                                            <div className="relative">
                                                <select
                                                    className="w-full bg-[#131C2F] border border-white/10 text-white rounded-xl px-4 py-3 appearance-none focus:outline-none focus:border-padel-green focus:ring-1 focus:ring-padel-green transition-all shadow-lg text-sm font-medium pr-10"
                                                    value={selectedClassId}
                                                    onChange={(e) => setSelectedClassId(e.target.value)}
                                                    disabled={loading || classes.length === 0}
                                                >
                                                    {classes.length === 0 && <option>Loading...</option>}
                                                    {classes.map(c => <option key={c.Id} value={c.Id}>{c.Name}</option>)}
                                                </select>
                                                <ChevronDown size={18} className="absolute right-4 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
                                            </div>
                                        </motion.div>

                                        {availableDraws.length > 0 && (
                                            <motion.div initial={{ opacity: 0, x: 20 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.1 }} className="relative min-w-[150px]">
                                                <label className="block text-xs font-bold text-gray-400 uppercase tracking-widest mb-2">Select Stage</label>
                                                <div className="relative">
                                                    <select
                                                        className="w-full bg-[#131C2F] border border-white/10 text-white rounded-xl px-4 py-3 appearance-none focus:outline-none focus:border-padel-green focus:ring-1 focus:ring-padel-green transition-all shadow-lg text-sm font-medium pr-10"
                                                        value={selectedDrawId}
                                                        onChange={(e) => setSelectedDrawId(e.target.value)}
                                                        disabled={loading}
                                                    >
                                                        {availableDraws.map(d => <option key={d.Id} value={d.Id}>{d.Name}</option>)}
                                                    </select>
                                                    <ChevronDown size={18} className="absolute right-4 top-1/2 -translate-y-1/2 text-gray-400 pointer-events-none" />
                                                </div>
                                            </motion.div>
                                        )}
                                    </div>
                                </div>

                                <div className="bg-[#0B1221] rounded-3xl p-6 md:p-10 border border-white/5 shadow-2xl min-h-[500px] relative overflow-x-auto">
                                    {loading && (
                                        <div className="absolute inset-0 bg-[#0B1221]/80 backdrop-blur-sm z-10 flex flex-col items-center justify-center rounded-3xl">
                                            <Loader2 className="w-10 h-10 text-padel-green animate-spin mb-4" />
                                            <p className="text-white font-medium tracking-wide">{archive ? 'Loading archived draw…' : 'Fetching live draw data...'}</p>
                                        </div>
                                    )}

                                    {!loading && !error && drawData === null && classes.length > 0 && (
                                        <div className="text-center py-20 text-gray-400">Draw data not yet available for this event.</div>
                                    )}

                                    {!loading && !error && drawData && (
                                        <>
                                            {archive && drawData.length > 1 && (
                                                <label className="mb-5 flex flex-wrap items-center gap-3 text-sm text-white">Draw section
                                                    <select value={sectionIndex} onChange={event => setSectionIndex(Number(event.target.value))}
                                                        className="rounded-lg border border-white/15 bg-[#131C2F] px-3 py-2">
                                                        {drawData.map((section, index) => <option key={index} value={index}>{rankedinBracketName(section, index)}</option>)}
                                                    </select>
                                                </label>
                                            )}
                                            <KnockoutBracket key={archive ? sectionIndex : undefined}
                                                matches={archive ? [drawData[sectionIndex]].filter(Boolean) : drawData}
                                                forcedViewMode={activeTab === 'match-list' ? 'list' : 'bracket'}
                                                allMatches={matches}
                                                historical={Boolean(archive)}
                                            />
                                        </>
                                    )}
                                </div>
                            </motion.div>
                        )}
                    </AnimatePresence>
                    </>
                    )}
                </div>
            </main>
        </>
    );
}

export default TournamentDraw;
