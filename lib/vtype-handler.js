import { requireSession, enrichUserFromDb } from './auth.js';
import { readJsonBody } from './http.js';
import {
  canUseVtype,
  estimateTranscribeUsd,
  exchangeHandoff,
  issueHandoff,
  requireVtypeTicket,
  VTYPE_FORMAT_RESERVE_USD,
} from './vtype.js';
import { createNeonVtypeStore } from './vtype-neon.js';

function deny(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  throw err;
}

function safeToken(value, fallback) {
  const text = String(value || fallback || '').replace(/[^a-zA-Z0-9_./-]/g, '').slice(0, 80);
  return text || fallback;
}

async function recordSafeError(store, email, path, status, code) {
  try {
    await store.recordError(email || null, safeToken(path, 'vtype'), Number(status) || 500, safeToken(code, 'error'));
  } catch {
    // Error recording must not include request bodies or block the original response.
  }
}

async function requireLabUser(req, store) {
  const session = await requireSession(req);
  const user = await enrichUserFromDb(session);
  const latest = await store.getUser(user.email);
  return { ...user, ...(latest || {}), studentId: user.studentId || latest?.studentId || latest?.id || null };
}

export async function handleVtypeRequest(req, res) {
  const store = createNeonVtypeStore();
  const action = String(req.query?.action || '');
  try {
    await handleVtype(req, res, store, action);
  } catch (err) {
    await recordSafeError(store, err.email || null, action || 'vtype', err.status || 500, err.code || 'error');
    throw err;
  }
}

