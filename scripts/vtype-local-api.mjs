#!/usr/bin/env node
/**
 * Local VType auth/budget API. In-memory only. Does not touch production Neon.
 */
import http from 'node:http';
import {
  canUseVtype,
  createMemoryVtypeStore,
  estimateTranscribeUsd,
  exchangeHandoff,
  issueHandoff,
  requireVtypeTicket,
  VTYPE_FORMAT_RESERVE_USD,
} from '../lib/vtype.js';
import { createSessionToken, getAdminEmails, verifyToken } from '../lib/auth.js';

process.env.JWT_SECRET ||= `local-vtype-jwt-secret-${'x'.repeat(32)}`;
process.env.ADMIN_EMAILS ||= '9liplant.ara@gmail.com';

const store = createMemoryVtypeStore({
  users: {
    '9liplant.ara@gmail.com': {
      email: '9liplant.ara@gmail.com',
      name: 'Lab Admin',
      role: 'admin',
      is_active: true,
      login_enabled: true,
      vtype_enabled: true,
    },
    'member@example.com': {
      email: 'member@example.com',
      name: 'Lab Member',
      role: 'student',
      is_active: true,
      login_enabled: true,
      vtype_enabled: true,
    },
  },
});

function send(res, status, body) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-origin': '*',
    'access-control-allow-headers': 'Content-Type, Authorization',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
  });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
}

const app = http.createServer(async (req, res) => {
  try {
    if (req.method === 'OPTIONS') return send(res, 204, {});
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname === '/health') return send(res, 200, { ok: true });
    const body = req.method === 'POST' ? await readBody(req) : {};

    if (url.pathname === '/api/auth/local-session' && req.method === 'POST') {
      const user = await store.getUser(body.email);
      if (!user) return send(res, 403, { error: 'not_allowed' });
      return send(res, 200, { token: await createSessionToken(user), user });
    }
    if (url.pathname === '/api/auth/me' && req.method === 'GET') {
      const payload = await verifyToken(String(req.headers.authorization || '').replace(/^Bearer /, ''), 'session');
      const user = await store.getUser(payload.email);
      if (!user) return send(res, 403, { error: 'not_allowed' });
      return send(res, 200, { user });
    }

    if (url.pathname !== '/api/vtype') return send(res, 404, { error: 'not_found' });
    const action = url.searchParams.get('action') || '';

    if (req.method === 'POST' && action === 'handoff') {
      const payload = await verifyToken(String(req.headers.authorization || '').replace(/^Bearer /, ''), 'session');
      const user = await store.getUser(payload.email);
      return send(res, 200, await issueHandoff(store, {
        user,
        challenge: body.challenge,
        redirectUri: body.redirect_uri,
      }));
    }
    if (req.method === 'POST' && action === 'exchange') {
      return send(res, 200, await exchangeHandoff(store, {
        code: body.code,
        verifier: body.verifier,
        redirectUri: body.redirect_uri,
      }));
    }
    if (req.method === 'GET' && action === 'me') {
      const ticket = await requireVtypeTicket(req);
      const user = await store.getUser(ticket.email);
      if (!canUseVtype(user)) return send(res, 403, { error: 'vtype_disabled' });
      return send(res, 200, { email: user.email, admin: user.role === 'admin' });
    }
    if (req.method === 'POST' && action === 'reserve') {
      const ticket = await requireVtypeTicket(req);
      const user = await store.getUser(ticket.email);
      if (!canUseVtype(user)) return send(res, 403, { error: 'vtype_disabled' });
      const seconds = Math.max(0, Number(body.seconds || 0));
      const limit = await store.getUserLimit(user.email);
      const used = await store.usedSeconds(user.email);
      if (limit.monthly_audio_seconds_limit > 0 && used + seconds > limit.monthly_audio_seconds_limit) {
        return send(res, 429, { error: 'user_limit' });
      }
      const usd = body.kind === 'format' ? VTYPE_FORMAT_RESERVE_USD : estimateTranscribeUsd(Math.max(seconds, 10));
      const reservation = await store.reserve({ email: user.email, usd, seconds });
      if (!reservation) return send(res, 429, { error: 'org_limit' });
      return send(res, 200, { reservationId: reservation.id });
    }
    if (req.method === 'POST' && action === 'release') {
      const ticket = await requireVtypeTicket(req);
      const ok = await store.release({ reservationId: body.reservationId, email: ticket.email });
      return send(res, 200, { ok });
    }
    if (req.method === 'POST' && action === 'error') {
      const ticket = await requireVtypeTicket(req);
      await store.recordError(ticket.email, String(body.path || 'relay'), Number(body.status || 500), String(body.code || 'error'));
      return send(res, 200, { ok: true });
    }
    if (req.method === 'POST' && action === 'settle') {
      const ticket = await requireVtypeTicket(req);
      const ok = await store.settle({
        reservationId: body.reservationId,
        email: ticket.email,
        kind: body.kind === 'format' ? 'format' : 'transcribe',
        audioSeconds: Number(body.audioSeconds || 0),
        billedSeconds: Number(body.billedSeconds || 0),
        inputTokens: Number(body.inputTokens || 0),
        outputTokens: Number(body.outputTokens || 0),
        estimatedUsd: Number(body.estimatedUsd || 0),
      });
      return send(res, ok ? 200 : 409, { ok });
    }
    if (req.method === 'GET' && action === 'download-status') {
      const payload = await verifyToken(String(req.headers.authorization || '').replace(/^Bearer /, ''), 'session');
      const user = await store.getUser(payload.email);
      if (!canUseVtype(user)) return send(res, 403, { error: 'vtype_disabled' });
      const url = 'https://github.com/9liplantara-sketch/vtype-releases/releases/download/v0.1.0/VType-Lab-0.1.0.dmg';
      return send(res, 200, { ready: true, url });
    }
    if (req.method === 'GET' && action === 'admin-summary') {
      const payload = await verifyToken(String(req.headers.authorization || '').replace(/^Bearer /, ''), 'session');
      if (!getAdminEmails().includes(String(payload.email || '').toLowerCase()) && payload.role !== 'admin') {
        return send(res, 403, { error: 'admin_required' });
      }
      return send(res, 200, await store.summary());
    }
    if (req.method === 'POST' && action === 'admin-settings') {
      const payload = await verifyToken(String(req.headers.authorization || '').replace(/^Bearer /, ''), 'session');
      if (!getAdminEmails().includes(String(payload.email || '').toLowerCase()) && payload.role !== 'admin') {
        return send(res, 403, { error: 'admin_required' });
      }
      if (body.monthlyYenCap) await store.setSetting('monthly_yen_cap', Math.round(Number(body.monthlyYenCap)));
      if (body.email && body.vtypeEnabled !== undefined) {
        await store.setVtypeEnabled(String(body.email).toLowerCase(), Boolean(body.vtypeEnabled));
      }
      if (body.email && body.monthlyAudioSecondsLimit !== undefined) {
        await store.setUserLimit(
          String(body.email).toLowerCase(),
          Math.max(0, Math.round(Number(body.monthlyAudioSecondsLimit))),
        );
      }
      return send(res, 200, await store.summary());
    }
    send(res, 404, { error: 'not_found' });
  } catch (err) {
    try {
      await store.recordError(null, 'vtype', err.status || 500, err.code || 'error');
    } catch {
      // Keep the original error response even if recording fails.
    }
    send(res, err.status || 500, { error: err.message, code: err.code || null });
  }
});

const port = Number(process.env.PORT || 8790);
app.listen(port, '127.0.0.1', () => {
  console.log(`VType local API http://127.0.0.1:${port}`);
});
