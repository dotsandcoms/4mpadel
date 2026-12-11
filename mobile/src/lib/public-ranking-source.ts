// Expo embeds the existing public ranking cutover flag at build time.
export const rankedInPublicRankingsEnabled = process.env.EXPO_PUBLIC_RANKEDIN_RANKINGS !== 'false';
