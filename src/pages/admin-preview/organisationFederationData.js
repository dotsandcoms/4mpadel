import { readAll } from './playersData.js';
import { sponsorFileIndex } from './organisationSponsorMedia.js';
import { normaliseOrganisationField, organisationFields, organisationImageExtension } from './organisationProfileFields.js';

export const ENTITY_FIELDS = {
  organisations: organisationFields,
  federations: ['name','short_name','slug','about','website_url','brand_color','contact_email','contact_phone','whatsapp_number','logo_url','cover_image_url','rankedin_events_org_id','rankedin_rankings_org_id','status','verified','is_national_governing_body','socials','personnel','committees'],
};
export const federationStatuses = ['draft','published','archived'];
export const federationSlug = value => String(value ?? '').toLowerCase().trim().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'');
const projection = kind => ['id', 'status', ...ENTITY_FIELDS[kind],
  ...(kind === 'organisations' ? ['created_by','slug','federation_id','verified','sapa_sanctioned'] : []),
].filter((value,index,fields)=>fields.indexOf(value)===index).join(',');
const normal = value => String(value || '').trim().toLowerCase();
const check = context => { if (context.signal?.aborted || context.isCurrent?.() === false) throw new Error('The workspace changed. Reopen this record.'); };
const tableFor = kind => { if (!ENTITY_FIELDS[kind]) throw new Error('Unknown organisation workspace.'); return kind; };
const pattern = email => '%' + email.replace(/[\\%_]/g,'\\$&').replace(/\*/g,'%') + '%';
export const entityEqual=(left,right)=>{
  const normalise=value=>Array.isArray(value)?value.map(normalise):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(key=>[key,normalise(value[key])])):value;
  return JSON.stringify(normalise(left))===JSON.stringify(normalise(right));
};

export async function verifyEntityAccess(client, kind, context) {
  tableFor(kind); check(context);
  const { data, error } = await client.auth.getUser(); check(context);
  const user = data?.user;
  if (error || !user?.email || user.id !== context.userId) throw new Error('Your signed-in account changed. Reopen this workspace.');
  const finish=async grant=>{const final=await client.auth.getUser();check(context);if(final.error||final.data?.user?.id!==user.id||final.data?.user?.email!==user.email)throw new Error('Your signed-in account changed. Reopen this workspace.');return grant;};
  const active = await client.rpc('account_is_active'); check(context);
  if (active.error || active.data !== true) throw new Error('An active account is required.');
  const admin = await client.rpc('is_super_admin',{ user_email: user.email }); check(context);
  if (admin.error) throw admin.error;
  if (context.scopeId !== 'all' && (kind !== 'organisations' || !/^org:[^:]+$/.test(context.scopeId))) throw new Error('Choose the matching organisation workspace or All 4M Padel.');
  if (admin.data === true) return finish({ user, superAdmin: true, ids: null });
  const email = normal(user.email);
  const grants = await readAll(() => client.from('admin_sidebar_permissions').select('email,role,allowed_tabs,module_permissions').ilike('email',pattern(email)).order('email'),context.signal);
  const exact = grants.filter(row => normal(row.email) === email);
  if (exact.length > 1) throw new Error('Your permission records are ambiguous.');
  const field = kind === 'organisations' ? 'organisation_id' : 'federation_id';
  const members = await readAll(() => client.from(kind === 'organisations' ? 'organisation_members' : 'federation_members').select(`user_email,role,${field}`).ilike('user_email',pattern(email)).order(field),context.signal);
  check(context);
  const ids = [...new Set(members.filter(row => normal(row.user_email) === email).map(row => row[field]))];
  // CURRENT MAIN also resolves a legacy approved host through its creator's
  // player record. It must not accidentally become a standalone platform grant.
  if(kind==='organisations'&&!ids.length){
    const players=await readAll(()=>client.from('players').select('id,email').ilike('email',pattern(email)).order('id'),context.signal);
    const matches=players.filter(player=>normal(player.email)===email);
    if(matches.length>1)throw new Error('Your player identity is ambiguous.');
    if(matches.length===1){
      const legacy=await readAll(()=>client.from('organisations').select('id').eq('created_by',matches[0].id).eq('status','approved').order('id'),context.signal);
      if(legacy.length>1)throw new Error('Multiple legacy organisations require an explicit membership.');
      ids.push(...legacy.map(row=>row.id));
    }
  }
  const directGrant=Array.isArray(exact[0]?.allowed_tabs)&&exact[0].allowed_tabs.includes(kind);
  const oversight=kind==='federations'?directGrant&&!ids.length:exact[0]?.module_permissions?.organisations?.platformOversight===true||(exact[0]?.role==='custom'&&!ids.length&&directGrant);
  if (!ids.length&&!oversight) throw new Error('A current module or membership permission is required.');
  return finish({ user, superAdmin: false, ids:oversight?null:ids, members: members.filter(row => normal(row.user_email) === email) });
}

