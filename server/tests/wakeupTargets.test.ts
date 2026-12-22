import test from 'node:test';
import assert from 'node:assert/strict';
import { buildWakeupTargets, extractOrigin } from '../services/wakeup';

test('extractOrigin returns origin and rejects non-http or malformed values', () => {
  assert.equal(extractOrigin('https://example.run.app/api/upstox/callback?foo=1'), 'https://example.run.app');
  assert.equal(extractOrigin('http://localhost:3000/test'), 'http://localhost:3000');
  assert.equal(extractOrigin('ftp://example.com'), null);
  assert.equal(extractOrigin('not-a-url'), null);
  assert.equal(extractOrigin(''), null);
});

test('buildWakeupTargets includes APP_URL, strips callback paths, deduplicates, and keeps localhost', () => {
  const targets = buildWakeupTargets(
    {
      APP_URL: 'https://my-app.run.app',
      PUBLIC_URL: 'https://my-app.run.app/',
      UPSTOX_REDIRECT_URI: 'https://my-app.run.app/api/upstox/callback',
      RENDER_EXTERNAL_URL: 'https://aizabiz.onrender.com',
    },
    3000,
  );
  assert.deepEqual(targets, [
    'https://my-app.run.app',
    'https://aizabiz.onrender.com',
    'http://127.0.0.1:3000',
  ]);
});
