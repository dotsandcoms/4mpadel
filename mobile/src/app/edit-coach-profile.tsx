import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import type { ImagePickerAsset } from 'expo-image-picker';
import { Stack, useRouter } from 'expo-router';
import { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  type TextInputProps,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CoachPortrait } from '@/components/coach-portrait';
import { useCoachProfile } from '@/components/coach-profile-provider';
import { saveOwnCoachProfile, type CoachProfileChanges, type OwnCoachProfile } from '@/lib/coach-profile-editor';
import { fetchClubs, type Club } from '@/lib/clubs';
import { COACH_INSTAGRAM_PREFIX, coachGalleryPhotoUrl, coachInstagramField, coachInstagramUrl, coachPhoneUrl, coachVenues, coachWebsiteField, coachWebsiteFieldValue, coachWebsiteUrl } from '@/lib/coaches';
import { MAX_PLAYER_GALLERY_PHOTOS, pickCoachGalleryPhotos, pickCoachPhoto, uploadCoachGalleryPhoto, uploadCoachPhoto } from '@/lib/profile-photos';
import { lightBrand as brand, loadingBlue } from '@/theme/tokens';

const FIELDS = [
  { key: 'bio', label: 'Coaching bio', maxLength: 4000, multiline: true },
  { key: 'city', label: 'City', maxLength: 120 },
  { key: 'contact_number', label: 'Contact number', maxLength: 40, keyboardType: 'phone-pad' },
  { key: 'website_link', label: 'Website', placeholder: 'example.co.za', maxLength: 2048, keyboardType: 'url' },
  { key: 'instagram_link', label: 'Instagram', placeholder: 'username', maxLength: 2048, keyboardType: 'default' },
] as const satisfies readonly ({
  key: keyof CoachProfileChanges;
  label: string;
} & Pick<TextInputProps, 'maxLength' | 'keyboardType' | 'multiline' | 'placeholder'>)[];

type ProfileField = (typeof FIELDS)[number]['key'];
type Details = Record<ProfileField, string>;
const fieldStyle = 'min-h-12 rounded-xl border border-court-edge bg-court-surface px-4 py-3 text-[15px] text-court-ink';

function detailsFor(coach: OwnCoachProfile): Details {
  return {
    bio: coach.bio ?? '',
    city: coach.city ?? '',
    contact_number: coach.contact_number ?? '',
    website_link: coachWebsiteUrl(coach.website_link) ?? coach.website_link ?? '',
    instagram_link: coachInstagramField(coach.instagram_link),
  };
}

