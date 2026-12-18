import { SymbolView } from 'expo-symbols';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, useWindowDimensions, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { FieldColors, profileColors as brand } from '@/components/field-colors';
import { LiquidField } from '@/components/liquid-field';
import { ObserveReady } from '@/components/observe-ready';
import { PressableScale } from '@/components/pressable-scale';
import { VerifiedEmail } from '@/components/profile-setup';
import { signOut } from '@/lib/auth';
import { homeFeedCache } from '@/lib/home-feed-cache';
import { openLegal } from '@/lib/legal';
import {
  capitalizeProfileName, clearProfileDraft, createPlayerProfile, draftHasDeferredDetails,
  loadProfileDraft, nameFromUser, saveProfileDraft, type SignupDetails,
} from '@/lib/profile';
import { ageFromBirthDate, birthDateError, formatBirthDateInput } from '@/lib/profile-details';
import { supabase } from '@/lib/supabase';
import { birthDateFromSouthAfricanId } from '@/lib/south-african-id';

type Field = Exclude<keyof SignupDetails, 'email'>;
type Errors = Partial<Record<Field | 'idNumber' | 'accepted', string>>;
type SignupForm = Omit<SignupDetails, 'dateOfBirth'> & { dateOfBirth: string | null; idNumber: string };
const emptyDetails: SignupForm = { firstName: '', lastName: '', dateOfBirth: null, contactNumber: '', email: '', idNumber: '' };
const appleRelayConflict = 'Use your existing 4M Padel sign-in or contact support for help setting up your profile.';

