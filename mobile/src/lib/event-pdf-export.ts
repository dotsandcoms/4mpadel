import { Asset } from 'expo-asset';
import { File, Paths } from 'expo-file-system';
import { Platform } from 'react-native';
import { EncodingType, StorageAccessFramework } from 'expo-file-system/legacy';
import * as Print from 'expo-print';
import * as Sharing from 'expo-sharing';

export async function read4mPdfLogo(): Promise<string | null> {
  try {
    const [logo] = await Asset.loadAsync(require('@/assets/images/4m-logo.png'));
    if (Platform.OS === 'web') return logo.uri;
    if (logo.localUri) return `data:image/png;base64,${await new File(logo.localUri).base64()}`;
  } catch {
    // Keep the export available if the logo could not be loaded.
  }
  return null;
}

export async function exportEventPdf(
  html: string,
  eventName: string,
  document: 'players' | 'draw' = 'players',
  pageSize?: { width: number; height: number },
) {
  if (Platform.OS === 'web') { await Print.printAsync({ html }); return; }
  const draw = document === 'draw';
  const saveToFolder = draw && Platform.OS === 'android';
  const margin = pageSize ? 0 : 28;
  const options = {
    html,
    width: pageSize?.width ?? (draw ? 841.89 : 595.28),
    height: pageSize?.height ?? (draw ? 595.28 : 841.89),
    margins: { top: margin, bottom: margin, left: margin, right: margin },
  };
  const safeName = eventName.normalize('NFKD').replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 100) || 'SAPA-event';
  if (saveToFolder) {
    const folder = await StorageAccessFramework.requestDirectoryPermissionsAsync();
    if (!folder.granted) return;
    const { base64 } = await Print.printToFileAsync({ ...options, base64: true });
    if (!base64) throw new Error('The draw PDF could not be generated.');
    const file = await StorageAccessFramework.createFileAsync(folder.directoryUri, `${safeName}-draw`, 'application/pdf');
    try {
      await StorageAccessFramework.writeAsStringAsync(file, base64, { encoding: EncodingType.Base64 });
    } catch (error) {
      await StorageAccessFramework.deleteAsync(file, { idempotent: true }).catch(() => {});
      throw error;
    }
    return;
  }
  if (!await Sharing.isAvailableAsync()) throw new Error('File saving is unavailable on this device.');
  const { uri } = await Print.printToFileAsync(options);
  const pdf = new File(Paths.cache, `${safeName}-${document}.pdf`);
  if (pdf.exists) pdf.delete();
  new File(uri).move(pdf);
  await Sharing.shareAsync(pdf.uri, { mimeType: 'application/pdf', UTI: 'com.adobe.pdf', dialogTitle: draw ? 'Save full draw' : 'Save player list' });
}
