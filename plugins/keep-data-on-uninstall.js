const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

/**
 * Has Android 10 and newer offer "Keep app data" when Spendly is uninstalled.
 * Entries that never reached the cloud exist on the phone alone, and no app can
 * block or warn about its own removal; this is the one thing Android allows.
 */
module.exports = (config) =>
  withAndroidManifest(config, (mod) => {
    const app = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    app.$['android:hasFragileUserData'] = 'true';
    return mod;
  });
