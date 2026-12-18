import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import type { ImagePickerAsset } from 'expo-image-picker';
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useRef, useState, type ComponentProps } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useCoachProfile } from '@/components/coach-profile-provider';
import { ClubIdentity } from '@/components/club-identity';
import { HomeAction } from '@/components/home-action';
import { OrganisationEventBuilder } from '@/components/organisation-workspace/event-builder';
import { OrganisationProfileDetails } from '@/components/organisation-workspace/profile-details';
import { Card, Field } from '@/components/organisation-workspace/fields';
import { chooseOrganisationImage, uploadOrganisationProfileImage } from '@/lib/organisation-event-media';
import { publicPhoto } from '@/lib/clubs';
import { formatEventRange } from '@/lib/home';
import type { EventKind, OrganisationEventSaveResult } from '@/lib/organisation-event-builder';
import { fetchManagedOrganisationEvent, type ManagedEvent } from '@/lib/organisation-event-editor';
import {
  fetchMyOrganisations, fetchOrganisationWorkspaceContent, organisationEventState, organisationInfo, organisationPageSize, saveOrganisationInfo,
  type OrganisationTextField, type OrganisationWorkspace,
} from '@/lib/organisation-workspace';
import {
  organisationProfileDetails, organisationSocials, type OrganisationSocialKey, type OrganisationSponsor,
} from '@/lib/organisation-profile-details';
import { supabase } from '@/lib/supabase';
import { lightBrand as b } from '@/theme/tokens';

const tabs = ['Info', 'Media', 'Events'] as const;
type Tab = (typeof tabs)[number];
type Content = Awaited<ReturnType<typeof fetchOrganisationWorkspaceContent>>;
type Icon = ComponentProps<typeof Ionicons>['name'];

function Row({ title, detail, icon, image, poster = false, onPress }: {
  title: string; detail?: string; icon: Icon; image?: string | null; poster?: boolean; onPress?: () => void;
}) {
  const [failedImage, setFailedImage] = useState<string | null>(null);
  const body = <>
    {image && image !== failedImage ? <Image source={{ uri: image }} contentFit={poster ? 'contain' : 'cover'}
      style={[styles.tile, poster && styles.eventPoster]} accessible={false} onError={() => setFailedImage(image)} /> :
      <View style={styles.tile}><Ionicons name={icon} size={22} color={b.accent} accessible={false} /></View>}
    <View style={styles.grow}>
      <Text style={styles.rowTitle}>{title}</Text>
      {!!detail && <Text style={styles.copy}>{detail}</Text>}
    </View>
    {onPress && <Ionicons name="chevron-forward" size={16} color={b.accent} accessible={false} />}
  </>;
  return onPress
    ? <Pressable accessibilityRole="button" accessibilityLabel={[title, detail].filter(Boolean).join('. ')} style={styles.row} onPress={onPress}>{body}</Pressable>
    : <View style={styles.row}>{body}</View>;
}

type SponsorDraft = { id: number; sponsor: OrganisationSponsor; photo?: ImagePickerAsset };