export default function CompleteProfileScreen() {
  const insets = useSafeAreaInsets();
  const { width, fontScale } = useWindowDimensions();
  const router = useRouter();
  const { after } = useLocalSearchParams<{ after?: string }>();
  const finishingFromHome = after === 'profile';
  const [details, setDetails] = useState(emptyDetails);
  const dateOfBirth = details.dateOfBirth ?? birthDateFromSouthAfricanId(details.idNumber) ?? '';
  const [accepted, setAccepted] = useState(false);
  const [accountId, setAccountId] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState('');
  const draft = useRef<Awaited<ReturnType<typeof loadProfileDraft>>>(null);
  const lock = useRef(false);
  const firstName = useRef<TextInput>(null);
  const lastName = useRef<TextInput>(null);
  const idNumber = useRef<TextInput>(null);
  const birthDate = useRef<TextInput>(null);
  const contact = useRef<TextInput>(null);

  useEffect(() => {
    let current = true;
    void (async () => {
      try {
        const { data, error } = await supabase.auth.getUser();
        const user = data.user;
        if (error || !user?.email) throw new Error('Sign in again to save your details.');
        const existing = await loadProfileDraft(user.email).catch(() => null);
        if (!current) return;
        const names = nameFromUser(user);
        draft.current = existing;
        setAccountId(user.id);
        setDetails({
          email: user.email,
          firstName: capitalizeProfileName(existing?.firstName || names.firstName),
          lastName: capitalizeProfileName(existing?.lastName || names.lastName),
          dateOfBirth: formatBirthDateInput(existing?.dateOfBirth || '') || null,
          idNumber: existing?.idNumber || '',
          contactNumber: existing?.contactNumber || '',
        });
        setAccepted(existing?.accepted === true);
      } catch (error) {
        if (current) setFormError(error instanceof Error ? error.message : 'Your details could not be loaded.');
      } finally {
        if (current) setLoading(false);
      }
    })();
    return () => { current = false; };
  }, []);

  function change(field: Field, value: string) {
    setDetails(previous => ({ ...previous, [field]: value }));
    setErrors(previous => ({ ...previous, [field]: undefined }));
  }

  function changeIdNumber(value: string) {
    setDetails(previous => ({ ...previous, idNumber: value, dateOfBirth: previous.dateOfBirth || null }));
    setErrors(previous => ({ ...previous, idNumber: undefined, dateOfBirth: undefined }));
  }

  async function exit(useExistingAccount = false) {
    if (lock.current) return;
    lock.current = true;
    setSaving(true);
    try {
      if (details.email) await saveProfileDraft({ ...draft.current, ...details, dateOfBirth: details.dateOfBirth ?? '', accepted });
      if (finishingFromHome && !useExistingAccount && router.canGoBack()) {
        router.back();
      } else {
        await signOut();
        router.replace(useExistingAccount ? { pathname: '/(auth)/sign-in', params: { intent: 'existing-profile' } } : '/(auth)/sign-in');
      }
    } catch {
      setFormError('Your draft could not be saved securely. Please try again.');
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }

  async function save() {
    if (lock.current || !details.email) return;
    const next: Errors = {};
    if (!details.firstName.trim()) next.firstName = 'Enter your first name.';
    if (!details.lastName.trim()) next.lastName = 'Enter your surname.';
    if (!details.idNumber.trim()) next.idNumber = 'Enter your ID or passport number.';
    const birthIssue = birthDateError(dateOfBirth);
    if (birthIssue) next.dateOfBirth = birthIssue;
    if (!details.contactNumber.trim()) next.contactNumber = 'Enter your mobile number.';
    if (!accepted) next.accepted = 'Accept the Terms and Privacy Policy to continue.';
    setErrors(next);
    setFormError('');
    if (Object.keys(next).length) {
      if (next.firstName) firstName.current?.focus();
      else if (next.lastName) lastName.current?.focus();
      else if (next.idNumber) idNumber.current?.focus();
      else if (next.dateOfBirth) birthDate.current?.focus();
      else if (next.contactNumber) contact.current?.focus();
      return;
    }
    lock.current = true;
    setSaving(true);
    try {
      await createPlayerProfile({ ...details, dateOfBirth }, details.idNumber);
      homeFeedCache.invalidate(['profile:', 'profile-completion:']);
      if (!draftHasDeferredDetails({ ...draft.current, idNumber: '' })) await clearProfileDraft(details.email).catch(() => {});
      router.replace(finishingFromHome ? { pathname: '/edit-profile', params: { complete: '1' } } : '/(tabs)');
    } catch (error) {
      const message = (error as { message?: string } | null)?.message;
      setFormError(message || 'Your details could not be saved. Please try again.');
    } finally {
      lock.current = false;
      setSaving(false);
    }
  }

  const age = ageFromBirthDate(dateOfBirth);
  const compact = width < 360 || fontScale >= 1.35;
  const appleRelay = details.email.toLowerCase().endsWith('@privaterelay.appleid.com');
  const conflict = appleRelay && formError === appleRelayConflict;
  return (
    <FieldColors.Provider value={brand}>
      <ObserveReady ready={!loading} />
      <KeyboardAvoidingView behavior={Platform.OS === 'android' ? 'height' : 'padding'} style={{ flex: 1, backgroundColor: brand.page, paddingTop: insets.top }}>
        <View className="px-7">
          <Pressable onPress={() => void exit()} disabled={saving || loading} accessibilityRole="button" accessibilityLabel="Save and exit" className="min-h-11 flex-row items-center self-start">
            <SymbolView name="chevron.left" size={18} tintColor={brand.muted} accessibilityElementsHidden />
            <Text className="ml-1 text-[15px] font-semibold text-court-muted">Save and exit</Text>
          </Pressable>
        </View>
        {loading ? <ActivityIndicator color={brand.accent} accessibilityLabel="Loading your details" style={{ marginTop: 28 }} /> : <>
          <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled" keyboardDismissMode="interactive" contentContainerStyle={{ paddingHorizontal: 28, paddingTop: 16, paddingBottom: 20 }}>
            <Text accessibilityRole="header" className="mb-2 font-extrabold text-court-ink" style={{ fontSize: 28, lineHeight: 34 }}>Your details</Text>
            <Text className="mb-5 text-court-muted" style={{ fontSize: 15, lineHeight: 22 }}>Add a few details to set up your player profile.</Text>
            {details.email ? <>
              <VerifiedEmail email={details.email} />
              <View style={{ flexDirection: compact ? 'column' : 'row', columnGap: 12 }}>
                <View style={{ flex: compact ? undefined : 1 }}>
                  <LiquidField ref={firstName} label="First name" icon="person.fill" value={details.firstName} error={errors.firstName} invalid={!!errors.firstName} onChangeText={value => change('firstName', capitalizeProfileName(value))} autoCapitalize="words" autoComplete="given-name" textContentType="givenName" returnKeyType="next" onSubmitEditing={() => lastName.current?.focus()} />
                </View>
                <View style={{ flex: compact ? undefined : 1 }}>
                  <LiquidField ref={lastName} label="Surname" icon="person.fill" value={details.lastName} error={errors.lastName} invalid={!!errors.lastName} onChangeText={value => change('lastName', capitalizeProfileName(value))} autoCapitalize="words" autoComplete="family-name" textContentType="familyName" returnKeyType="next" onSubmitEditing={() => idNumber.current?.focus()} />
                </View>
              </View>
              <LiquidField ref={idNumber} label="ID or passport number" error={errors.idNumber} invalid={!!errors.idNumber} value={details.idNumber} hint="A South African ID fills in your date of birth." onChangeText={changeIdNumber} autoComplete="off" autoCapitalize="characters" autoCorrect={false} spellCheck={false} maxLength={50} returnKeyType="next" onSubmitEditing={() => birthDate.current?.focus()} />
              <View style={{ flexDirection: compact ? 'column' : 'row', columnGap: 12 }}>
                <View style={{ flex: compact ? undefined : 2 }}>
                  <LiquidField ref={birthDate} label="Date of birth" value={dateOfBirth} placeholder="YYYY-MM-DD" error={errors.dateOfBirth} invalid={!!errors.dateOfBirth} onChangeText={value => change('dateOfBirth', formatBirthDateInput(value))} autoComplete="birthdate-full" keyboardType="number-pad" />
                </View>
                <View style={{ flex: compact ? undefined : 1 }}>
                  <LiquidField label="Age" value={age == null ? '' : String(age)} placeholder="—" editable={false} accessibilityHint="Calculated from your date of birth" />
                </View>
              </View>
              <LiquidField ref={contact} label="Mobile number" icon="phone.fill" value={details.contactNumber} error={errors.contactNumber} invalid={!!errors.contactNumber} onChangeText={value => change('contactNumber', value)} keyboardType="phone-pad" autoComplete="tel" textContentType="telephoneNumber" />
            </> : null}
            {!!formError && <Text accessibilityRole="alert" className="mt-3 text-[14px] leading-5 text-court-danger">{conflict ? 'A profile already uses this name. Use your usual sign-in to open it.' : formError}</Text>}
            {appleRelay && <Pressable accessibilityRole="button" disabled={saving} onPress={() => void exit(true)} className="mt-2 min-h-11 justify-center"><Text className="font-semibold text-court-accent">{conflict ? 'Use existing sign-in' : 'Sign in to an existing profile'}</Text></Pressable>}
            {conflict && accountId && Platform.OS === 'ios' ? <Pressable accessibilityRole="button" disabled={saving} onPress={() => router.push({ pathname: '/delete-account', params: { accountId } })} className="min-h-11 justify-center"><Text className="text-court-muted">Remove this unfinished Apple sign-in so you can link Apple to an existing profile</Text></Pressable> : null}
          </ScrollView>
          {details.email ? <View className="gap-2 px-7 pt-2" style={{ flexShrink: 0, paddingBottom: insets.bottom + 16 }}>
            <View className="flex-row items-center gap-2">
              <Pressable accessibilityRole="checkbox" accessibilityLabel="I agree to the Terms and Privacy Policy" accessibilityState={{ checked: accepted }} onPress={() => { setAccepted(value => !value); setErrors(previous => ({ ...previous, accepted: undefined })); }} className="min-h-11 min-w-11 items-center justify-center">
                <View style={{ width: 22, height: 22, borderWidth: 1, borderRadius: 5, borderColor: errors.accepted ? brand.danger : brand.accent, backgroundColor: accepted ? brand.accent : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                  {accepted && <SymbolView name="checkmark" size={13} tintColor="#FFFFFF" accessibilityElementsHidden />}
                </View>
              </Pressable>
              <Text className="flex-1 text-[14px] leading-5 text-court-ink">
                I agree to the <Text accessibilityRole="link" onPress={() => openLegal('terms')} style={{ color: brand.accent }}>Terms</Text> and <Text accessibilityRole="link" onPress={() => openLegal('privacy')} style={{ color: brand.accent }}>Privacy Policy</Text>.
              </Text>
            </View>
            {!!errors.accepted && <Text accessibilityRole="alert" className="text-[13px] leading-5 text-court-danger">{errors.accepted}</Text>}
            <PressableScale onPress={save} disabled={saving} accessibilityRole="button" accessibilityLabel="Continue" accessibilityState={{ busy: saving, disabled: saving }} className="min-h-[52px] items-center justify-center rounded-[14px] bg-court-action">
              <Text className="text-base font-bold text-white">{saving ? 'Saving details…' : 'Continue'}</Text>
            </PressableScale>
          </View> : null}
        </>}
      </KeyboardAvoidingView>
    </FieldColors.Provider>
  );
}
