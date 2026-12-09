const prefix = 'IGNITE_ADMOB_';
const placements = require('./admob-placements.json');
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

  const chatThreadMode = setting('CHAT_THREAD_MODE') || (mode === 'test' ? 'independent' : 'sponsor-fallback');
  if (!['off', 'sponsor-fallback', 'independent'].includes(chatThreadMode)) {
    throw new Error('AdMob chat thread mode must be off, sponsor-fallback or independent');
  }

  const appId = mode === 'test' ? demoAppIds[platform] : setting('APP_ID');
  if (!appIdPattern.test(appId) || (mode === 'live' && appId.startsWith('ca-app-pub-3940256099942544~'))) {
    throw new Error(`Invalid ${platform} AdMob app ID`);
  }

  const adUnits = {};
  if (mode === 'live') {
    const fallback = setting('DEFAULT_AD_UNIT_ID');
    for (const placement of Object.keys(placements)) {
      const suffix = placement.replaceAll('-', '_').toUpperCase();
      const unit = setting(`${suffix}_AD_UNIT_ID`) || fallback;
      if (!unit) continue;
      if (!adUnitPattern.test(unit) || appId.split('~')[0] !== unit.split('/')[0]) {
        throw new Error(`Invalid ${platform} AdMob ad unit for ${placement}`);
      }
      adUnits[placement] = unit;
    }
    if (Object.keys(adUnits).length === 0) throw new Error(`No ${platform} AdMob ad units configured`);
  }
  return { platform, mode, appId, adUnits, chatThreadMode };
}

function nativeAdMobSettings(platform) {
  const field = `${prefix}${platform.toUpperCase()}_`;
  return [`${field}MODE`, `${field}APP_ID`, `${field}DEFAULT_AD_UNIT_ID`, `${field}CHAT_THREAD_MODE`, ...Object.keys(placements)
    .map(placement => `${field}${placement.replaceAll('-', '_').toUpperCase()}_AD_UNIT_ID`)];
}

function appAdsDeclaration(env) {
  const publisher = env.IGNITE_ADMOB_APP_ADS_PUBLISHER_ID?.trim();
  if (!publisher || env.IGNITE_ADMOB_PLATFORM) return null;
  if (!/^pub-\d{16}$/.test(publisher)) throw new Error('Invalid AdMob app-ads.txt publisher ID');
  return `google.com, ${publisher}, DIRECT, f08c47fec0942fa0\n`;
}

module.exports = { readAdMobBuild, nativeAdMobSettings, appAdsDeclaration };