export async function loadEntities(client, kind, context) {
  const access = await verifyEntityAccess(client,kind,context);
  const rows = await readAll(() => {
    let query = client.from(tableFor(kind)).select(projection(kind)).order('name').order('id');
    if (access.ids) query = query.in('id',access.ids);
    if (access.ids && kind === 'organisations') query=query.eq('status','approved');
    if (context.scopeId !== 'all') query = query.eq('id',context.scopeId.slice(4));
    return query;
  },context.signal);
  check(context);
  return { rows, superAdmin: access.superAdmin, editableIds:access.superAdmin?null:kind==='organisations'?(access.members||[]).filter(member=>['owner','admin'].includes(member.role)).map(member=>String(member.organisation_id)):[],
    federationOwnerIds: kind === 'federations' ? (access.members || []).filter(member => member.role === 'owner').map(member => member.federation_id) : [] };
}

export function entityPatch(kind, original, draft) {
  tableFor(kind);
  if (!String(draft.name || '').trim()) throw new Error('Name is required.');
  if (kind === 'organisations' && !String(draft.contact_email || '').trim()) throw new Error('Contact email is required.');
  if (kind === 'federations' && !String(draft.slug || '').trim()) throw new Error('Slug is required.');
  const patch = {};
  for (const key of ENTITY_FIELDS[kind]) {
    if (entityEqual(draft[key] ?? '',original[key] ?? '')) continue;
    let value = draft[key] ?? '';
    if (kind === 'organisations') value = normaliseOrganisationField(key,value);
    if (kind === 'federations') {
      if(['verified','is_national_governing_body'].includes(key)){patch[key]=!!value;continue;}
      if(key==='status'){if(!federationStatuses.includes(value))throw new Error('Choose a supported federation status.');patch[key]=value;continue;}
      if(key==='socials'){patch[key]=Object.fromEntries(['instagram','facebook','tiktok','youtube'].map(platform=>[platform,String(value?.[platform]||'').trim()]));continue;}
      if(key==='personnel'){patch[key]=(Array.isArray(value)?value:[]).filter(p=>p&&typeof p==='object').map(p=>({name:String(p.name||p.title||'').trim(),role:String(p.role||p.position||'').trim()})).filter(p=>p.name||p.role);continue;}
      if(key==='committees'){patch[key]=(Array.isArray(value)?value:[]).filter(c=>c&&typeof c==='object').map(c=>({name:String(c.name||c.title||'').trim(),members:String(c.membersText??(Array.isArray(c.members)?c.members.join(','):c.members)??'').split(',').map(m=>m.trim()).filter(Boolean)})).filter(c=>c.name||c.members.length);continue;}
      if (['name','short_name'].includes(key)) value = String(value).trim();
      if (key === 'slug') {value = federationSlug(value);if(!value)throw new Error('Slug must contain letters or numbers.');}
      if (!value && key !== 'name' && key !== 'slug') value = null;
    }
    patch[key] = value;
  }
  return patch;
}

async function verifyFederationWrite(client, context, previousUser) {
  const access = await verifyEntityAccess(client, 'federations', context);
  if (!access.superAdmin || context.scopeId !== 'all') throw new Error('Current platform super-admin access is required.');
  if (previousUser && access.user.email !== previousUser.email) throw new Error('Your signed-in account changed. Reopen this workspace.');
  return access;
}

async function uploadProfileImage(storage, path, file, context, onUploaded) {
  context.onAttempt?.();
  const { error } = await storage.upload(path,file,{upsert:false,contentType:file.type,cacheControl:'3600'});
  if (error) throw new Error('The image upload did not complete. The profile was not changed.');
  onUploaded?.(path);
  check(context);
  const url = storage.getPublicUrl(path).data?.publicUrl;
  if (!url) throw new Error('The uploaded image could not be linked. The profile was not changed.');
  return normaliseOrganisationField('logo_url',url);
}

