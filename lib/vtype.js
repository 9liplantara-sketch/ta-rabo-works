import { createHash, randomBytes } from 'node:crypto';
import { SignJWT } from 'jose';
import { getAdminEmails, isStudentLoginAllowed, verifyToken } from './auth.js';

const encoder = new TextEncoder();
const HANDOFF_TTL_MS = 2 * 60 * 1000;
const TICKET_TTL = '30d';
const RESERVE_TTL_MS = 3 * 60 * 1000;

export const VTYPE_ASR_USD_PER_HOUR = 0.04;
export const VTYPE_FORMAT_RESERVE_USD = 0.01;
export const TEN_MINUTE_WAV_BYTES = 44 + 16000 * 2 * 600;

function jwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('JWT_SECRET must be set (32+ characters)');
  }
  return encoder.encode(secret);
}

export function sha256Hex(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

export function pkceChallengeS256(verifier) {
  return createHash('sha256')
    .update(String(verifier))
    .digest('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

export function randomCode() {
  return randomBytes(32).toString('hex');
}

export function isAllowedLoopbackRedirect(raw) {
  try {
    const url = new URL(String(raw || ''));
    const local = url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
    return local && url.pathname === '/vtype-auth';
  } catch {
    return false;
  }
}

export function monthKey(date = new Date()) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function estimateTranscribeUsd(seconds) {
  const billed = Math.max(Number(seconds) || 0, 10);
  return (billed / 3600) * VTYPE_ASR_USD_PER_HOUR;
}

export function canUseVtype(user) {
  if (!user) return false;
  if (user.vtype_enabled === false) return false;
  const admins = getAdminEmails();
  if (user.email && admins.includes(String(user.email).toLowerCase())) return true;
  return isStudentLoginAllowed(user);
}

export async function createVtypeTicket(user) {
  return new SignJWT({
    email: user.email,
    name: user.name || user.email,
    studentId: user.studentId || user.id || null,
    role: user.role,
    typ: 'vtype',
    scope: 'vtype',
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(TICKET_TTL)
    .sign(jwtSecret());
}

export async function requireVtypeTicket(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) {
    const err = new Error('Unauthorized');
    err.status = 401;
    err.code = 'missing_ticket';
    throw err;
  }
  const payload = await verifyToken(token, 'vtype');
  if (payload.scope !== 'vtype') {
    const err = new Error('Unauthorized');
    err.status = 401;
    err.code = 'invalid_ticket';
    throw err;
  }
  return payload;
}

export function createMemoryVtypeStore(seed = {}) {
  const state = {
    users: new Map(Object.entries(seed.users || {})),
    codes: new Map(),
    settings: { monthly_yen_cap: '1000', usd_jpy: '150', ...(seed.settings || {}) },
    limits: new Map(Object.entries(seed.limits || {})),
    months: new Map(),
    reservations: new Map(),
    usage: [],
    errors: [],
  };

  function monthRow(key = monthKey()) {
    if (!state.months.has(key)) state.months.set(key, { spent_usd: 0, reserved_usd: 0 });
    return state.months.get(key);
  }

  return {
    kind: 'memory',
    async getUser(email) {
      return state.users.get(String(email || '').toLowerCase()) || null;
    },
    async saveHandoff(row) {
      state.codes.set(row.code_hash, { ...row, used_at: null });
    },
    async consumeHandoff(codeHash, now = new Date()) {
      const row = state.codes.get(codeHash);
      if (!row || row.used_at || new Date(row.expires_at) <= now) return null;
      row.used_at = now.toISOString();
      return row;
    },
    async getSetting(key) {
      return state.settings[key] ?? null;
    },
    async setSetting(key, value) {
      state.settings[key] = String(value);
    },
    async getUserLimit(email) {
      return state.limits.get(String(email).toLowerCase()) || { monthly_audio_seconds_limit: 0 };
    },
    async setUserLimit(email, seconds) {
      state.limits.set(String(email).toLowerCase(), { monthly_audio_seconds_limit: seconds });
    },
    async setVtypeEnabled(email, enabled) {
      const user = state.users.get(String(email).toLowerCase());
      if (user) user.vtype_enabled = enabled;
    },
    async usedSeconds(email, startIso = `${monthKey()}-01T00:00:00.000Z`) {
      return state.usage
        .filter((row) => row.email === email && row.created_at >= startIso)
        .reduce((sum, row) => sum + Number(row.audio_seconds || 0), 0);
    },
    async userUsage(email) {
      const start = `${monthKey()}-01T00:00:00.000Z`;
      const rows = state.usage.filter((row) => row.email === email && row.created_at >= start);
      const rate = Number(state.settings.usd_jpy || 150);
      const limit = await this.getUserLimit(email);
      return {
        dictations: rows.filter((row) => row.kind === 'transcribe').length,
        audioSeconds: rows.reduce((sum, row) => sum + Number(row.audio_seconds || 0), 0),
        estimatedYen: Math.round(rows.reduce((sum, row) => sum + Number(row.estimated_usd || 0), 0) * rate),
        monthlyAudioSecondsLimit: Number(limit.monthly_audio_seconds_limit || 0),
      };
    },
    async reserve({ email, usd, seconds }) {
      const cap = Number(state.settings.monthly_yen_cap || 1000);
      const rate = Number(state.settings.usd_jpy || 150);
      const month = monthRow();
      if ((month.spent_usd + month.reserved_usd + usd) * rate > cap) return null;
      month.reserved_usd += usd;
      const id = randomCode();
      state.reservations.set(id, {
        id,
        email,
        reserved_usd: usd,
        reserved_seconds: seconds,
        expires_at: new Date(Date.now() + RESERVE_TTL_MS).toISOString(),
        settled: false,
      });
      return { id, reservedUsd: usd };
    },
    async settle({ reservationId, email, kind, audioSeconds, billedSeconds, inputTokens, outputTokens, estimatedUsd }) {
      const reservation = state.reservations.get(reservationId);
      if (!reservation || reservation.settled || reservation.email !== email) return false;
      reservation.settled = true;
      const month = monthRow();
      month.reserved_usd = Math.max(0, month.reserved_usd - reservation.reserved_usd);
      month.spent_usd += estimatedUsd;
      state.usage.push({
        email,
        kind,
        audio_seconds: audioSeconds,
        billed_seconds: billedSeconds,
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        estimated_usd: estimatedUsd,
        created_at: new Date().toISOString(),
      });
      return true;
    },
    async release({ reservationId, email }) {
      const reservation = state.reservations.get(reservationId);
      if (!reservation || reservation.settled || reservation.email !== email) return false;
      reservation.settled = true;
      const month = monthRow();
      month.reserved_usd = Math.max(0, month.reserved_usd - reservation.reserved_usd);
      return true;
    },
    async releaseExpired(now = new Date()) {
      const month = monthRow();
      for (const reservation of state.reservations.values()) {
        if (!reservation.settled && new Date(reservation.expires_at) <= now) {
          reservation.settled = true;
          month.reserved_usd = Math.max(0, month.reserved_usd - reservation.reserved_usd);
        }
      }
    },
    async recordError(email, path, status, code) {
      state.errors.push({ email, path, status, code, created_at: new Date().toISOString() });
    },
    async summary() {
      const start = `${monthKey()}-01T00:00:00.000Z`;
      const users = {};
      for (const user of state.users.values()) {
        users[user.email] = {
          email: user.email,
          dictations: 0,
          audioSeconds: 0,
          inputTokens: 0,
          outputTokens: 0,
          estimatedUsd: 0,
        };
      }
      for (const row of state.usage.filter((item) => item.created_at >= start)) {
        users[row.email] ||= {
          email: row.email,
          dictations: 0,
          audioSeconds: 0,
          inputTokens: 0,
          outputTokens: 0,
          estimatedUsd: 0,
        };
        if (row.kind === 'transcribe') users[row.email].dictations += 1;
        users[row.email].audioSeconds += Number(row.audio_seconds || 0);
        users[row.email].inputTokens += Number(row.input_tokens || 0);
        users[row.email].outputTokens += Number(row.output_tokens || 0);
        users[row.email].estimatedUsd += Number(row.estimated_usd || 0);
      }
      const rate = Number(state.settings.usd_jpy || 150);
      const month = monthRow();
      return {
        monthStart: start,
        monthlyYenCap: Number(state.settings.monthly_yen_cap || 1000),
        usdJpy: rate,
        reservedUsd: month.reserved_usd,
        totals: {
          users: Object.values(users).filter((row) => row.dictations > 0 || row.audioSeconds > 0).length,
          dictations: Object.values(users).reduce((sum, row) => sum + row.dictations, 0),
          audioSeconds: Object.values(users).reduce((sum, row) => sum + row.audioSeconds, 0),
          inputTokens: Object.values(users).reduce((sum, row) => sum + row.inputTokens, 0),
          outputTokens: Object.values(users).reduce((sum, row) => sum + row.outputTokens, 0),
          estimatedYen: Math.round(month.spent_usd * rate),
        },
        users: Object.values(users).map((row) => ({
          ...row,
          estimatedYen: Math.round(row.estimatedUsd * rate),
          vtypeEnabled: state.users.get(row.email)?.vtype_enabled !== false,
          monthlyAudioSecondsLimit: state.limits.get(row.email)?.monthly_audio_seconds_limit || 0,
        })),
        errors: state.errors.filter((row) => row.created_at >= start),
      };
    },
    _state: state,
  };
}

export async function issueHandoff(store, { user, challenge, redirectUri }) {
  if (!canUseVtype(user)) {
    const err = new Error('VType is not allowed');
    err.status = 403;
    err.code = 'vtype_disabled';
    throw err;
  }
  if (!challenge || !isAllowedLoopbackRedirect(redirectUri)) {
    const err = new Error('Invalid handoff request');
    err.status = 400;
    err.code = 'invalid_handoff';
    throw err;
  }
  const code = randomCode();
  await store.saveHandoff({
    code_hash: sha256Hex(code),
    email: String(user.email).toLowerCase(),
    student_id: user.studentId || user.id || null,
    code_challenge: challenge,
    redirect_uri: redirectUri,
    expires_at: new Date(Date.now() + HANDOFF_TTL_MS).toISOString(),
  });
  return { code, expiresIn: HANDOFF_TTL_MS / 1000 };
}

export async function exchangeHandoff(store, { code, verifier, redirectUri }) {
  const row = await store.consumeHandoff(sha256Hex(code || ''));
  if (!row) {
    const err = new Error('Invalid or expired code');
    err.status = 401;
    err.code = 'invalid_code';
    throw err;
  }
  if (row.redirect_uri !== redirectUri || pkceChallengeS256(verifier) !== row.code_challenge) {
    const err = new Error('PKCE verification failed');
    err.status = 401;
    err.code = 'pkce_failed';
    throw err;
  }
  const user = await store.getUser(row.email);
  if (!canUseVtype(user)) {
    const err = new Error('VType is not allowed');
    err.status = 403;
    err.code = 'vtype_disabled';
    throw err;
  }
  const ticket = await createVtypeTicket(user);
  return { ticket, email: user.email, admin: user.role === 'admin' };
}
