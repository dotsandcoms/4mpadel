import { trackEvent } from '@/lib/analytics';
import { useAnalyticsSearch } from '@/hooks/use-analytics-search';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, FlatList, Modal, Pressable, ScrollView, TextInput, View, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { Image } from 'expo-image';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { EventText as Text, EventIcon, Fade, WebsiteHeader } from '@/components/events/website-ui';
import { NativeEditionRankingDetails, RankingDetails, type RankingEditionSelection } from '@/components/rankings/ranking-details';
import { attachRankingProfiles, categoriesFor, fetchRankingBoard, fetchRankingProfiles, organisations, type RankingPlayer } from '@/lib/rankings';
import { fetchPublishedFederationBranding } from '@/lib/federation-branding';
import { supabase } from '@/lib/supabase';
import { rankingTiers } from '@/lib/website/ranking-tiers';
import { useTabScenePadding } from '@/hooks/use-tab-scene-padding';
import { LocalRankingRow } from '@/components/rankings/local-ranking-row';
import { LocalFollowButton } from '@/components/players/local-follow-button';
import { loadingBlue } from '@/theme/tokens';
const muted='#65726B', selection='#386018';
export function LocalRankings({ embedded = false, query = '', gender = 'men', onScroll, renderFollow }: { embedded?: boolean; query?: string; gender?: string; renderFollow?: (playerId: string) => ReactNode; onScroll?: (event: NativeSyntheticEvent<NativeScrollEvent>) => void }){
 const safe=useSafeAreaInsets();const bottom=useTabScenePadding();const list=useRef<FlatList<RankingPlayer>>(null);
 const [org,setOrg]=useState(15809);const [categoryIndex,setCategoryIndex]=useState(0);const [mainTab,setMainTab]=useState('Rankings');const [search,setSearch]=useState('');const [page,setPage]=useState(1);const [showOrgs,setShowOrgs]=useState(false);const [board,setBoard]=useState<({ scope:string } & Awaited<ReturnType<typeof fetchRankingBoard>>) | null>(null);const [profiles,setProfiles]=useState<Awaited<ReturnType<typeof fetchRankingProfiles>>>([]);const [loading,setLoading]=useState(true);const [error,setError]=useState('');const [reload,setReload]=useState(0);const [selected,setSelected]=useState<{ player:RankingPlayer; age:number; edition?:RankingEditionSelection } | null>(null);
 const categories=categoriesFor(org);const category=categories[embedded ? (gender === 'women' ? 1 : 0) : categoryIndex]||categories[0];
 const scope = `${org}:${category.type}:${category.age}`;
 const currentBoard = board?.scope === scope ? board : null;
 const players = currentBoard?.rows ?? [];
 const edition = currentBoard?.edition;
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
 useEffect(()=>{setPage(1);},[query,gender]);
 useEffect(()=>{let live=true;fetchRankingProfiles().then(p=>{if(live)setProfiles(p);}).catch(()=>{});return()=>{live=false;};},[]);
 useEffect(() => {
  const controller = new AbortController();
  const { signal } = controller;
  setLoading(true);
  setError('');
  setBoard(previous => previous?.scope === scope && previous.edition ? previous : null);
  fetchRankingBoard(org, category, signal).then(snapshot => {
   if (!signal.aborted) {
    setBoard({ scope, ...snapshot });
    if (snapshot.source === '4m') setSelected(null);
   }
  }).catch(() => {
   if (!signal.aborted) setError('Rankings could not be refreshed. Please try again.');
  }).finally(() => {
   if (!signal.aborted) setLoading(false);
  });
  return () => controller.abort();
 }, [scope, reload]);
 const enriched=useMemo(()=>attachRankingProfiles(players,profiles),[players,profiles]);
 const rankingLabel=org===15809?`SAPA ${category.type===4?'Women':'Men'}-Main`:`${organisations.find(o=>o.id===org)?.label} · ${category.label}`;
 const filtered=useMemo(()=>enriched.filter(p=>p.name.toLowerCase().includes(activeSearch.trim().toLowerCase())),[enriched,activeSearch]);const pages=Math.max(1,Math.ceil(filtered.length/20));const currentPage=Math.min(page,pages);const rows=filtered.slice((currentPage-1)*20,currentPage*20);
 useAnalyticsSearch(activeSearch, filtered.length, 'rankings', !loading && !error);
 const tableOffset=useRef(0);
 const movePage=(n:number)=>{setPage(n);list.current?.scrollToOffset({offset:tableOffset.current,animated:true});};
 const openPlayer = (player: RankingPlayer) => {
  const edition = player.localPlayerId && currentBoard?.source === '4m' && currentBoard.category && currentBoard.edition
   ? { category: currentBoard.category, revision: currentBoard.revision, edition: currentBoard.edition, playerId: player.localPlayerId }
   : undefined;
  setSelected({ player, age: category.age, edition });
 };
 const renderPlayer = ({ item }: { item: RankingPlayer }) => {
  const playerId = item.localPlayerId ?? item.profile?.id;
  const follow = playerId == null ? null : renderFollow
   ? renderFollow(String(playerId)) : <LocalFollowButton playerId={String(playerId)} name={item.name} iconOnly />;
  return <LocalRankingRow player={item} rankingLabel={rankingLabel} onPress={() => openPlayer(item)} iconOnlyFollow={!renderFollow} follow={follow} />;
 };
 return <View style={{flex:1,backgroundColor:'#F5F6F3',paddingTop:embedded?0:safe.top}}>{!embedded&&<WebsiteHeader/>}<FlatList ref={list} onScroll={onScroll} scrollEventThrottle={16} data={mainTab==='Rankings'?rows:[]} keyExtractor={p=>p.id} keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" contentContainerStyle={{paddingBottom:bottom}} refreshing={loading&&players.length>0} onRefresh={()=>setReload(x=>x+1)}
 ListHeaderComponent={<>
 {!embedded&&<View style={{paddingHorizontal:16,paddingTop:8,paddingBottom:20}}>
 <View style={{padding:12,borderRadius:16,backgroundColor:'#FFFFFF',borderWidth:1,borderColor:'#16251f18'}}><View style={{flexDirection:'row',alignItems:'center',paddingHorizontal:12,gap:10,backgroundColor:'#16251f0d',borderWidth:1,borderColor:'#16251f18',borderRadius:12}}><EventIcon name="magnifyingglass" color={muted}/><TextInput accessibilityLabel="Search player name" placeholder="Search player name..." placeholderTextColor="#6b7280" value={search} onChangeText={v=>{setSearch(v);setPage(1);}} autoCorrect={false} style={{flex:1,color:'#16251F',fontFamily:'ui-rounded',fontSize:16,height:46}}/>{!!search&&<Pressable accessibilityLabel="Clear search" onPress={()=>{setSearch('');setPage(1);}}><Text style={{color:muted,fontSize:20}}>×</Text></Pressable>}</View></View>
 <View style={{flexDirection:'row',gap:8,marginTop:12}}><Pressable accessibilityRole="button" accessibilityLabel="Select ranking organisation" onPress={()=>setShowOrgs(true)} style={{flex:1,minHeight:44,flexDirection:'row',alignItems:'center',justifyContent:'space-between',paddingHorizontal:10,borderRadius:8,backgroundColor:'#16251f0d',borderWidth:1,borderColor:'#16251f18'}}>{rankingLogo && <Image source={rankingLogo} style={{width:16,height:16,marginRight:6}} contentFit="contain"/>}<Text numberOfLines={1} style={{fontSize:11,flex:1}}>Official {organisations.find(o=>o.id===org)?.label} Rankings</Text><EventIcon name="chevron.down" size={12} color={muted}/></Pressable><View style={{flexDirection:'row',backgroundColor:'#16251f0d',padding:4,borderRadius:12,borderWidth:1,borderColor:'#16251f18'}}>{['Overview','Rankings'].map(t=><Pressable key={t} accessibilityRole="tab" accessibilityState={{selected:mainTab===t}} onPress={()=>{void trackEvent('feature_interaction',{feature:'rankings',action:'tab',selection:t.toLowerCase()});setMainTab(t);}} style={{paddingHorizontal:10,justifyContent:'center',borderRadius:8,backgroundColor:mainTab===t?selection:'transparent'}}><Text style={{fontSize:9,color:mainTab===t?'#FFFFFF':muted}}>{t.toUpperCase()}</Text></Pressable>)}</View></View></View>}
 {mainTab==='Overview'?<RankingOverview/>:<>{!embedded&&<ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{paddingHorizontal:16,gap:6,paddingBottom:24,flexGrow:1}}>{categories.map((c,i)=><Pressable key={c.id} accessibilityRole="tab" accessibilityState={{selected:categoryIndex===i}} onPress={()=>{void trackEvent('feature_interaction',{feature:'rankings',action:'filter'});setCategoryIndex(i);setPage(1);}} style={{flex:org===16482?undefined:1,alignItems:'center',paddingHorizontal:28,paddingVertical:12,borderRadius:10,backgroundColor:categoryIndex===i?selection:'#16251f0d'}}><Text style={{color:categoryIndex===i?'#FFFFFF':muted,fontSize:10}}>{c.label.toUpperCase()}</Text></Pressable>)}</ScrollView>}
 <View onLayout={e=>{tableOffset.current=e.nativeEvent.layout.y;}} />
 {edition && <Text style={{ paddingHorizontal: 16, paddingBottom: 8, fontSize: 13, color: muted }}>{currentBoard?.source === '4m' ? `Published by 4M · ${edition}` : `SAPA edition ${edition}`}</Text>}
 {loading?<ActivityIndicator style={{padding:30}} color={loadingBlue}/>:error?<Pressable onPress={()=>setReload(x=>x+1)} style={{padding:24}}><Text>{error}</Text><Text style={{color:"#386018",marginTop:12}}>Retry</Text></Pressable>:!filtered.length?<Text style={{padding:24,color:muted}}>{currentBoard?.source === 'unpublished' ? 'No ranking edition has been published in 4M for this category.' : activeSearch.trim()?`No players found matching “${activeSearch.trim()}”.`:'No rankings available for this category.'}</Text>:null}</>}
 </>}
 renderItem={renderPlayer}
 ListFooterComponent={mainTab==='Rankings'&&!loading&&filtered.length>0?<View style={{padding:20,gap:12}}><Text style={{fontSize:11,color:muted,textAlign:'center'}}>Showing {(currentPage-1)*20+1}–{Math.min(currentPage*20,filtered.length)} of {filtered.length} players</Text><View style={{flexDirection:'row',justifyContent:'center',gap:8}}><PageButton label="‹" disabled={currentPage===1} onPress={()=>movePage(currentPage-1)}/>{Array.from({length:Math.min(pages,5)},(_,i)=>Math.max(1,Math.min(currentPage-2,pages-4))+i).map(n=><PageButton key={n} label={String(n)} selected={currentPage===n} onPress={()=>movePage(n)}/>)}<PageButton label="›" disabled={currentPage===pages} onPress={()=>movePage(currentPage+1)}/></View></View>:null}/>
 <Modal visible={showOrgs} transparent animationType="slide" onRequestClose={()=>setShowOrgs(false)}><View style={{flex:1,justifyContent:'flex-end',backgroundColor:'#0009'}}><Pressable style={{flex:1}} accessibilityLabel="Close organisation selector" onPress={()=>setShowOrgs(false)}/><View style={{backgroundColor:'#FFFFFF',padding:24,paddingBottom:safe.bottom+24,borderTopLeftRadius:24,borderTopRightRadius:24,gap:12}}><Text style={{fontSize:18,marginBottom:8}}>Ranking organisation</Text>{organisations.map(o=><Pressable key={o.id} onPress={()=>{void trackEvent('feature_interaction',{feature:'rankings',action:'filter',selection:o.id===15809?'sapa':o.id===16482?'grand_tour':'broll'});setOrg(o.id);setCategoryIndex(0);setPage(1);setShowOrgs(false);}} style={{paddingVertical:16,flexDirection:'row',justifyContent:'space-between'}}><Text style={{fontSize:14}}>Official {o.label} Rankings</Text>{o.id===org&&<EventIcon name="checkmark"/>}</Pressable>)}</View></View></Modal>
 {selected && (selected.edition
  ? <NativeEditionRankingDetails player={selected.player} published={selected.edition} onClose={() => setSelected(null)} />
  : <RankingDetails player={selected.player} age={selected.age} onClose={() => setSelected(null)} />)}</View>;
}
function PageButton({label,disabled,selected,onPress}:{label:string;disabled?:boolean;selected?:boolean;onPress:()=>void}){return <Pressable accessibilityRole="button" accessibilityLabel={label === '‹' ? 'Previous page' : label === '›' ? 'Next page' : `Page ${label}`} accessibilityState={{ selected: !!selected, disabled: !!disabled }} disabled={disabled} onPress={onPress} style={{width:44,height:44,alignItems:'center',justifyContent:'center',borderRadius:8,backgroundColor:selected?selection:'#16251f0d',opacity:disabled?.3:1}}><Text style={{color:selected?'#FFFFFF':'#16251F',fontSize:13}}>{label}</Text></Pressable>;}
function RankingOverview(){const [open,setOpen]=useState('');return <View style={{padding:16,gap:16}}>{[['Play Tournaments','Compete in SAPA sanctioned events across various tiers, from Bronze up to Major.'],['Earn Points','Your performance dictates your points. Higher tier events offer significantly larger rewards.'],['Climb the Ranks','Only your Best 8 tournaments count towards your official national ranking. (Cat 3 & 4 proportionate where applicable)']].map(([title,body])=><View key={title} style={{padding:24,borderRadius:24,borderWidth:1,borderColor:'#16251f18',backgroundColor:'#16251f05',gap:12}}><EventIcon name="trophy" size={28}/><Text style={{fontSize:18}}>{title}</Text><Text style={{fontSize:14,lineHeight:21,color:muted}}>{body}</Text></View>)}<Text style={{fontSize:24,marginTop:20}}>Points Breakdown for official SAPA Rankings 2026</Text><Text style={{fontSize:14,color:muted}}>Expand each tier to see detailed point structures by category.</Text>{rankingTiers.map((tier,i)=><View key={tier.type} style={{borderWidth:1,borderColor:'#16251f18',borderRadius:20,overflow:'hidden',backgroundColor:'#FFFFFF'}}><Pressable accessibilityRole="button" accessibilityState={{expanded:open===tier.type}} onPress={()=>setOpen(open===tier.type?'':tier.type)} style={{padding:20,flexDirection:'row',gap:12,alignItems:'center'}}><EventIcon name="trophy" color={['#ef4444','#f59e0b','#facc15','#52625A','#c2410c'][i]} size={24}/><View style={{flex:1,gap:4}}><Text>{tier.type}</Text><Text style={{fontSize:12,color:muted}}>Up to {tier.maxPoints} points</Text></View><EventIcon name={open===tier.type?'chevron.down':'chevron.right'} color={muted}/></Pressable>{open===tier.type&&<ScrollView horizontal><View><View style={{flexDirection:'row',padding:12}}>{['Category',...(tier.headers||['Winner','Finalist','Semi-final','Quarter-final','Round of 16','Round of 32'])].map(h=><Text key={h} style={{width:105,fontSize:10,color:muted}}>{h}</Text>)}</View>{tier.rows.map(row=><View key={row.cat} style={{flexDirection:'row',padding:12,borderTopWidth:1,borderColor:'#16251f10'}}>{[row.cat,...('points'in row?row.points:[row.winner,row.finals,row.semis,row.quarters,row.r16,row.r32])].map((v,j)=><Text key={j} style={{width:105,fontSize:13}}>{v}</Text>)}</View>)}</View></ScrollView>}</View>)}</View>;}
