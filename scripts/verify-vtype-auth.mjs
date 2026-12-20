#!/usr/bin/env node
/**
 * VType handoff, PKCE, one-time code, and budget reservation checks.
 * Uses the in-memory store. Does not call production Neon.
 */
import {
  createMemoryVtypeStore,
  exchangeHandoff,
  issueHandoff,
  pkceChallengeS256,
  TEN_MINUTE_WAV_BYTES,
} from '../lib/vtype.js';

process.env.JWT_SECRET = `test-jwt-secret-${'x'.repeat(48)}`;
process.env.ADMIN_EMAILS = 'teacher@example.com';

let passed = 0;
let failed = 0;
function assert(cond, label) {
  if (cond) {
    passed += 1;
    console.log(`  ✓ ${label}`);
  } else {
    failed += 1;
    console.error(`  ✗ ${label}`);
  }
}

const store = createMemoryVtypeStore({
  users: {
    'teacher@example.com': {
      email: 'teacher@example.com',
      role: 'admin',
      is_active: true,
      login_enabled: true,
      vtype_enabled: true,
    },
    'student@example.com': {
      email: 'student@example.com',
      role: 'student',
      is_active: true,
      login_enabled: true,
      vtype_enabled: true,
    },
    'stopped@example.com': {
      email: 'stopped@example.com',
      role: 'student',
      is_active: true,
      login_enabled: false,
      vtype_enabled: true,
    },
  },
});

const verifier = 'verifier-value-for-pkce-check-123456';
const challenge = pkceChallengeS256(verifier);
const redirect = 'http://127.0.0.1:54321/vtype-auth';

const issued = await issueHandoff(store, {
  user: await store.getUser('student@example.com'),
  challenge,
  redirectUri: redirect,
});
assert(Boolean(issued.code), 'handoff issues a one-time code');

let reused = false;
const first = await exchangeHandoff(store, { code: issued.code, verifier, redirectUri: redirect });
assert(Boolean(first.ticket), 'PKCE exchange returns a VType ticket');
try {
  await exchangeHandoff(store, { code: issued.code, verifier, redirectUri: redirect });
  reused = true;
} catch (err) {
  assert(err.code === 'invalid_code', 'handoff code cannot be reused');
}
assert(!reused, 'second exchange does not succeed');

try {
  await issueHandoff(store, {
    user: await store.getUser('stopped@example.com'),
    challenge,
    redirectUri: redirect,
  });
  assert(false, 'login-disabled member cannot start VType');
} catch (err) {
  assert(err.code === 'vtype_disabled', 'login-disabled member cannot start VType');
}

const reserved = await store.reserve({ email: 'student@example.com', usd: 0.01, seconds: 10 });
assert(Boolean(reserved?.id), 'budget reservation succeeds under the cap');
await store.setSetting('monthly_yen_cap', '1');
await store.settle({
  reservationId: reserved.id,
  email: 'student@example.com',
  kind: 'transcribe',
  audioSeconds: 10,
  billedSeconds: 10,
  inputTokens: 0,
  outputTokens: 0,
  estimatedUsd: 0.01,
});
const blocked = await store.reserve({ email: 'student@example.com', usd: 1, seconds: 10 });
assert(blocked === null, 'reservation stops when the monthly cap would be exceeded');

await store.setSetting('monthly_yen_cap', '1000');
const inflight = await store.reserve({ email: 'student@example.com', usd: 0.02, seconds: 10 });
assert(Boolean(inflight?.id), 'in-flight reservation is accepted under the cap');
const released = await store.release({ reservationId: inflight.id, email: 'student@example.com' });
assert(released, 'failed requests release the reserved budget');

assert(TEN_MINUTE_WAV_BYTES > 4.5 * 1024 * 1024, '10-minute WAV exceeds the default Vercel body limit');
assert(TEN_MINUTE_WAV_BYTES < 25 * 1024 * 1024, '10-minute WAV stays within Groq free-tier file size');
assert(TEN_MINUTE_WAV_BYTES < 100 * 1024 * 1024, '10-minute WAV stays within Workers request size');

console.log(`\nVType auth: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
