import { strict as assert } from 'assert';
import {
  canManagePredictionPresets,
  canOperatePredictions,
  isBroadcaster,
  isPredictionSuperuser,
} from '@/services/predictionPermissions.service';

const SUPERUSER_ID = '660153356';

describe('Prediction permissions', () => {
  it('recognizes the broadcaster by badge or channel-name equality', () => {
    assert.equal(isBroadcaster('someone', '#antiparty', { badges: { broadcaster: '1' } }), true);
    assert.equal(isBroadcaster('someone', '#antiparty', { badges: 'broadcaster/1,subscriber/12' }), true);
    assert.equal(isBroadcaster('AntiParty', '#antiparty', { badges: {} }), true);
    assert.equal(isBroadcaster('viewer', '#antiparty', { badges: {} }), false);
  });

  it('allows only the broadcaster to manage presets', () => {
    assert.equal(canManagePredictionPresets('antiparty', '#antiparty', {}), true);
    assert.equal(
      canManagePredictionPresets('moderator', '#antiparty', { badges: { moderator: '1' } }),
      false,
    );
  });

  it('allows the broadcaster or Twitch moderators to operate predictions', () => {
    assert.equal(canOperatePredictions('antiparty', '#antiparty', {}), true);
    assert.equal(
      canOperatePredictions('moderator', '#antiparty', { badges: { moderator: '1' } }),
      true,
    );
    assert.equal(
      canOperatePredictions('moderator', '#antiparty', { badges: 'moderator/1,subscriber/3' }),
      true,
    );
    assert.equal(canOperatePredictions('viewer', '#antiparty', { role: 'owner' }), false);
  });

  it('matches the prediction superuser by Twitch user id', () => {
    assert.equal(isPredictionSuperuser({ 'user-id': SUPERUSER_ID }), true);
    assert.equal(isPredictionSuperuser({ 'user-id': Number(SUPERUSER_ID) }), true);
    assert.equal(isPredictionSuperuser({ 'user-id': '999' }), false);
    assert.equal(isPredictionSuperuser({}), false);
    assert.equal(isPredictionSuperuser({ 'user-id': undefined }), false);
  });

  it('lets the superuser manage and operate predictions in any channel', () => {
    const tags = { 'user-id': SUPERUSER_ID };
    // A plain viewer (no broadcaster/mod badge, name does not match the channel).
    assert.equal(canManagePredictionPresets('operator', '#someone-else', tags), true);
    assert.equal(canOperatePredictions('operator', '#someone-else', tags), true);
  });

  it('does not grant a non-superuser viewer any prediction powers', () => {
    const tags = { 'user-id': '12345' };
    assert.equal(canManagePredictionPresets('viewer', '#someone-else', tags), false);
    assert.equal(canOperatePredictions('viewer', '#someone-else', tags), false);
  });
});
