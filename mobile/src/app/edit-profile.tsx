import { ProfileEmailChange } from '@/components/profile-email-change';
import { homeFeedCache } from '@/lib/home-feed-cache';
import { birthDateFromSouthAfricanId } from '@/lib/south-african-id';
import { missingProfileFields, normalizeProfileSelection } from '@/lib/profile-completion';
import { playerCountryFlag } from '@/lib/player-hub';
import { isPlayerTeam, playerTeamNames } from '@/lib/players';
import { SponsorField } from '@/components/sponsor-field';
import { parseSponsors, serializeSponsors } from '@/lib/sponsors';
import { Image } from 'expo-image';
import { useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { Ionicons } from '@expo/vector-icons';
import { useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { LiquidField } from '@/components/liquid-field';
import { LinkFipProfile } from '@/components/players/link-fip-profile';
import { PressableScale } from '@/components/pressable-scale';
import { SelectField } from '@/components/select-field';
import { Toast, type ToastKind } from '@/components/toast';
import {
  clubIdOf,
  clearProfileDraft,
  fetchClubs,
  fetchProfileBundle,
  loadProfileDraft,
  updatePlayerDetails,
  type ClubRow,
  type PlayerDraft,
  type PlayerRow,
} from '@/lib/profile';
import {
  PLAYING_LEVELS,
  playingLevel,
  GENDERS,
  NATIONALITIES,
  RACKET_BRANDS,
  REGION_BADGE,
  SA_REGIONS,
} from '@/lib/registration';
import { supabase } from '@/lib/supabase';
import { changeProfilePhoto } from '@/lib/profile-photos';
import { ageFromBirthDate, birthDateError, formatBirthDateInput, playtomicDetailsError, profileExtraction, type PlaytomicExtraction, fetchProfileDetails, saveEditedProfileDetails, PROOF_BUCKET } from '@/lib/profile-details';
import { PlaytomicProofField } from '@/components/playtomic-proof-field';
import { trackEvent } from '@/lib/analytics';
import { COURT_SIDE_OPTIONS, PLAYING_HAND_OPTIONS, courtSideLabel, playingHandLabel } from '@/lib/player-preferences';
import { loadingBlue, lightBrand as brand } from '@/theme/tokens';

type Form = {
  name: string; gender: string; nationality: string; idNumber: string; sponsors: string;
  dateOfBirth: string;
  playtomicLevel: string;
  playtomicProofPath: string;
  playtomicNoProfile: boolean;
  playtomicExtraction: PlaytomicExtraction | null;
  contactNumber: string;
  region: string;
  category: string;
  courtSide: string;
  playingHand: string;
  clubId: string;
  customClub: string;
  bio: string;
  instagramLink: string;
  racketBrand: string;
  customRacketBrand: string;
};

type Errors = Partial<Record<keyof Form, string>>;
type Section = 'essentials' | 'about' | 'fip' | 'playtomic';

const EMPTY_FORM: Form = {
  name: '', gender: '', nationality: '', idNumber: '', sponsors: '',
  dateOfBirth: '',
  playtomicLevel: '',
  playtomicProofPath: '', playtomicNoProfile: false, playtomicExtraction: null,
  contactNumber: '',
  region: '',
  category: '',
  courtSide: '',
  playingHand: '',
  clubId: '',
  customClub: '',
  bio: '',
  instagramLink: '',
  racketBrand: '',
  customRacketBrand: '',
};

function filled(value: string) {
  return value.trim().length > 0;
}

function formFromPlayer(player: PlayerRow, clubs: ClubRow[]): Form {
  const racket = player.racket_brand?.trim() ?? '';
  const knownRacket = RACKET_BRANDS.includes(racket as (typeof RACKET_BRANDS)[number]);
  const clubId = clubIdOf(player, clubs);
  return {
    name: player.name || '', gender: normalizeProfileSelection(player.gender), nationality: normalizeProfileSelection(player.nationality), idNumber: '', sponsors: player.sponsors || '',
    dateOfBirth: '',
    playtomicLevel: '',
    playtomicProofPath: '', playtomicNoProfile: false, playtomicExtraction: null,
    contactNumber: player.contact_number ?? '',
    region: normalizeProfileSelection(player.region),
    category: player.category ?? '',
    courtSide: player.court_side ?? '',
    playingHand: player.playing_hand ?? '',
    clubId,
    customClub: clubId === 'Other' ? player.home_club ?? '' : '',
    bio: player.bio ?? '',
    instagramLink: player.instagram_link ?? '',
    racketBrand: knownRacket ? racket : racket ? 'Other' : '',
    customRacketBrand: knownRacket || !racket ? '' : racket,
  };
}

function restoreDeferredDetails(form: Form, draft: Partial<PlayerDraft> | null): Form {
  if (!draft) return form;
  const restorePlaytomic = !form.playtomicLevel && !form.playtomicProofPath && !form.playtomicNoProfile;
  const restoreClub = !form.clubId && !!draft.clubId;
  const restoreRacket = !form.racketBrand && !!draft.racketBrand;
  return {
    ...form,
    gender: form.gender || normalizeProfileSelection(draft.gender),
    nationality: form.nationality || normalizeProfileSelection(draft.nationality),
    region: form.region || normalizeProfileSelection(draft.region),
    idNumber: form.idNumber || draft.idNumber || '',
    category: (!form.category || form.category === 'Unranked') && draft.category ? draft.category : form.category,
    courtSide: form.courtSide || (courtSideLabel(draft.courtSide) ? draft.courtSide! : ''),
    playingHand: form.playingHand || (playingHandLabel(draft.playingHand) ? draft.playingHand! : ''),
    clubId: restoreClub ? draft.clubId! : form.clubId,
    customClub: restoreClub ? draft.customClub || '' : form.customClub,
    bio: form.bio || draft.bio || '',
    instagramLink: form.instagramLink || draft.instagramLink || '',
    sponsors: form.sponsors || draft.sponsors || '',
    racketBrand: restoreRacket ? draft.racketBrand! : form.racketBrand,
    customRacketBrand: restoreRacket ? draft.customRacketBrand || '' : form.customRacketBrand,
    playtomicLevel: restorePlaytomic ? draft.playtomicLevel || '' : form.playtomicLevel,
    playtomicProofPath: restorePlaytomic ? draft.playtomicProofPath || '' : form.playtomicProofPath,
    playtomicNoProfile: restorePlaytomic ? draft.playtomicNoProfile === true : form.playtomicNoProfile,
    playtomicExtraction: restorePlaytomic ? draft.playtomicExtraction ?? null : form.playtomicExtraction,
  };
}

function completionGaps(form: Form): string[] {
  return missingProfileFields({
    name: form.name, contact_number: form.contactNumber, gender: form.gender, nationality: form.nationality,
    region: form.region, category: form.category, court_side: form.courtSide, playing_hand: form.playingHand,
    home_club: form.clubId === 'Other' ? form.customClub : form.clubId,
    bio: form.bio, racket_brand: form.racketBrand === 'Other' ? form.customRacketBrand : form.racketBrand,
  }, {
    birthDate: !birthDateError(form.dateOfBirth),
    identity: !!form.idNumber.trim(),
    playtomic: !playtomicDetailsError(form.playtomicLevel, form.playtomicProofPath, form.playtomicNoProfile),
  });
}

function missingDetailsSection(missing: string[]): Section {
  if (missing.some(field => !['About your game', 'Racket brand', 'Playtomic details'].includes(field))) return 'essentials';
  return missing.some(field => field !== 'Playtomic details') ? 'about' : 'playtomic';
}

/**
 * Native edit screen. Pushed over Profile so the form is a page, not an
 * inline expand on the same scroll.
 */
export default function EditProfileScreen() {
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const completing = useLocalSearchParams<{ complete?: string }>().complete === '1';
  const [player, setPlayer] = useState<PlayerRow | null>(null);
  const [clubs, setClubs] = useState<ClubRow[]>([]);
  const [sponsorInput, setSponsorInput] = useState('');
  const [login, setLogin] = useState({ id: '', email: '', pendingEmail: '' }), [emailBusy, setEmailBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [photoSaving, setPhotoSaving] = useState(false);
  const [proofSaving, setProofSaving] = useState(false);
  const [detailsReady, setDetailsReady] = useState(false);
  const photoBusy = useRef(false);
  const [draftForm, setForm] = useState<Form>(EMPTY_FORM);
  const [birthDateEdited, setBirthDateEdited] = useState(false);
  // Keep a suggestion separate so correcting an ID cannot leave a stale date behind.
  const suggestedBirthDate = !birthDateEdited && !draftForm.dateOfBirth
    ? birthDateFromSouthAfricanId(draftForm.idNumber) : null;
  const form = suggestedBirthDate ? { ...draftForm, dateOfBirth: suggestedBirthDate } : draftForm;
  const [initialForm, setInitialForm] = useState<Form>(EMPTY_FORM);
  const [expanded, setExpanded] = useState<Section | null>('essentials');
  const [errors, setErrors] = useState<Errors>({});
  const [toast, setToast] = useState<{ id: number; message: string; kind: ToastKind } | null>(
    null
  );
  const toastSeq = useRef(0);
  const scrollRef = useRef<ScrollView>(null);

  const dismissToast = useCallback(() => setToast(null), []);
  function flash(message: string, kind: ToastKind = 'error') {
    toastSeq.current += 1;
    setToast({ id: toastSeq.current, message, kind });
  }

  const load = useCallback(async () => {
    try {
      const [{ data }, clubRows] = await Promise.all([
        supabase.auth.getUser(),
        fetchClubs().catch(() => [] as ClubRow[]),
      ]);
      const email = data.user?.email ?? null;
      setLogin({ id: data.user?.id || '', email: email || '', pendingEmail: data.user?.new_email || '' });
      setClubs(clubRows); setSponsorInput('');
      const next = await fetchProfileBundle(email);
      setPlayer(next.player);
      if (next.player) {
        const [details, identity, deferred] = await Promise.all([
          fetchProfileDetails(next.player.id),
          supabase.rpc('own_player_identity'),
          loadProfileDraft(email ?? undefined).catch(() => null),
        ]);
        if (identity.error) throw new Error('Your private identity details could not be loaded. Please try again.');
        const loadedForm = { ...formFromPlayer(next.player, clubRows), idNumber: identity.data?.idNumber || '', dateOfBirth: details?.date_of_birth || '', playtomicLevel: details?.playtomic_level == null ? '' : String(details.playtomic_level), playtomicProofPath: details?.playtomic_proof_path || '', playtomicNoProfile: details?.playtomic_no_profile === true, playtomicExtraction: profileExtraction(details) };
        setDetailsReady(true);
        const restored = restoreDeferredDetails(loadedForm, deferred);
        setBirthDateEdited(false);
        setForm(restored);
        setInitialForm(loadedForm);
        if (completing) {
          const missing = completionGaps(restored);
          if (missing.length) setExpanded(missingDetailsSection(missing));
        }
      }
    } catch (err) {
      console.warn('[edit-profile]', err);
      flash('Your profile could not be loaded. Go back and try again.');
    } finally {
      setLoading(false);
    }
  }, [completing]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load])
  );

  const categoryOptions = PLAYING_LEVELS.map(value => ({ label: value, value }));
  const clubOptions = useMemo(
    () => [
      ...clubs.map((club) => ({ label: club.name, value: club.id })),
      { label: 'Other (type your own)', value: 'Other' },
    ],
    [clubs]
  );
  const regionBadge = REGION_BADGE[form.region as keyof typeof REGION_BADGE];
  const clubReady = !!form.clubId && (form.clubId !== 'Other' || filled(form.customClub));
  const racketReady =
    !!form.racketBrand && (form.racketBrand !== 'Other' || filled(form.customRacketBrand));
  const dirty = !!sponsorInput.trim() || (Object.keys(form) as (keyof Form)[]).some(key => form[key] !== initialForm[key]);
  const age = ageFromBirthDate(form.dateOfBirth);
  const missing = completing ? completionGaps(form) : [];
  const saveLabel = completing ? 'Complete profile' : 'Save changes';
  const clubName = form.clubId === 'Other'
    ? form.customClub
    : clubs.find(club => club.id === form.clubId)?.name || player?.home_club || '';

  function patch<K extends keyof Form>(key: K, value: Form[K]) {
    if (key === 'dateOfBirth') setBirthDateEdited(true);
    setForm((current) => ({ ...current, [key]: value }));
    setErrors((current) => {
      if (!current[key]) return current;
      const next = { ...current };
      delete next[key];
      return next;
    });
  }

  function validate(): Errors {
    const next: Errors = {};
    if (!form.name.trim()) next.name = 'Enter your name.';
    if (initialForm.idNumber && !form.idNumber.trim()) next.idNumber = 'Enter your ID or passport number.';
    const birthIssue = form.dateOfBirth || initialForm.dateOfBirth ? birthDateError(form.dateOfBirth) : null;
    if (birthIssue) next.dateOfBirth = birthIssue;
    if (!form.dateOfBirth && (form.playtomicLevel || form.playtomicProofPath || form.playtomicNoProfile)) next.dateOfBirth = 'Add your date of birth to save Playtomic details.';
    const levelIssue = !form.playtomicNoProfile && (form.playtomicLevel || form.playtomicProofPath) ? playtomicDetailsError(form.playtomicLevel, form.playtomicProofPath, false) : null;
    if (levelIssue) next.playtomicLevel = levelIssue;
    if (form.clubId === 'Other' && !filled(form.customClub)) next.customClub = 'Enter your club name.';
    if (form.racketBrand === 'Other' && !filled(form.customRacketBrand)) {
      next.customRacketBrand = 'Enter your racket brand.';
    }
    return next;
  }

  function goBack() {
    if (router.canGoBack()) router.back();
    else router.replace('/(tabs)/profile');
  }

  async function save() {
    if (!player || saving || emailBusy || photoBusy.current || proofSaving || !detailsReady) return;
    const next = validate();
    if (Object.keys(next).length) {
      setErrors(next);
      const first = Object.keys(next)[0] as keyof Form;
      setExpanded(first.startsWith('playtomic') ? 'playtomic' : ['name', 'gender', 'nationality', 'idNumber', 'dateOfBirth', 'contactNumber', 'region', 'category', 'clubId', 'customClub'].includes(first) ? 'essentials' : 'about');
      scrollRef.current?.scrollTo({ y: 0, animated: true });
      flash(Object.values(next)[0] ?? 'Check the highlighted fields.');
      return;
    }
    if (missing.length) {
      setExpanded(missingDetailsSection(missing));
      scrollRef.current?.scrollTo({ y: 0, animated: true });
      flash('Fill in the remaining details listed above to complete your profile.');
      return;
    }
    setSaving(true);
    try {
      const homeClub =
        form.clubId === 'Other'
          ? form.customClub.trim()
          : clubs.find((club) => club.id === form.clubId)?.name ?? player.home_club ?? '';
      const racket =
        form.racketBrand === 'Other' ? form.customRacketBrand.trim() : form.racketBrand;
      if (form.dateOfBirth) await saveEditedProfileDetails(player.id, form.dateOfBirth, form.playtomicLevel, form.playtomicProofPath, form.playtomicNoProfile);
      if (form.idNumber !== initialForm.idNumber) { const result = await supabase.rpc('update_own_player_id_number', { p_value: form.idNumber.trim() }); if (result.error) throw new Error(result.error.message); }
      if (initialForm.playtomicProofPath && initialForm.playtomicProofPath !== form.playtomicProofPath) void supabase.storage.from(PROOF_BUCKET).remove([initialForm.playtomicProofPath]);
      await updatePlayerDetails(player.id, {
        name: form.name.trim(), gender: form.gender || null, nationality: form.nationality || null, sponsors: serializeSponsors([...parseSponsors(form.sponsors), ...parseSponsors(sponsorInput)]) || null,
        contact_number: form.contactNumber.trim() || null,
        region: form.region.trim() || null,
        category: form.category,
        home_club: homeClub,
        club_id: form.clubId && form.clubId !== 'Other' ? form.clubId : null,
        bio: form.bio.trim(),
        instagram_link: form.instagramLink.trim() || null,
        racket_brand: racket || null,
        court_side: form.courtSide || null,
        playing_hand: form.playingHand || null,
      });
      homeFeedCache.invalidate(['profile:', 'profile-completion:']);
      await clearProfileDraft(login.email).catch(() => {});
      if (completionGaps(initialForm).length && !completionGaps(form).length) void trackEvent('profile_completed');
      void trackEvent('profile_updated', { photo_changed: false });
      goBack();
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Unable to save. Try again.');
    } finally {
      setSaving(false);
    }
  }

  async function changePhoto() {
    if (!player || saving || photoBusy.current) return;
    photoBusy.current = true;
    setPhotoSaving(true);
    try {
      const url = await changeProfilePhoto(player.id);
      if (!url) return;
      homeFeedCache.invalidate(['profile:', 'profile-completion:']);
      void trackEvent('profile_updated', { photo_changed: true });
      setPlayer(current => current?.id === player.id ? { ...current, image_url: url } : current);
      flash('Profile photo updated.', 'success');
    } catch (err) {
      flash(err instanceof Error ? err.message : 'Unable to update your photo. Please try again.');
    } finally {
      photoBusy.current = false;
      setPhotoSaving(false);
    }
  }

  const name = player?.name?.trim() || 'Player';
  const team = player?.player_team;
  const teamName = isPlayerTeam(team) ? playerTeamNames[team] : 'No team assigned';

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      className="flex-1 bg-court-page"
      style={{ flex: 1, backgroundColor: brand.page }}>
      <View className="border-b border-court-edge bg-court-page" style={{ paddingTop: insets.top }}>
        <View className="h-[44px] justify-center px-2">
          <Pressable
            onPress={goBack}
            accessibilityRole="button"
            accessibilityLabel="Back to profile"
            hitSlop={{ top: 8, bottom: 8, left: 4, right: 8 }}
            className="z-10 h-11 w-11 items-center justify-center self-start">
            <SymbolView
              name={{ ios: 'chevron.left', android: 'chevron_left', web: 'chevron_left' }}
              size={20}
              tintColor={brand.accent}
              accessibilityElementsHidden
            />
          </Pressable>
          <Text
            accessibilityRole="header"
            pointerEvents="none"
            className="absolute inset-0 text-center text-[17px] font-bold leading-[44px] text-court-ink">
            Edit profile
          </Text>
        </View>
      </View>

      {loading ? (
        <View
          accessibilityLabel="Loading profile"
          className="flex-1 items-center justify-center">
          <ActivityIndicator color={loadingBlue} />
        </View>
      ) : !player ? (
        <View className="flex-1 px-6 pt-10">
          <Text className="text-[17px] font-extrabold text-court-ink">No profile found</Text>
          <Text className="mt-2 text-[15px] leading-6 text-court-muted">
            We couldn&apos;t link your account to a player profile.
          </Text>
        </View>
      ) : (
        <>
          <ScrollView
            ref={scrollRef}
            className="flex-1 bg-court-page"
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="interactive"
            contentContainerStyle={{ paddingHorizontal: 20, paddingTop: 20, paddingBottom: 28 }}>
            <Pressable onPress={changePhoto} disabled={photoSaving || saving} accessibilityRole="button" accessibilityLabel={player.image_url ? 'Change profile photo' : 'Add profile photo'} accessibilityHint="Choose a photo from your library. It saves immediately." accessibilityState={{ busy: photoSaving, disabled: photoSaving || saving }} style={{ padding: 18, borderRadius: 22, backgroundColor: brand.elevated, borderWidth: 1, borderColor: brand.edge, flexDirection: 'row', alignItems: 'center', gap: 14, marginBottom: 24 }}>
              <View style={{ width: 64, height: 64, borderRadius: 20, overflow: 'hidden', backgroundColor: brand.surface, borderWidth: 1, borderColor: brand.edge, alignItems: 'center', justifyContent: 'center' }}>
                {player.image_url ? <Image source={{ uri: player.image_url }} style={{ width: 64, height: 64 }} contentFit="cover" accessibilityLabel={`${name} profile photo`} accessibilityIgnoresInvertColors /> : <Text style={{ color: brand.accent, fontSize: 28, fontWeight: '800' }}>{name.charAt(0)}</Text>}
                {photoSaving && <View style={{ position: 'absolute', inset: 0, backgroundColor: 'rgba(255,255,255,0.7)', alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={loadingBlue} /></View>}
              </View>
              <View style={{ flex: 1, gap: 4 }}>
                <Text numberOfLines={2} style={{ color: brand.premium, fontSize: 18, lineHeight: 22, fontWeight: '800' }}>{name}</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <Ionicons name="images-outline" size={16} color={brand.accent} />
                  <Text style={{ color: brand.accent, fontSize: 13, fontWeight: '600' }}>{photoSaving ? 'Saving photo…' : player.image_url ? 'Change photo' : 'Add photo'}</Text>
                </View>
                <Text style={{ color: brand.muted, fontSize: 12 }}>Photo saves immediately</Text>
              </View>
            </Pressable>

            {completing && missing.length > 0 ? <View style={{ gap: 4, marginBottom: 16 }}>
              <Text accessibilityRole="header" style={{ color: brand.premium, fontSize: 16, fontWeight: '700' }}>Complete your profile</Text>
              <Text style={{ color: brand.muted, fontSize: 13, lineHeight: 19 }}>{missing.join(' · ')}</Text>
            </View> : <Text style={{ color: brand.muted, fontSize: 13, lineHeight: 19, marginBottom: 16 }}>Choose a section to update.</Text>}

            <ProfileSection
              title="Player details"
              icon="person-outline"
              summary={[form.region, playingLevel(form.category)].filter(Boolean).join(' · ') || 'Add your region and playing level'}
              detail={[form.contactNumber, clubName, courtSideLabel(form.courtSide) && `${courtSideLabel(form.courtSide)} court`, playingHandLabel(form.playingHand)].filter(Boolean).join(' · ')}
              expanded={expanded === 'essentials'}
              onPress={() => setExpanded(expanded === 'essentials' ? null : 'essentials')}>
              <ProfileEmailChange key={login.id} email={login.email} userId={login.id} pendingEmail={login.pendingEmail} disabled={saving || photoSaving || proofSaving} onBusyChange={setEmailBusy} onVerified={load} />
              <LiquidField label="Name" value={form.name} error={errors.name} onChangeText={value => patch('name', value)} autoComplete="name" autoCapitalize="words" maxLength={100} />
              <SelectField presentation="dialog" label="Gender" value={form.gender} placeholder="Select gender" options={GENDERS.map(value => ({ label: value, value, icon: value === 'Male' ? 'male' : 'female' }))} onChange={value => patch('gender', value)} />
              <SelectField presentation="dialog" label="Nationality" value={form.nationality} placeholder="Select nationality" options={NATIONALITIES.map(({ label, value, badge }) => ({ label, value, flag: playerCountryFlag(badge) }))} onChange={value => patch('nationality', value)} searchable />
              <LiquidField label="ID / passport number" error={errors.idNumber} invalid={!!errors.idNumber} value={form.idNumber} hint="Only you and authorised staff can access this private detail." onChangeText={value => patch('idNumber', value)} maxLength={50} autoCapitalize="characters" />
              <LiquidField label="Date of birth (YYYY-MM-DD)" hint={suggestedBirthDate ? 'From your South African ID. Check the date before saving.' : undefined} value={form.dateOfBirth} placeholder="YYYY-MM-DD" error={errors.dateOfBirth} invalid={!!errors.dateOfBirth} onChangeText={value => patch('dateOfBirth', formatBirthDateInput(value))} autoComplete="birthdate-full" keyboardType="number-pad" />
              <LiquidField label="Age (calculated)" value={age == null ? '' : String(age)} editable={false} placeholder="Enter your date of birth" hint="Calculated from your date of birth." />
              <Text style={{ color: brand.muted, fontSize: 12 }}>Your date of birth stays private. Your profile shows your age.</Text>
              <LiquidField label="Mobile number" icon="phone.fill" value={form.contactNumber} error={errors.contactNumber} invalid={!!errors.contactNumber} valid={filled(form.contactNumber) && !errors.contactNumber} onChangeText={(value) => patch('contactNumber', value)} keyboardType="phone-pad" autoComplete="tel" textContentType="telephoneNumber" />
              <SelectField presentation="dialog" label="Region" value={form.region} placeholder="Select region" error={errors.region} valid={!!form.region && !errors.region} badge={regionBadge} options={SA_REGIONS.map((region) => ({ label: region, value: region }))} onChange={(value) => patch('region', value)} />
              <SelectField presentation="dialog" label="Playing level" value={playingLevel(form.category)} error={errors.category} valid={!!playingLevel(form.category) && !errors.category} options={categoryOptions} onChange={(value) => patch('category', value)} />
              <SelectField presentation="dialog" label="Court side" value={form.courtSide} valid={!!form.courtSide} options={COURT_SIDE_OPTIONS} onChange={(value) => patch('courtSide', value)} />
              <SelectField presentation="dialog" label="Playing hand" value={form.playingHand} valid={!!form.playingHand} options={PLAYING_HAND_OPTIONS} onChange={(value) => patch('playingHand', value)} />
              <SelectField presentation="dialog" label="Home club" value={form.clubId} error={errors.clubId} valid={clubReady && !errors.clubId} options={clubOptions} searchable emptyLabel="No clubs match that search." onChange={(value) => patch('clubId', value)} />
              {form.clubId === 'Other' && <LiquidField label="Club name" value={form.customClub} error={errors.customClub} invalid={!!errors.customClub} valid={filled(form.customClub) && !errors.customClub} onChangeText={(value) => patch('customClub', value)} autoCapitalize="words" />}
              <LiquidField label="Player team" value={teamName} editable={false} hint="Team assignments are managed by 4M Padel." />
            </ProfileSection>

            <ProfileSection
              title="About & social"
              icon="create-outline"
              summary={form.bio || 'Add a short introduction'}
              detail={[form.racketBrand === 'Other' ? form.customRacketBrand : form.racketBrand, form.instagramLink].filter(Boolean).join(' · ')}
              expanded={expanded === 'about'}
              onPress={() => setExpanded(expanded === 'about' ? null : 'about')}>
              <LiquidField label="About your game" value={form.bio} error={errors.bio} invalid={!!errors.bio} valid={filled(form.bio) && !errors.bio} onChangeText={(value) => patch('bio', value)} multiline autoCapitalize="sentences" autoCorrect />
              <SponsorField label="Sponsors" value={form.sponsors} input={sponsorInput} onInputChange={setSponsorInput} onChange={value => patch('sponsors', value)} />
              <LiquidField label="Instagram" value={form.instagramLink} valid={filled(form.instagramLink)} onChangeText={(value) => patch('instagramLink', value)} autoCapitalize="none" keyboardType="url" />
              <SelectField presentation="dialog" label="Racket brand" value={form.racketBrand} error={errors.racketBrand} valid={racketReady && !errors.racketBrand} options={RACKET_BRANDS.map((name) => ({ label: name, value: name }))} onChange={(value) => patch('racketBrand', value)} />
              {form.racketBrand === 'Other' && <LiquidField label="Racket brand" value={form.customRacketBrand} error={errors.customRacketBrand} invalid={!!errors.customRacketBrand} valid={filled(form.customRacketBrand) && !errors.customRacketBrand} onChangeText={(value) => patch('customRacketBrand', value)} autoCapitalize="words" />}
            </ProfileSection>

            <ProfileSection title="Playtomic Level" icon="tennisball-outline" summary={form.playtomicLevel ? `Playtomic Level ${form.playtomicLevel} · player submitted` : form.playtomicNoProfile ? 'No Playtomic profile or level' : 'Level and screenshot required.'} expanded={expanded === 'playtomic'} onPress={() => setExpanded(expanded === 'playtomic' ? null : 'playtomic')}>
              {!form.playtomicNoProfile && <LiquidField label="Playtomic Level (required)" value={form.playtomicLevel} placeholder="e.g. 3.25" keyboardType="decimal-pad" error={errors.playtomicLevel} invalid={!!errors.playtomicLevel} onChangeText={value => patch('playtomicLevel', value)} />}
              <PlaytomicProofField noProfile={form.playtomicNoProfile} onNoProfileChange={value => { patch('playtomicNoProfile', value); if (value) { patch('playtomicLevel', ''); patch('playtomicProofPath', ''); patch('playtomicExtraction', null); } }} extraction={form.playtomicExtraction} onExtractionDetected={value => patch('playtomicExtraction', value)} playerId={player.id} path={form.playtomicProofPath} level={form.playtomicLevel} disabled={saving || !detailsReady} onChange={value => patch('playtomicProofPath', value)} onLevelDetected={value => patch('playtomicLevel', value)} onBusyChange={setProofSaving} />
            </ProfileSection>

            <ProfileSection title="FIP profile" icon="link-outline" summary="FIP ranking and profile connection" expanded={expanded === 'fip'} onPress={() => setExpanded(expanded === 'fip' ? null : 'fip')}>
              <LinkFipProfile localPlayerId={player.id} localName={name} localGender={player.category} embedded />
            </ProfileSection>
          </ScrollView>

          {dirty && <View
            className="border-t border-court-edge bg-court-page px-5 pt-3"
            style={{ paddingBottom: Math.max(insets.bottom, 16) }}>
            <Text style={{ color: brand.muted, fontSize: 12, textAlign: 'center', marginBottom: 8 }}>Unsaved changes</Text>
            <PressableScale
              onPress={save}
              disabled={saving || emailBusy || photoSaving || proofSaving || !detailsReady}
              accessibilityRole="button"
              accessibilityState={{ busy: saving, disabled: saving || emailBusy || photoSaving || proofSaving || !detailsReady }}
              accessibilityLabel={saveLabel}
              className="h-[52px] flex-row items-center justify-center rounded-[14px] bg-court-action">
              {saving ? <ActivityIndicator color="#FFFFFF" style={{ marginRight: 8 }} /> : null}
              <Text className="text-[13px] font-black uppercase tracking-widest text-white">
                {saving ? 'Saving…' : saveLabel}
              </Text>
            </PressableScale>
          </View>}
        </>
      )}

      <Toast
        key={toast?.id ?? 'idle'}
        message={toast?.message ?? null}
        kind={toast?.kind}
        onDismiss={dismissToast}
      />
    </KeyboardAvoidingView>
  );
}

function ProfileSection({ title, icon, summary, detail, expanded, onPress, children }: {
  title: string;
  icon: keyof typeof Ionicons.glyphMap;
  summary: string;
  detail?: string;
  expanded: boolean;
  onPress: () => void;
  children: React.ReactNode;
}) {
  return <View style={{ backgroundColor: brand.elevated, borderWidth: 1, borderColor: expanded ? brand.accent : brand.edge, borderRadius: 20, marginBottom: 12, overflow: 'hidden' }}>
    <Pressable accessibilityRole="button" accessibilityLabel={`${title}: ${summary.slice(0, 120)}. ${expanded ? 'Collapse' : 'Edit'}`} accessibilityState={{ expanded }} onPress={onPress} style={{ minHeight: 92, padding: 16, flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
      <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: brand.surface, alignItems: 'center', justifyContent: 'center' }}><Ionicons name={icon} size={19} color={brand.accent} /></View>
      <View style={{ flex: 1, gap: 5 }}>
        <Text style={{ color: brand.premium, fontSize: 16, fontWeight: '800' }}>{title}</Text>
        {!expanded && <><Text numberOfLines={2} style={{ color: brand.muted, fontSize: 13, lineHeight: 19 }}>{summary}</Text>{!!detail && <Text numberOfLines={1} style={{ color: brand.faint, fontSize: 12 }}>{detail}</Text>}</>}
      </View>
      <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={18} color={brand.muted} style={{ marginTop: 9 }} />
    </Pressable>
    {expanded && <View style={{ borderTopWidth: 1, borderColor: brand.edge, paddingHorizontal: 16, paddingTop: 18, paddingBottom: 4 }}>{children}</View>}
  </View>;
}
