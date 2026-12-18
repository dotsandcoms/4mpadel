module.exports = {
  type: 'watch', name: 'FourMWatch', displayName: '4M Padel',
  bundleIdentifier: '.watchkitapp', deploymentTarget: '10.0',
  icon: '../../assets/images/icon.png',
  images: {
    FourMLogo: '../../assets/images/4m-logo.png',
    PadelHero: '../../assets/images/calendar-hero.png',
  },
  frameworks: ['WatchConnectivity', 'WidgetKit', 'UserNotifications', 'MapKit', 'CoreLocation', 'HealthKit'],
  colors: { $accent: '#386018' },
  entitlements: {
    'com.apple.security.application-groups': ['group.com.fourmpadel.app.schedule'],
    'com.apple.developer.healthkit': true,
  },
};
