import React, { useRef, useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { ChevronRight, ChevronLeft, MoveHorizontal } from 'lucide-react';

import { rankedinBracketOutcome, rankedinEliminationCells } from '../utils/rankedinBracket.js';

const KnockoutBracket = ({ matches, forcedViewMode, allMatches, historical = false }) => {
    const scrollContainerRef = useRef(null);
    const [activeRoundIndex, setActiveRoundIndex] = useState(0);
    const [showSwipeHint, setShowSwipeHint] = useState(true);
    const [viewMode, setViewMode] = useState(forcedViewMode || 'bracket'); // 'bracket' or 'list'

    // Set default view on mobile if not forced
    useEffect(() => {
        if (forcedViewMode) return;
        const checkMobile = () => {
            if (window.innerWidth < 768) {
                setViewMode('list');
            }
        };
        checkMobile();
        window.addEventListener('resize', checkMobile);
        return () => window.removeEventListener('resize', checkMobile);
    }, [forcedViewMode]);

    // Sync state if forcedViewMode changes
    useEffect(() => {
        if (forcedViewMode) {
            setViewMode(forcedViewMode);
        }
    }, [forcedViewMode]);

    if (!matches || !Array.isArray(matches) || matches.length === 0) {
        return <div className="text-gray-400 p-10 text-center">No bracket data available.</div>;
    }

    const cleanPlayerName = (name) => {
        if (!name) return name;
        return name.replace(/\s+[\d\(].*$/, '').trim();
    };

    const getTeamPlayers = (participant) => {
        if (!participant) return [{ name: "TBD", country: null, rating: null }];
        const p1 = participant.FirstPlayer;
        const p2 = participant.SecondPlayer;

        const players = [];
        if (p1) players.push({ name: cleanPlayerName(p1.Name), country: p1.CountryShort, rating: p1.RatingBegin });
        if (p2) players.push({ name: cleanPlayerName(p2.Name), country: p2.CountryShort, rating: p2.RatingBegin });

        if (players.length > 0) return players;
        return [{ name: cleanPlayerName(participant.Name) || "TBD", country: null, rating: null }];
    };

    const getFlagEmoji = (countryCode) => {
        if (!countryCode) return null;
        return countryCode.toUpperCase().replace(/./g, char => String.fromCodePoint(char.charCodeAt(0) + 127397));
    };

    const scrollToRound = (index) => {
        if (viewMode === 'list') {
            setActiveRoundIndex(index);
            setShowSwipeHint(false);
            return;
        }

        if (!scrollContainerRef.current) return;
        const rounds = scrollContainerRef.current.querySelectorAll('.bracket-round');
        if (rounds[index]) {
            rounds[index].scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
            setActiveRoundIndex(index);
            setShowSwipeHint(false);
        }
    };

    const handleScroll = () => {
        if (viewMode === 'list' || !scrollContainerRef.current) return;
        const container = scrollContainerRef.current;
        const rounds = container.querySelectorAll('.bracket-round');
        let closestIndex = 0;
        let minDistance = Infinity;

        rounds.forEach((round, idx) => {
            const rect = round.getBoundingClientRect();
            const containerRect = container.getBoundingClientRect();
            const distance = Math.abs((rect.left + rect.width / 2) - (containerRect.left + containerRect.width / 2));
            if (distance < minDistance) {
                minDistance = distance;
                closestIndex = idx;
            }
        });

        if (closestIndex !== activeRoundIndex) {
            setActiveRoundIndex(closestIndex);
        }
        if (container.scrollLeft > 20) {
            setShowSwipeHint(false);
        }
    };

    let eliminationCount = 0;
    const archivedMatches = historical ? new Map((allMatches || []).map(match => [String(match.Id), match])) : null;

    return (
        <div className="flex flex-col gap-8 md:gap-12">
            {/* View Mode Toggle - only if not forced */}
            {!forcedViewMode && (
                <div className="flex justify-center md:justify-end">
                    <div className="bg-white/5 border border-white/10 p-1 rounded-2xl flex items-center shadow-lg backdrop-blur-md">
                        <button 
                            onClick={() => setViewMode('list')}
                            className={`px-6 py-2 rounded-xl text-xs font-black uppercase tracking-widest transition-all ${viewMode === 'list' ? 'bg-padel-green text-black shadow-lg shadow-padel-green/20' : 'text-gray-400 hover:text-white'}`}
                        >
                            Match List
                        </button>
                        <button 
                            onClick={() => setViewMode('bracket')}
                            className={`px-6 py-2 rounded-xl text-xs font-black uppercase tracking-widest transition-all ${viewMode === 'bracket' ? 'bg-padel-green text-black shadow-lg shadow-padel-green/20' : 'text-gray-400 hover:text-white'}`}
                        >
                            Bracket
                        </button>
                    </div>
                </div>
            )}

            {matches.map((bracket, bracketIndex) => {
                if (bracket.BaseType === 'RoundRobin') {
                    const pool = bracket.RoundRobin;
                    if (!pool) return null;
                    return (
                        <div key={`rr-${bracketIndex}`} className="bg-[#131C2F] rounded-2xl border border-white/5 overflow-hidden shadow-xl">
                            <div className="bg-padel-green/10 border-b border-padel-green/20 p-4">
                                <h3 className="text-white font-bold font-display tracking-wide">{pool.Name || 'Group Stage'}</h3>
                            </div>
                            <div className="overflow-x-auto">
                                <table className="w-full text-left border-collapse">
                                    <thead>
                                        <tr className="bg-black/20 text-xs uppercase tracking-wider text-gray-400 border-b border-white/5">
                                            <th className="p-4 font-bold">Pos</th>
                                            <th className="p-4 font-bold">Team</th>
                                            <th className="p-4 font-bold text-center">P</th>
                                            <th className="p-4 font-bold text-center">W</th>
                                            <th className="p-4 font-bold text-center">L</th>
                                            <th className="p-4 font-bold text-center">Pts</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {pool.Standings?.sort((a, b) => a.Standing - b.Standing).map((row, rowIdx) => (
                                            <tr key={rowIdx} className="border-b border-white/5 hover:bg-white/5 transition-colors">
                                                <td className="p-4">
                                                    <span className={`w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold ${row.Standing === 1 ? 'bg-padel-green text-black' : 'bg-white/10 text-white'}`}>
                                                        {row.Standing}
                                                    </span>
                                                </td>
                                                <td className="p-4">
                                                    {row.DoublesPlayer1Model && (
                                                        <>
                                                            <div className="font-bold text-white text-sm">{cleanPlayerName(row.DoublesPlayer1Model.Name)}</div>
                                                            <div className="text-gray-400 text-xs">{cleanPlayerName(row.DoublesPlayer2Model?.Name) || ''}</div>
                                                        </>
                                                    )}
                                                    {!row.DoublesPlayer1Model && (
                                                        <div className="font-bold text-white text-sm">{cleanPlayerName(row.ParticipantName) || 'TBD'}</div>
                                                    )}
                                                </td>
                                                <td className="p-4 text-center text-gray-300 font-medium">{row.Played}</td>
                                                <td className="p-4 text-center text-padel-green font-bold">{row.Wins}</td>
                                                <td className="p-4 text-center text-red-400 font-medium">{row.Losses}</td>
                                                <td className="p-4 text-center text-white font-display text-lg">{row.MatchPoints}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    );
                }

                if (bracket.BaseType === 'Elimination') {
                    eliminationCount++;
                    if (eliminationCount > 1) return null;

                    const cells = historical ? rankedinEliminationCells(bracket.Elimination) : bracket.Elimination?.DrawData?.flat() ?? [];
                    if (!cells.length) return null;

                    const roundsMap = {};
                    for (const cell of cells) {
                        if (!cell || !(cell.MatchCell || cell.MatchViewModel || (historical && cell.MatchId))) continue;
                        const match = cell.MatchCell || cell;
                        const round = match.Round;
                        if (round === undefined) continue;
                        roundsMap[round] ??= [];
                        if (!roundsMap[round].some(existing => (existing.MatchCell || existing).MatchId === match.MatchId)) {
                            roundsMap[round].push(cell);
                        }
                    }

                    const sortedRounds = Object.keys(roundsMap).map(Number).sort((a, b) => a - b).map(roundKey => {
                        return roundsMap[roundKey].sort((a, b) => {
                            const ordA = (a.MatchCell || a).MatchOrder || 0;
                            const ordB = (b.MatchCell || b).MatchOrder || 0;
                            return ordA - ordB;
                        });
                    });

                    const roundNames = sortedRounds.map((_, i) => {
                        if (i === sortedRounds.length - 1) return 'Final';
                        if (i === sortedRounds.length - 2) return 'Semis';
                        if (i === sortedRounds.length - 3) return 'Quarters';
                        return `R${i + 1}`;
                    });

                    return (
                        <div key={`elim-${bracketIndex}`} className="w-full space-y-6">
                            {/* Round Navigation */}
                            <div className={`${viewMode === 'bracket' ? 'flex md:hidden' : 'flex'} items-center justify-between bg-black/20 p-2 rounded-2xl border border-white/5 sticky top-0 z-30 backdrop-blur-md`}>
                                <button
                                    onClick={() => scrollToRound(Math.max(0, activeRoundIndex - 1))}
                                    className="p-2 text-padel-green disabled:opacity-30"
                                    disabled={activeRoundIndex === 0}
                                >
                                    <ChevronLeft size={20} />
                                </button>

                                <div className="flex gap-2 overflow-x-auto no-scrollbar px-2">
                                    {roundNames.map((name, i) => (
                                        <button
                                            key={i}
                                            onClick={() => scrollToRound(i)}
                                            className={`px-4 py-1.5 rounded-full text-[10px] font-bold uppercase tracking-widest transition-all shrink-0 ${activeRoundIndex === i
                                                    ? 'bg-padel-green text-black'
                                                    : 'bg-white/5 text-gray-400 border border-white/5'
                                                }`}
                                        >
                                            {name}
                                        </button>
                                    ))}
                                    <button
                                        onClick={() => scrollToRound(sortedRounds.length)}
                                        className={`px-4 py-1.5 rounded-full text-[10px] font-bold uppercase tracking-widest transition-all shrink-0 ${activeRoundIndex === sortedRounds.length
                                                ? 'bg-[#FFD700] text-black'
                                                : 'bg-white/5 text-gray-400 border border-white/5'
                                            }`}
                                    >
                                        Winner
                                    </button>
                                </div>

                                <button
                                    onClick={() => scrollToRound(Math.min(sortedRounds.length, activeRoundIndex + 1))}
                                    className="p-2 text-padel-green disabled:opacity-30"
                                    disabled={activeRoundIndex === sortedRounds.length}
                                >
                                    <ChevronRight size={20} />
                                </button>
                            </div>

                            <AnimatePresence>
                                {showSwipeHint && viewMode === 'bracket' && (
                                    <motion.div
                                        initial={{ opacity: 0, y: 10 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        exit={{ opacity: 0 }}
                                        className="md:hidden flex items-center justify-center gap-2 text-padel-green/60 text-[10px] font-bold uppercase tracking-[0.2em] py-2"
                                    >
                                        <MoveHorizontal size={14} className="animate-pulse" />
                                        Swipe to view Rounds
                                    </motion.div>
                                )}
                            </AnimatePresence>

                            <div
                                ref={scrollContainerRef}
                                onScroll={handleScroll}
                                className={`${viewMode === 'bracket' ? 'flex gap-8 overflow-x-auto pb-10 custom-scrollbar snap-x snap-mandatory scroll-smooth' : 'flex flex-col gap-6 pb-10'} pt-4 group`}
                                style={{ minWidth: "100%" }}
                            >
                                {sortedRounds.map((roundMatches, roundIndex) => {
                                    if (viewMode === 'list' && activeRoundIndex !== roundIndex) return null;

                                    return (
                                        <div key={roundIndex} className={`${viewMode === 'bracket' ? 'bracket-round flex flex-col justify-around min-w-[280px] md:min-w-[320px] relative gap-4 snap-center' : 'w-full max-w-2xl mx-auto space-y-4'}`}>
                                            <h3 className={`${viewMode === 'bracket' ? 'hidden md:block' : 'block'} text-center font-bold text-padel-green mb-6 tracking-widest uppercase text-xs min-h-[16px]`}>
                                                {roundIndex === sortedRounds.length - 1 ? 'Final' :
                                                    roundIndex === sortedRounds.length - 2 ? 'Semi Finals' :
                                                        roundIndex === sortedRounds.length - 3 ? 'Quarter Finals' :
                                                            `Round ${roundIndex + 1}`}
                                            </h3>

                                            <div className={`${viewMode === 'bracket' ? 'flex flex-col justify-around h-full gap-6' : 'grid gap-4 md:grid-cols-1'}`}>
                                                {roundMatches.map((cell, cellIndex) => {
                                                    const m = cell.MatchCell || cell;
                                                    let scoreObj = m.MatchResults?.Score || m.MatchViewModel?.Score || m.Score;
                                                    let hasScore = m.MatchResults?.HasScore || m.MatchViewModel?.HasScore || m.HasScore || (scoreObj && scoreObj.FirstParticipantScore !== null);
                                                    const winnerId = m.MatchResults?.WinnerParticipantId || m.MatchViewModel?.WinnerParticipantId || m.WinnerParticipantId;

                                                    const team1Players = getTeamPlayers(cell.ChallengerParticipant || m.ChallengerParticipant);
                                                    const team2Players = getTeamPlayers(cell.ChallengedParticipant || m.ChallengedParticipant);

                                                    // Merge missing scores from allMatches if available
                                                    if (!historical && !hasScore && allMatches?.length) {
                                                        const t1Names = team1Players.map(p => p.name).filter(n => n && n !== 'Bye' && n !== 'TBD');
                                                        const t2Names = team2Players.map(p => p.name).filter(n => n && n !== 'Bye' && n !== 'TBD');
                                                        
                                                        if (t1Names.length > 0 && t2Names.length > 0) {
                                                            const foundMatchInfo = allMatches.reduce((found, am) => {
                                                                if (found) return found;
                                                                if (!am.Challenger?.Name || !am.Challenged?.Name) return null;
                                                                
                                                                const amT1 = [am.Challenger.Name, am.Challenger.Player2Name].filter(Boolean).map(cleanPlayerName);
                                                                const amT2 = [am.Challenged.Name, am.Challenged.Player2Name].filter(Boolean).map(cleanPlayerName);
                                                                
                                                                const isNormal = t1Names.every(n => amT1.includes(n)) && t2Names.every(n => amT2.includes(n));
                                                                const isReversed = t1Names.every(n => amT2.includes(n)) && t2Names.every(n => amT1.includes(n));
                                                                
                                                                if (isNormal) return { am, reversed: false };
                                                                if (isReversed) return { am, reversed: true };
                                                                return null;
                                                            }, null);

                                                            if (foundMatchInfo && foundMatchInfo.am.MatchResult?.HasScore) {
                                                                hasScore = true;
                                                                scoreObj = foundMatchInfo.am.MatchResult.Score;
                                                                if (foundMatchInfo.reversed) {
                                                                    scoreObj = {
                                                                        ...scoreObj,
                                                                        IsFirstParticipantWinner: !scoreObj.IsFirstParticipantWinner
                                                                    };
                                                                }
                                                            }
                                                        }
                                                    }

                                                    let isFirstWinner = false;
                                                    let isSecondWinner = false;

                                                    if (historical) {
                                                        const outcome = rankedinBracketOutcome(cell, archivedMatches);
                                                        hasScore = outcome.played;
                                                        isFirstWinner = outcome.firstWon === true;
                                                        isSecondWinner = outcome.firstWon === false;
                                                    } else if (hasScore) {
                                                        if (winnerId) {
                                                            isFirstWinner = (cell.ChallengerParticipant?.Id == winnerId || cell.ChallengerParticipant?.EventParticipantId == winnerId || m.ChallengerParticipant?.Id == winnerId || m.ChallengerParticipant?.EventParticipantId == winnerId);
                                                            isSecondWinner = (cell.ChallengedParticipant?.Id == winnerId || cell.ChallengedParticipant?.EventParticipantId == winnerId || m.ChallengedParticipant?.Id == winnerId || m.ChallengedParticipant?.EventParticipantId == winnerId);
                                                        }

                                                        if (!isFirstWinner && !isSecondWinner) {
                                                            isFirstWinner = scoreObj?.IsFirstParticipantWinner || m.MatchViewModel?.IsFirstParticipantWinner || false;
                                                            isSecondWinner = !isFirstWinner;
                                                        }
                                                    }



                                                    return (
                                                        <motion.div
                                                            key={m.MatchId || cellIndex}
                                                            initial={{ opacity: 0, scale: 0.95 }}
                                                            animate={{ opacity: 1, scale: 1 }}
                                                            transition={{ delay: (roundIndex * 0.1) + (cellIndex * 0.05) }}
                                                            className="relative bg-[#131C2F] rounded-xl border border-white/5 p-4 shadow-xl hover:border-padel-green/50 transition-colors z-10 w-full"
                                                        >
                                                            <div className={`flex justify-between items-center pb-3 border-b border-white/5 mb-3 ${hasScore && isFirstWinner ? 'text-white font-bold' : 'text-gray-400'}`}>
                                                                <div className="flex items-center gap-3">
                                                                    <div className={`w-6 h-6 rounded-full flex items-center justify-center font-display text-[10px] shrink-0 ${hasScore && isFirstWinner ? 'bg-padel-green text-black' : 'bg-[#1a1a1a] text-white'}`}>
                                                                        {(cellIndex * 2) + 1}
                                                                    </div>
                                                                    <div className="flex flex-col gap-1">
                                                                        {team1Players.map((player, idx) => (
                                                                            <div key={idx} className="flex items-center gap-1.5 leading-none">
                                                                                {player.country && <span className="text-xs">{getFlagEmoji(player.country)}</span>}
                                                                                <span className="truncate max-w-[140px] text-xs md:text-sm font-medium">{player.name}</span>
                                                                            </div>
                                                                        ))}
                                                                    </div>
                                                                </div>
                                                            </div>

                                                            <div className={`flex justify-between items-center ${hasScore && isSecondWinner ? 'text-white font-bold' : 'text-gray-400'}`}>
                                                                <div className="flex items-center gap-3">
                                                                    <div className={`w-6 h-6 rounded-full flex items-center justify-center font-display text-[10px] shrink-0 ${hasScore && isSecondWinner ? 'bg-padel-green text-black' : 'bg-[#1a1a1a] text-white'}`}>
                                                                        {(cellIndex * 2) + 2}
                                                                    </div>
                                                                    <div className="flex flex-col gap-1">
                                                                        {team2Players.map((player, idx) => (
                                                                            <div key={idx} className="flex items-center gap-1.5 leading-none">
                                                                                {player.country && <span className="text-xs">{getFlagEmoji(player.country)}</span>}
                                                                                <span className="truncate max-w-[140px] text-xs md:text-sm font-medium">{player.name}</span>
                                                                            </div>
                                                                        ))}
                                                                    </div>
                                                                </div>
                                                            </div>

                                                            {hasScore && (
                                                                <div className="absolute right-4 top-[50%] -translate-y-1/2 bg-padel-green text-black text-[8px] font-black px-2 py-0.5 rounded-full shadow-lg border border-padel-green/50 z-20">
                                                                    PLAYED
                                                                </div>
                                                            )}
                                                        </motion.div>
                                                    );
                                                })}
                                            </div>
                                        </div>
                                    );
                                })}

                                {(viewMode === 'bracket' || activeRoundIndex === sortedRounds.length) && sortedRounds.length > 0 && (() => {
                                    const finalRound = sortedRounds[sortedRounds.length - 1];
                                    const finalMatchCell = finalRound.length > 0 ? finalRound[0] : null;
                                    let finalWinnerPlayers = null;

                                    if (finalMatchCell) {
                                        const fm = finalMatchCell.MatchCell || finalMatchCell;
                                        let scoreObj = fm.MatchResults?.Score || fm.MatchViewModel?.Score || fm.Score;
                                        let hasScore = fm.MatchResults?.HasScore || fm.MatchViewModel?.HasScore || fm.HasScore || (scoreObj && scoreObj.FirstParticipantScore !== null);
                                        const winnerId = fm.MatchResults?.WinnerParticipantId || fm.MatchViewModel?.WinnerParticipantId || fm.WinnerParticipantId;

                                        const fTeam1Players = getTeamPlayers(finalMatchCell.ChallengerParticipant || fm.ChallengerParticipant);
                                        const fTeam2Players = getTeamPlayers(finalMatchCell.ChallengedParticipant || fm.ChallengedParticipant);

                                        if (!historical && !hasScore && allMatches?.length) {
                                            const t1Names = fTeam1Players.map(p => p.name).filter(n => n && n !== 'Bye' && n !== 'TBD');
                                            const t2Names = fTeam2Players.map(p => p.name).filter(n => n && n !== 'Bye' && n !== 'TBD');
                                            
                                            if (t1Names.length > 0 && t2Names.length > 0) {
                                                const foundMatchInfo = allMatches.reduce((found, am) => {
                                                    if (found) return found;
                                                    if (!am.Challenger?.Name || !am.Challenged?.Name) return null;
                                                    
                                                    const amT1 = [am.Challenger.Name, am.Challenger.Player2Name].filter(Boolean).map(cleanPlayerName);
                                                    const amT2 = [am.Challenged.Name, am.Challenged.Player2Name].filter(Boolean).map(cleanPlayerName);
                                                    
                                                    const isNormal = t1Names.every(n => amT1.includes(n)) && t2Names.every(n => amT2.includes(n));
                                                    const isReversed = t1Names.every(n => amT2.includes(n)) && t2Names.every(n => amT1.includes(n));
                                                    
                                                    if (isNormal) return { am, reversed: false };
                                                    if (isReversed) return { am, reversed: true };
                                                    return null;
                                                }, null);

                                                if (foundMatchInfo && foundMatchInfo.am.MatchResult?.HasScore) {
                                                    hasScore = true;
                                                    scoreObj = foundMatchInfo.am.MatchResult.Score;
                                                    if (foundMatchInfo.reversed) {
                                                        scoreObj = {
                                                            ...scoreObj,
                                                            IsFirstParticipantWinner: !scoreObj.IsFirstParticipantWinner
                                                        };
                                                    }
                                                }
                                            }
                                        }

                                        if (historical) {
                                            const outcome = rankedinBracketOutcome(finalMatchCell, archivedMatches);
                                            if (outcome.firstWon === true) finalWinnerPlayers = fTeam1Players;
                                            if (outcome.firstWon === false) finalWinnerPlayers = fTeam2Players;
                                        } else if (hasScore) {
                                            let isFirstWinner = false;
                                            let isSecondWinner = false;

                                            if (winnerId) {
                                                isFirstWinner = (finalMatchCell.ChallengerParticipant?.Id == winnerId || finalMatchCell.ChallengerParticipant?.EventParticipantId == winnerId || fm.ChallengerParticipant?.Id == winnerId || fm.ChallengerParticipant?.EventParticipantId == winnerId);
                                                isSecondWinner = (finalMatchCell.ChallengedParticipant?.Id == winnerId || finalMatchCell.ChallengedParticipant?.EventParticipantId == winnerId || fm.ChallengedParticipant?.Id == winnerId || fm.ChallengedParticipant?.EventParticipantId == winnerId);
                                            }

                                            if (!isFirstWinner && !isSecondWinner) {
                                                isFirstWinner = scoreObj?.IsFirstParticipantWinner || fm.MatchViewModel?.IsFirstParticipantWinner || false;
                                                isSecondWinner = !isFirstWinner;
                                            }

                                            if (isFirstWinner) finalWinnerPlayers = fTeam1Players;
                                            else if (isSecondWinner) finalWinnerPlayers = fTeam2Players;
                                        }
                                    }

                                    return (
                                        <div className={`${viewMode === 'bracket' ? 'bracket-round flex flex-col justify-around min-w-[280px] md:min-w-[320px] relative gap-4 snap-center' : 'w-full max-w-2xl mx-auto space-y-4'}`}>
                                            <h3 className={`${viewMode === 'bracket' ? 'hidden md:block' : 'block'} text-center font-bold text-[#FFD700] mb-6 tracking-widest uppercase text-xs font-display`}>
                                                Winner
                                            </h3>
                                            <div className={`${viewMode === 'bracket' ? 'flex flex-col justify-around h-full gap-6' : 'flex flex-col'}`}>
                                                <motion.div
                                                    initial={{ opacity: 0, scale: 0.95 }}
                                                    animate={{ opacity: 1, scale: 1 }}
                                                    transition={{ delay: sortedRounds.length * 0.1 }}
                                                    className={`relative bg-[#131C2F] rounded-xl border p-4 shadow-xl z-10 w-full flex flex-col justify-center gap-3 ${finalWinnerPlayers ? 'border-[#FFD700] shadow-[#FFD700]/10' : 'border-white/5 text-gray-500'}`}
                                                >
                                                    <div className="flex items-center gap-4">
                                                        <div className="w-10 h-10 rounded-full bg-[#FFD700]/10 text-[#FFD700] flex items-center justify-center shrink-0">
                                                            <span className="text-xl">🏆</span>
                                                        </div>
                                                        <div className="flex flex-col gap-1 w-full">
                                                            {finalWinnerPlayers ? (
                                                                finalWinnerPlayers.map((player, idx) => (
                                                                    <div key={idx} className="flex items-center gap-2 leading-none text-white">
                                                                        {player.country && <span className="text-sm">{getFlagEmoji(player.country)}</span>}
                                                                        <span className="truncate max-w-[140px] text-lg font-bold font-display">{player.name}</span>
                                                                    </div>
                                                                ))
                                                            ) : (
                                                                <span className="font-medium italic text-gray-400">TBD</span>
                                                            )}
                                                        </div>
                                                    </div>
                                                </motion.div>
                                            </div>
                                        </div>
                                    );
                                })()}
                            </div>
                        </div>
                    );
                }
                return null;
            })}
        </div>
    );
};

export default KnockoutBracket;
