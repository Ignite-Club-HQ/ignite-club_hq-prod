import assert from 'node:assert/strict';
import { test } from 'node:test';
import config from '../frontend/native/admob-config.cjs';
import { openCloudAdMobBuildEnv } from './opencloud/frontend-artifacts.mjs';

const { readAdMobBuild, appAdsDeclaration } = config;
const pilot = {
  IGNITE_ADMOB_PILOT_SCOPES: '0'.repeat(64),
  IGNITE_ADMOB_PILOT_EXPIRES_AT: '2027-01-01T00:00:00Z',
};

test('keeps the native SDK out of the default configuration', () => {
  assert.equal(readAdMobBuild({}, 'android'), null);
  assert.equal(readAdMobBuild({}, 'ios'), null);
  assert.equal(readAdMobBuild({ IGNITE_ADMOB_IOS_MODE: 'live' }, 'web'), null);
});

test('test mode selects the platform demo app regardless of saved publisher identifiers', () => {
  const testConfig = readAdMobBuild({
    ...pilot, IGNITE_ADMOB_ANDROID_MODE: 'test',
    IGNITE_ADMOB_ANDROID_APP_ID: 'invalid', IGNITE_ADMOB_ANDROID_HOME_AD_UNIT_ID: 'invalid',
  }, 'android');
  assert.equal(testConfig.appId, 'ca-app-pub-3940256099942544~3347511713');
  assert.equal(testConfig.adUnitId, undefined);
  assert.equal(readAdMobBuild({ ...pilot, IGNITE_ADMOB_IOS_MODE: 'test' }, 'ios').mode, 'test');
  assert.throws(() => readAdMobBuild({ IGNITE_ADMOB_ANDROID_MODE: 'test' }, 'android'), /pilot scope/);
});

test('live app and Home unit must use the same publisher and an approved cohort', () => {
  const live = {
    ...pilot, IGNITE_ADMOB_IOS_MODE: 'live', IGNITE_ADMOB_IOS_APP_ID: 'ca-app-pub-1111111111111111~2222222222',
    IGNITE_ADMOB_IOS_HOME_AD_UNIT_ID: 'ca-app-pub-1111111111111111/3333333333',
  };
  assert.equal(readAdMobBuild(live, 'ios').adUnitId, live.IGNITE_ADMOB_IOS_HOME_AD_UNIT_ID);
  assert.equal(readAdMobBuild(live, 'android'), null);
  assert.throws(() => readAdMobBuild({
    ...live, IGNITE_ADMOB_IOS_HOME_AD_UNIT_ID: 'ca-app-pub-4444444444444444/3333333333',
  }, 'ios'), /app ID or Home ad unit ID/);
  assert.throws(() => readAdMobBuild({
    ...live, IGNITE_ADMOB_PILOT_EXPIRES_AT: '2027-01-01T00:00:00',
  }, 'ios'), /expiry in UTC/);
});

test('app-ads.txt is emitted only for a configured website build', () => {
  const publisher = { IGNITE_ADMOB_APP_ADS_PUBLISHER_ID: 'pub-1111111111111111' };
  assert.equal(appAdsDeclaration({}), null);
  assert.equal(appAdsDeclaration(publisher), 'google.com, pub-1111111111111111, DIRECT, f08c47fec0942fa0\n');
  assert.equal(appAdsDeclaration({ ...publisher, IGNITE_ADMOB_PLATFORM: 'ios' }), null);
  assert.throws(() => appAdsDeclaration({ IGNITE_ADMOB_APP_ADS_PUBLISHER_ID: 'wrong' }), /publisher ID/);
});

test('OpenCloud forwards only the selected platform configuration for native builds', () => {
  const env = {
    ...pilot,
    IGNITE_ADMOB_APP_ADS_PUBLISHER_ID: 'pub-1111111111111111',
    IGNITE_ADMOB_PLATFORM: 'android',
    IGNITE_ADMOB_ANDROID_MODE: 'test',
    IGNITE_ADMOB_IOS_MODE: 'off',
    IGNITE_OTHER_ENVIRONMENT_SETTING: 'fixture',
  };
  assert.deepEqual(openCloudAdMobBuildEnv(env), {
    IGNITE_ADMOB_APP_ADS_PUBLISHER_ID: env.IGNITE_ADMOB_APP_ADS_PUBLISHER_ID,
  });
  const android = openCloudAdMobBuildEnv(env, 'android');
  assert.deepEqual(android, { ...pilot, IGNITE_ADMOB_PLATFORM: 'android', IGNITE_ADMOB_ANDROID_MODE: 'test' });
  assert.equal(readAdMobBuild(android, android.IGNITE_ADMOB_PLATFORM).mode, 'test');
  assert.throws(() => openCloudAdMobBuildEnv(env, 'unexpected'), /Invalid AdMob build platform/);
});
