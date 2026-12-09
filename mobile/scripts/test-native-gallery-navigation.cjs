const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
function load(file,modules={}){const m={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync(file,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText,{module:m,exports:m.exports,require:id=>modules[id]||{},URL,process:{env:{}}});return m.exports;}
test('gallery IDs, gallery slugs and media links all open the native library rather than a browser',async()=>{
 const routes=[],browsers=[];const site=load('src/lib/site.ts',{'expo-router':{router:{push:r=>routes.push(r)}},'expo-web-browser':{openBrowserAsync:async url=>browsers.push(url),WebBrowserPresentationStyle:{AUTOMATIC:0}}});
 for(const url of ['/gallery/adidas-padel-tour','/gallery/00000000-0000-4000-8000-000000000001','/media/adidas-padel-tour?photo=1','/gallery','/media'])await site.openSitePath(url);
 assert.equal(browsers.length,0);assert.equal(routes[0].pathname,'/media/[id]');assert.equal(routes[0].params.id,'adidas-padel-tour');assert.equal(routes[1].params.id,'00000000-0000-4000-8000-000000000001');assert.equal(routes[2].pathname,'/media/[id]');assert.equal(routes[3],'/media');assert.equal(routes[4],'/media');
});
function media(){const calls=[],id='00000000-0000-4000-8000-000000000001',album={id,title:'Adidas Padel Tour',youtube_playlist_url:'https://example.test/highlights'};const api=load('src/lib/media.ts',{'@/lib/supabase':{supabase:{from(table){const filters=[];const q={select(){return q},eq(k,v){filters.push([k,v]);return q},is(k,v){filters.push([k,v]);return q},order(){return q},limit(){return q},single:async()=>{calls.push({table,filters});return {data:album}},range:async(from,to)=>{calls.push({table,filters,from,to});return {data:[{id:'photo1',image_url:'https://example.test/a.jpg'}]}},then(resolve){calls.push({table,filters});return Promise.resolve({data:[]}).then(resolve)}};return q}}}});return{api,calls,id};}
test('a website slug resolves an active album before child albums and photos use its UUID',async()=>{
 const h=media();const data=await h.api.fetchMediaContent('adidas-padel-tour');assert.equal(data.album.id,h.id);assert.equal(data.photos.length,1);
 assert.deepEqual(h.calls[0].filters,[['slug','adidas-padel-tour'],['is_active',true]]);
 assert.ok(h.calls.some(c=>c.table==='albums'&&c.filters.some(([k,v])=>k==='parent_album_id'&&v===h.id)));
 assert.ok(h.calls.some(c=>c.table==='gallery_images'&&c.filters.some(([k,v])=>k==='album_id'&&v===h.id)));
});
test('a native UUID retains direct album lookup and the first photo page is bounded',async()=>{
 const h=media();await h.api.fetchMediaContent(h.id);assert.ok(h.calls.some(c=>c.table==='albums'&&c.filters.some(([k,v])=>k==='id'&&v===h.id)));const photos=h.calls.find(c=>c.table==='gallery_images');assert.equal(photos.from,0);assert.equal(photos.to,59);
});
test('invalid album links are rejected before database access',async()=>{const h=media();for(const id of ['https://evil.test/album','../secret','a/b',''])await assert.rejects(h.api.fetchMediaAlbum(id),/unavailable/);assert.equal(h.calls.length,0);});
test('the event album lookup uses one published top-level album linked to that event', async () => {
 const calls = [];
 const album = { id: 'album-uuid', title: 'Adidas Padel Tour', cover_image_url: null };
 let reply = { data: [album] };
 const query = {
  select: () => query,
  eq: (field, value) => { calls.push([field, value]); return query; },
  is: (field, value) => { calls.push([field, value]); return query; },
  order: () => query,
  limit: async count => { calls.push(['limit', count]); return reply; },
 };
 const { fetchEventAlbum } = load('src/lib/media.ts', { '@/lib/supabase': { supabase: { from: table => { assert.equal(table, 'albums'); return query; } } } });
 assert.equal(await fetchEventAlbum(1), album);
 assert.deepEqual(calls, [['event_id', 1], ['is_active', true], ['parent_album_id', null], ['limit', 1]]);
 reply = { data: [] };
 assert.equal(await fetchEventAlbum(2), null);
 reply = { error: new Error('offline') };
 await assert.rejects(fetchEventAlbum(2), /offline/);
});

function renderEventMedia(event, album) {
 const routes = [];
 const hooks = { useState: initial => [initial, () => {}], useMemo: fn => fn(), useEffect() {} };
 const runtime={jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props}),Fragment:'Fragment'};
 const native=Object.fromEntries(['Modal','Pressable','Text','View'].map(n=>[n,n]));
 const component=load('src/components/events/event-media.tsx',{react:hooks,'react/jsx-runtime':runtime,'react-native':native,'expo-router':{useRouter:()=>({push:r=>routes.push(r)})},'react-native-safe-area-context':{useSafeAreaInsets:()=>({top:0,bottom:0})},'./website-ui':{EventIcon:'Icon'},'@/components/home-action':{HomeAction:'HomeAction'},'@/theme/tokens':{lightBrand:{}},'expo-image':{Image:'Image'},'@expo/vector-icons':{Ionicons:'Icon'}}).EventMedia;
 const tree = component({ event, album, onAction: () => assert.fail('gallery attempted browser action') });
 const nodes = [];
 function walk(node) {
  if (!node || typeof node !== 'object') return;
  nodes.push(node);
  const children = node.props?.children;
  for (const child of Array.isArray(children) ? children.flat() : [children]) walk(child);
 }
 walk(tree);
 return { tree, nodes, routes };
}

test('an event gallery button opens the supplied native album by ID', () => {
 const { nodes, routes } = renderEventMedia({ id: 1 }, { id: 'album-uuid', title: 'Adidas Padel Tour' });
 const button = nodes.find(node => node.props?.label === 'Open gallery');
 assert.ok(button);
 button.props.onPress();
 assert.equal(routes[0].pathname, '/media/[id]');
 assert.equal(routes[0].params.id, 'album-uuid');
});

test('standalone event photos and highlights are still rendered without an album', () => {
 assert.equal(renderEventMedia({ id: 1 }, null).tree, null);
 const { nodes } = renderEventMedia({ id: 1, event_name: 'Open', media_gallery_urls: ['https://example.test/a.jpg'], youtube_playlist_url: 'https://example.test/highlights' }, null);
 assert.ok(nodes.some(node => node.props?.accessibilityLabel === 'View photo 1 of 1 from Open'));
 assert.ok(nodes.some(node => node.props?.label === 'Watch highlights'));
 assert.ok(!nodes.some(node => node.props?.label === 'Open gallery'));
});