function CoachingClubs({
  selected,
  onChange,
  disabled,
}: {
  selected: string[];
  onChange: (clubs: string[]) => void;
  disabled: boolean;
}) {
  const [directory, setDirectory] = useState<Club[]>([]);
  const [query, setQuery] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void fetchClubs(controller.signal).then(clubs => {
      if (!controller.signal.aborted) setDirectory(clubs);
    }).catch(() => { /* Coaches can still enter their club names. */ });
    return () => controller.abort();
  }, []);

  const name = query.trim();
  const search = name.toLowerCase();
  const selectedKeys = new Set(selected.map(club => club.toLowerCase()));
  const options = search ? directory
    .filter(club => club.name.toLowerCase().includes(search) && !selectedKeys.has(club.name.toLowerCase()))
    .slice(0, 5) : [];
  const addCustom = Boolean(search && !selectedKeys.has(search) &&
    !directory.some(club => club.name.toLowerCase() === search) && !/[·|\n\r]/.test(name));

  function addClub(club: string) {
    if (disabled || selected.length >= 3 || selectedKeys.has(club.toLowerCase())) return;
    onChange([...selected, club]);
    setQuery('');
  }

  return (
    <View className="gap-2">
      <Text className="text-sm font-bold text-court-ink">Coaching clubs</Text>
      {selected.length ? (
        <View className="flex-row flex-wrap gap-2">
          {selected.map(club => (
            <Pressable
              key={club}
              accessibilityRole="button"
              accessibilityLabel={'Remove ' + club}
              disabled={disabled}
              onPress={() => onChange(selected.filter(value => value !== club))}
              className="min-h-11 justify-center rounded-xl bg-court-elevated px-3 py-2">
              <Text className="text-sm font-semibold text-court-ink">{club}  ×</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      {selected.length < 3 ? (
        <>
          <TextInput
            accessibilityLabel="Find a coaching club"
            autoCapitalize="words"
            className={fieldStyle}
            editable={!disabled}
            maxLength={120}
            onChangeText={setQuery}
            placeholder="Find a club by name"
            placeholderTextColor={brand.placeholder}
            returnKeyType="done"
            value={query}
            onSubmitEditing={() => {
              const exact = options.find(club => club.name.toLowerCase() === search);
              if (exact) addClub(exact.name);
              else if (addCustom) addClub(name);
            }}
          />
          {options.map(club => (
            <Pressable
              key={club.id}
              disabled={disabled}
              accessibilityRole="button"
              onPress={() => addClub(club.name)}
              className="min-h-11 justify-center rounded-xl border border-court-edge bg-court-surface px-4 py-2">
              <Text className="text-sm font-semibold text-court-ink">{club.name}</Text>
              {club.city ? <Text className="text-xs text-court-muted">{club.city}</Text> : null}
            </Pressable>
          ))}
          {addCustom ? (
            <Pressable
              disabled={disabled}
              accessibilityRole="button"
              onPress={() => addClub(name)}
              className="min-h-11 justify-center px-2 py-2">
              <Text className="text-sm font-bold text-court-accent">Add {name}</Text>
            </Pressable>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

function CoachEditor({ coach }: { coach: OwnCoachProfile }) {
  const router = useRouter();
  const { acceptSavedProfile } = useCoachProfile();
  const insets = useSafeAreaInsets();
  const [original] = useState(() => detailsFor(coach));
  const [originalClubs] = useState(() => [...new Set(coach.coaching_location?.includes(' · ')
    ? coach.coaching_location.split(' · ').map(club => club.trim()).filter(Boolean)
    : coachVenues(coach.coaching_location))]);
  const [details, setDetails] = useState(original);
  const [clubs, setClubs] = useState(originalClubs);
  const [photo, setPhoto] = useState<ImagePickerAsset | null>(null);
  const uploadedPhoto = useRef<string | null>(null);
  const uploadedGallery = useRef(new Map<string, string>());
  const [galleryToRemove, setGalleryToRemove] = useState<string[]>([]);
  const [galleryToAdd, setGalleryToAdd] = useState<ImagePickerAsset[]>([]);
  const action = useRef(false);
  const mounted = useRef(true);
  const [saving, setSaving] = useState(false);
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState('');
  const someFieldChanged = FIELDS.some(({ key }) => original[key].trim() !== details[key].trim());
  const clubsChanged = clubs.join(' · ') !== originalClubs.join(' · ');
  const savedGallery = coach.gallery_photo_paths?.filter(path => !galleryToRemove.includes(path)) ?? [];
  const openGallerySlots = MAX_PLAYER_GALLERY_PHOTOS - savedGallery.length - galleryToAdd.length;
  const dirty = Boolean(photo || someFieldChanged || clubsChanged || galleryToAdd.length || galleryToRemove.length);
  const busy = saving || picking;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  async function choosePhoto(gallery = false) {
    if (action.current || (gallery && openGallerySlots < 1)) return;
    action.current = true;
    setPicking(true);
    setError('');
    try {
      if (gallery) {
        const assets = await pickCoachGalleryPhotos(openGallerySlots);
        if (mounted.current) setGalleryToAdd(current => {
          const unique = new Map([...current, ...assets].map(asset => [asset.uri, asset]));
          return [...unique.values()].slice(0, MAX_PLAYER_GALLERY_PHOTOS - savedGallery.length);
        });
      } else {
        const asset = await pickCoachPhoto();
        if (asset && mounted.current) {
          uploadedPhoto.current = null;
          setPhoto(asset);
        }
      }
    } catch {
      if (mounted.current) setError('Couldn’t open your photo library. Try again.');
    } finally {
      action.current = false;
      if (mounted.current) setPicking(false);
    }
  }

  async function save() {
    if (action.current || !dirty) return;
    Keyboard.dismiss();
    setError('');
    const changes: CoachProfileChanges = {};
    for (const field of FIELDS) {
      const value = details[field.key].trim();
      if (value === original[field.key].trim()) continue;
      if (value && field.key === 'contact_number' &&
        (!/^[+0-9 .()-]+$/.test(value) || !coachPhoneUrl(value))) {
        setError('Enter a valid contact number.');
        return;
      }
      const normalized = field.key === 'instagram_link' ? coachInstagramUrl(value)
        : field.key === 'website_link' ? coachWebsiteUrl(value) : value;
      if (value && !normalized) {
        setError(field.key === 'instagram_link'
          ? 'Enter an Instagram username or a link to the profile.'
          : 'Enter a valid ' + field.label.toLowerCase() + ' link.');
        return;
      }
      changes[field.key] = normalized || null;
    }
    if (clubsChanged) changes.coaching_location = clubs.join(' · ') || null;

    action.current = true;
    setSaving(true);
    try {
      if (photo) {
        uploadedPhoto.current ??= await uploadCoachPhoto(coach.player_id, photo);
        changes.profile_pic_url = uploadedPhoto.current;
      }
      const newGalleryPaths: string[] = [];
      for (const asset of galleryToAdd) {
        let path = uploadedGallery.current.get(asset.uri);
        if (!path) {
          path = await uploadCoachGalleryPhoto(coach.player_id, asset);
          uploadedGallery.current.set(asset.uri, path);
        }
        newGalleryPaths.push(path);
      }
      const saved = await saveOwnCoachProfile(coach.id, changes, { add: newGalleryPaths, remove: galleryToRemove });
      if (!mounted.current) return;
      acceptSavedProfile(saved);
      if (router.canGoBack()) router.back();
      else router.replace('/(tabs)/profile');
    } catch {
      if (mounted.current) setError('Couldn’t save your coach profile. Your edits are still here. Try again.');
    } finally {
      action.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  return (
    <KeyboardAvoidingView
      className="flex-1 bg-court-page"
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={insets.top + 44}>
      <ScrollView
        contentContainerStyle={{ gap: 20, padding: 20, paddingBottom: 28 }}
        keyboardShouldPersistTaps="handled">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Change coach photo"
          disabled={busy}
          onPress={() => choosePhoto()}
          className="flex-row items-center gap-4 rounded-2xl border border-court-edge bg-court-surface p-4">
          {photo ? (
            <Image source={photo.uri} contentFit="cover" style={{ width: 60, height: 60, borderRadius: 30 }} />
          ) : <CoachPortrait coach={coach} size={60} />}
          <View className="flex-1">
            <Text className="text-[15px] font-bold text-court-ink">Change coach photo</Text>
            <Text className="mt-0.5 text-sm text-court-muted">{picking ? 'Opening photo library…' : 'Choose a photo'}</Text>
          </View>
        </Pressable>

        {Array.isArray(coach.gallery_photo_paths) ? (
          <View className="gap-3 rounded-2xl border border-court-edge bg-court-surface p-4">
            <Text accessibilityRole="header" className="text-[15px] font-bold text-court-ink">Profile gallery</Text>
            {savedGallery.length + galleryToAdd.length > 0 ? (
              <View className="flex-row flex-wrap gap-3">
                {[
                  ...savedGallery.map(path => ({
                    key: path, uri: coachGalleryPhotoUrl(path),
                    remove: () => setGalleryToRemove(current => [...current, path]),
                  })),
                  ...galleryToAdd.map(asset => ({
                    key: asset.uri, uri: asset.uri,
                    remove: () => setGalleryToAdd(current => current.filter(item => item.uri !== asset.uri)),
                  })),
                ].map(({ key, uri, remove }, index) => (
                  <View key={key} className="items-center">
                    <Image source={uri} contentFit="cover" style={{ width: 70, height: 70, borderRadius: 10 }} />
                    <Pressable accessibilityRole="button" accessibilityLabel={'Remove photo ' + (index + 1)}
                      disabled={busy} onPress={remove} className="min-h-11 justify-center px-1">
                      <Text className="text-xs font-semibold text-court-muted">Remove</Text>
                    </Pressable>
                  </View>
                ))}
              </View>
            ) : null}
            <Pressable accessibilityRole="button" disabled={busy || openGallerySlots < 1}
              accessibilityState={{ disabled: busy || openGallerySlots < 1 }}
              onPress={() => choosePhoto(true)}
              className="min-h-11 items-center justify-center rounded-xl bg-court-page px-4">
              <Text className="text-sm font-bold text-court-accent">
                {openGallerySlots > 0 ? 'Add photos' : 'Gallery is full'}
              </Text>
            </Pressable>
          </View>
        ) : null}

        {FIELDS.map(field => {
          const instagram = field.key === 'instagram_link';
          const website = field.key === 'website_link' ? coachWebsiteField(details.website_link) : null;
          const prefix = website?.prefix || (instagram && !details.instagram_link.includes('://') ? COACH_INSTAGRAM_PREFIX : '');
          return (
            <View key={field.key} className="gap-2">
              <Text className="text-sm font-bold text-court-ink">{field.label}</Text>
              <View className={instagram || website ? 'flex-row items-center rounded-xl border border-court-edge bg-court-surface px-4' : undefined}>
                {instagram ? <Ionicons name="logo-instagram" size={20} color={brand.accent} style={{ marginRight: 12 }} accessible={false} /> : null}
                {prefix ? (
                  <Text accessible={false} numberOfLines={1} className={instagram ? 'shrink text-sm text-court-muted' : 'shrink text-[15px] text-court-muted'}>
                    {prefix}
                  </Text>
                ) : null}
                <TextInput
                  accessibilityLabel={field.label}
                  accessibilityHint={instagram ? 'Enter a username or paste an Instagram profile link.' : website ? 'Enter the rest of the address or paste a full URL.' : undefined}
                  autoCapitalize={'keyboardType' in field ? 'none' : 'sentences'}
                  autoCorrect={!('keyboardType' in field)}
                  className={instagram || website ? 'min-h-12 min-w-[60px] flex-1 py-3 text-[15px] text-court-ink' : fieldStyle}
                  editable={!busy}
                  keyboardType={'keyboardType' in field ? field.keyboardType : 'default'}
                  maxLength={field.maxLength - (website?.prefix.length ?? 0)}
                  placeholder={'placeholder' in field ? field.placeholder : undefined}
                  placeholderTextColor={brand.placeholder}
                  multiline={'multiline' in field}
                  onChangeText={value => setDetails(current => ({
                    ...current,
                    [field.key]: instagram ? coachInstagramField(value) : website ? coachWebsiteFieldValue(value, website.prefix) : value,
                  }))}
                  style={'multiline' in field ? { minHeight: 112, textAlignVertical: 'top' } : undefined}
                  value={website?.suffix ?? details[field.key]}
                />
              </View>
              {field.key === 'city' ? <CoachingClubs disabled={busy} selected={clubs} onChange={setClubs} /> : null}
            </View>
          );
        })}
      </ScrollView>
      <View className="gap-2 border-t border-court-edge bg-court-page px-5 pt-3" style={{ paddingBottom: Math.max(insets.bottom, 12) }}>
        {error ? <Text accessibilityRole="alert" accessibilityLiveRegion="polite" className="text-sm" style={{ color: brand.danger }}>{error}</Text> : null}
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ busy: saving, disabled: busy || !dirty }}
          disabled={busy || !dirty}
          onPress={save}
          className="min-h-12 items-center justify-center rounded-xl bg-court-accent px-4 py-3"
          style={{ opacity: busy || !dirty ? 0.55 : 1 }}>
          <Text className="text-center text-[15px] font-bold text-white">{saving ? 'Saving…' : 'Save changes'}</Text>
        </Pressable>
      </View>
    </KeyboardAvoidingView>
  );
}

export default function EditCoachProfileScreen() {
  const { coach, loading } = useCoachProfile();
  return (
    <>
      <Stack.Screen options={{
        headerShown: true,
        title: 'Edit coach profile',
        headerBackButtonDisplayMode: 'minimal',
        headerTintColor: brand.premium,
        headerStyle: { backgroundColor: brand.page },
        headerShadowVisible: false,
      }} />
      {coach ? <CoachEditor coach={coach} key={coach.id} /> : (
        <View className="flex-1 items-center justify-center bg-court-page px-6">
          {loading ? <ActivityIndicator accessibilityLabel="Loading coach profile" color={loadingBlue} /> : (
            <Text className="text-center text-[15px] text-court-muted">You don’t have an approved coach profile linked to this account.</Text>
          )}
        </View>
      )}
    </>
  );
}