async function removeUnusedFederationImages(client, storage, paths, user) {
  try {
    const session = await client.auth.getUser();
    if (session.error || session.data?.user?.id !== user.id || session.data?.user?.email !== user.email) return false;
    const { data, error } = await storage.remove(paths);
    return !error && Array.isArray(data) && paths.every(path => data.some(item => item?.name === path));
  } catch {
    return false;
  }
}

function profileUpdate(client, kind, original, values, keys) {
  let query=client.from(kind).update(values).eq('id',original.id);
  query=original.status==null?query.is('status',null):query.eq('status',original.status);
  for (const key of keys) query=original[key]==null?query.is(key,null):query.eq(key,typeof original[key]==='object'?JSON.stringify(original[key]):original[key]);
  return query;
}

async function writeFederationProfile(client, id, profile, files, context, { original, keys, access } = {}) {
  const author = (access ?? await verifyFederationWrite(client, context)).user;
  const storage = files.length ? client.storage.from('profile-pics') : null;
  const uploaded = [];
  let safeToRemove = true;
  try {
    const patch = {...profile};
    for (const {field,file,extension} of files) {
      await verifyFederationWrite(client,context,author);
      const folder = field === 'logo_url' ? 'logos' : 'covers';
      const path = `federations/${folder}/${id}_${crypto.randomUUID()}.${extension}`;
      patch[field] = await uploadProfileImage(storage,path,file,context,path => uploaded.push(path));
    }
    if (original || files.length) await verifyFederationWrite(client,context,author);
    check(context);
    const query = original
      ? profileUpdate(client,'federations',original,{...patch,updated_at:new Date().toISOString()},keys)
      : client.from('federations').insert({ ...patch, id });
    context.onAttempt?.();
    // A timeout or lost receipt can leave a saved row pointing to the new object.
    safeToRemove = false;
    const { data, error } = await query.select(projection('federations')).single();
    safeToRemove = /^(22|23|42)\d{3}$/.test(error?.code || '');
    check(context);
    if (!original && error?.code === '23505') throw new Error('A federation already uses this public page slug.');
    if (error || data?.id !== id || Object.entries(patch).some(([field,value]) => !entityEqual(data[field],value))) {
      throw new Error(original ? 'Save outcome could not be confirmed. Reload before trying again.' : 'The new federation could not be confirmed.');
    }
    return data;
  } catch (error) {
    if (safeToRemove && uploaded.length && !await removeUnusedFederationImages(client,storage,uploaded,author)) {
      throw new Error(`${error.message} Storage did not confirm removal of the unused images.`);
    }
    throw error;
  }
}

function federationImageFiles(media) {
  return media.map(([field,file]) => {
    if (field !== 'logo_url' && field !== 'cover_image_url') throw new Error('Choose a supported federation image.');
    return {field,file,extension:organisationImageExtension(field,file)};
  });
}

export async function createFederation(client, id, draft, context) {
  const profile = entityPatch('federations', {}, { ...draft, status: draft.status || 'draft' });
  const files = federationImageFiles(Object.entries(context.files || {}));
  check(context);
  return writeFederationProfile(client,id,profile,files,context);
}

