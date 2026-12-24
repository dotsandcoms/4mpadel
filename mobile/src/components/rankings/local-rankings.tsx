import { trackEvent } from '@/lib/analytics';
import { useAnalyticsSearch } from '@/hooks/use-analytics-search';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useFocusEffect } from 'expo-router';
import { startForegroundTask } from '@/lib/foreground-task';
import { ActivityIndicator, FlatList, Modal, Pressable, ScrollView, TextInput, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { Image } from 'expo-image';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EventText as Text, EventIcon, Fade, WebsiteHeader } from '@/components/events/website-ui';
import { RankingDetails } from '@/components/rankings/ranking-details';
import { attachRankingProfiles, categoriesFor, fetchRankingProfiles, fetchRankings, organisations, searchRankings, type RankingPlayer } from '@/lib/rankings';
import { fetchPublishedFederationBranding } from '@/lib/federation-branding';
import { supabase } from '@/lib/supabase';
import { rankingDivisions, rankingTiers } from '@/lib/website/ranking-tiers';
import { MENS_40_CATEGORY, SAPA_RANKINGS_ORG } from '@/lib/website/mens-40-rankings';
import { useTabScenePadding } from '@/hooks/use-tab-scene-padding';
import { LocalRankingRow } from '@/components/rankings/local-ranking-row';
import { LocalFollowButton } from '@/components/players/local-follow-button';
import { loadingBlue } from '@/theme/tokens';
const muted='#65726B', selection='#386018';
export function LocalRankings({ embedded = false, query = '', gender = 'men', mens40 = false, onScroll, renderFollow }: { embedded?: boolean; query?: string; gender?: string; mens40?: boolean; renderFollow?: (playerId: string) => ReactNode; onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void }){
 const safe=useSafeAreaInsets();const bottom=useTabScenePadding();const list=useRef<FlatList<RankingPlayer>>(null);
 const [org,setOrg]=useState(SAPA_RANKINGS_ORG);const [categoryIndex,setCategoryIndex]=useState(0);const [mainTab,setMainTab]=useState('Rankings');const [search,setSearch]=useState('');const [requestedPage,setPage]=useState(1);const [showOrgs,setShowOrgs]=useState(false);const [players,setPlayers]=useState<RankingPlayer[]>([]);const [profiles,setProfiles]=useState<Awaited<ReturnType<typeof fetchRankingProfiles>>>([]);const [loading,setLoading]=useState(true);const [error,setError]=useState('');const [reload,setReload]=useState(0);const [selected,setSelected]=useState<RankingPlayer|null>(null);
 const categories=useMemo(() => categoriesFor(org, mens40 || !embedded), [org, mens40, embedded]);
 const category=(mens40 ? categories.find(row => row.id === MENS_40_CATEGORY.id)
   : categories[embedded ? (gender === 'women' ? 1 : 0) : categoryIndex]) || categories[0];
 const activeSearch=embedded?query:search;
 const [sapaLogoUrl, setSapaLogoUrl] = useState<string | null>(null);
 useEffect(() => {
   if (embedded || org !== 15809) return;
   let live = true;
   fetchPublishedFederationBranding(supabase).catch(() => null).then(branding => {
     if (live) setSapaLogoUrl(branding?.logoUrl ?? null);
   });
   return () => { live = false; };
 }, [embedded, org, reload]);
 const rankingLogo = org === 15809 && sapaLogoUrl ? { uri: sapaLogoUrl } : org === 16317 ? require('@/assets/images/BrollLogo.png') : null;
 useEffect(()=>{setPage(1); if (embedded) setMainTab('Rankings');},[query,gender,mens40,embedded]);
 useEffect(()=>{let live=true;fetchRankingProfiles().then(p=>{if(live)setProfiles(p);}).catch(()=>{});return()=>{live=false;};},[reload]);
 const scope = useRef('');
 useFocusEffect(useCallback(() => {
   const key = org + '/' + category.id;
   if (scope.current !== key) {
     scope.current = key;
     setPlayers([]);
     setSelected(null);
     setError('');
   }
   setLoading(true);
   let live = true;
   const stop = startForegroundTask(async () => {
     try {
       const updated = await fetchRankings(org, category);
       if (!live) return;
       setPlayers(updated);
       setError('');
     } catch {
       if (live) setError('Rankings could not be refreshed. Please try again.');
     } finally {
       if (live) setLoading(false);
     }
   }, 60_000);
   return () => { live = false; stop(); };
 }, [org, category, reload]));
 const enriched=useMemo(()=>attachRankingProfiles(players,profiles),[players,profiles]);
 const selectedRow = selected && enriched.find(row => row.id === selected.id);
 const rankingLabel=category.id===MENS_40_CATEGORY.id ? `SAPA ${category.label}` : org===15809?`SAPA ${category.type===4?'Women':'Men'}-Main`:`${organisations.find(o=>o.id===org)?.label} · ${category.label}`;
 const filtered = useMemo(() => searchRankings(enriched, activeSearch), [enriched, activeSearch]);
 const pages = Math.max(1, Math.ceil(filtered.length / 20));
 const page = Math.min(pages, requestedPage);
 const rows = filtered.slice((page - 1) * 20, page * 20);
 useAnalyticsSearch(activeSearch, filtered.length, 'rankings', !loading && !error);
 const tableOffset=useRef(0);
 const movePage=(n:number)=>{setPage(n);list.current?.scrollToOffset({offset:tableOffset.current,animated:true});};
 const selectOrganisation = (id: number) => {
   const selection = id === 15809 ? 'sapa' : id === 16482 ? 'grand_tour' : 'broll';
   void trackEvent('feature_interaction', { feature: 'rankings', action: 'filter', selection });
   if (id !== org) {
     setPlayers([]);
     setLoading(true);
   }
   setOrg(id);
   setCategoryIndex(0);
   setPage(1);
   setShowOrgs(false);
 };
 return <View style={{flex:1,backgroundColor:'#F5F6F3',paddingTop:embedded?0:safe.top}}>{!embedded&&<WebsiteHeader/>}<FlatList ref={list} onScroll={onScroll} scrollEventThrottle={16} data={mainTab==='Rankings'?rows:[]} keyExtractor={p=>p.id} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{paddingBottom:bottom}} refreshing={loading&&players.length>0} onRefresh={()=>setReload(x=>x+1)}
 ListHeaderComponent={<>
 {!embedded&&<View style={{paddingHorizontal:16,paddingTop:8,paddingBottom:20}}>
 <View style={{padding:12,borderRadius:16,backgroundColor:'#FFFFFF',borderWidth:1,borderColor:'#16251f18'}}><View style={{flexDirection:'row',alignItems:'center',paddingHorizontal:12,gap:10,backgroundColor:'#16251f0d',borderWidth:1,borderColor:'#16251f18',borderRadius:12}}><EventIcon name="magnifyingglass" color={muted}/><TextInput accessibilityLabel="Search player name" placeholder="Search player name..." placeholderTextColor="#6b7280" value={search} onChangeText={v=>{setSearch(v);setPage(1);}} autoCorrect={false} style={{flex:1,color:'#16251F',fontFamily:'ui-rounded',fontSize:16,height:46}}/>{!!search&&<Pressable accessibilityLabel="Clear search" onPress={()=>{setSearch('');setPage(1);}}><Text style={{color:muted,fontSize:20}}>×</Text></Pressable>}</View></View>
 <View style={{flexDirection:'row',gap:8,marginTop:12}}><Pressable accessibilityRole="button" accessibilityLabel="Select ranking organisation" onPress={()=>setShowOrgs(true)} style={{flex:1,minHeight:44,flexDirection:'row',alignItems:'center',justifyContent:'space-between',paddingHorizontal:10,borderRadius:8,backgroundColor:'#16251f0d',borderWidth:1,borderColor:'#16251f18'}}>{rankingLogo && <Image source={rankingLogo} style={{width:16,height:16,marginRight:6}} contentFit="contain"/>}<Text numberOfLines={1} style={{fontSize:11,flex:1}}>Official {organisations.find(o=>o.id===org)?.label} Rankings</Text><EventIcon name="chevron.down" size={12} color={muted}/></Pressable><View style={{flexDirection:'row',backgroundColor:'#16251f0d',padding:4,borderRadius:12,borderWidth:1,borderColor:'#16251f18'}}>{['Overview','Rankings'].map(t=><Pressable key={t} accessibilityRole="tab" accessibilityState={{selected:mainTab===t}} onPress={()=>{void trackEvent('feature_interaction',{feature:'rankings',action:'tab',selection:t.toLowerCase()});setMainTab(t);}} style={{paddingHorizontal:10,justifyContent:'center',borderRadius:8,backgroundColor:mainTab===t?selection:'transparent'}}><Text style={{fontSize:9,color:mainTab===t?'#FFFFFF':muted}}>{t.toUpperCase()}</Text></Pressable>)}</View></View></View>}
 {embedded && <Pressable accessibilityRole="button" accessibilityState={{ expanded: mainTab === 'Overview' }}
   onPress={() => setMainTab(mainTab === 'Overview' ? 'Rankings' : 'Overview')}
   style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginHorizontal: 16, minHeight: 44 }}>
   <Text style={{ color: selection, fontSize: 14, fontWeight: '600' }}>{mens40 ? 'Men’s 40+ ranking points' : 'SAPA ranking points'}</Text>
   <EventIcon name={mainTab === 'Overview' ? 'chevron.down' : 'chevron.right'} color={selection} />
 </Pressable>}
 {mainTab==='Overview'?<RankingOverview embedded={embedded}/>:<>{!embedded&&<ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{paddingHorizontal:16,gap:6,paddingBottom:24,flexGrow:1}}>{categories.map((c,i)=><Pressable key={c.id} accessibilityRole="tab" accessibilityState={{selected:categoryIndex===i}} onPress={()=>{void trackEvent('feature_interaction',{feature:'rankings',action:'filter'});setCategoryIndex(i);setPage(1);}} style={{flex:org===16482?undefined:1,alignItems:'center',paddingHorizontal:28,paddingVertical:12,borderRadius:10,backgroundColor:categoryIndex===i?selection:'#16251f0d'}}><Text style={{color:categoryIndex===i?'#FFFFFF':muted,fontSize:10}}>{c.label.toUpperCase()}</Text></Pressable>)}</ScrollView>}
 <View onLayout={e=>{tableOffset.current=e.nativeEvent.layout.y;}} />
 {category.id === MENS_40_CATEGORY.id && !loading && players.length > 0 && !players[0].mens40Combined &&
  <Text accessibilityRole="text" style={{paddingHorizontal:16,paddingBottom:12,color:muted}}>Showing SAPA standings. New 4M awards are pending verification.</Text>}
 {loading&&!players.length?<ActivityIndicator style={{padding:30}} color={loadingBlue}/>:error?<Pressable onPress={()=>setReload(x=>x+1)} style={{padding:24}}><Text>{error}</Text><Text style={{color:"#386018",marginTop:12}}>Retry</Text></Pressable>:!filtered.length?<Text style={{padding:24,color:muted}}>{activeSearch.trim()?`No players found matching “${activeSearch.trim()}”.`:'No rankings available for this category.'}</Text>:null}</>}
 </>}
 renderItem={({item:p})=><LocalRankingRow player={p} rankingLabel={rankingLabel} onPress={()=>setSelected(p)} iconOnlyFollow={!renderFollow} follow={p.profile ? renderFollow ? renderFollow(String(p.profile.id)) : <LocalFollowButton playerId={String(p.profile.id)} name={p.name} iconOnly /> : null} />}
 ListFooterComponent={mainTab==='Rankings'&&!loading&&filtered.length>0?<View style={{padding:20,gap:12}}><Text style={{fontSize:11,color:muted,textAlign:'center'}}>Showing {(page-1)*20+1}–{Math.min(page*20,filtered.length)} of {filtered.length} players</Text><View style={{flexDirection:'row',justifyContent:'center',gap:8}}><PageButton label="‹" disabled={page===1} onPress={()=>movePage(page-1)}/>{Array.from({length:Math.min(pages,5)},(_,i)=>Math.max(1,Math.min(page-2,pages-4))+i).map(n=><PageButton key={n} label={String(n)} selected={page===n} onPress={()=>movePage(n)}/>)}<PageButton label="›" disabled={page===pages} onPress={()=>movePage(page+1)}/></View></View>:null}/>
 <Modal visible={showOrgs} transparent animationType="slide" onRequestClose={()=>setShowOrgs(false)}><View style={{flex:1,justifyContent:'flex-end',backgroundColor:'#0009'}}><Pressable style={{flex:1}} accessibilityLabel="Close organisation selector" onPress={()=>setShowOrgs(false)}/><View style={{backgroundColor:'#FFFFFF',padding:24,paddingBottom:safe.bottom+24,borderTopLeftRadius:24,borderTopRightRadius:24,gap:12}}><Text style={{fontSize:18,marginBottom:8}}>Ranking organisation</Text>{organisations.map(o=><Pressable key={o.id} onPress={()=>selectOrganisation(o.id)} style={{paddingVertical:16,flexDirection:'row',justifyContent:'space-between'}}><Text style={{fontSize:14}}>Official {o.label} Rankings</Text>{o.id===org&&<EventIcon name="checkmark"/>}</Pressable>)}</View></View></Modal>
 {selectedRow&&<RankingDetails player={selectedRow} age={category.age} onClose={()=>setSelected(null)}/>}</View>;
}
function PageButton({label,disabled,selected,onPress}:{label:string;disabled?:boolean;selected?:boolean;onPress:()=>void}){return <Pressable accessibilityRole="button" accessibilityLabel={label === '‹' ? 'Previous page' : label === '›' ? 'Next page' : `Page ${label}`} accessibilityState={{ selected: !!selected, disabled: !!disabled }} disabled={disabled} onPress={onPress} style={{width:44,height:44,alignItems:'center',justifyContent:'center',borderRadius:8,backgroundColor:selected?selection:'#16251f0d',opacity:disabled?.3:1}}><Text style={{color:selected?'#FFFFFF':'#16251F',fontSize:13}}>{label}</Text></Pressable>;}

