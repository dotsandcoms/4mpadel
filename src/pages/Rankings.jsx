import React, { useState, useEffect, useMemo, useRef } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { Link, useNavigate } from 'react-router-dom';
import { Trophy, Target, TrendingUp, Star, ChevronDown, CheckCircle2, Users, Search, ChevronLeft, ChevronRight, X, MapPin, Download, Share2, Instagram, User } from 'lucide-react';
import { useRankedin } from '../hooks/useRankedin';
import { unpublishedRankingMessage } from '../utils/publicRankingSource.js';
import { supabase } from '../supabaseClient';
import RankingDetailsModal from '../components/RankingDetailsModal';
import NativeRankingResultsDialog from '../components/NativeRankingResultsDialog';
import { createRankingProfileIndex, formatSapaRankingEdition, indexRankingProfile, rankingEditionProfile, rankingEditionProfilePath } from '../utils/sapaRankingEditionDisplay.js';
import { nativeCircuitRankingCategory, SAPA_MAIN_RANKING_LIMIT, SAPA_MAIN_RANKINGS, sapaMainRankingCategory } from '../../mobile/src/lib/sapa-main-ranking-edition.ts';
import sapaLogo from '../assets/sapa-logo.svg';
import brollLogo from '../assets/BrollLogo.png';
import rankingsHero from '../assets/rankings-hero.png';

const ORG_LABELS = {
  15809: 'SAPA',
  16317: 'Broll Pro Tour',
  16482: 'SA Grand Tour'
};

const ORG_CATEGORIES = {
  15809: [ // SAPA
    { id: 'men', label: 'Men', rankingType: 3, ageGroup: 82 },
    { id: 'ladies', label: 'Women', rankingType: 4, ageGroup: 83 }
  ],
  16317: [ // Broll Pro Tour
    { id: 'men', label: 'Men', rankingType: 3, ageGroup: 82 },
    { id: 'ladies', label: 'Women', rankingType: 4, ageGroup: 83 }
  ],
  16482: [ // SA Grand Tour
    { id: 'mo35', label: 'Men Over 35', rankingType: 3, ageGroup: 2 },
    { id: 'mo40', label: 'Men Over 40', rankingType: 3, ageGroup: 3 },
    { id: 'mo45', label: 'Men Over 45', rankingType: 3, ageGroup: 4 },
    { id: 'mo50', label: 'Men Over 50', rankingType: 3, ageGroup: 5 },
    { id: 'mo55', label: 'Men Over 55', rankingType: 3, ageGroup: 6 }
  ]
};

const ORG_LOGOS = {
  15809: sapaLogo,
  16317: brollLogo
};
const EMPTY_RANKINGS = {};

const getInitials = (name) => {
  if (!name) return '';
  const parts = name.split(' ');
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return name.substring(0, 2).toUpperCase();
};

const RankingExplanation = () => (
  <div className="grid md:grid-cols-3 gap-6 mb-16 relative z-10">
    {[
      {
        icon: <Target className="w-7 h-7 text-padel-green" />,
        title: 'Play Tournaments',
        desc: 'Compete in SAPA sanctioned events across various tiers, from Bronze up to Major.',
      },
      {
        icon: <Trophy className="w-7 h-7 text-padel-green" />,
        title: 'Earn Points',
        desc: 'Your performance dictates your points. Higher tier events offer significantly larger rewards.',
      },
      {
        icon: <TrendingUp className="w-7 h-7 text-padel-green" />,
        title: 'Climb the Ranks',
        desc: 'Only your Best 8 tournaments count towards your official national ranking. (Cat 3 & 4 proportionate where applicable)',
      }
    ].map((step, idx) => (
      <motion.div
        key={idx}
        initial={{ opacity: 0, y: 20 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true }}
        transition={{ delay: 0.1 * idx }}
        className="bg-white/[0.02] backdrop-blur-md border border-white/10 p-6 md:p-8 rounded-3xl hover:bg-white/[0.05] transition-colors group relative overflow-hidden"
      >
        <div className="absolute top-0 right-0 w-24 h-24 bg-padel-green/5 blur-2xl rounded-full" />
        <div className="bg-white/5 w-14 h-14 rounded-2xl flex items-center justify-center mb-6 group-hover:scale-105 group-hover:bg-padel-green/20 transition-all border border-white/5">
          {step.icon}
        </div>
        <h3 className="text-lg md:text-xl font-bold text-white mb-2">{step.title}</h3>
        <p className="text-gray-400 text-xs md:text-sm leading-relaxed">{step.desc}</p>
      </motion.div>
    ))}
  </div>
);