export async function saveEntityProfile(client,kind,original,draft,context) {
  const patch = entityPatch(kind,original,draft);
  const media = Object.entries(context.files || {});
  const sponsors = Array.isArray(draft.sponsors) ? [...draft.sponsors] : [];
  const files = kind === 'federations' ? federationImageFiles(media) : media.map(([field,file]) => {
    const sponsorIndex = sponsorFileIndex(field);
    if (sponsorIndex != null && !String(sponsors[sponsorIndex]?.name || '').trim()) throw new Error('Name each sponsor with a staged logo.');
    return {field,file,sponsorIndex,extension:organisationImageExtension(sponsorIndex!=null?'sponsor_logo':field,file)};
  });
  const access = kind === 'federations' ? await verifyFederationWrite(client,context) : await verifyEntityAccess(client,kind,context);
  const requireWrite = async grant => {
    if(grant.superAdmin)return;
    if(kind!=='organisations'||original.status!=='approved'||!grant.members?.some(row=>String(row.organisation_id)===String(original.id)&&['owner','admin'].includes(row.role)))throw new Error('Current owner or admin membership is required to save this approved organisation.');
    const result=await client.rpc('is_organisation_admin',{p_organisation_id:original.id});check(context);
    if(result.error||result.data!==true)throw new Error('Organisation administration permission was not confirmed.');
  };
  await requireWrite(access);
  if (context.scopeId !== 'all' && context.scopeId.slice(4) !== String(original.id)) throw new Error('This record is outside the selected workspace.');
  const {data:fresh,error} = await client.from(kind).select(projection(kind)).eq('id',original.id).single(); check(context);
  const keys=[...new Set([...Object.keys(patch),...files.map(file=>file.sponsorIndex!=null?'sponsors':file.field)])];
  if(error || !fresh || String(fresh.id)!==String(original.id) || fresh.status!==original.status || keys.some(key=>!entityEqual(fresh[key]??null,original[key]??null))) throw new Error('This profile changed. Close and reload before saving.');
  if(!keys.length)return fresh;
  if (kind === 'federations') return writeFederationProfile(client,original.id,patch,files,context,{original,keys,access});
  for (const {field,file,extension,sponsorIndex} of files) {
    const auth = await verifyEntityAccess(client,kind,context);
    await requireWrite(auth);
    check(context);
    const folder = sponsorIndex != null ? 'sponsors' : field === 'logo_url' ? 'logos' : 'covers';
    const path = `organisations/${folder}/${original.id}_${crypto.randomUUID()}.${extension}`;
    const store = client.storage.from('profile-pics');
    const safeUrl = await uploadProfileImage(store,path,file,context);
    if (sponsorIndex != null) sponsors[sponsorIndex] = {...sponsors[sponsorIndex],logo_url:safeUrl};
    else patch[field] = safeUrl;
  }
  if (files.some(file=>file.sponsorIndex!=null)) patch.sponsors = normaliseOrganisationField('sponsors',sponsors);
  await requireWrite(await verifyEntityAccess(client,kind,context)); check(context);
  const finalActor=await client.auth.getUser();check(context);
  if(finalActor.error||finalActor.data?.user?.id!==context.userId||finalActor.data?.user?.email!==access.user.email)throw new Error('Your signed-in account changed. Reopen this workspace.');
  context.onAttempt?.();
  const saved=await profileUpdate(client,kind,original,patch,keys).select(projection(kind)).single();
  if(saved.error || !saved.data || String(saved.data.id)!==String(original.id) || keys.some(key=>!entityEqual(saved.data[key],patch[key])))throw new Error('Save outcome could not be confirmed. Reload before trying again.');
  return saved.data;
}

export async function loadEntityRelated(client,kind,row,context,{includeOrganisations=true}={}){
  const access=await verifyEntityAccess(client,kind,context);
  if(access.ids&&!access.ids.some(id=>String(id)===String(row.id)))throw new Error('This record is outside your memberships.');
  if(context.scopeId!=='all'&&context.scopeId.slice(4)!==String(row.id))throw new Error('This record is outside the selected workspace.');
  const organisations=kind==='federations'&&includeOrganisations?await readAll(()=>client.from('organisations').select('id,name,status,contact_email').eq('federation_id',row.id).order('name').order('id'),context.signal):[];
  const eventFields = 'id,event_name,start_date,sanction_status,federation_sanction_status,pending_changes_status';
  const agreementFields = kind === 'organisations'
    ? ',sapa_status,sapa_rules_status,sapa_review_key,event_status,cancelled_at,is_manual,is_weekly,is_league' : '';
  const events=await readAll(()=>client.from('calendar').select(eventFields + agreementFields).eq(kind==='federations'?'federation_id':'organisation_id',row.id).order('start_date').order('id'),context.signal);
  check(context);return{organisations,events};
}

export async function loadOrganisationRejectionFeedback(client, organisationId, context) {
  if (!organisationId || context.scopeId !== 'all') throw new Error('Use the platform Organisations workspace to view application feedback.');
  const access = await verifyEntityAccess(client, 'organisations', context);
  if (!access.superAdmin) throw new Error('Current platform super-admin access is required.');
  let query = client.from('organisations').select('id,rejection_notes').eq('id', organisationId).eq('status', 'rejected');
  if (context.signal) query = query.abortSignal(context.signal);
  const { data, error } = await query.maybeSingle();
  if (error || data?.id !== organisationId) throw new Error('Application feedback could not be loaded. Reopen this organisation profile.');
  const current = await verifyEntityAccess(client, 'organisations', context);
  if (!current.superAdmin) throw new Error('Current platform super-admin access is required.');
  return data.rejection_notes?.trim() || '';
}