const columnWidths = [1.5, 0.8, 1.2, 1.45];

function PointsTable({ title, rows }: { title: string; rows: { label: string; points: number[] }[] }) {
  return <View style={{ paddingHorizontal: 12, paddingBottom: 16 }}>
    <Text accessibilityRole="header" style={{ fontSize: 15, marginBottom: 8 }}>{title}</Text>
    <View style={{ flexDirection: 'row', paddingBottom: 6 }}>
      {['Finish', ...rankingDivisions].map((label, i) => (
        <Text key={label} style={{ flex: columnWidths[i], fontSize: 11, textAlign: i ? 'right' : 'left', color: muted }}>{label}</Text>
      ))}
    </View>
    {rows.map(row => (
      <View key={row.label} accessible accessibilityLabel={`${row.label}, ${row.points.map((v, i) => `${rankingDivisions[i]} ${v}`).join(', ')}`}
        style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 9, borderTopWidth: 1, borderColor: '#16251f10' }}>
        <Text style={{ flex: columnWidths[0], fontSize: 12 }}>{row.label}</Text>
        {row.points.map((value, i) => (
          <Text key={rankingDivisions[i]} style={{ flex: columnWidths[i + 1], textAlign: 'right', fontSize: 13, color: i ? '#16251F' : selection }}>
            {value.toLocaleString('en-US')}
          </Text>
        ))}
      </View>
    ))}
  </View>;
}