const RankingSlider = ({ title, playersData, onPlayerClick, snapshot }) => {
  const scrollRef = useRef(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(true);

  const updateArrows = () => {
    const el = scrollRef.current;
    if (!el) return;
    setCanScrollLeft(el.scrollLeft > 10);
    setCanScrollRight(el.scrollLeft < el.scrollWidth - el.clientWidth - 10);
  };

  const scroll = (e, dir) => {
    if (e) e.stopPropagation();
    const el = scrollRef.current;
    if (!el) return;
    el.scrollBy({ left: dir * 260, behavior: 'smooth' });
  };

  const handleCardClick = (player) => {
    // Pass the full rankings-list player (with nested playerRecord), not the DB
    // record alone — RankingDetailsModal expects selectedPlayer.playerRecord.
    if (player.profilePath || player.playerRecord) {
      onPlayerClick(player);
    }
  };

  if (!playersData || playersData.length === 0) return null;
  return (
    <div className="mb-16 last:mb-0">
      <div className="flex items-center gap-3 mb-6 px-6 md:px-12">
        <Trophy className="w-5 h-5 text-padel-green" />
        <div><h3 className="text-xl md:text-2xl font-bold text-white uppercase tracking-wider">{title}</h3>
          {snapshot?.edition && <time className="text-sm text-gray-400" dateTime={snapshot.edition}>{formatSapaRankingEdition(snapshot)}</time>}
        </div>
      </div>
      <div className="relative">
        {/* Left Arrow */}
        <button
          onClick={(e) => scroll(e, -1)}
          className={`absolute left-2 md:left-6 top-1/2 -translate-y-1/2 z-30 w-11 h-11 rounded-full bg-black/80 backdrop-blur-md border border-white/10 flex items-center justify-center text-white shadow-2xl transition-all duration-300 hover:bg-padel-green hover:text-black hover:border-padel-green active:scale-95 ${canScrollLeft ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'}`}
          aria-label="Scroll left"
        >
          <ChevronLeft className="w-5 h-5" />
        </button>

        {/* Right Arrow */}
        <button
          onClick={(e) => scroll(e, 1)}
          className={`absolute right-2 md:right-6 top-1/2 -translate-y-1/2 z-30 w-11 h-11 rounded-full bg-black/80 backdrop-blur-md border border-white/10 flex items-center justify-center text-white shadow-2xl transition-all duration-300 hover:bg-padel-green hover:text-black hover:border-padel-green active:scale-95 ${canScrollRight ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'}`}
          aria-label="Scroll right"
        >
          <ChevronRight className="w-5 h-5" />
        </button>

        {/* Scroll Container */}
        <div
          ref={scrollRef}
          onScroll={updateArrows}
          className="flex gap-5 overflow-x-auto pb-6 snap-x px-6 md:px-12 nice-scrollbar scroll-smooth"
        >
          {playersData.map((player, index) => (
            <motion.div
              key={player.id || index}
              initial={{ opacity: 0, x: 25 }}
              whileInView={{ opacity: 1, x: 0 }}
              viewport={{ once: true }}
              transition={{ delay: Math.min(index * 0.05, 0.4) }}
              className={`w-[170px] md:w-[200px] relative group rounded-2xl overflow-hidden snap-center shadow-xl border border-white/5 bg-black/40 flex-shrink-0 ${player.profilePath || player.hasLocalProfile ? 'cursor-pointer hover:border-padel-green/50' : ''}`}
              onClick={player.profilePath ? undefined : () => handleCardClick(player)}
            >
              {player.profilePath && <Link to={player.profilePath} className="absolute inset-0 z-20" aria-label={`View ${player.name}'s profile`} />}
              <div className="slider-card-media h-[200px] md:h-[230px] w-full relative bg-gradient-to-br from-[#1a1a1a] to-[#0a0a0a] flex items-center justify-center">
                {player.image && !player._imgError ? (
                  <img
                    src={player.image}
                    alt={player.name}
                    className={`w-full h-full object-cover object-top filter opacity-80 group-hover:opacity-100 transition-all duration-500 scale-100 group-hover:scale-105 ${player.hasLocalProfile ? '' : 'grayscale group-hover:grayscale-0'}`}
                    onError={(e) => { e.currentTarget.style.display = 'none'; e.currentTarget.nextElementSibling && (e.currentTarget.nextElementSibling.style.display = 'flex'); }}
                  />
                ) : null}
                {/* Fallback initials */}
                <div
                  className="absolute inset-0 w-full h-full flex flex-col items-center justify-center opacity-85 bg-gradient-to-b from-[#253247] to-[#141d2e]"
                  style={{ display: player.image && !player._imgError ? 'none' : 'flex' }}
                >
                  <div className="w-14 h-14 rounded-full bg-[#E2E4EB] flex items-center justify-center shadow-2xl mb-4">
                    <span className="text-xl font-black text-[#2B3B60] tracking-tighter">{getInitials(player.name)}</span>
                  </div>
                </div>
                {player.hasLocalProfile && (
                  <div className="absolute top-2 left-2 bg-padel-green/90 backdrop-blur-sm text-black text-[7px] font-black uppercase tracking-widest px-2 py-0.5 rounded-full shadow-lg z-10">
                    4M Profile
                  </div>
                )}
                <div className="absolute inset-0 bg-gradient-to-t from-black via-black/30 to-transparent" />

                {/* View Profile Overlay */}
                {player.hasLocalProfile && (
                  <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center z-20">
                    <span className="bg-white text-black px-3.5 py-1 rounded-full text-[10px] font-bold transform translate-y-3 group-hover:translate-y-0 transition-all duration-300">
                      View Profile
                    </span>
                  </div>
                )}
              </div>
              <div className="absolute bottom-0 left-0 right-0 p-3.5 bg-gradient-to-t from-black via-black/85 to-transparent">
                <p className="text-padel-green font-black mb-0.5 text-[7px] tracking-widest uppercase flex items-center gap-1"><Star className="w-2 h-2 fill-padel-green" /> {player.rank}</p>
                <h4 className="text-sm font-bold text-white mb-1.5 line-clamp-1 group-hover:text-padel-green transition-colors">{player.name}</h4>
                <div className="flex justify-between items-center border-t border-white/10 pt-2">
                  <div>
                    <p className="text-[7px] text-gray-500 uppercase font-bold tracking-widest leading-none mb-0.5">Points</p>
                    <p className="text-xs font-black text-white">{player.points.toLocaleString()}</p>
                  </div>
                </div>
              </div>
            </motion.div>
          ))}
        </div>
      </div>
    </div>
  );
};

const TierCard = ({ tier }) => {
  const [isOpen, setIsOpen] = useState(false);
  const headers = tier.headers || ['Winner', 'Finals', 'Semis', 'Quarters', 'R16', 'R32'];

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.98 }}
      whileInView={{ opacity: 1, scale: 1 }}
      viewport={{ once: true }}
      className={`border border-white/10 rounded-3xl overflow-hidden backdrop-blur-md transition-all duration-300 relative group
            ${isOpen ? 'bg-white/10 shadow-2xl shadow-black/50 border-white/20' : 'bg-white/5 hover:bg-white/[0.08]'}`}
    >
      {/* Glowing background gradient based on tier color */}
      <div className={`absolute top-0 right-0 w-64 h-64 ${tier.bgGradient} opacity-10 blur-[100px] rounded-full pointer-events-none group-hover:opacity-20 transition-opacity`} />

      {/* Header / Clickable area */}
      <div
        className="p-5 md:p-6 cursor-pointer flex items-center justify-between gap-4 relative z-10"
        onClick={() => setIsOpen(!isOpen)}
      >
        <div className="flex items-center gap-4 md:gap-5">
          <div className={`w-12 h-12 md:w-14 md:h-14 rounded-2xl ${tier.bgIcon} flex items-center justify-center shadow-lg flex-shrink-0 transition-all group-hover:scale-105 border border-white/5`}>
            <Star className={`w-5 h-5 md:w-6 h-6 ${tier.iconColor}`} />
          </div>
          <div>
            <h2 className="text-base md:text-xl font-black text-white uppercase tracking-wider leading-tight">
              {tier.type} <span className="text-white/30 font-medium hidden sm:inline ml-1">Tier</span>
            </h2>
            <div className="flex items-center gap-4 text-[9px] md:text-xs font-black uppercase tracking-widest mt-1">
              <span className="text-padel-green flex items-center gap-1">
                <CheckCircle2 className="w-3.5 h-3.5" /> Up to {tier.maxPoints} pts
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <span className="text-[10px] font-black text-gray-500 uppercase tracking-widest hidden lg:block">
            {isOpen ? 'Close' : 'Breakdown'}
          </span>
          <button className={`w-9 h-9 md:w-10 h-10 rounded-full bg-white/5 border border-white/10 flex items-center justify-center transition-all duration-300 ${isOpen ? 'rotate-180 bg-white/25' : 'group-hover:bg-white/10'}`}>
            <ChevronDown className="w-4 h-4 text-white" />
          </button>
        </div>
      </div>

      {/* Expandable Table Content */}
      <AnimatePresence>
        {isOpen && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            className="overflow-hidden border-t border-white/10 bg-black/40"
          >
            <div className="p-4 md:p-6 overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[600px]">
                <thead>
                  <tr>
                    <th className="py-3 px-3 text-[10px] uppercase tracking-widest font-black text-gray-500 border-b border-white/10 w-20">Cat</th>
                    {headers.map((header, hIdx) => (
                      <th
                        key={hIdx}
                        className={`py-3 px-3 text-[10px] uppercase tracking-widest font-black text-gray-500 border-b border-white/10 text-right ${hIdx === headers.length - 1 ? 'pr-6' : ''
                          }`}
                      >
                        {header}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {tier.rows.map((row, idx) => {
                    const rowPoints = row.points || [row.winner, row.finals, row.semis, row.quarters, row.r16, row.r32];
                    return (
                      <tr key={idx} className="hover:bg-white/[0.03] transition-colors">
                        <td className="py-3 px-3 border-b border-white/5">
                          <span className={`inline-flex items-center justify-center w-7 h-7 rounded-lg text-xs font-black ${row.cat === '1' ? tier.bgIcon + ' ' + tier.iconColor + ' border border-' + tier.iconColor + '/25' : 'bg-white/10 text-gray-300'}`}>
                            {row.cat}
                          </span>
                        </td>
                        {rowPoints.map((pt, ptIdx) => {
                          const isFirst = ptIdx === 0;
                          const isLast = ptIdx === rowPoints.length - 1;
                          let textClass = 'text-gray-400 text-xs';
                          if (row.bold) {
                            if (isFirst) {
                              textClass = 'font-black text-padel-green text-sm';
                            } else {
                              textClass = 'font-bold text-gray-200 text-xs';
                            }
                          }
                          return (
                            <td
                              key={ptIdx}
                              className={`py-3 px-3 text-right border-b border-white/5 ${textClass} ${isLast ? 'pr-6' : ''}`}
                            >
                              {pt}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
};

const FullRankingsTable = ({
  activeTab,
  setActiveTab,
  searchTerm,
  setSearchTerm,
  paginatedData,
  totalPages,
  currentPage,
  setCurrentPage,
  itemsPerPage,
  filteredData,
  imageErrors,
  setImageErrors,
  setSelectedPlayer,
  setNativeResults,
  getInitials,
  setSelectedOrgId,
  categories,
  rankingSnapshot,
  rankingsLoading,
}) => {
  const [podiumIndex, setPodiumIndex] = useState(0);
  const emptyMessage = rankingsLoading ? 'Loading rankings…'
    : rankingSnapshot?.source === 'saved' && !rankingSnapshot.edition ? 'No verified SAPA ranking edition is available.'
      : rankingSnapshot?.source === 'unpublished' ? unpublishedRankingMessage
        : rankingSnapshot?.source === 'error' ? 'Rankings unavailable right now.'
        : searchTerm ? `No players found matching "${searchTerm}"` : 'No ranked players found.';
  const resultsButton = player => player.nativeResults && <button type="button"
    aria-label={`View ranking results for ${player.name}`} onClick={() => setNativeResults(player.nativeResults)}
    className="min-h-11 rounded-lg px-2 text-xs font-semibold text-padel-green hover:bg-white/10 focus-visible:outline-2 focus-visible:outline-padel-green">View results</button>;

  return (
    <div className="max-w-[1440px] mx-auto px-4 xl:px-8 relative z-10 pb-4 md:pb-24">
      {/* Official Rankings Header */}
      <div className="flex mb-6 md:mb-10 flex-col items-center text-center">
        {/* Removed on desktop — redundant with the org dropdown + title already shown in the page header above */}

        {/* Categories Tab Navigation */}
        <motion.div
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          className={`mt-0 md:mt-0 relative flex p-1 bg-white/5 backdrop-blur-sm rounded-xl w-full border border-white/10 ${categories.length > 2 ? 'overflow-x-auto whitespace-nowrap hide-scrollbar' : ''}`}
        >
          {categories.map((cat) => {
            const isSelected = activeTab === cat.id;
            return (
              <button
                key={cat.id}
                onClick={() => setActiveTab(cat.id)}
                className="relative flex-1 py-2 px-6 md:px-8 rounded-lg font-black text-[10px] sm:text-xs uppercase tracking-widest transition-all duration-300 z-10 inline-flex items-center justify-center gap-1.5"
                style={{ color: isSelected ? '#000000' : '#9CA3AF' }}
              >
                {isSelected && (
                  <motion.div
                    layoutId="activeGenderTabMain"
                    transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                    className="absolute inset-0 bg-padel-green rounded-lg shadow-lg shadow-padel-green/20"
                    style={{ zIndex: -1 }}
                  />
                )}
                <User className="w-3.5 h-3.5 sm:w-4 sm:h-4 shrink-0" strokeWidth={2.5} />
                {cat.label}
              </button>
            );
          })}
        </motion.div>
        {rankingSnapshot?.edition && <time className="mt-3 text-sm text-gray-400" dateTime={rankingSnapshot.edition}>
          {formatSapaRankingEdition(rankingSnapshot)}
        </time>}
      </div>

      {/* Table / List Area */}
      <div className="bg-black/40 border border-white/10 rounded-3xl overflow-hidden backdrop-blur-md">
        {/* Top 3 Podium (Only on page 1 without search) */}
        {searchTerm === '' && currentPage === 1 && paginatedData.length >= 3 && (
          <PodiumCoverflow
            data={paginatedData}
            onPlayerClick={setSelectedPlayer}
            imageErrors={imageErrors}
            setImageErrors={setImageErrors}
            getInitials={getInitials}
            activeIndex={podiumIndex}
            setActiveIndex={setPodiumIndex}
          />
        )}

        {/* Desktop Table View */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse min-w-full">
            <thead>
              <tr className="bg-white/5">
                <th className="py-4 px-6 font-black text-gray-400 uppercase tracking-widest text-xs w-24">Pos</th>
                <th className="py-4 px-6 font-black text-gray-400 uppercase tracking-widest text-xs">Player</th>
                <th className="py-4 px-6 font-black text-gray-400 uppercase tracking-widest text-xs text-right">Points</th>
                <th className="py-4 px-6 font-black text-gray-400 uppercase tracking-widest text-xs text-center">Change</th>
              </tr>
            </thead>
            <tbody>
              {paginatedData.length > 0 ? (
                paginatedData.map((player, index) => {
                  const displayRank = player.verifiedEdition ? player.rawRank : (currentPage - 1) * itemsPerPage + index + 1;
                  const PlayerLink = player.profilePath ? Link : 'div';
                  return (
                  <tr key={player.id} className="border-b border-white/5 hover:bg-white/[0.03] transition-colors group">
                    <td className="py-4 px-6 text-xl font-black text-gray-500 group-hover:text-padel-green transition-colors">
                      #{displayRank}
                    </td>
                    <td className="py-4 px-6">
                      <PlayerLink
                        {...(player.profilePath ? { to: player.profilePath } : { onClick: () => setSelectedPlayer(player) })}
                        className="flex items-center gap-3.5 group/link cursor-pointer"
                      >
                        <div className="w-10 h-10 rounded-full overflow-hidden bg-white/10 border border-white/5 flex-shrink-0 flex items-center justify-center">
                          {!imageErrors[player.id] ? (
                            <img
                              src={player.image}
                              alt={player.name}
                              className={`w-full h-full object-cover transition-all ${player.hasLocalProfile ? '' : 'filter grayscale group-hover/link:grayscale-0'}`}
                              onError={() => setImageErrors(prev => ({ ...prev, [player.id]: true }))}
                            />
                          ) : (
                            <span className="text-xs font-bold text-gray-400">{getInitials(player.name)}</span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="text-base font-bold text-white group-hover/link:text-padel-green transition-colors truncate">
                            {player.name}
                          </span>
                          {/* 4M tag removed as requested */}
                        </div>
                      </PlayerLink>
                    </td>
                    <td className="py-4 px-6 text-right">
                      <span className="inline-block bg-white/10 border border-white/5 px-4 py-2 rounded-xl text-base font-black text-padel-green group-hover:bg-padel-green/10 group-hover:border-padel-green/30 transition-all duration-300">
                        {player.points.toLocaleString()}
                      </span>
                      {player.nativeResults && <div>{resultsButton(player)}</div>}
                    </td>
                    <td className="py-4 px-6 text-center">
                      <span className={`inline-flex items-center gap-1 text-sm font-black ${player.change > 0 ? 'text-padel-green' : player.change < 0 ? 'text-red-500' : 'text-gray-500'}`}>
                        {player.change > 0 && <span>▲ {player.change}</span>}
                        {player.change < 0 && <span>▼ {Math.abs(player.change)}</span>}
                        {player.change === 0 && <span>-</span>}
                        {player.change == null && <span aria-label="Movement unavailable">—</span>}
                      </span>
                    </td>
                  </tr>
                );
              })
              ) : (
                <tr>
                  <td colSpan="3" className="py-16 text-center text-gray-500 font-medium">
                    {emptyMessage}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile App-like Card List View */}
        <div className="block md:hidden bg-[#141414]">

          {/* List Header */}
          <div className="grid grid-cols-[10%_45%_25%_20%] gap-2 px-4 py-3 text-[9px] font-black text-gray-500 uppercase tracking-widest border-b border-white/5 border-t">
            <div className="text-center">#</div>
            <div>Player</div>
            <div className="text-right">Points</div>
            <div className="text-center">Change</div>
          </div>

          <div className="flex flex-col">
            {paginatedData.length > 0 ? (
              paginatedData.map((player, index) => {
                const displayRank = player.verifiedEdition ? player.rawRank : (currentPage - 1) * itemsPerPage + index + 1;
                const PlayerLink = player.profilePath ? Link : 'div';
                return (
                <div key={player.id} className="border-b border-white/5">
                <PlayerLink
                  {...(player.profilePath ? { to: player.profilePath } : { onClick: () => setSelectedPlayer(player) })}
                  className="grid grid-cols-[10%_45%_25%_20%] gap-2 px-4 py-3 items-center hover:bg-white/[0.03] transition-colors cursor-pointer"
                >
                  <div className="text-sm font-black text-gray-300 text-center">{displayRank}</div>
                  <div className="flex items-center gap-2 min-w-0">
                    <div className="w-6 h-6 sm:w-8 sm:h-8 rounded-full overflow-hidden bg-white/10 border border-white/5 flex-shrink-0 flex items-center justify-center">
                      {!imageErrors[player.id] ? (
                        <img src={player.image} alt={player.name} className="w-full h-full object-cover" onError={() => setImageErrors(prev => ({ ...prev, [player.id]: true }))} />
                      ) : (
                        <span className="text-[8px] sm:text-[10px] font-black text-gray-400">{getInitials(player.name)}</span>
                      )}
                    </div>
                    <span className="text-xs sm:text-sm font-bold text-white truncate">{player.name}</span>
                    {/* 4M tag removed as requested */}
                  </div>
                  <div className="text-xs sm:text-sm font-bold text-padel-green text-right">{player.points.toLocaleString()}</div>
                  <div className="text-xs sm:text-sm font-black text-center">
                    <span className={`${player.change > 0 ? 'text-padel-green' : player.change < 0 ? 'text-red-500' : 'text-gray-500'}`}>
                      {player.change > 0 && `▲ ${player.change}`}
                      {player.change < 0 && `▼ ${Math.abs(player.change)}`}
                      {player.change === 0 && `-`}
                      {player.change == null && <span aria-label="Movement unavailable">—</span>}
                    </span>
                  </div>
                </PlayerLink>
                {player.nativeResults && <div className="flex justify-end px-4">{resultsButton(player)}</div>}
                </div>
              );
            })
            ) : (
              <div className="py-12 text-center text-gray-500 font-medium text-xs">
                {emptyMessage}
              </div>
            )}
          </div>
        </div>

        {/* Pagination Controls */}
        {totalPages > 1 && (
          <div className="border-t border-white/10 p-5 flex items-center justify-between bg-white/[0.02]">
            <p className="text-xs text-gray-500 font-bold hidden md:block">
              Showing <span className="text-white">{(currentPage - 1) * itemsPerPage + 1}</span> to <span className="text-white">{Math.min(currentPage * itemsPerPage, filteredData.length)}</span> of <span className="text-white">{filteredData.length}</span> players
            </p>

            <div className="flex items-center gap-1.5 mx-auto md:mx-0">
              <button
                onClick={() => setCurrentPage(Math.max(1, currentPage - 1))}
                disabled={currentPage === 1}
                className="p-2 rounded-xl bg-white/5 text-white disabled:opacity-30 disabled:cursor-not-allowed hover:bg-white/10 hover:text-padel-green transition-colors"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>

              <div className="flex items-center gap-1 mx-2">
                {Array.from({ length: Math.min(5, totalPages) }).map((_, idx) => {
                  let pageNum = currentPage;
                  if (totalPages <= 5) pageNum = idx + 1;
                  else if (currentPage <= 3) pageNum = idx + 1;
                  else if (currentPage >= totalPages - 2) pageNum = totalPages - 4 + idx;
                  else pageNum = currentPage - 2 + idx;

                  return (
                    <button
                      key={pageNum}
                      onClick={() => setCurrentPage(pageNum)}
                      className={`w-8 h-8 flex items-center justify-center rounded-lg font-black text-xs transition-all duration-300 ${currentPage === pageNum
                        ? 'bg-padel-green text-black shadow-lg shadow-padel-green/20 scale-105'
                        : 'text-gray-400 hover:bg-white/10 hover:text-white'
                        }`}
                    >
                      {pageNum}
                    </button>
                  );
                })}
              </div>

              <button
                onClick={() => setCurrentPage(Math.min(totalPages, currentPage + 1))}
                disabled={currentPage === totalPages}
                className="p-2 rounded-xl bg-white/5 text-white disabled:opacity-30 disabled:cursor-not-allowed hover:bg-white/10 hover:text-padel-green transition-colors"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};


const PodiumCoverflow = ({ data, onPlayerClick, imageErrors, setImageErrors, getInitials, activeIndex, setActiveIndex }) => {
  const scrollRef = React.useRef(null);

  const handleScroll = () => {
    if (!scrollRef.current) return;
    const scrollLeft = scrollRef.current.scrollLeft;
    const containerWidth = scrollRef.current.clientWidth;
    const centerPosition = scrollLeft + containerWidth / 2;

    let minDistance = Infinity;
    let newIndex = 0;

    Array.from(scrollRef.current.children).forEach((child) => {
      const idxStr = child.getAttribute('data-index');
      if (idxStr === null) return;
      const idx = parseInt(idxStr);
      const childCenter = child.offsetLeft + child.offsetWidth / 2;
      const distance = Math.abs(centerPosition - childCenter);
      if (distance < minDistance) {
        minDistance = distance;
        newIndex = idx;
      }
    });

    if (newIndex !== activeIndex) setActiveIndex(newIndex);
  };

  // Center the first item on mount
  React.useEffect(() => {
    // slight delay to ensure layout is done
    setTimeout(() => handleScroll(), 100);
  }, [data]);

  if (!data || data.length === 0) return null;

  const top10 = data.slice(0, 10);

  return (
    <div className="relative w-full bg-[#141414] md:bg-transparent border-b border-white/5 overflow-hidden">
      <div
        ref={scrollRef}
        onScroll={handleScroll}
        className="flex overflow-x-auto snap-x snap-mandatory hide-scrollbar nice-scrollbar items-center py-6 md:py-14"
        style={{ scrollBehavior: 'smooth' }}
      >
        {/* Left padding to center the first item */}
        <div className="w-[calc(50vw-55px)] md:w-[calc(50%-112px)] flex-shrink-0" />

        {top10.map((player, index) => {
          const isActive = index === activeIndex;
          const actualRank = player.rawRank || index + 1;
          const medal = actualRank === 1
            ? { border: 'border-[#FFD700]', badge: 'bg-[#FFD700] text-black', glow: 'shadow-[0_0_20px_rgba(255,215,0,0.35)]' }
            : actualRank === 2
              ? { border: 'border-[#C7CCD4]', badge: 'bg-[#C7CCD4] text-black', glow: 'shadow-[0_0_18px_rgba(199,204,212,0.3)]' }
              : actualRank === 3
                ? { border: 'border-[#CD7F32]', badge: 'bg-[#CD7F32] text-black', glow: 'shadow-[0_0_18px_rgba(205,127,50,0.3)]' }
                : null;

          return (
            <div
              key={player.id || index}
              data-index={index}
              className={`flex-shrink-0 snap-center transition-all duration-300 ease-in-out cursor-pointer mx-1.5 md:mx-5 w-[95px] md:w-[192px]
                ${isActive ? 'scale-[1.1] md:scale-[1.15] z-10 opacity-100' : 'scale-90 opacity-60 hover:opacity-80 z-0'}`}
              onClick={() => {
                if (!isActive && scrollRef.current) {
                  const child = scrollRef.current.children[index + 1]; // +1 because of padding div
                  if (child) {
                    scrollRef.current.scrollTo({
                      left: child.offsetLeft - scrollRef.current.clientWidth / 2 + child.offsetWidth / 2,
                      behavior: 'smooth'
                    });
                  }
                } else {
                  onPlayerClick(player);
                }
              }}
            >
              <div className={`relative w-full rounded-lg md:rounded-xl overflow-hidden transition-all duration-300 bg-[#141414]
                  ${medal ? `border-2 md:border-[3px] ${medal.border} ${medal.glow}` : isActive ? 'border-2 md:border-[3px] border-padel-green shadow-[0_0_20px_rgba(190,255,0,0.3)]' : 'border border-gray-600/50 md:border-2'}`}>

                <div className={`absolute top-1 left-1 md:top-1.5 md:left-1.5 w-5 h-5 md:w-7 md:h-7 rounded flex items-center justify-center font-black text-[10px] md:text-xs z-10 transition-colors
                    ${medal ? medal.badge : isActive ? 'bg-padel-green text-black' : 'bg-gray-700 text-white'}`}>
                  {actualRank}
                </div>

                <div className="w-full aspect-[4/3] bg-[#1a1a1a]">
                  {player.image && !imageErrors[player.id] ? (
                    <img src={player.image} alt={player.name} className="w-full h-full object-cover" onError={() => setImageErrors(prev => ({ ...prev, [player.id]: true }))} />
                  ) : (
                    <div className="w-full h-full flex items-center justify-center text-[10px] md:text-sm font-black text-gray-400 bg-black/40">{getInitials(player.name)}</div>
                  )}
                </div>

                <div className="px-1.5 py-1.5 md:px-2 md:py-2 text-center">
                  <h4 className={`font-black text-white leading-tight uppercase line-clamp-1 transition-all
                    ${isActive ? 'text-[9px] md:text-base' : 'text-[8px] md:text-sm'}`}>
                    {player.name}
                  </h4>
                  <div className="flex items-center justify-center gap-1 md:gap-1.5 mt-0.5 md:mt-1">
                    <p className={`font-bold transition-all ${isActive ? 'text-padel-green text-[11px] md:text-base' : 'text-gray-400 text-[10px] md:text-sm'}`}>
                      {player.points.toLocaleString()}
                    </p>
                    <span className={`font-black transition-all ${isActive ? 'text-[8px] md:text-xs' : 'text-[7px] md:text-[10px]'}
                      ${player.change > 0 ? 'text-padel-green' : player.change < 0 ? 'text-red-500' : 'text-gray-500'}`}>
                      {player.change > 0 && `▲ ${player.change}`}
                      {player.change < 0 && `▼ ${Math.abs(player.change)}`}
                      {player.change === 0 && `-`}
                    </span>
                  </div>
                  <p className="text-[7px] md:text-[8px] font-black text-gray-500 tracking-widest mt-0.5 uppercase">Points</p>
                </div>
              </div>
            </div>
          );
        })}

        {/* Right padding to center the last item */}
        <div className="w-[calc(50vw-55px)] md:w-[calc(50%-112px)] flex-shrink-0" />
      </div>

      {/* Scroll Hint */}
      <div className="absolute bottom-1.5 md:bottom-2 left-0 w-full text-center pointer-events-none">
        <p className="text-[9px] md:text-[10px] text-gray-500 uppercase tracking-widest flex items-center justify-center gap-2">
          <span>&larr;</span> Swipe to explore Top 10 <span>&rarr;</span>
        </p>
      </div>
    </div>
  );
};


const Rankings = () => {
  const { getOrganisationRankingSnapshot } = useRankedin();
  const navigate = useNavigate();
  const [rankingsBatch, setRankingsBatch] = useState(null);
  const [imageErrors, setImageErrors] = useState({});
  const [localProfileMap, setLocalProfileMap] = useState(createRankingProfileIndex);

  const [selectedOrgId, setSelectedOrgId] = useState(15809);
  const rankingsLoading = rankingsBatch?.orgId !== selectedOrgId;
  const rankings = rankingsLoading ? EMPTY_RANKINGS : rankingsBatch.categories;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { fetchDefaultFederationRankedinConfig } = await import('../utils/federation');
        const cfg = await fetchDefaultFederationRankedinConfig();
        const id = Number(cfg.rankingsOrgId);
        if (!cancelled && Number.isFinite(id) && id > 0) {
          setSelectedOrgId(id);
        }
      } catch {
        // keep hardcoded SAPA default
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // Search & Pagination State
  const [activeMainTab, setActiveMainTab] = useState('rankings'); // 'overview', 'leaderboards', 'rankings'
  const [activeTab, setActiveTab] = useState('men');
  const [searchTerm, setSearchTerm] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const itemsPerPage = 20;

  const [selectedPlayer, setSelectedPlayer] = useState(null);
  const [nativeResults, setNativeResults] = useState(null);
  const openRankingPlayer = player => {
    if (player.profilePath) navigate(player.profilePath);
    else setSelectedPlayer(player);
  };
  const [userEmail, setUserEmail] = useState(null);

  const filterRef = useRef(null);

  useEffect(() => {
    if (window.innerWidth < 768 && filterRef.current) {
      setTimeout(() => {
        const yOffset = -20;
        const y = filterRef.current.getBoundingClientRect().top + window.scrollY + yOffset;
        window.scrollTo({ top: y, behavior: 'smooth' });
      }, 500);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let inFlight = false;
    const fetchRankings = async () => {
      if (controller.signal.aborted || inFlight) return;
      inFlight = true;
      try {
        const categories = ORG_CATEGORIES[selectedOrgId] || ORG_CATEGORIES[15809];
        const results = await Promise.allSettled([
          ...categories.map(({ rankingType, ageGroup }) => {
            const authored = sapaMainRankingCategory(selectedOrgId, rankingType, ageGroup)
              || nativeCircuitRankingCategory(selectedOrgId, rankingType, ageGroup);
            return getOrganisationRankingSnapshot(rankingType, ageGroup, authored ? SAPA_MAIN_RANKING_LIMIT : 1000,
              selectedOrgId, { signal: controller.signal });
          }),
          supabase.auth.getSession(),
        ]);
        const sessionResult = results.pop();
        if (controller.signal.aborted) return;

        setRankingsBatch(previous => ({ orgId: selectedOrgId, categories: Object.fromEntries(categories.map((cat, index) => {
          const result = results[index];
          const prior = previous?.orgId === selectedOrgId ? previous.categories[cat.id] : null;
          return [cat.id, result.status === 'fulfilled' ? result.value : prior || { source: 'error', edition: null, rows: [] }];
        })) }));

        if (sessionResult.value?.data?.session?.user?.email) {
          setUserEmail(sessionResult.value.data.session.user.email);
        }
      } catch (err) {
        console.error('Error fetching rankings:', err);
      } finally {
        inFlight = false;
      }
    };
    fetchRankings();
    const refreshVisible = () => {
      if (document.visibilityState === 'visible') fetchRankings();
    };
    const interval = window.setInterval(refreshVisible, 60 * 1000);
    document.addEventListener('visibilitychange', refreshVisible);
    window.addEventListener('focus', refreshVisible);
    return () => {
      controller.abort();
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', refreshVisible);
      window.removeEventListener('focus', refreshVisible);
    };
  }, [getOrganisationRankingSnapshot, selectedOrgId]);

  // Update active internal tab when org changes
  useEffect(() => {
    const categories = ORG_CATEGORIES[selectedOrgId] || ORG_CATEGORIES[15809];
    if (!categories.find(c => c.id === activeTab)) {
      setActiveTab(categories[0].id);
    }
  }, [selectedOrgId, activeTab]);

  // Fetch local player profiles once rankings load
  useEffect(() => {
    const fetchLocalProfiles = async () => {
      let allData = [];
      let page = 0;
      const pageSize = 1000;
      let hasMore = true;

      while (hasMore) {
        const { data, error } = await supabase
          .from('players_public')
          .select('*,player_id_text:id::text')
          .range(page * pageSize, (page + 1) * pageSize - 1);
        
        if (error) {
          console.error('Error fetching profiles:', error);
          break;
        }

        if (data && data.length > 0) {
          allData = [...allData, ...data];
          if (data.length < pageSize) {
            hasMore = false;
          } else {
            page++;
          }
        } else {
          hasMore = false;
        }
      }

      if (allData.length > 0) {
        const map = createRankingProfileIndex();
        allData.forEach(p => {
          if (p.name) {
            // Process sponsors
            let sponsorsList = [];
            if (p.sponsors) {
              try {
                sponsorsList = JSON.parse(p.sponsors);
                if (!Array.isArray(sponsorsList)) sponsorsList = [p.sponsors];
              } catch {
                sponsorsList = p.sponsors.split(',').map(s => s.trim()).filter(Boolean);
              }
            }

            indexRankingProfile(map, {
              ...p,
              sponsors: sponsorsList
            });
          }
        });
        setLocalProfileMap(map);
      }
    };
    if (!rankingsLoading) fetchLocalProfiles();
  }, [rankingsLoading]);

  // Format rankings using useMemo to ensure latest localProfileMap is used
  const formatRankings = (snapshot, profileMap, { ageGroup, rankingType, label }) => {
    if (!snapshot) return [];
    return snapshot.rows.map(item => {
      const verified = snapshot.source === 'saved' || snapshot.source === 'native';
      const profilePath = rankingEditionProfilePath(item, snapshot.source);
      const playerRecord = rankingEditionProfile(profileMap, item, snapshot.source);
      const localImage = playerRecord?.image_url;

      return {
        id: profilePath ? `4m-${item.FourMPlayerId}` : item.Participant?.Id || item.RankedinId,
        profilePath,
        nativeResults: snapshot.source === 'native' && Object.hasOwn(SAPA_MAIN_RANKINGS, snapshot.category) && snapshot.revision ? {
          scope: { category: snapshot.category, revision: snapshot.revision, playerId: item.FourMPlayerId },
          edition: snapshot.edition, name: item.Name, categoryLabel: `${ORG_LABELS[selectedOrgId]} · ${label}`,
        } : null,
        rankingParticipantId: item.Participant?.Id || item.ParticipantPoints?.RankingParticipantId || null,
        rankedinId: item.RankedinId,
        rankingType,
        ageGroup: ageGroup || null,
        name: item.Name,
        verifiedEdition: verified,
        rawRank: item.Standing,
        rank: `Rank #${item.Standing}`,
        change: verified ? item.StandingDiff ?? null : item.StandingDiff || 0,
        image: localImage || null,
        hasLocalProfile: !!playerRecord,
        playerRecord: playerRecord || null,
        points: item.ParticipantPoints?.Points || 0,
        rankedinProfile: item.ParticipantUrl ? `https://www.rankedin.com${item.ParticipantUrl}` : null,
      };
    });
  };

  const formattedRankings = useMemo(() => {
    const categories = ORG_CATEGORIES[selectedOrgId] || ORG_CATEGORIES[15809];
    const formatted = {};
    categories.forEach(cat => {
      formatted[cat.id] = formatRankings(rankings[cat.id], localProfileMap, cat);
    });
    return formatted;
  }, [rankings, localProfileMap, selectedOrgId]);

  // Reset page when searching or switching tabs
  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, activeTab, selectedOrgId]);

  const rankingData = [
    {
      type: 'MAJOR',
      maxPoints: '2,600',
      bgGradient: 'bg-red-500',
      bgIcon: 'bg-red-500/20',
      iconColor: 'text-red-500',
      headers: [
        'Winner (1st)',
        'Finalist (2nd)',
        'Semi-Final (3rd / 4th)',
        'Quarter-Final (5th - 8th)',
        'R16 Playoff - 9th Place',
        'R16 Playoff - 10th Place',
        'R16 Playoff - 11th / 12th',
        'R16 Playoff - 13th - 16th',
        'R32 Playoff - 17th'
      ],
      rows: [
        { cat: '1', points: ['2,600', '1,560', '936', '468', '410', '351', '293', '234', '211'], bold: true },
        { cat: '2', points: ['780', '468', '234', '117', '103', '88', '74', '59', '53'], bold: false },
        { cat: '3', points: ['312', '188', '94', '47', '41', '36', '30', '24', '22'], bold: false },
        { cat: '4', points: ['125', '113', '47', '24', '21', '18', '15', '12', '11'], bold: false }
      ]
    },
    {
      type: 'SUPER GOLD',
      maxPoints: '1,500',
      bgGradient: 'bg-amber-600',
      bgIcon: 'bg-amber-600/20',
      iconColor: 'text-amber-500',
      rows: [
        { cat: '1', winner: '1,500', finals: '900', semis: '540', quarters: '270', r16: '135', r32: '68', bold: true },
        { cat: '2', winner: '450', finals: '270', semis: '162', quarters: '97', r16: '58', r32: '35', bold: false },
        { cat: '3', winner: '180', finals: '108', semis: '65', quarters: '39', r16: '23', r32: '14', bold: false },
        { cat: '4', winner: '72', finals: '43', semis: '26', quarters: '16', r16: '9', r32: '6', bold: false }
      ]
    },
    {
      type: 'GOLD',
      maxPoints: '1,000',
      bgGradient: 'bg-yellow-500',
      bgIcon: 'bg-yellow-500/20',
      iconColor: 'text-yellow-400',
      rows: [
        { cat: '1', winner: '1,000', finals: '600', semis: '360', quarters: '180', r16: '90', r32: '45', bold: true },
        { cat: '2', winner: '300', finals: '180', semis: '108', quarters: '54', r16: '27', r32: '14', bold: false },
        { cat: '3', winner: '120', finals: '72', semis: '43', quarters: '22', r16: '11', r32: '5', bold: false },
        { cat: '4', winner: '48', finals: '29', semis: '17', quarters: '9', r16: '4', r32: '2', bold: false }
      ]
    },
    {
      type: 'SILVER',
      maxPoints: '500',
      bgGradient: 'bg-gray-400',
      bgIcon: 'bg-gray-400/20',
      iconColor: 'text-gray-300',
      rows: [
        { cat: '1', winner: '500', finals: '300', semis: '180', quarters: '90', r16: '45', r32: '22', bold: true },
        { cat: '2', winner: '180', finals: '108', semis: '65', quarters: '32', r16: '16', r32: '8', bold: false },
        { cat: '3', winner: '72', finals: '43', semis: '26', quarters: '13', r16: '6', r32: '3', bold: false },
        { cat: '4', winner: '29', finals: '17', semis: '10', quarters: '5', r16: '3', r32: '1', bold: false }
      ]
    },
    {
      type: 'BRONZE',
      maxPoints: '300',
      bgGradient: 'bg-orange-800',
      bgIcon: 'bg-orange-800/20',
      iconColor: 'text-orange-700',
      rows: [
        { cat: '1', winner: '300', finals: '180', semis: '90', quarters: '45', r16: '25', r32: '14', bold: true },
        { cat: '2', winner: '120', finals: '72', semis: '43', quarters: '22', r16: '11', r32: '5', bold: false },
        { cat: '3', winner: '48', finals: '29', semis: '17', quarters: '9', r16: '4', r32: '2', bold: false }
      ]
    }
  ];

  // Search logic computation
  const filteredData = useMemo(() => {
    let data = formattedRankings[activeTab] || [];
    if (searchTerm) {
      data = data.filter(item =>
        item.name?.toLowerCase().includes(searchTerm.toLowerCase())
      );
    }
    return data;
  }, [formattedRankings, activeTab, searchTerm]);

  const totalPages = Math.max(1, Math.ceil(filteredData.length / itemsPerPage));
  const visiblePage = Math.min(currentPage, totalPages);
  const paginatedData = useMemo(() => {
    return filteredData.slice(
      (visiblePage - 1) * itemsPerPage,
      visiblePage * itemsPerPage
    );
  }, [filteredData, visiblePage]);

  return (
    <div className="relative bg-[#0a0a0a] min-h-screen text-white font-sans selection:bg-padel-green selection:text-black pt-[53px] md:pt-0">
      {/* Background elements */}
      <div className="fixed inset-0 pointer-events-none z-0 overflow-hidden">
        <div className="absolute top-[-10%] left-[-10%] w-[40%] h-[40%] bg-padel-green/10 blur-[150px] rounded-full" />
        <div className="absolute bottom-[-10%] right-[-10%] w-[40%] h-[40%] bg-padel-green/5 blur-[150px] rounded-full" />
        <div className="absolute inset-0 bg-[url('https://www.transparenttextures.com/patterns/stardust.png')] opacity-[0.03]" />
      </div>

      <main className="relative z-10 pb-2 md:pb-6 w-full max-w-[1440px] mx-auto px-4 xl:px-8">
        {/* Hero — full-bleed B&W photo with title overlaid */}
        <section className="relative z-20 pt-12 md:pt-28 lg:pt-32 pb-4 md:pb-6 mb-3 md:mb-4">
          <div className="absolute top-0 left-1/2 -translate-x-1/2 z-0 w-screen h-[62vw] max-h-[420px] md:h-[38vw] md:max-h-[560px] lg:max-h-[600px] min-h-[260px] overflow-hidden">
            <div className="absolute inset-0">
              <img
                src={rankingsHero}
                alt=""
                className="w-full h-full object-cover object-[72%_top] md:object-[70%_top] md:origin-top grayscale contrast-[1.45] brightness-[1.35] animate-hero-zoom md:animate-hero-zoom-out"
              />
            </div>
            <div className="absolute inset-0 pointer-events-none" style={{ background: 'radial-gradient(ellipse at center, transparent 60%, rgba(0,0,0,0.28) 100%)' }} />
            <div className="absolute inset-0 pointer-events-none bg-gradient-to-r from-black/90 via-black/40 to-transparent" />
            <div className="absolute inset-0 bg-gradient-to-b from-black/10 via-transparent to-[#0a0a0a]" />
          </div>

          <div className="relative z-10">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-padel-green/20 text-padel-green bg-padel-green/5 text-[10px] md:text-[11px] font-bold uppercase tracking-widest mb-3 max-w-fit">
              <Trophy className="w-3 h-3" />
              <span>Player Rankings</span>
            </div>

            <div className="overflow-hidden">
              <h1 className="text-4xl sm:text-6xl md:text-7xl lg:text-8xl font-bold text-white leading-[1.05] md:leading-[0.95] tracking-tighter font-display drop-shadow-[0_4px_16px_rgba(0,0,0,0.55)]">
                PLAYER
                <br />
                <span className="text-transparent bg-clip-text bg-gradient-to-r from-padel-green to-[#beff00]">RANKINGS</span>
              </h1>
            </div>

            <p className="text-gray-200 text-sm md:text-base lg:text-lg max-w-md leading-snug font-light drop-shadow-[0_2px_8px_rgba(0,0,0,0.55)] mt-1.5">
              <strong className="text-white font-medium">
                Official rankings list. <br className="sm:hidden" />
                Compete. Climb. Be the best.
              </strong>
            </p>
          </div>
        </section>

        {/* Search & Command Deck */}
        <section className="w-full pt-0 md:pt-0 mt-0 relative z-20 mb-4 md:mb-2">
          <motion.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.4 }}
            className="bg-[#141414]/80 border border-white/10 backdrop-blur-2xl p-3 md:p-4 rounded-2xl md:rounded-3xl shadow-2xl max-w-4xl mx-auto md:max-w-none md:mx-0"
          >
            {/* Search Input Container — full width on its own row */}
            <div className="relative w-full">
              <Search className="absolute left-4 top-1/2 -translate-y-1/2 text-gray-400 w-4 h-4 md:w-5 md:h-5" />
              <input
                type="text"
                placeholder="Search player name..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full bg-white/5 border border-white/10 rounded-xl md:rounded-2xl py-3 md:py-3.5 pl-10 md:pl-12 pr-4 text-[16px] md:text-base text-white focus:outline-none focus:border-padel-green focus:ring-1 focus:ring-padel-green transition-all placeholder-gray-500"
              />
              {searchTerm && (
                <button
                  onClick={() => setSearchTerm('')}
                  className="absolute inset-y-0 right-0 pr-4 flex items-center text-gray-500 hover:text-white"
                >
                  <X className="w-4 h-4 md:w-5 md:h-5" />
                </button>
              )}
            </div>
          </motion.div>

          {/* Organization Dropdown + Overview/Rankings switch — same row on both mobile and desktop */}
          <motion.div
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.5 }}
            className="flex flex-row items-center justify-between max-w-4xl mx-auto md:max-w-none md:mx-0 mt-3 md:mt-6 gap-2 md:gap-4"
          >
            {/* Organization Dropdown — compact on mobile, stretches wider on desktop to close the gap to the tab switch */}
            <div className="relative shrink-0 min-w-0 md:flex-1">
              <div className="absolute inset-y-0 left-0 pl-2.5 md:pl-4 flex items-center pointer-events-none">
                {ORG_LOGOS[selectedOrgId] ? (
                  <img src={ORG_LOGOS[selectedOrgId]} alt="Logo" className="w-4 h-4 md:w-5 md:h-5 object-contain filter drop-shadow-[0_0_8px_rgba(255,255,255,0.15)]" />
                ) : (
                  <Trophy className="w-3.5 h-3.5 md:w-5 md:h-5 text-padel-green" />
                )}
              </div>
              <select
                aria-label="Ranking organisation"
                value={selectedOrgId}
                onChange={(e) => setSelectedOrgId(Number(e.target.value))}
                className="w-[150px] sm:w-auto md:w-full h-11 md:h-12 bg-white/5 border border-white/10 hover:bg-white/10 rounded-lg md:rounded-2xl py-0 pl-8 md:pl-12 pr-6 md:pr-10 text-xs md:text-base text-white appearance-none cursor-pointer focus:outline-none focus:border-padel-green focus:ring-1 focus:ring-padel-green transition-all font-semibold"
              >
                <option value={15809} className="bg-[#141414]">Official SAPA Rankings</option>
                <option value={16317} className="bg-[#141414]">Official Broll Pro Tour Rankings</option>
                <option value={16482} className="bg-[#141414]">Official SA Grand Tour Rankings</option>
              </select>
              <div className="absolute inset-y-0 right-1.5 md:right-4 flex items-center pointer-events-none">
                <ChevronDown className="w-3.5 h-3.5 md:w-4 md:h-4 text-gray-400" />
              </div>
            </div>

            {/* Main Tabs: Overview / Rankings */}
            <div className="relative flex items-center gap-1 h-11 md:h-12 bg-white/5 p-1 rounded-xl md:rounded-full border border-white/10 shrink-0 overflow-hidden">
              {[
                { id: 'overview', label: 'Overview', icon: <Target className="w-3.5 h-3.5" /> },
                { id: 'rankings', label: 'Rankings', icon: <Users className="w-3.5 h-3.5" /> }
              ].map((tab) => {
                const isActive = activeMainTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    onClick={() => setActiveMainTab(tab.id)}
                    className={`relative flex items-center justify-center gap-1.5 px-3.5 md:px-6 h-full rounded-lg md:rounded-full text-[9px] md:text-xs font-black uppercase tracking-widest transition-all duration-300 z-10`}
                    style={{ color: isActive ? '#000000' : '#9CA3AF' }}
                  >
                    {isActive && (
                      <motion.div
                        layoutId="activeTabPill"
                        transition={{ type: 'spring', stiffness: 380, damping: 30 }}
                        className="absolute inset-0 bg-padel-green rounded-lg md:rounded-full shadow-lg shadow-padel-green/20"
                        style={{ zIndex: -1 }}
                      />
                    )}
                    {tab.icon}
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>
          </motion.div>
        </section>

      </main>

      <AnimatePresence mode="wait">
        {activeMainTab === 'overview' && (
          <motion.div
            key="overview-tab"
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -15 }}
            transition={{ duration: 0.25 }}
            className="container mx-auto px-6 max-w-5xl relative z-10 pb-6 md:pb-12"
          >
            {/* Info Cards */}
            <RankingExplanation />

            {/* Points Breakdown Header */}
            <div className="mb-8 text-center md:text-left flex flex-col md:flex-row md:items-end justify-between border-b border-white/10 pb-5 gap-4">
              <div>
                <h2 className="text-2xl font-bold text-white mb-1.5">Points Breakdown for official SAPA Rankings 2026</h2>
                <p className="text-gray-400 text-sm">Expand each tier to see detailed point structures by category.</p>
              </div>
            </div>

            {/* Expandable Tiers List */}
            <div className="space-y-4">
              {rankingData.map((tier) => (
                <TierCard key={tier.type} tier={tier} />
              ))}
            </div>
          </motion.div>
        )}

        {activeMainTab === 'leaderboards' && (
          <motion.div
            key="leaderboards-tab"
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -15 }}
            transition={{ duration: 0.25 }}
            className="w-full relative z-10"
          >
            {!rankingsLoading && (
              <div className="relative pt-2">
                <div className="w-full px-6 md:px-12 mb-10 hidden md:flex flex-col items-center gap-4 text-center">
                  <div>
                    <h2 className="text-3xl font-black text-white mb-1 uppercase tracking-tighter">
                      <span className="text-padel-green">
                        {ORG_LABELS[selectedOrgId] || "SAPA"}’s
                      </span>{" "}
                      Top Players
                    </h2>
                    <p className="text-gray-400 text-sm">Top-ranked players across {selectedOrgId === 15809 ? "South Africa" : (ORG_LABELS[selectedOrgId] || "South Africa")}.</p>
                  </div>
                </div>
                <div className="hidden md:block">
                  {(ORG_CATEGORIES[selectedOrgId] || ORG_CATEGORIES[15809]).map(cat => (
                    (formattedRankings[cat.id] && formattedRankings[cat.id].length > 0) ? (
                      <RankingSlider
                        key={cat.id}
                        title={`${cat.label} Top 10`}
                        snapshot={rankings[cat.id]}
                        playersData={formattedRankings[cat.id]?.slice(0, 10) || []}
                        onPlayerClick={openRankingPlayer}
                      />
                    ) : null
                  ))}
                </div>

                {/* Full Ranking Table added under Leaderboards */}
                <div className="mt-4 md:mt-16">
                  <FullRankingsTable
                    activeTab={activeTab}
                    setActiveTab={setActiveTab}
                    searchTerm={searchTerm}
                    setSearchTerm={setSearchTerm}
                    paginatedData={paginatedData}
                    totalPages={totalPages}
                    currentPage={visiblePage}
                    setCurrentPage={setCurrentPage}
                    itemsPerPage={itemsPerPage}
                    filteredData={filteredData}
                    imageErrors={imageErrors}
                    setImageErrors={setImageErrors}
                    setSelectedPlayer={openRankingPlayer}
                    getInitials={getInitials}
                    selectedOrgId={selectedOrgId}
                    setSelectedOrgId={setSelectedOrgId}
                    categories={ORG_CATEGORIES[selectedOrgId] || ORG_CATEGORIES[15809]}
                    rankingSnapshot={rankings[activeTab]}
                    rankingsLoading={rankingsLoading}
                  />
                </div>
              </div>
            )}
          </motion.div>
        )}

        {activeMainTab === 'rankings' && (
          <motion.div
            key="rankings-tab"
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -15 }}
            transition={{ duration: 0.25 }}
            className="w-full relative z-10"
          >
            <FullRankingsTable
              activeTab={activeTab}
              setActiveTab={setActiveTab}
              searchTerm={searchTerm}
              setSearchTerm={setSearchTerm}
              paginatedData={paginatedData}
              totalPages={totalPages}
              currentPage={visiblePage}
              setCurrentPage={setCurrentPage}
              itemsPerPage={itemsPerPage}
              filteredData={filteredData}
              imageErrors={imageErrors}
              setImageErrors={setImageErrors}
              setSelectedPlayer={openRankingPlayer}
              setNativeResults={setNativeResults}
              getInitials={getInitials}
              selectedOrgId={selectedOrgId}
              setSelectedOrgId={setSelectedOrgId}
              categories={ORG_CATEGORIES[selectedOrgId] || ORG_CATEGORIES[15809]}
              rankingSnapshot={rankings[activeTab]}
              rankingsLoading={rankingsLoading}
            />
          </motion.div>
        )}
      </AnimatePresence>

      {/* Player Modal */}
      {nativeResults && <NativeRankingResultsDialog {...nativeResults} onClose={() => setNativeResults(null)} />}
      <AnimatePresence>
        {selectedPlayer && (
          <RankingDetailsModal
            player={selectedPlayer}
            playerRecord={
              selectedPlayer.playerRecord
              || (Array.isArray(selectedPlayer.rankings) ? selectedPlayer : null)
              || { name: selectedPlayer.name, id: selectedPlayer.id }
            }
            selectedOrgId={selectedOrgId}
            categoryLabel={(ORG_CATEGORIES[selectedOrgId] || ORG_CATEGORIES[15809]).find(c => c.id === activeTab)?.label}
            ageGroup={(ORG_CATEGORIES[selectedOrgId] || ORG_CATEGORIES[15809]).find(c => c.id === activeTab)?.ageGroup}
            onClose={() => setSelectedPlayer(null)}
          />
        )}
      </AnimatePresence>
    </div>
  );
};

export default Rankings;
