import assert from 'node:assert/strict';
import { test } from 'node:test';
import config from '../frontend/native/admob-config.cjs';
import { openCloudAdMobBuildEnv } from './opencloud/frontend-artifacts.mjs';
import { migrateLegacyAdMobConfig } from './migrate-admob-config.mjs';

const { readAdMobBuild, appAdsDeclaration } = config;

test('defaults off and uses only Google demo app IDs in test mode', () => {
  assert.equal(readAdMobBuild({}, 'android'), null);
  assert.equal(readAdMobBuild({}, 'ios'), null);
  assert.equal(readAdMobBuild({ IGNITE_ADMOB_IOS_MODE: 'live' }, 'web'), null);
  assert.deepEqual(readAdMobBuild({
    IGNITE_ADMOB_ANDROID_MODE: 'test', IGNITE_ADMOB_ANDROID_APP_ID: 'unused',
  }, 'android'), {
    platform: 'android', mode: 'test', appId: 'ca-app-pub-3940256099942544~3347511713', adUnits: {}, chatThreadMode: 'independent',
  });
  assert.equal(readAdMobBuild({ IGNITE_ADMOB_IOS_MODE: 'test' }, 'ios').appId, 'ca-app-pub-3940256099942544~1458002511');
});

test('a placement unit overrides a shared native unit without requiring an enrolment list', () => {
  const settings = {
    IGNITE_ADMOB_IOS_MODE: 'live', IGNITE_ADMOB_IOS_APP_ID: 'ca-app-pub-1111111111111111~2222222222',
    IGNITE_ADMOB_IOS_DEFAULT_AD_UNIT_ID: 'ca-app-pub-1111111111111111/3333333333',
    IGNITE_ADMOB_IOS_CHAT_THREAD_AD_UNIT_ID: 'ca-app-pub-1111111111111111/4444444444',
  };
  const ios = readAdMobBuild(settings, 'ios');
  assert.equal(ios.chatThreadMode, 'independent');
  assert.equal(readAdMobBuild({ ...settings, IGNITE_ADMOB_IOS_CHAT_THREAD_MODE: 'sponsor-fallback' }, 'ios').chatThreadMode, 'sponsor-fallback');
  assert.equal(Object.keys(ios.adUnits).length, 11);
  assert.equal(ios.adUnits['chat-thread'], settings.IGNITE_ADMOB_IOS_CHAT_THREAD_AD_UNIT_ID);
  assert.equal(ios.adUnits['media-feed'], settings.IGNITE_ADMOB_IOS_DEFAULT_AD_UNIT_ID);
  assert.equal(readAdMobBuild(settings, 'android'), null);
  assert.throws(() => readAdMobBuild({
    ...settings, IGNITE_ADMOB_IOS_HOME_AD_UNIT_ID: 'ca-app-pub-5555555555555555/3333333333',
  }, 'ios'), /ad unit for home/);
});

test('the legacy Home input still works and only enables Home without a default', () => {
  const ios = readAdMobBuild({
    IGNITE_ADMOB_IOS_MODE: 'live', IGNITE_ADMOB_IOS_APP_ID: 'ca-app-pub-1111111111111111~2222222222',
    IGNITE_ADMOB_IOS_HOME_AD_UNIT_ID: 'ca-app-pub-1111111111111111/3333333333',
  }, 'ios');
  assert.deepEqual(ios.adUnits, { home: 'ca-app-pub-1111111111111111/3333333333' });
});

test('app-ads.txt is emitted only for configured website builds', () => {
  const publisher = { IGNITE_ADMOB_APP_ADS_PUBLISHER_ID: 'pub-1111111111111111' };
  assert.equal(appAdsDeclaration({}), null);
  assert.equal(appAdsDeclaration(publisher), 'google.com, pub-1111111111111111, DIRECT, f08c47fec0942fa0\n');
  assert.equal(appAdsDeclaration({ ...publisher, IGNITE_ADMOB_PLATFORM: 'ios' }), null);
  assert.throws(() => appAdsDeclaration({ IGNITE_ADMOB_APP_ADS_PUBLISHER_ID: 'wrong' }), /publisher ID/);
});

test('OpenCloud forwards native fields only for the selected platform', () => {
  const publisher = { IGNITE_ADMOB_APP_ADS_PUBLISHER_ID: 'pub-1111111111111111' };
  const env = {
    ...publisher, IGNITE_ADMOB_PLATFORM: 'android', IGNITE_ADMOB_ANDROID_MODE: 'test',
    IGNITE_ADMOB_ANDROID_MEDIA_FEED_AD_UNIT_ID: 'fixture', IGNITE_ADMOB_IOS_MODE: 'off',
    IGNITE_ADMOB_ANDROID_CHAT_THREAD_MODE: 'off', IGNITE_ADMOB_IOS_CHAT_THREAD_MODE: 'independent',
    IGNITE_OTHER_ENVIRONMENT_SETTING: 'ignored',
  };
  assert.deepEqual(openCloudAdMobBuildEnv(env), publisher);
  const android = openCloudAdMobBuildEnv(env, 'android');
  assert.deepEqual(android, {
    IGNITE_ADMOB_PLATFORM: 'android', IGNITE_ADMOB_ANDROID_MODE: 'test',
    IGNITE_ADMOB_ANDROID_MEDIA_FEED_AD_UNIT_ID: 'fixture',
    IGNITE_ADMOB_ANDROID_CHAT_THREAD_MODE: 'off',
  });
  assert.equal(readAdMobBuild(android, android.IGNITE_ADMOB_PLATFORM).mode, 'test');
  assert.equal(readAdMobBuild(android, android.IGNITE_ADMOB_PLATFORM).chatThreadMode, 'off');
  assert.throws(() => readAdMobBuild({ ...android, IGNITE_ADMOB_ANDROID_CHAT_THREAD_MODE: 'yes' }, 'android'), /chat thread mode/);
  assert.throws(() => openCloudAdMobBuildEnv(env, 'unexpected'), /Invalid AdMob build platform/);
});

test('migration carries app IDs forward without turning on old Banner or Interstitial units', () => {
  const row = {
    platform: 'android', app_id: 'ca-app-pub-1111111111111111~2222222222',
    banner_ad_unit_id: 'ca-app-pub-1111111111111111/3333333333',
    interstitial_ad_unit_id: 'ca-app-pub-1111111111111111/4444444444', is_enabled: true,
  };
  assert.deepEqual(migrateLegacyAdMobConfig([row]), {
    settings: { IGNITE_ADMOB_ANDROID_APP_ID: row.app_id, IGNITE_ADMOB_ANDROID_MODE: 'off' },
    createNativeUnits: ['android'],
  });
  assert.throws(() => migrateLegacyAdMobConfig([row, row]), /one legacy row/);
});