function RankingOverview({ embedded }: { embedded: boolean }) {
  const [open, setOpen] = useState('');
  return <View style={{ padding: 16, gap: 16 }}>
    {!embedded && [
      ['Play Tournaments', 'Compete in SAPA sanctioned events across various tiers, from Bronze up to Major.'],
      ['Earn Points', 'Your event tier, division and finish determine how many points you earn.'],
      ['Climb the Ranks', 'SAPA Main counts your best 8 results over 12 months. From 2027, your best 10 events count.'],
    ].map(([title, body]) => (
      <View key={title} style={{ padding: 24, borderRadius: 24, borderWidth: 1, borderColor: '#16251f18', backgroundColor: '#16251f05', gap: 12 }}>
        <EventIcon name="trophy" size={28} />
        <Text style={{ fontSize: 18 }}>{title}</Text>
        <Text style={{ fontSize: 14, lineHeight: 21, color: muted }}>{body}</Text>
      </View>
    ))}
    {!embedded && <Text style={{ fontSize: 24, marginTop: 20 }}>SAPA ranking points</Text>}
    <Text style={{ fontSize: 14, lineHeight: 21, color: muted }}>Each player earns points for the round reached. A playoff can increase those points when it decides an exact place.</Text>
    {rankingTiers.map((tier, i) => (
      <View key={tier.name} style={{ borderWidth: 1, borderColor: '#16251f18', borderRadius: 20, overflow: 'hidden', backgroundColor: '#FFFFFF' }}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open === tier.name }}
          onPress={() => setOpen(open === tier.name ? '' : tier.name)}
          style={{ padding: 20, flexDirection: 'row', gap: 12, alignItems: 'center' }}>
          <EventIcon name="trophy" color={['#ef4444', '#f59e0b', '#facc15', '#52625A', '#c2410c'][i]} size={24} />
          <View style={{ flex: 1, gap: 4 }}>
            <Text>{tier.name.toUpperCase()}</Text>
            <Text style={{ fontSize: 12, color: muted }}>Up to {tier.maxPoints.toLocaleString('en-US')} points</Text>
          </View>
          <EventIcon name={open === tier.name ? 'chevron.down' : 'chevron.right'} color={muted} />
        </Pressable>
        {open === tier.name && <>
          <PointsTable title="Points by round" rows={tier.rounds} />
          <PointsTable title="Placement playoffs" rows={tier.playoffs} />
        </>}
      </View>
    ))}
  </View>;
}
