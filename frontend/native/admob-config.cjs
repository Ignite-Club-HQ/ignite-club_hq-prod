const prefix = 'IGNITE_ADMOB_';
const appIdPattern = /^ca-app-pub-\d{16}~\d{10}$/;
const adUnitPattern = /^ca-app-pub-\d{16}\/\d{10}$/;
const demoAppIds = {
  android: 'ca-app-pub-3940256099942544~3347511713',
  ios: 'ca-app-pub-3940256099942544~1458002511',
};

function readAdMobBuild(env, platform) {
  if (platform !== 'android' && platform !== 'ios') return null;
  const setting = (name) => env[`${prefix}${platform.toUpperCase()}_${name}`]?.trim();
  const mode = setting('MODE') || 'off';
  if (mode === 'off') return null;
  if (mode !== 'test' && mode !== 'live') throw new Error('AdMob mode must be off, test or live');

  const appId = mode === 'test' ? demoAppIds[platform] : setting('APP_ID');
  const adUnitId = mode === 'test' ? undefined : setting('HOME_AD_UNIT_ID');
  if (!appIdPattern.test(appId) || (mode === 'live' &&
    (!adUnitPattern.test(adUnitId) || appId.split('~')[0] !== adUnitId.split('/')[0]
      || appId.startsWith('ca-app-pub-3940256099942544~')))) {
    throw new Error(`Invalid ${platform} AdMob app ID or Home ad unit ID`);
  }

  const scopes = (env.IGNITE_ADMOB_PILOT_SCOPES ?? '').split(',').map((scope) => scope.trim());
  const expiry = env.IGNITE_ADMOB_PILOT_EXPIRES_AT ?? '';
  const expiresAt = Date.parse(expiry);
  if (scopes.some((scope) => !/^[0-9a-f]{64}$/.test(scope))
    || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(expiry)
    || !Number.isFinite(expiresAt)) {
    throw new Error('AdMob requires approved pilot scope hashes and a pilot expiry in UTC');
  }
  return { platform, mode, appId, adUnitId, scopes, expiresAt };
}

function appAdsDeclaration(env) {
  const publisher = env.IGNITE_ADMOB_APP_ADS_PUBLISHER_ID?.trim();
  if (!publisher || env.IGNITE_ADMOB_PLATFORM) return null;
  if (!/^pub-\d{16}$/.test(publisher)) throw new Error('Invalid AdMob app-ads.txt publisher ID');
  return `google.com, ${publisher}, DIRECT, f08c47fec0942fa0\n`;
}

module.exports = { readAdMobBuild, appAdsDeclaration };
