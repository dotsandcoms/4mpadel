import { randomUUID } from 'expo-crypto';
import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat, type ImageRef } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { Platform } from 'react-native';
import { supabase } from './supabase';

type ProfileImage = 'logo' | 'cover';

export async function chooseOrganisationImage() {
  const picked = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1 });
  return picked.canceled ? null : picked.assets[0];
}

export async function chooseOrganisationEventImage(organisationId: string) {
  const asset = await chooseOrganisationImage();
  return asset ? uploadOrganisationImage(organisationId, asset) : null;
}

export function uploadOrganisationProfileImage(organisationId: string, image: ProfileImage, asset: ImagePicker.ImagePickerAsset) {
  return uploadOrganisationImage(organisationId, asset, image);
}

async function uploadOrganisationImage(organisationId: string, asset: ImagePicker.ImagePickerAsset, profileImage?: ProfileImage) {
  const context = ImageManipulator.manipulate(asset.uri);
  let rendered: ImageRef | undefined;
  let file: File | undefined;
  try {
    const edge = profileImage === 'logo' ? 768 : 1600;
    if (Math.max(asset.width, asset.height) > edge) context.resize(asset.width >= asset.height ? { width: edge } : { height: edge });
    const png = profileImage === 'logo';
    rendered = await context.renderAsync();
    const photo = await rendered.saveAsync({ format: png ? SaveFormat.PNG : SaveFormat.JPEG, compress: 0.8 });
    if (Platform.OS !== 'web') file = new File(photo.uri);
    const bytes = file ? await file.arrayBuffer() : await (await fetch(photo.uri)).arrayBuffer();
    if (!bytes.byteLength || bytes.byteLength > 5 * 1024 * 1024) throw new Error('Choose a smaller image.');
    const storage = supabase.storage.from(profileImage ? 'profile-pics' : 'event-covers');
    const filename = (profileImage || 'cover') + '_' + randomUUID().replace(/-/g, '') + (png ? '.png' : '.jpg');
    const path = (profileImage ? 'organisations/' : 'drafts/') + organisationId + '/' + filename;
    const { error } = await storage.upload(path, bytes, {
      contentType: png ? 'image/png' : 'image/jpeg', upsert: false, cacheControl: '3600',
    });
    if (error) throw new Error('The image couldn’t upload. Please try again.');
    return storage.getPublicUrl(path).data.publicUrl;
  } finally {
    context.release();
    rendered?.release();
    try { if (file?.exists) file.delete(); } catch { /* The OS manages its image cache. */ }
  }
}