async function handleVtype(req, res, store, action) {
  if (req.method === 'POST' && action === 'handoff') {
    const user = await requireLabUser(req, store);
    const body = readJsonBody(req);
    const issued = await issueHandoff(store, {
      user,
      challenge: body.challenge,
      redirectUri: body.redirect_uri,
    });
    res.status(200).json(issued);
    return;
  }

  if (req.method === 'POST' && action === 'exchange') {
    const body = readJsonBody(req);
    const result = await exchangeHandoff(store, {
      code: body.code,
      verifier: body.verifier,
      redirectUri: body.redirect_uri,
    });
    res.status(200).json(result);
    return;
  }

  if (req.method === 'GET' && action === 'me') {
    const ticket = await requireVtypeTicket(req);
    const user = await store.getUser(ticket.email);
    if (!canUseVtype(user)) deny(403, 'vtype_disabled', 'VType is not allowed');
    const usage = store.userUsage ? await store.userUsage(user.email) : null;
    res.status(200).json({
      email: user.email,
      admin: user.role === 'admin',
      vtypeEnabled: true,
      ...(usage ? { usage } : {}),
    });
    return;
  }

  if (req.method === 'GET' && action === 'ledgerSnapshot') {
    const ticket = await requireVtypeTicket(req);
    if (typeof store.ledgerSnapshotWithAccess === 'function') {
      const result = await store.ledgerSnapshotWithAccess(ticket.email);
      if (!result.allowed) deny(403, 'vtype_disabled', 'VType is not allowed');
      res.status(200).json(result.snapshot);
      return;
    }
    const user = await store.getUser(ticket.email);
    if (!canUseVtype(user)) deny(403, 'vtype_disabled', 'VType is not allowed');
    if (typeof store.ledgerSnapshot !== 'function') deny(503, 'ledger_unavailable', 'Ledger snapshot is not available');
    res.status(200).json(await store.ledgerSnapshot(user.email));
    return;
  }

  if (req.method === 'POST' && action === 'ledgerFlush') {
    const expected = String(process.env.VTYPE_FLUSH_SECRET || '');
    const given = String(req.headers['x-vtype-flush-secret'] || '');
    if (!expected || given !== expected) deny(401, 'flush_denied', 'Flush denied');
    if (typeof store.applyFlush !== 'function') deny(503, 'ledger_unavailable', 'Ledger flush is not available');
    const body = readJsonBody(req);
    const accepted = await store.applyFlush(body.events);
    res.status(200).json({ ok: true, accepted });
    return;
  }

  if (req.method === 'POST' && action === 'reserve') {
    const ticket = await requireVtypeTicket(req);
    const user = await store.getUser(ticket.email);
    if (!canUseVtype(user)) deny(403, 'vtype_disabled', 'VType is not allowed');
    const body = readJsonBody(req);
    const seconds = Math.max(0, Number(body.seconds || 0));
    const limit = await store.getUserLimit(user.email);
    const used = await store.usedSeconds(user.email);
    if (limit.monthly_audio_seconds_limit > 0 && used + seconds > limit.monthly_audio_seconds_limit) {
      deny(429, 'user_limit', 'User limit reached');
    }
    const usd = body.kind === 'format' ? VTYPE_FORMAT_RESERVE_USD : estimateTranscribeUsd(Math.max(seconds, 10));
    const reservation = await store.reserve({ email: user.email, usd, seconds });
    if (!reservation) deny(429, 'org_limit', 'Monthly budget reached');
    res.status(200).json({ reservationId: reservation.id, reservedUsd: reservation.reservedUsd });
    return;
  }

  if (req.method === 'POST' && action === 'reserveMany') {
    const ticket = await requireVtypeTicket(req);
    const user = await store.getUser(ticket.email);
    if (!canUseVtype(user)) deny(403, 'vtype_disabled', 'VType is not allowed');
    const body = readJsonBody(req);
    const items = Array.isArray(body.items) ? body.items.slice(0, 2) : [];
    if (!items.length) deny(400, 'missing_items', 'Reservations are required');
    const seconds = items.reduce((sum, item) => sum + Math.max(0, Number(item.seconds || 0)), 0);
    const limit = await store.getUserLimit(user.email);
    const used = await store.usedSeconds(user.email);
    if (limit.monthly_audio_seconds_limit > 0 && used + seconds > limit.monthly_audio_seconds_limit) {
      deny(429, 'user_limit', 'User limit reached');
    }
    const reservations = [];
    for (const item of items) {
      const kind = item.kind === 'format' ? 'format' : 'transcribe';
      const itemSeconds = Math.max(0, Number(item.seconds || 0));
      const usd = kind === 'format' ? VTYPE_FORMAT_RESERVE_USD : estimateTranscribeUsd(Math.max(itemSeconds, 10));
      const reservation = await store.reserve({ email: user.email, usd, seconds: itemSeconds });
      if (!reservation) {
        for (const held of reservations) {
          await store.release({ reservationId: held.reservationId, email: user.email });
        }
        deny(429, 'org_limit', 'Monthly budget reached');
      }
      reservations.push({ kind, reservationId: reservation.id, reservedUsd: reservation.reservedUsd });
    }
    res.status(200).json({ reservations });
    return;
  }

  if (req.method === 'POST' && action === 'release') {
    const ticket = await requireVtypeTicket(req);
    const body = readJsonBody(req);
    const ok = await store.release({ reservationId: body.reservationId, email: ticket.email });
    res.status(200).json({ ok });
    return;
  }

  if (req.method === 'POST' && action === 'error') {
    const ticket = await requireVtypeTicket(req);
    const body = readJsonBody(req);
    await recordSafeError(store, ticket.email, body.path, body.status, body.code);
    res.status(200).json({ ok: true });
    return;
  }

  if (req.method === 'POST' && action === 'settle') {
    const ticket = await requireVtypeTicket(req);
    const body = readJsonBody(req);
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
    if (!ok) deny(409, 'reservation_invalid', 'Reservation is not active');
    res.status(200).json({ ok: true });
    return;
  }

  if (req.method === 'GET' && action === 'download-status') {
    const user = await requireLabUser(req, store);
    if (!canUseVtype(user)) deny(403, 'vtype_disabled', 'VType is not allowed');
    const ready = String(process.env.VTYPE_DOWNLOAD_READY || '') === '1';
    const url = ready ? String(process.env.VTYPE_DMG_URL || '') : '';
    res.status(200).json({
      ready: Boolean(ready && url),
      url: ready && url ? url : null,
    });
    return;
  }

  if (req.method === 'GET' && action === 'admin-summary') {
    const user = await requireLabUser(req, store);
    if (user.role !== 'admin') deny(403, 'admin_required', 'Forbidden: admin only');
    res.status(200).json(await store.summary());
    return;
  }

  if (req.method === 'POST' && action === 'admin-settings') {
    const user = await requireLabUser(req, store);
    if (user.role !== 'admin') deny(403, 'admin_required', 'Forbidden: admin only');
    const body = readJsonBody(req);
    if (body.monthlyYenCap) {
      const cap = Math.round(Number(body.monthlyYenCap));
      await store.setSetting('monthly_yen_cap', cap);
      await store.setSetting('groq_yen_cap', cap);
    }
    if (body.email && body.monthlyAudioSecondsLimit !== undefined) {
      await store.setUserLimit(String(body.email).toLowerCase(), Math.max(0, Math.round(Number(body.monthlyAudioSecondsLimit))));
    }
    if (body.email && body.vtypeEnabled !== undefined) {
      await store.setVtypeEnabled(String(body.email).toLowerCase(), Boolean(body.vtypeEnabled));
    }
    res.status(200).json(await store.summary());
    return;
  }

  res.status(404).json({ error: 'not_found' });
}
