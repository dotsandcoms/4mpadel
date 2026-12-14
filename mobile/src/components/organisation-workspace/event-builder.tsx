import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import { setStringAsync } from 'expo-clipboard';
import { getRandomValues, randomUUID } from 'expo-crypto';
import { useEffect, useRef, useState } from 'react';
import { Alert, BackHandler, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { HomeAction } from '@/components/home-action';
import {
  createOrganisationEvent, defaultRegistrationOpen, eventDateLabel, eventSeriesTags, titleEventSlug,
  fullFormats, newDivision, newOrganisationEvent, paymentMethods, sapaEventTiers, sapaWinnerPoints,
  quickCourtTypes, quickEntryOptions, quickEventSteps, quickFormats, quickPaymentMethods, validateEventStep, type EventDivisionDraft, type EventKind, type OrganisationEventDraft, type OrganisationEventSaveResult,
} from '@/lib/organisation-event-builder';
import { canPublishManagedEvent, saveManagedOrganisationEvent, validateManagedEvent, type ManagedEvent } from '@/lib/organisation-event-editor';
import { chooseOrganisationEventImage } from '@/lib/organisation-event-media';
import { publicPhoto } from '@/lib/clubs';
import { eventPublicationLabel } from '@/lib/event-publication';
import { supabase } from '@/lib/supabase';
import type { OrganisationWorkspace } from '@/lib/organisation-workspace';
import { lightBrand as b } from '@/theme/tokens';
import { Card, ChoiceButtons, DateField, Field, Select } from './fields';
import { VenueField } from './venue-field';

type EventImage = 'poster' | 'eventPoster' | 'sponsor';
const fullEventSteps = ['Event details', 'Divisions & entry', 'Media & information', 'Review'];
const codeAlphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const scoringOptions = [
  { id: 'golden', name: 'Golden Point' }, { id: 'silver', name: 'Silver Point' },
  { id: 'star', name: 'Star Point' }, { id: 'advantage', name: 'Advantage' },
];
const choices = (labels: string[]) => labels.map(label => ({ id: label, name: label }));

export function OrganisationEventBuilder({ org, kind, editing, onBack, onSaved, onView }: {
  org: OrganisationWorkspace; kind: EventKind; editing?: ManagedEvent; onBack: () => void; onView?: () => void;
  onSaved: (name: string, result: OrganisationEventSaveResult, visibility: boolean | null) => void;
}) {
  const [draft, setDraft] = useState(() => editing?.initial ?? newOrganisationEvent(kind, org));
  const [step, setStep] = useState(0);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [uploading, setUploading] = useState<EventImage | null>(null);
  const [codeCopied, setCodeCopied] = useState(false);
  const [linkDetails, setLinkDetails] = useState(false);
  const [venueDetails, setVenueDetails] = useState(false);
  const [federations, setFederations] = useState<{ id: string; name: string }[]>([]);
  const request = useRef<string | null>(null);
  const busy = useRef(false);
  const scroll = useRef<ScrollView>(null);
  const safe = useSafeAreaInsets();
  const quick = kind === 'quick';
  const steps = quick ? quickEventSteps : fullEventSteps;
  const paymentOptions = quick ? quickPaymentMethods : paymentMethods;
  const currentFormats = choices(quick ? quickFormats : fullFormats);
  const [firstDivision] = draft.divisions;
  const onReview = step === steps.length - 1;
  const visible = editing?.event.is_visible === true;
  const awaitingApproval = editing?.event.sanction_status === 'pending';
  const canPublish = editing && !visible && canPublishManagedEvent(editing);
  const publishLabel = awaitingApproval ? 'Approve & publish' : 'Publish event';
  const federationLocked = ['pending', 'approved'].includes(editing?.event.federation_sanction_status ?? '');
  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    if (!quick) void supabase.from('federations').select('id,name').order('name').abortSignal(signal).then(({ data }) => {
      if (!signal.aborted && data) setFederations(data as { id: string; name: string }[]);
    });
    return () => controller.abort();
  }, [quick]);
  const change = <K extends keyof OrganisationEventDraft>(key: K, value: OrganisationEventDraft[K]) => {
    setError('');
    setDraft(current => ({ ...current, [key]: value }));
  };
  function divisionChange(key: string, patch: Partial<EventDivisionDraft>) {
    change('divisions', draft.divisions.map(division => division.key === key ? { ...division, ...patch } : division));
  }
  function transition(next: number) {
    Keyboard.dismiss();
    setError('');
    setStep(next);
    setCodeCopied(false);
    scroll.current?.scrollTo({ y: 0, animated: false });
  }
  function back() {
    if (busy.current) return;
    if (step > 0) transition(step - 1);
    else if (editing ? JSON.stringify(draft) === JSON.stringify(editing.initial) : !draft.title.trim() && !draft.venue.trim() && !draft.start) onBack();
    else Alert.alert('Leave event setup?', 'Your unsaved details will be discarded.', [
      { text: 'Keep editing', style: 'cancel' }, { text: 'Discard', style: 'destructive', onPress: onBack },
    ]);
  }
  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => { back(); return true; });
    return () => subscription.remove();
  });
  async function save(visibility: boolean | null) {
    if (busy.current) return;
    if (editing) {
      const invalid = validateManagedEvent(editing, draft, visibility === true);
      if (invalid) { transition(invalid.step); setError(invalid.message); return; }
    }

    busy.current = true;
    setSaving(true);
    setError('');
    try {
      let result;
      if (editing) {
        result = await saveManagedOrganisationEvent(org.id, editing, draft, visibility);
      } else {
        request.current ??= randomUUID();
        result = await createOrganisationEvent(org.id, request.current, draft, visibility !== false);
      }
      onSaved(draft.title.trim(), result, visibility);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The event couldn’t be saved.');
    } finally {
      busy.current = false;
      setSaving(false);
    }
  }
  function next() {
    const invalid = editing ? null : validateEventStep(draft, step);
    if (invalid) { setError(invalid); return; }
    if (onReview) void save(null);
    else transition(step + 1);
  }
  function changeVisibility(toVisible: boolean) {
    const label = toVisible ? publishLabel : 'Hide event';
    Alert.alert(label + '?', toVisible ? 'This event will become visible to players.' : 'This event will be removed from the public calendar.', [
      { text: 'Cancel', style: 'cancel' }, { text: label, onPress: () => void save(toVisible) },
    ]);
  }
  async function selectImage(key: EventImage) {
    if (busy.current) return;
    busy.current = true;
    setError('');
    setUploading(key);
    try {
      const url = await chooseOrganisationEventImage(org.id);
      if (url) change(key, url);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The image couldn’t upload.');
    } finally {
      busy.current = false;
      setUploading(null);
    }
  }
  function changeCode(code: string) {
    setCodeCopied(false);
    change('accessCode', code);
  }
  async function copyCode() {
    try {
      if (!(await setStringAsync(draft.accessCode.trim()))) throw new Error();
      setCodeCopied(true);
    } catch {
      setError('The access code couldn’t be copied.');
    }
  }
  const field = (label: string, key: keyof Pick<OrganisationEventDraft,
    'title' | 'slug' | 'badge' | 'points' | 'earlyBirdFee' | 'eventPoster' | 'city' | 'address' | 'courts' | 'capacity' | 'externalUrl' | 'bank' | 'accountName' | 'accountNumber' | 'branch' | 'reference' | 'accessCode' | 'poster' | 'sponsor' | 'prize' | 'description' | 'rules' | 'contactPerson' | 'contactPhone' | 'contactEmail'>,
    options: Partial<React.ComponentProps<typeof Field>> = {}) =>
    <Field label={label} value={draft[key]} onChangeText={value => change(key, value)} editable={!saving} {...options} />;

  function mediaCard(key: EventImage, label: string) {
    const url = publicPhoto(draft[key]);
    return <Card>
      <Text accessibilityRole="header" style={styles.sectionTitle}>{label}</Text>
      {url && <Image source={{ uri: url }} style={key === 'sponsor' ? styles.sponsor : styles.poster}
        contentFit="contain" accessibilityLabel={label + ' preview'} />}
      <HomeAction kind="outline" label={uploading === key ? 'Uploading…' : (url ? 'Replace ' : 'Choose ') + label.toLowerCase()}
        disabled={!!uploading} onPress={() => void selectImage(key)} />
      {url && <HomeAction kind="link" label={'Remove ' + label.toLowerCase()} disabled={!!uploading} onPress={() => change(key, '')} />}
    </Card>;
  }
  const requiresCodeLabel = quick ? 'Require an access code' : 'Require a registration code';

  return <KeyboardAvoidingView style={styles.page} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
    <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" contentContainerStyle={styles.scroll}>
      <View style={styles.intro}>
        <Text style={styles.eyebrow}>{org.name}</Text>
        <Text accessibilityRole="header" style={styles.heading}>{steps[step]}</Text>
        <View accessible accessibilityRole="progressbar" accessibilityLabel="Event progress"
          accessibilityValue={{ min: 0, max: steps.length, now: step + 1, text: 'Step ' + (step + 1) + ' of ' + steps.length }} style={styles.progress}>
          {steps.map((label, index) => <View key={label} style={[styles.progressBar, index <= step && styles.progressOn]} />)}
        </View>
      </View>
      {editing && step === 0 && <Card>
        <Text style={styles.sectionTitle}>{eventPublicationLabel(editing.event)}</Text>
        {!visible && !awaitingApproval && <Text style={styles.copy}>This event is hidden from the public calendar.</Text>}
        {canPublish && <HomeAction kind="outline" label="Review & publish" onPress={() => transition(steps.length - 1)} disabled={saving || !!uploading} />}
        {onView && <HomeAction kind="link" label="View event" onPress={onView} disabled={saving || !!uploading} />}
      </Card>}
      {step === 0 && <>
        {field('Event name', 'title', { maxLength: 160, placeholder: quick ? 'e.g. Friday Night Americano' : 'e.g. Johannesburg Padel Open' })}
        {quick && <Field label="Organiser" value={org.name} editable={false} />}
        {(!quick || editing) && <>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: linkDetails }}
            style={[styles.line, styles.optional]} onPress={() => setLinkDetails(value => !value)}>
            <Text style={styles.sectionTitle}>Event link</Text>
            <Ionicons name={linkDetails ? 'chevron-up' : 'chevron-down'} color={b.accent} size={18} accessible={false} />
          </Pressable>
          {linkDetails && <Card>
            {field('Calendar link ending', 'slug', { maxLength: 200, autoCapitalize: 'none', autoCorrect: false,
              placeholder: titleEventSlug(draft.title, kind, draft.start) || 'Your event name' })}
            <HomeAction kind="outline" label="Use event name for link" disabled={!draft.title.trim() || saving}
              onPress={() => change('slug', '')} />
            <Text style={styles.copy}>{draft.slug ? '/calendar/' + draft.slug : 'The link will use the event name when you save.'}</Text>
          </Card>}
        </>}
        {!quick && <>
          <Select label="SAPA status" value={draft.tier} options={choices(sapaEventTiers)} onChange={tier => {
            setError('');
            setDraft(current => ({ ...current, tier, points: sapaWinnerPoints[tier],
              badge: tier === 'None' ? '' : 'SAPA ' + tier.toUpperCase() + ' ' + sapaWinnerPoints[tier] }));
          }} />
          <Select label="Event series or tag" value={draft.seriesTag} options={choices(eventSeriesTags)} onChange={value => change('seriesTag', value)} />
          {field('Event subtitle or badge', 'badge')}
        </>}
        <VenueField value={draft.venue} selected={Boolean(draft.clubId)}
          onChange={venue => {
            setError('');
            setDraft(current => current.venue === venue ? current : {
              ...current, venue, clubId: null,
              city: current.clubId ? '' : current.city,
              address: current.clubId ? '' : current.address,
            });
          }}
          onSelect={club => {
            setError('');
            setDraft(current => ({ ...current, clubId: club.id, venue: club.name, city: club.city, address: club.address }));
          }} />
        <DateField label="Start date" date={draft.start} onChange={value => {
          setError('');
          setDraft(current => ({ ...current, start: value, end: current.end && current.end >= value ? current.end : '',
            openDate: !quick && (!current.openDate || current.openDate === defaultRegistrationOpen(current.start))
              ? defaultRegistrationOpen(value) : current.openDate,
            closeDate: current.closeDate && current.closeDate <= value ? current.closeDate : value,
            closeTime: current.closeDate && current.closeDate < value ? current.closeTime : current.startTime || current.closeTime }));
        }} />
        <DateField label="End date (same day by default)" date={draft.end || draft.start} onChange={value => change('end', value)} />
        <View style={styles.split}>
          <View style={styles.cell}><DateField label="Start time" date={draft.startTime} time onChange={value => {
            setError('');
            setDraft(current => ({ ...current, startTime: value, closeTime: current.closeDate === current.start
              && (current.closeTime === current.startTime || (quick && !current.startTime && current.closeTime === '17:00'))
              ? value : current.closeTime }));
          }} /></View>
          <View style={styles.cell}><DateField label="End time" date={draft.endTime} time initialTime="12:00" onChange={value => change('endTime', value)} /></View>
        </View>
        <Card>
          <Text style={styles.sectionTitle}>Registration window · SAST</Text>
          {!quick && <>
            <DateField label="Opening date" date={draft.openDate} onChange={value => change('openDate', value)} />
            <DateField label="Opening time" date={draft.openTime} time onChange={value => change('openTime', value)} />
          </>}
          <DateField label="Closing date" date={draft.closeDate} onChange={value => change('closeDate', value)} />
          <DateField label="Closing time" date={draft.closeTime} time onChange={value => change('closeTime', value)} />
        </Card>
        {quick ? <>
          {field('Address', 'address')}{field('City', 'city')}
          <Select label="Court type" value={draft.courtType} options={choices(quickCourtTypes)} onChange={value => change('courtType', value)} />
          {field('Number of courts', 'courts', { keyboardType: 'number-pad' })}
          {field('Maximum players', 'capacity', { keyboardType: 'number-pad' })}
        </> : <>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: venueDetails }} style={[styles.line, styles.optional]}
            onPress={() => setVenueDetails(value => !value)}>
            <Text style={styles.sectionTitle}>Venue details (optional)</Text>
            <Ionicons accessible={false} name={venueDetails ? 'chevron-up' : 'chevron-down'} size={18} color={b.accent} />
          </Pressable>
          {venueDetails && <Card>
            {field('City', 'city')}{field('Street address', 'address')}
            <Select label="Court type" value={draft.courtType} options={choices(quickCourtTypes)} onChange={value => change('courtType', value)} />
            {field('Number of courts', 'courts', { keyboardType: 'number-pad' })}
          </Card>}
        </>}
      </>}
      {step === 1 && <>
        {quick ? <>
          <Field label="Division" value={firstDivision.name} maxLength={80}
            onChangeText={name => divisionChange(firstDivision.key, { name })} />
          <Select label="Format" value={firstDivision.format} options={currentFormats}
            onChange={format => divisionChange(firstDivision.key, { format })} />
          <ChoiceButtons label="Entry option" value={draft.partner} options={quickEntryOptions} onChange={value => change('partner', value)} />
          <ChoiceButtons label="Payment method" value={draft.payment} options={paymentOptions} onChange={value => change('payment', value)} />
          {draft.payment !== 'free' && <Field label="Price per player (R)" keyboardType="decimal-pad" value={firstDivision.fee}
            onChangeText={fee => divisionChange(firstDivision.key, { fee: fee.replace(',', '.') })} />}
        </> : <>
          <Select label="Partner requirement" value={draft.partner} options={[
            { id: 'Required', name: 'Enter with a partner' }, { id: 'Not required', name: 'Solo entry' }, { id: 'Optional', name: 'Solo or with a partner' },
          ]} onChange={value => change('partner', value)} />
          <Select label="Payment method" value={draft.payment} options={paymentOptions} onChange={value => change('payment', value)} />
          {field('Maximum teams (optional)', 'capacity', { keyboardType: 'number-pad' })}
          <Select label="Back draw" value={draft.backDraw}
            options={[{ id: 'Plate Included', name: 'Plate included' }, { id: 'No Plate', name: 'No plate' }]}
            onChange={value => change('backDraw', value)} />
          <Card>
            <View style={styles.line}><Text style={styles.copy}>Allow payment after registrations close</Text>
              <Switch accessibilityLabel="Allow payment after registrations close" value={draft.allowLatePayment} onValueChange={value => change('allowLatePayment', value)} /></View>
            <View style={styles.line}><Text style={styles.copy}>Allow temporary licences</Text>
              <Switch accessibilityLabel="Allow temporary licences" value={draft.allowTemporaryLicense} onValueChange={value => change('allowTemporaryLicense', value)} /></View>
            <View style={styles.line}><Text style={styles.copy}>Require a licence by default</Text>
              <Switch accessibilityLabel="Require a licence by default" value={draft.defaultLicense} onValueChange={value => change('defaultLicense', value)} /></View>
          </Card>
          {draft.payment !== 'free' && <Card>
            <Text accessibilityRole="header" style={styles.sectionTitle}>Early-bird entry</Text>
            {field('Early-bird fee (R)', 'earlyBirdFee', { keyboardType: 'decimal-pad' })}
            <DateField label="Early-bird closing date" date={draft.earlyBirdDate} onChange={value => change('earlyBirdDate', value)} />
            {!!draft.earlyBirdDate && <DateField label="Early-bird closing time" date={draft.earlyBirdTime} time onChange={value => change('earlyBirdTime', value)} />}
            {!!draft.earlyBirdDate && <HomeAction kind="link" label="Remove early-bird pricing" onPress={() =>
              setDraft(current => ({ ...current, earlyBirdDate: '', earlyBirdFee: '' }))} />}
          </Card>}
        </>}
        {draft.payment === 'external' && field(quick ? 'External payment URL' : 'Payment link', 'externalUrl', { keyboardType: 'url', autoCapitalize: 'none' })}
        {draft.payment === 'eft' && <Card>
          {field('Bank name', 'bank')}{field(quick ? 'Account name (optional)' : 'Account name', 'accountName')}
          {field('Account number', 'accountNumber', { keyboardType: 'number-pad' })}
          {field('Branch code (optional)', 'branch', { keyboardType: 'number-pad' })}{field('Reference instructions (optional)', 'reference')}
        </Card>}
        {!quick && draft.divisions.map((division, index) => <Card key={division.key}>
          <View style={styles.line}>
            <Text accessibilityRole="header" style={styles.sectionTitle}>Division {index + 1}</Text>
            {draft.divisions.length > 1 && !editing?.divisions.some(saved => saved.id === division.key) && <Pressable accessibilityRole="button" accessibilityLabel={'Remove division ' + (index + 1)}
              style={styles.iconButton} onPress={() => change('divisions', draft.divisions.filter(item => item.key !== division.key))}>
              <Ionicons name="trash-outline" size={19} color={b.accent} accessible={false} />
            </Pressable>}
          </View>
          <Field label="Division name" placeholder="e.g. Men’s Open" value={division.name} maxLength={80}
            onChangeText={name => divisionChange(division.key, { name })} />
          <Select label="Format" options={currentFormats} value={division.format}
            onChange={format => divisionChange(division.key, { format })} />
          <Select label="Category" options={[{ id: '', name: 'Open to all' }, ...choices(['Men', 'Ladies', 'Mixed', 'Junior'])]}
            value={division.gender} onChange={gender => divisionChange(division.key, { gender })} />
          <Select label="Age category" options={[{ id: '', name: 'Any' }, ...choices(['Open', '35+', '40+', '45+', '50+', '55+', 'Masters', 'Junior'])]}
            value={division.age} onChange={age => divisionChange(division.key, { age })} />
          <Select label="Deciding point" options={scoringOptions} value={division.scoring}
            onChange={scoring => divisionChange(division.key, { scoring })} />
          <Field label="Team limit (optional)" keyboardType="number-pad" value={division.limit}
            onChangeText={limit => divisionChange(division.key, { limit })} />
          {draft.payment !== 'free' && <Field label="Entry fee (R)" keyboardType="decimal-pad" value={division.fee}
            onChangeText={fee => divisionChange(division.key, { fee: fee.replace(',', '.') })} />}
          <Field label="Suggested level (optional)" value={division.level} onChangeText={level => divisionChange(division.key, { level })} />
          <Field label="Division details (optional)" value={division.details} multiline onChangeText={details => divisionChange(division.key, { details })} />
          <DateField label="Division closing date (optional)" date={division.closeDate} onChange={closeDate =>
            divisionChange(division.key, { closeDate, closeTime: division.closeTime || draft.closeTime })} />
          {!!division.closeDate && <>
            <DateField label="Division closing time" date={division.closeTime} time onChange={closeTime => divisionChange(division.key, { closeTime })} />
            <HomeAction kind="link" label="Use event registration deadline" onPress={() => divisionChange(division.key, { closeDate: '', closeTime: '' })} />
          </>}
          <View style={styles.line}><Text style={styles.copy}>SAPA licence required</Text>
            <Switch accessibilityLabel="SAPA licence required" value={division.license} onValueChange={license => divisionChange(division.key, { license })} /></View>
        </Card>)}
        {!quick && draft.divisions.length < 24 && <HomeAction kind="outline" label="Add a division"
          onPress={() => change('divisions', [...draft.divisions, { ...newDivision(randomUUID(), kind), license: draft.defaultLicense }])} />}
        {!quick && !federationLocked && federations.length > 0 && <Select label="Federation sanctioning" value={draft.federation}
          options={[{ id: '', name: 'No sanction request' }, ...federations]} onChange={value => change('federation', value)} />}
        <Card>
          <View style={styles.line}><Text style={styles.sectionTitle}>{requiresCodeLabel}</Text>
            <Switch accessibilityLabel={requiresCodeLabel} value={draft.requireCode} onValueChange={value => {
              setCodeCopied(false);
              change('requireCode', value);
            }} />
          </View>
          {quick && <Text style={styles.copy}>Only signed-in players with the code can unlock registration.</Text>}
          {draft.requireCode && <>
            <Field label={quick ? 'Access code' : 'Registration code'} value={draft.accessCode} onChangeText={changeCode}
              placeholder={editing?.initial.requireCode ? 'Leave blank to keep the current code' : undefined}
              autoCapitalize="none" maxLength={quick ? 64 : 32} autoComplete="off" textContentType="none" spellCheck={false} secureTextEntry />
            {quick && <>
              <View style={styles.split}>
                <HomeAction kind="outline" label="Generate" accessibilityLabel="Generate access code" onPress={() =>
                  changeCode(Array.from(getRandomValues(new Uint8Array(8)), byte => codeAlphabet[byte % codeAlphabet.length]).join(''))} />
                <HomeAction kind="outline" label={codeCopied ? 'Copied' : 'Copy access code'} disabled={!draft.accessCode.trim()} onPress={() => void copyCode()} />
              </View>
              <Text style={styles.copy}>Use 6–64 characters. The code is case-sensitive and can only be viewed before saving.</Text>
            </>}
          </>}
        </Card>
      </>}
      {step === 2 && <>
        {!quick && <>
          {field('Event description (optional)', 'description', { multiline: true, maxLength: 4000 })}
          {field('Rules or additional information (optional)', 'rules', { multiline: true, maxLength: 4000 })}
          {field('Contact person', 'contactPerson')}
          {field('Phone / WhatsApp', 'contactPhone', { keyboardType: 'phone-pad' })}
          {field('Contact email', 'contactEmail', { keyboardType: 'email-address', autoCapitalize: 'none' })}
        </>}
        {mediaCard('poster', quick ? 'Event poster' : 'Event cover')}
        {!quick && mediaCard('eventPoster', 'Event poster')}
        {mediaCard('sponsor', 'Sponsor logo')}
        {!quick && field('Winner points', 'points', { keyboardType: 'number-pad' })}
        {field(quick ? 'Prize value (R)' : 'Total prize money (R, optional)', 'prize', { keyboardType: 'decimal-pad' })}
      </>}
      {quick && step === 3 && <>
        {field('About this event', 'description', { multiline: true, maxLength: 4000 })}
        {field('Contact person', 'contactPerson')}
        {field('Phone / WhatsApp', 'contactPhone', { keyboardType: 'phone-pad' })}
        {field('Contact email', 'contactEmail', { keyboardType: 'email-address', autoCapitalize: 'none' })}
        {field('Other information', 'rules', { multiline: true, maxLength: 4000 })}
      </>}
      {step === steps.length - 1 && <>
        <Card>
          <Text accessibilityRole="header" style={styles.sectionTitle}>{draft.title}</Text>
          <Text style={styles.copy}>{draft.venue}{draft.city ? ', ' + draft.city : ''}</Text>
          <Text style={styles.copy}>{[eventDateLabel(draft.start), draft.end && draft.end !== draft.start ? eventDateLabel(draft.end) : ''].filter(Boolean).join(' – ')} · {draft.startTime}–{draft.endTime}</Text>
          {!quick && <Text style={styles.copy}>Entries open {eventDateLabel(draft.openDate || defaultRegistrationOpen(draft.start))} at {draft.openTime} SAST</Text>}
          <Text style={styles.copy}>Entries close {eventDateLabel(draft.closeDate)} at {draft.closeTime} SAST</Text>
          {(draft.slug || titleEventSlug(draft.title, kind, draft.start)) &&
            <Text style={styles.copy}>/calendar/{draft.slug || titleEventSlug(draft.title, kind, draft.start)}</Text>}
          {quick && <>
            <Text style={styles.copy}>{org.name} · {[draft.courts && draft.courts + (draft.courts === '1' ? ' court' : ' courts'), draft.courtType].filter(Boolean).join(' · ')}</Text>
            {!!draft.address && <Text style={styles.copy}>{draft.address}</Text>}
          </>}
          <HomeAction kind="outline" label="Edit event details" onPress={() => transition(0)} disabled={saving} />
        </Card>
        <Card>
          <Text accessibilityRole="header" style={styles.sectionTitle}>{quick ? 'Event setup' : 'Divisions & entry'}</Text>
          {draft.divisions.map(division => <Text key={division.key} style={styles.copy}>
            {division.name} · {division.format} · {draft.payment === 'free' ? 'Free' : 'R' + division.fee + (quick ? ' per player' : '')}
          </Text>)}
          {quick && <Text style={styles.copy}>{quickEntryOptions.find(option => option.id === draft.partner)?.name} · {draft.capacity} players maximum</Text>}
          <Text style={styles.copy}>{paymentOptions.find(method => method.id === draft.payment)?.name}{draft.requireCode ? ' · Registration code required' : ''}</Text>
          {!!draft.federation && <Text style={styles.copy}>Sanction request · {federations.find(item => item.id === draft.federation)?.name}</Text>}
          <HomeAction kind="outline" label={quick ? 'Edit event setup' : 'Edit divisions and entry'} onPress={() => transition(1)} disabled={saving} />
        </Card>
        {quick ? <>
          <Card>
            <Text accessibilityRole="header" style={styles.sectionTitle}>Media & prizes</Text>
            <Text style={styles.copy}>{draft.poster ? 'Poster added' : 'Default event artwork'} · {draft.sponsor ? 'Sponsor logo added' : 'No sponsor logo'}</Text>
            {!!draft.prize && <Text style={styles.copy}>R{draft.prize} in prize money</Text>}
            <HomeAction kind="outline" label="Edit media and prizes" onPress={() => transition(2)} disabled={saving} />
          </Card>
          <Card>
            <Text accessibilityRole="header" style={styles.sectionTitle}>Additional info</Text>
            {!!draft.description && <Text style={styles.copy}>{draft.description}</Text>}
            {[draft.contactPerson, draft.contactPhone, draft.contactEmail, draft.rules].filter(Boolean).map((detail, index) =>
              <Text key={index} style={styles.copy}>{detail}</Text>)}
            <HomeAction kind="outline" label="Edit additional information" onPress={() => transition(3)} disabled={saving} />
          </Card>
        </> : <Card>
          <Text accessibilityRole="header" style={styles.sectionTitle}>Media & information</Text>
          {!!draft.description && <Text style={styles.copy}>{draft.description}</Text>}
          {!!draft.rules && <Text style={styles.copy}>{draft.rules}</Text>}
          {!!draft.poster && <Text style={styles.copy}>Cover added</Text>}
          {!!draft.eventPoster && <Text style={styles.copy}>Poster added</Text>}
          {!!draft.prize && <Text style={styles.copy}>R{draft.prize} in prize money</Text>}
          <HomeAction kind="outline" label="Edit media and information" onPress={() => transition(2)} disabled={saving} />
        </Card>}
        {editing ? <>
          {awaitingApproval && <Text style={styles.copy}>This event is pending approval.</Text>}
          {canPublish && <HomeAction kind="outline" label={publishLabel} disabled={saving} onPress={() => changeVisibility(true)} />}
          {visible && <HomeAction kind="outline" label="Hide event" disabled={saving} onPress={() => changeVisibility(false)} />}
        </> : quick ? <Text style={styles.copy}>You can find this Quick Event in your organisation’s Events tab after saving.</Text>
          : <>
            <Text style={styles.copy}>Publishing lists the event on the calendar. Entries open at the time you set.</Text>
            <HomeAction kind="outline" label="Save draft" disabled={saving || !!uploading} onPress={() => void save(false)} />
          </>}
      </>}
    </ScrollView>
    <View style={[styles.footer, { paddingBottom: Math.max(safe.bottom, 12) }]}>
      {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      {editing && !onReview && <HomeAction kind="link" label="Review changes" onPress={() => transition(steps.length - 1)} disabled={saving || !!uploading} />}
      <View style={styles.line}>
        <HomeAction kind="outline" label="Back" onPress={back} disabled={saving || !!uploading} />
        <HomeAction kind="primary" compact label={saving ? 'Saving…' : !onReview ? 'Continue' : editing ? 'Save changes' : quick ? 'Create quick event' : 'Publish event'}
          onPress={next} disabled={saving || !!uploading} />
      </View>
    </View>
  </KeyboardAvoidingView>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: b.page },
  scroll: { padding: 20, gap: 15 },
  intro: { gap: 8, paddingBottom: 5 },
  eyebrow: { color: b.accent, fontSize: 13, fontWeight: '700' },
  heading: { color: b.premium, fontSize: 28, fontWeight: '800' },
  sectionTitle: { color: b.premium, fontSize: 16, fontWeight: '700' },
  sponsor: { width: '100%', height: 108, borderRadius: 12, backgroundColor: b.surface },
  poster: { width: '100%', aspectRatio: 1.4, backgroundColor: b.surface, borderRadius: 12 },
  copy: { color: b.muted, fontSize: 14, lineHeight: 20 },
  progress: { flexDirection: 'row', gap: 6, marginTop: 5 },
  progressBar: { height: 4, borderRadius: 2, backgroundColor: b.edge, flex: 1 },
  progressOn: { backgroundColor: b.accent },
  split: { flexDirection: 'row', flexWrap: 'wrap', gap: 12 },
  cell: { flex: 1, minWidth: 120 },
  line: { gap: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  iconButton: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' },
  optional: { minHeight: 44 },
  footer: { backgroundColor: b.page, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: b.edge, padding: 13, gap: 8 },
  error: { color: '#9E211C', fontSize: 14, lineHeight: 19 },
});
