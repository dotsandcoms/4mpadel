const {
  stagingAppId, stagingScheme, stagingSlug, stagingDevicePushBuild,
} = require('./staging-device-push-config.cjs');

const productionOnlyPlugins = new Set([
  './plugins/with-display-name', '@react-native-firebase/app', '@react-native-firebase/analytics',
  'expo-apple-authentication', '@react-native-google-signin/google-signin', '@bacons/apple-targets',
]);

function stagingVariant(config, scope) {
  const { googleServicesFile: iosFirebase, associatedDomains, entitlements, ...ios } = config.ios;
  const { CFBundleURLTypes, NSSupportsLiveActivities, ...infoPlist } = ios.infoPlist;
  const { googleServicesFile: androidFirebase, intentFilters, ...android } = config.android;
  return {
    ...config,
    name: '4M Padel Staging',
    slug: stagingSlug,
    scheme: stagingScheme,
    updates: { enabled: false },
    ios: {
      ...ios,
      bundleIdentifier: stagingAppId,
      infoPlist: { ...infoPlist, CFBundleDisplayName: '4M Padel Staging' },
    },
    android: { ...android, package: stagingAppId },
    plugins: config.plugins.filter(plugin => !productionOnlyPlugins.has(Array.isArray(plugin) ? plugin[0] : plugin))
      .map(plugin => Array.isArray(plugin) && plugin[0] === 'expo-notifications'
        ? [plugin[0], { ...plugin[1], mode: 'production' }] : plugin),
    extra: { router: config.extra?.router ?? {}, eas: { projectId: scope.expoProjectId }, stagingDevicePush: scope },
  };
}

module.exports = ({ config }) => {
  const staging = stagingDevicePushBuild(process.env);
  const mapsKey = process.env.EXPO_PUBLIC_GOOGLE_MAPS_ANDROID_API_KEY?.trim();
  // Apple targets read this config during prebuild, before EAS stamps the host
  // plist. Give the widgets/watch targets the same remotely assigned build.
  const iosBuildNumber = process.env.EAS_BUILD_IOS_BUILD_NUMBER?.trim();
  const sentryProject = process.env.SENTRY_PROJECT?.trim();
  const sentryOrg = process.env.SENTRY_ORG?.trim();
  // Credentials are only available during upload. Native config must match between EAS CLI and worker.
  const sentryPlugin = sentryProject && sentryOrg ? [
    ['@sentry/react-native/expo', {
      organization: sentryOrg, project: sentryProject,
      ...(process.env.SENTRY_URL ? { url: process.env.SENTRY_URL } : {}),
    }],
  ] : [];
  if (staging) {
    const variant = stagingVariant(config, staging);
    return { ...variant, ios: { ...variant.ios, ...(iosBuildNumber ? { buildNumber: iosBuildNumber } : {}) } };
  }
  return {
    ...config,
    plugins: [...(config.plugins || []), ...sentryPlugin],
    ios: {
      ...config.ios,
      ...(iosBuildNumber ? { buildNumber: iosBuildNumber } : {}),
    },
    android: {
      ...config.android,
      ...(mapsKey ? {
        config: {
          ...config.android?.config,
          googleMaps: { apiKey: mapsKey },
        },
      } : {}),
    },
  };
};
