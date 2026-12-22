import assert from 'node:assert/strict';
import test from 'node:test';

import apiWorker from './tubepulse-api/index.js';

class MemoryKV {
  constructor(entries = {}) {
    this.entries = new Map(
      Object.entries(entries).map(([key, value]) => [key, JSON.stringify(value)]),
    );
  }

  async get(key, type) {
    const value = this.entries.get(key);
    if (value == null) return null;
    return type === 'json' ? JSON.parse(value) : value;
  }

  async put(key, value) {
    this.entries.set(key, value);
  }

  async delete(key) {
    this.entries.delete(key);
  }

  async list({ prefix = '' } = {}) {
    return {
      keys: [...this.entries.keys()]
        .filter((name) => name.startsWith(prefix))
        .map((name) => ({ name })),
      list_complete: true,
    };
  }
}

const DEVICE_ID = 'secure:channel-limit-device';
const TARGET_CHANNEL = 'UC_channel_120';

function channels(count) {
  return Array.from({ length: count }, (_, index) => `UC_existing_${index + 1}`);
}

function request(channelId) {
  return new Request('https://pilot.test/subscribe-channel', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${DEVICE_ID}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ channelId }),
  });
}

function environment(deviceChannels) {
  return {
    TUBEPULSE_KV: new MemoryKV({
      [`device:${DEVICE_ID}:profile`]: { createdAt: 1 },
      [`device:${DEVICE_ID}:channels`]: deviceChannels,
      [`channel:${TARGET_CHANNEL}:meta`]: {
        name: 'Boundary channel',
        avatarUrl: 'https://images.test/channel.jpg',
      },
      [`channel:${TARGET_CHANNEL}:recent`]: [],
    }),
    TUBEPULSE_DISABLE_WEBSUB: 'true',
  };
}

async function subscribe(env, channelId = TARGET_CHANNEL) {
  const pending = [];
  const response = await apiWorker.fetch(request(channelId), env, {
    waitUntil(promise) { pending.push(promise); },
  });
  await Promise.all(pending);
  return { response, body: await response.json() };
}

test('subscribe accepts the 120th unique channel', async () => {
  const env = environment(channels(119));
  const { response, body } = await subscribe(env);

  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.alreadySubscribed, false);
  const stored = await env.TUBEPULSE_KV.get(`device:${DEVICE_ID}:channels`, 'json');
  assert.equal(stored.length, 120);
  assert.equal(stored.at(-1), TARGET_CHANNEL);
});

test('subscribe rejects a 121st unique channel', async () => {
  const original = channels(120);
  const env = environment(original);
  const { response, body } = await subscribe(env);

  assert.equal(response.status, 400);
  assert.equal(body.error, 'Channel limit reached (120)');
  assert.deepEqual(
    await env.TUBEPULSE_KV.get(`device:${DEVICE_ID}:channels`, 'json'),
    original,
  );
});

test('subscribe remains idempotent for an existing channel at the limit', async () => {
  const env = environment([...channels(119), TARGET_CHANNEL]);
  const { response, body } = await subscribe(env);

  assert.equal(response.status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.alreadySubscribed, true);
  const stored = await env.TUBEPULSE_KV.get(`device:${DEVICE_ID}:channels`, 'json');
  assert.equal(stored.length, 120);
  assert.equal(stored.filter((channelId) => channelId === TARGET_CHANNEL).length, 1);
});