function InfoEditor({ org, onCancel, onSaved }: {
  org: OrganisationWorkspace; onCancel: () => void; onSaved: (value: OrganisationWorkspace) => void;
}) {
  const [form, setForm] = useState(() => organisationInfo(org));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [photos, setPhotos] = useState<Partial<Record<'logo' | 'cover', ImagePickerAsset>>>({});
  const [sponsors, setSponsors] = useState<SponsorDraft[]>(() => form.sponsors.map((sponsor, id) => ({ id, sponsor })));
  const nextSponsorId = useRef(form.sponsors.length);
  const busy = useRef(false);
  const edit = (key: OrganisationTextField) => (text: string) => {
    setError('');
    setForm(current => ({ ...current, [key]: text }));
  };
  const editSocial = (key: OrganisationSocialKey, text: string) => {
    setError('');
    setForm(current => ({ ...current, socials: { ...current.socials, [key]: text } }));
  };

  function editSponsor(id: number, update: (row: SponsorDraft) => SponsorDraft) {
    setSponsors(current => current.map(row => row.id === id ? update(row) : row));
  }

  async function pickPhoto(image: 'logo' | 'cover' | 'sponsor', sponsorId?: number) {
    if (busy.current) return;
    busy.current = true;
    setSelecting(true);
    setError('');
    try {
      const photo = await chooseOrganisationImage();
      if (!photo) return;
      if (image !== 'sponsor') {
        setPhotos(current => ({ ...current, [image]: photo }));
      } else if (sponsorId !== undefined) {
        editSponsor(sponsorId, row => ({ ...row, photo }));
      } else {
        const id = nextSponsorId.current++;
        setSponsors(current => [...current, { id, sponsor: {}, photo }]);
      }
    } catch {
      setError('The photo library couldn’t open. Please try again.');
    } finally {
      busy.current = false;
      setSelecting(false);
    }
  }
  async function save() {
    if (busy.current) return;
    if (!form.name.trim()) { setError('Enter an organisation name.'); return; }
    if (form.contact_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.contact_email.trim())) {
      setError('Enter a valid contact email address.');
      return;
    }
    busy.current = true;
    setSaving(true);
    setError('');
    try {
      const next = { ...form };
      for (const image of ['logo', 'cover'] as const) {
        const photo = photos[image];
        if (!photo) continue;
        const url = await uploadOrganisationProfileImage(org.id, image, photo);
        const key = image === 'logo' ? 'logo_url' : 'cover_image_url';
        next[key] = url;
        setForm(current => ({ ...current, [key]: url }));
        setPhotos(current => ({ ...current, [image]: undefined }));
      }
      next.sponsors = [];
      for (const { id, sponsor, photo } of sponsors) {
        const updated = { ...sponsor };
        if (updated.name !== undefined) updated.name = updated.name.trim();
        if (photo) {
          updated.logo_url = await uploadOrganisationProfileImage(org.id, 'logo', photo);
          editSponsor(id, row => ({ ...row, sponsor: updated, photo: undefined }));
        }
        next.sponsors.push(updated);
      }
      onSaved(await saveOrganisationInfo(org, next));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The changes couldn’t be saved.');
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }

  return <KeyboardAvoidingView style={styles.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <Field label="Organisation name" value={form.name} onChangeText={edit('name')} maxLength={150} />
      <Field label="About" value={form.about ?? ''} onChangeText={edit('about')} multiline maxLength={4000} />
      <Card>
        <Text accessibilityRole="header" style={styles.heading}>Contact information</Text>
        <Field label="Contact email" value={form.contact_email ?? ''} onChangeText={edit('contact_email')} keyboardType="email-address" autoCapitalize="none" />
        <Field label="Contact phone" value={form.contact_phone ?? ''} onChangeText={edit('contact_phone')} keyboardType="phone-pad" />
        <Field label="WhatsApp number" value={form.whatsapp_number ?? ''} onChangeText={edit('whatsapp_number')} keyboardType="phone-pad" />
        <Field label="Website" value={form.website_url ?? ''} onChangeText={edit('website_url')} keyboardType="url" autoCapitalize="none" />
      </Card>
      <Card>
        <Text accessibilityRole="header" style={styles.heading}>Social links</Text>
        {organisationSocials.map(({ key, label }) => {
          const value = form.socials[key];
          return <Field key={key} label={label} value={typeof value === 'string' ? value : ''} onChangeText={text => editSocial(key, text)}
            placeholder="https://" keyboardType="url" autoCapitalize="none" />;
        })}
      </Card>
      <Card>
        <Text accessibilityRole="header" style={styles.heading}>Sponsor logos</Text>
        {sponsors.map(({ id, sponsor, photo }, index) => {
          const uri = photo?.uri || publicPhoto(sponsor.logo_url);
          const label = sponsor.name?.trim() || 'sponsor ' + (index + 1);
          return <View key={id} style={styles.sponsorEditor}>
            <View style={styles.sponsorIdentity}>
              <View style={[styles.sponsorPreview, styles.imagePlaceholder]}>
                {uri ? <Image source={{ uri }} contentFit="contain" style={styles.sponsorPreview} accessible={false} />
                  : <Ionicons name="image-outline" size={24} color={b.muted} accessible={false} />}
              </View>
              <View style={styles.grow}>
                <Field label="Sponsor name" value={sponsor.name ?? ''} placeholder="Optional" maxLength={100}
                  onChangeText={name => editSponsor(id, row => ({ ...row, sponsor: { ...row.sponsor, name } }))} />
              </View>
            </View>
            <View style={styles.sponsorActions}>
              <Pressable accessibilityRole="button" accessibilityLabel={'Change logo for ' + label} style={styles.sponsorAction}
                disabled={saving || selecting} onPress={() => void pickPhoto('sponsor', id)}>
                <Text style={styles.activeLabel}>Change logo</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={'Remove ' + label} style={styles.sponsorAction}
                disabled={saving || selecting} onPress={() => setSponsors(current => current.filter(row => row.id !== id))}>
                <Text style={styles.error}>Remove</Text>
              </Pressable>
            </View>
          </View>;
        })}
        <HomeAction kind="outline" label="Upload sponsor logo" onPress={() => void pickPhoto('sponsor')} disabled={saving || selecting} />
      </Card>
      {(['logo', 'cover'] as const).map(image => {
        const uri = photos[image]?.uri || publicPhoto(image === 'logo' ? form.logo_url : form.cover_image_url);
        const label = image === 'logo' ? 'Organisation logo' : 'Cover image';
        const preview = image === 'logo' ? styles.logoPreview : styles.coverPreview;
        return <Card key={image}>
          <Text accessibilityRole="header" style={styles.heading}>{label}</Text>
          {uri ? <Image source={{ uri }} style={preview} contentFit={image === 'logo' ? 'contain' : 'cover'}
            accessibilityLabel={label} /> : <View style={[preview, styles.imagePlaceholder]} aria-hidden>
              <Ionicons name="image-outline" size={24} color={b.muted} />
            </View>}
          <HomeAction kind="outline" label={(uri ? 'Change ' : 'Upload ') + (image === 'logo' ? 'logo' : 'cover image')}
            disabled={saving || selecting} onPress={() => void pickPhoto(image)} />
        </Card>;
      })}
      {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      <HomeAction kind="primary" label={saving ? 'Saving…' : 'Save changes'} onPress={() => void save()} disabled={saving || selecting} />
      <HomeAction kind="outline" label="Cancel" onPress={onCancel} disabled={saving || selecting} />
    </ScrollView>
  </KeyboardAvoidingView>;
}

export default function OrganisationWorkspaceScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { viewingCoach, switchProfile } = useCoachProfile();
  const [org, setOrg] = useState<OrganisationWorkspace | null>(null);
  const [content, setContent] = useState<Content | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<Tab>('Events');
  const [setup, setSetup] = useState<EventKind | 'choose' | null>(null);
  const [editing, setEditing] = useState(false);
  const [eventToEdit, setEventToEdit] = useState<number | null>(null);
  const [managedEvent, setManagedEvent] = useState<ManagedEvent | null>(null);
  const [eventError, setEventError] = useState('');
  const [eventRetry, setEventRetry] = useState(0);
  const [saved, setSaved] = useState('');
  const [refresh, setRefresh] = useState(0);
  const [showPast, setShowPast] = useState(false);
  const [limit, setLimit] = useState(organisationPageSize);

  useEffect(() => {
    const { data: { subscription } } = supabase.auth.onAuthStateChange(event => {
      if (event === 'SIGNED_OUT' || event === 'USER_UPDATED') {
        setOrg(null);
        setEditing(false);
        setEventToEdit(null);
        setSetup(null);
        setContent(null);
        setRefresh(value => value + 1);
      }
    });
    return () => subscription.unsubscribe();
  }, []);

  useFocusEffect(useCallback(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setLoading(true);
    setError('');
    async function load() {
      try {
        const { data, error: sessionError } = await supabase.auth.getSession();
        if (sessionError) throw sessionError;
        const mine = await fetchMyOrganisations(data.session?.user.email ?? '', signal);
        if (signal.aborted) return;
        const selected = mine.find(item => item.id === id) ?? null;
        setOrg(selected);
        if (!selected) { setContent(null); return; }
        const next = await fetchOrganisationWorkspaceContent(selected.id, limit, signal);
        if (!signal.aborted) setContent(next);
      } catch {
        if (!signal.aborted) setError('The organisation workspace couldn’t load.');
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [id, limit, refresh]));

  const workspace = org?.id === id ? org : null;
  const info = workspace && organisationInfo(workspace);
  const builderOpen = setup === 'full' || setup === 'quick';
  const editorOpen = eventToEdit !== null;
  const canManage = workspace?.canCreate === true;

  useEffect(() => {
    setEventError('');
    setManagedEvent(null);
    if (eventToEdit === null || !canManage || !id) return;
    const controller = new AbortController();
    const { signal } = controller;
    void fetchManagedOrganisationEvent(id, eventToEdit, signal).then(
      event => { if (!signal.aborted) setManagedEvent(event); },
      () => { if (!signal.aborted) setEventError('This event couldn’t be opened for editing.'); },
    );
    return () => controller.abort();
  }, [canManage, eventRetry, eventToEdit, id]);
  function closeWorkspace() {
    if (viewingCoach) switchProfile();
    router.dismissTo('/(tabs)/profile');
  }
  function created(name: string, result: OrganisationEventSaveResult) {
    setSaved(name + (result.visible ? ' was published.' : result.status === 'pending' ? ' was created and is pending approval.' : ' was saved as a draft.'));
    setSetup(null);
    setTab('Events');
    setRefresh(value => value + 1);
  }
  function updated(name: string, result: OrganisationEventSaveResult, visibility: boolean | null) {
    setSaved(visibility === null ? 'Event changes saved.' : result.visible ? name + ' was published.' : name + ' was hidden.');
    setEventToEdit(null);
    setRefresh(value => value + 1);
  }
  function viewEvent(eventId: number) {
    router.push({ pathname: '/events/[id]', params: { id: String(eventId) } });
  }
  const eventKind = managedEvent?.initial.kind;
  const title = editorOpen ? (eventKind ? 'Edit ' + eventKind + ' event' : 'Edit event')
    : builderOpen ? (setup === 'quick' ? 'Quick event' : 'Full event') : editing ? 'Edit organisation' : 'Organisation';
  const showingForm = builderOpen || editorOpen || editing || setup === 'choose';
  const items = (showPast ? content?.past : content?.upcoming) ?? [];
  const eventsFailed = showPast ? content?.pastFailed : content?.upcomingFailed;
  const moreEvents = showPast ? content?.morePast : content?.moreUpcoming;
  function loadMore() { setLimit(current => current + organisationPageSize); }

  return <>
    <Stack.Screen options={{ headerShown: true, title, headerTintColor: b.premium, headerStyle: { backgroundColor: b.page },
      headerShadowVisible: false, headerBackButtonDisplayMode: 'minimal', headerBackVisible: !showingForm, gestureEnabled: !showingForm }} />
    {workspace && editorOpen ? (
      managedEvent && eventKind && canManage ? (
        <OrganisationEventBuilder key={eventToEdit} org={workspace} kind={eventKind} editing={managedEvent}
          onBack={() => setEventToEdit(null)} onSaved={updated}
          onView={managedEvent.event.sanction_status === 'approved'
            ? () => viewEvent(managedEvent.event.id) : undefined} />
      ) : <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
        {eventError || !canManage ? <Text accessibilityRole="alert" style={styles.error}>{eventError || 'This event is unavailable for editing.'}</Text>
          : <ActivityIndicator accessibilityLabel="Loading event" color={b.accent} />}
        {!!eventError && <HomeAction kind="primary" label="Retry" onPress={() => setEventRetry(value => value + 1)} />}
        <HomeAction kind="outline" label="Back to events" onPress={() => setEventToEdit(null)} />
      </ScrollView>
    ) : workspace && builderOpen && workspace.canCreate ? (
      <OrganisationEventBuilder key={setup} org={workspace} kind={setup} onBack={() => setSetup('choose')} onSaved={created} />
    ) : workspace && editing && workspace.canEdit ? (
      <InfoEditor org={workspace} onCancel={() => setEditing(false)} onSaved={value => {
        setOrg(value); setEditing(false); setSaved('Organisation information saved.');
      }} />
    ) : <ScrollView style={styles.screen} contentContainerStyle={styles.content}>
      {!workspace && loading && <ActivityIndicator accessibilityLabel="Loading organisation" color={b.accent} />}
      {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      {!workspace && !loading && !error && <>
        <Text style={styles.copy}>You don’t have access to this organisation.</Text>
        <HomeAction kind="outline" label="Back to your profile" onPress={closeWorkspace} />
      </>}
      {workspace && setup === 'choose' && workspace.canCreate && <>
        <Text accessibilityRole="header" style={styles.title}>Create an event</Text>
        <Text style={styles.copy}>{workspace.name}</Text>
        <Card>
          <Row title="Quick event" detail="Social play with one division and a set number of places."
            icon="flash-outline" onPress={() => setSetup('quick')} />
          <View style={styles.divider} />
          <Row title="Full event" detail="A tournament with multiple divisions and separate entry fees and limits."
            icon="trophy-outline" onPress={() => setSetup('full')} />
        </Card>
        <HomeAction kind="outline" label="Back to events" onPress={() => setSetup(null)} />
      </>}
      {workspace && setup !== 'choose' && <>
        <View style={styles.hero}>
          <View style={styles.identity}>
            <ClubIdentity club={{ name: workspace.name, logo: publicPhoto(workspace.logo_url) }} size={55} />
            <View style={styles.grow}>
              <Text accessibilityRole="header" style={styles.orgName}>{workspace.name}</Text>
              <Text style={styles.role}>{workspace.role.charAt(0).toUpperCase() + workspace.role.slice(1)}</Text>
            </View>
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel="Return to player" onPress={closeWorkspace} style={styles.playerLink}>
            <Ionicons name="swap-horizontal" size={18} color="#fff" accessible={false} />
            <Text style={styles.playerText}>Return to player</Text>
          </Pressable>
        </View>
        <View accessibilityRole="tablist" style={styles.tabs}>
          {tabs.map(value => <Pressable key={value} accessibilityRole="tab" accessibilityState={{ selected: tab === value }}
            style={[styles.tab, tab === value && styles.activeTab]} onPress={() => { setTab(value); setSaved(''); }}>
            <Text style={[styles.tabLabel, tab === value && styles.activeLabel]}>{value}</Text>
          </Pressable>)}
        </View>
        {!!saved && <Text accessibilityRole="alert" style={styles.saved}>{saved}</Text>}
        {tab === 'Info' && info && <>
          <Card>
            <Text accessibilityRole="header" style={styles.heading}>Organisation information</Text>
            {!!workspace.cover_image_url && !!info.cover_image_url && <Image source={{ uri: info.cover_image_url }} style={styles.cover} contentFit="cover" accessible={false} />}
            {!!info.about && <Text style={styles.copy}>{info.about}</Text>}
            <Text style={styles.copy}>{[workspace.org_type, workspace.coverage].filter(Boolean).join(' · ')}</Text>
            {workspace.canEdit && <HomeAction kind="outline" label="Edit organisation information" onPress={() => setEditing(true)} />}
          </Card>
          <OrganisationProfileDetails {...organisationProfileDetails(workspace)} />
          {workspace.status === 'approved' && !!workspace.slug &&
            <HomeAction kind="outline" label="View public profile" onPress={() => router.push({ pathname: '/organisations/[slug]', params: { slug: workspace.slug } })} />}
        </>}
        {tab === 'Media' && <>
          <Text accessibilityRole="header" style={styles.heading}>Media albums</Text>
          {!content && loading && <ActivityIndicator color={b.accent} accessibilityLabel="Loading media" />}
          {content?.albumsFailed ? <Text accessibilityRole="alert" style={styles.error}>Media couldn’t load.</Text>
            : content?.albums.length === 0 ? <Text style={styles.copy}>Your organisation has no published albums yet.</Text>
              : content?.albums.map(album => <Row key={album.id} title={album.title} icon="images-outline" image={album.cover}
                onPress={() => router.push({ pathname: '/media/[id]', params: { id: album.id } })} />)}
          {content?.moreAlbums && <HomeAction kind="outline" label={loading ? 'Loading…' : 'More albums'} onPress={loadMore} disabled={loading} />}
        </>}
        {tab === 'Events' && <>
          {workspace.canCreate && <HomeAction kind="primary" label="Create event" onPress={() => { setSetup('choose'); setSaved(''); }} />}
          {workspace.canEdit && !workspace.canCreate && <Text style={styles.copy}>Your organisation must be approved before it can create events.</Text>}
          <View style={styles.eventFilter}>
            {[false, true].map(past => <Pressable key={String(past)} accessibilityRole="button" accessibilityState={{ selected: showPast === past }}
              onPress={() => setShowPast(past)} style={[styles.filter, past === showPast && styles.filterActive]}>
              <Text style={[styles.tabLabel, past === showPast && styles.activeLabel]}>{past ? 'Past' : 'Upcoming'}</Text>
            </Pressable>)}
          </View>
          {!content && loading && <ActivityIndicator color={b.accent} accessibilityLabel="Loading events" />}
          {eventsFailed ? <Text accessibilityRole="alert" style={styles.error}>Events couldn’t load.</Text>
            : content && !items.length ? <Text style={styles.copy}>No {showPast ? 'past' : 'upcoming'} events.</Text> : null}
          {items.map(event => {
            const state = organisationEventState(event);
            const canEdit = canManage && event.is_manual === true;
            return <Row key={event.id} title={event.event_name} icon={event.is_quick_event ? 'flash-outline' : 'calendar-outline'}
              image={showPast ? event.posterUrl : null} poster={showPast}
              detail={[formatEventRange(event.start_date, event.end_date), event.venue, state].filter(Boolean).join(' · ')}
              onPress={canEdit ? () => { setEventToEdit(event.id); setSaved(''); }
                : state.startsWith('Published') ? () => viewEvent(event.id) : undefined} />;
          })}
          {moreEvents && <HomeAction kind="outline" label={loading ? 'Loading…' : 'More events'} onPress={loadMore} disabled={loading} />}
        </>}
      </>}
      {(error || (tab === 'Events' && eventsFailed) || (tab === 'Media' && content?.albumsFailed)) &&
        <HomeAction kind="outline" label="Retry" onPress={() => setRefresh(value => value + 1)} />}
    </ScrollView>}
  </>;
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: b.page },
  content: { padding: 18, paddingBottom: 34, gap: 14 },
  hero: { borderRadius: 18, padding: 16, backgroundColor: b.premium, gap: 10 },
  identity: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  orgName: { color: '#fff', fontSize: 23, fontWeight: '800' },
  role: { color: '#d8e6de', fontSize: 13 },
  playerLink: { alignSelf: 'flex-start', minHeight: 44, flexDirection: 'row', gap: 8, alignItems: 'center' },
  playerText: { color: '#fff', fontSize: 14, fontWeight: '600' },
  grow: { flex: 1, minWidth: 0, gap: 3 },
  tabs: { flexDirection: 'row', backgroundColor: b.elevated, borderRadius: 13 },
  tab: { flex: 1, minHeight: 47, alignItems: 'center', justifyContent: 'center', borderBottomWidth: 2, borderBottomColor: 'transparent' },
  activeTab: { borderBottomColor: b.accent },
  tabLabel: { color: b.muted, fontSize: 14, fontWeight: '600' },
  activeLabel: { color: b.accent, fontWeight: '800' },
  logoPreview: { width: 88, height: 88, borderRadius: 12, backgroundColor: b.surface },
  coverPreview: { width: '100%', aspectRatio: 2.4, borderRadius: 10, backgroundColor: b.surface },
  sponsorEditor: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: b.edge, paddingTop: 10 },
  sponsorIdentity: { flexDirection: 'row', gap: 12, alignItems: 'flex-end' },
  sponsorPreview: { width: 54, height: 54, borderRadius: 8, backgroundColor: b.surface },
  sponsorActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 14 },
  sponsorAction: { minHeight: 44, justifyContent: 'center' },
  imagePlaceholder: { alignItems: 'center', justifyContent: 'center' },
  cover: { aspectRatio: 2.4, width: '100%', borderRadius: 10 },
  title: { fontSize: 28, color: b.premium, fontWeight: '800' },
  heading: { fontSize: 17, color: b.premium, fontWeight: '800' },
  row: { minHeight: 60, flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 4 },
  rowTitle: { color: b.premium, fontSize: 15, fontWeight: '700' },
  copy: { color: b.muted, fontSize: 14, lineHeight: 20 },
  tile: { width: 46, height: 46, borderRadius: 11, backgroundColor: b.surface, alignItems: 'center', justifyContent: 'center' },
  eventPoster: { height: 60, borderRadius: 8 },
  divider: { height: StyleSheet.hairlineWidth, backgroundColor: b.edge },
  eventFilter: { flexDirection: 'row', gap: 8 },
  filter: { borderRadius: 19, paddingHorizontal: 14, justifyContent: 'center', minHeight: 44 },
  filterActive: { backgroundColor: b.surface, borderColor: b.edge, borderWidth: 1 },
  error: { color: '#9E211C', fontSize: 14, lineHeight: 20 },
  saved: { color: b.accent, fontSize: 14, lineHeight: 20 },
});
