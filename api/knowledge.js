/**
 * Knowledge API — single Vercel Function (Hobby 12-function limit)
 *
 * Rewrites (vercel.json):
 *   /api/knowledge-sources → /api/knowledge?resource=sources
 *   /api/knowledge-records → /api/knowledge?resource=records
 *   /api/knowledge-discoveries → /api/knowledge?resource=discoveries
 *   /api/knowledge-link-preview → /api/knowledge?resource=link-preview
 */
import { requireSession, enrichUserFromDb } from '../lib/auth.js';
import { withCors, readJsonBody } from '../lib/http.js';
import {
  canWriteKnowledgeRecord,
  canViewKnowledgeRecord,
  canCreateKnowledgeDiscovery,
  canViewKnowledgeDiscoveries,
} from '../lib/knowledge-access.js';
import {
  createKnowledgeRecord,
  updateKnowledgeRecord,
  deleteKnowledgeRecord,
  findKnowledgeRecordById,
  isKnowledgeRecordsTableReady,
} from '../lib/knowledge-records.js';
import { listKnowledgeSources, mapKnowledgeRecordToSource } from '../lib/knowledge-sources.js';
import {
  createKnowledgeDiscovery,
  updateKnowledgeDiscovery,
  setKnowledgeDiscoveryStatus,
  findKnowledgeDiscoveryById,
  listKnowledgeDiscoveries,
  listLatestVideoDiscoveries,
  listDiscoveriesForDailyReport,
  isKnowledgeDiscoveriesTableReady,
} from '../lib/knowledge-discoveries.js';
import { previewLink } from '../lib/link-preview.js';

function resolveKnowledgeResource(req) {
  const fromQuery = String(req.query?.resource || '').trim();
  if (
    fromQuery === 'sources'
    || fromQuery === 'records'
    || fromQuery === 'discoveries'
    || fromQuery === 'link-preview'
  ) {
    return fromQuery;
  }
  const url = String(req.url || '');
  if (url.includes('knowledge-link-preview')) return 'link-preview';
  if (url.includes('knowledge-discoveries')) return 'discoveries';
  if (url.includes('knowledge-records')) return 'records';
  if (url.includes('knowledge-sources')) return 'sources';
  return 'sources';
}

async function handleKnowledgeSources(req, res, user) {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  try {
    const result = await listKnowledgeSources(user, req.query || {});
    res.status(200).json({
      sources: result.sources,
      limit: result.limit,
      offset: result.offset,
      has_more: result.has_more,
      knowledge_records_ready: result.knowledge_records_ready,
    });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message || 'Failed to list knowledge sources' });
  }
}

async function handleKnowledgeRecords(req, res, user) {
  const recordId = String(req.query?.id || '').trim();

  const tableReady = await isKnowledgeRecordsTableReady();
  if (!tableReady) {
    res.status(503).json({
      error: 'knowledge_records テーブルが未適用です。db/migrations/2026-08-knowledge-records.sql を Neon に適用してください。',
    });
    return;
  }

  if (req.method === 'GET') {
    if (!recordId) {
      res.status(400).json({ error: 'id は必須です' });
      return;
    }
    try {
      const record = await findKnowledgeRecordById(recordId);
      if (!record) {
        res.status(404).json({ error: 'Record not found' });
        return;
      }
      if (!canViewKnowledgeRecord(user, record)) {
        res.status(403).json({ error: 'Forbidden' });
        return;
      }
      res.status(200).json({ record, source: mapKnowledgeRecordToSource(record) });
    } catch (e) {
      res.status(e.status || 500).json({ error: e.message || 'Failed to get record' });
    }
    return;
  }

  if (!canWriteKnowledgeRecord(user)) {
    res.status(403).json({ error: 'Forbidden: admin only' });
    return;
  }

  if (req.method === 'POST') {
    try {
      const body = readJsonBody(req);
      const record = await createKnowledgeRecord(user, body);
      res.status(201).json({ record, source: mapKnowledgeRecordToSource(record) });
    } catch (e) {
      res.status(e.status || 500).json({ error: e.message || 'Failed to create record' });
    }
    return;
  }

  if (req.method === 'PATCH') {
    const body = readJsonBody(req);
    const id = recordId || String(body.id || '').trim();
    if (!id) {
      res.status(400).json({ error: 'id は必須です' });
      return;
    }
    try {
      const record = await updateKnowledgeRecord(user, id, body);
      res.status(200).json({ record, source: mapKnowledgeRecordToSource(record) });
    } catch (e) {
      res.status(e.status || 500).json({ error: e.message || 'Failed to update record' });
    }
    return;
  }

  if (req.method === 'DELETE') {
    if (!recordId) {
      res.status(400).json({ error: 'id は必須です' });
      return;
    }
    try {
      await deleteKnowledgeRecord(user, recordId);
      res.status(200).json({ ok: true });
    } catch (e) {
      res.status(e.status || 500).json({ error: e.message || 'Failed to delete record' });
    }
    return;
  }

  res.status(405).json({ error: 'Method not allowed' });
}

async function ensureDiscoveriesReady(res) {
  const tableReady = await isKnowledgeDiscoveriesTableReady();
  if (!tableReady) {
    res.status(503).json({
      error: 'knowledge_discoveries テーブルが未適用です。db/migrations/2026-12-knowledge-discoveries.sql を Neon に適用してください。',
    });
    return false;
  }
  return true;
}

async function handleKnowledgeDiscoveries(req, res, user) {
  if (!canViewKnowledgeDiscoveries(user)) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  if (!(await ensureDiscoveriesReady(res))) return;

  const id = String(req.query?.id || '').trim();
  const action = String(req.query?.action || '').trim();
  const reportId = String(req.query?.daily_report_id || req.query?.dailyReportId || '').trim();

  if (req.method === 'GET') {
    try {
      if (action === 'home-videos') {
        const videos = await listLatestVideoDiscoveries(user, Number(req.query?.limit) || 4);
        res.status(200).json({ videos });
        return;
      }
      if (reportId) {
        const discoveries = await listDiscoveriesForDailyReport(user, reportId);
        res.status(200).json({ discoveries });
        return;
      }
      if (id) {
        const discovery = await findKnowledgeDiscoveryById(id);
        if (!discovery || discovery.status === 'deleted') {
          res.status(404).json({ error: 'Not found' });
          return;
        }
        if (discovery.status === 'revoked' && user.role !== 'admin') {
          const email = String(user.email || '').toLowerCase();
          if (email !== String(discovery.authorEmail || '').toLowerCase()) {
            res.status(404).json({ error: 'Not found' });
            return;
          }
        }
        res.status(200).json({ discovery });
        return;
      }
      const result = await listKnowledgeDiscoveries(user, req.query || {});
      res.status(200).json(result);
    } catch (e) {
      res.status(e.status || 500).json({ error: e.message || 'Failed to list discoveries' });
    }
    return;
  }

  if (req.method === 'POST') {
    if (!canCreateKnowledgeDiscovery(user)) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }
    try {
      const body = readJsonBody(req);
      const discovery = await createKnowledgeDiscovery(user, body);
      res.status(201).json({ discovery });
    } catch (e) {
      res.status(e.status || 500).json({ error: e.message || 'Failed to create discovery' });
    }
    return;
  }

  if (req.method === 'PATCH') {
    const body = readJsonBody(req);
    const targetId = id || String(body.id || '').trim();
    if (!targetId) {
      res.status(400).json({ error: 'id は必須です' });
      return;
    }
    try {
      if (body.status === 'revoked' || body.status === 'deleted' || body.status === 'published') {
        const discovery = await setKnowledgeDiscoveryStatus(user, targetId, body.status);
        res.status(200).json({ discovery });
        return;
      }
      const discovery = await updateKnowledgeDiscovery(user, targetId, body);
      res.status(200).json({ discovery });
    } catch (e) {
      res.status(e.status || 500).json({ error: e.message || 'Failed to update discovery' });
    }
    return;
  }

  if (req.method === 'DELETE') {
    if (!id) {
      res.status(400).json({ error: 'id は必須です' });
      return;
    }
    try {
      const discovery = await setKnowledgeDiscoveryStatus(user, id, 'revoked');
      res.status(200).json({ ok: true, discovery });
    } catch (e) {
      res.status(e.status || 500).json({ error: e.message || 'Failed to revoke discovery' });
    }
    return;
  }

  res.status(405).json({ error: 'Method not allowed' });
}

async function handleLinkPreview(req, res, user) {
  if (!canViewKnowledgeDiscoveries(user)) {
    res.status(403).json({ error: 'Forbidden' });
    return;
  }
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  try {
    const body = readJsonBody(req);
    const result = await previewLink(body.url || body.href || '');
    const preview = {
      url: result.url,
      urlNormalized: result.url_normalized,
      url_normalized: result.url_normalized,
      mediaKind: result.media_kind,
      media_kind: result.media_kind,
      title: result.title,
      thumbnailUrl: result.thumbnail_url,
      thumbnail_url: result.thumbnail_url,
      embedProvider: result.embed_provider,
      embed_provider: result.embed_provider,
      embedId: result.embed_id,
      embed_id: result.embed_id,
    };
    if (result.ok) {
      res.status(200).json({ ok: true, preview });
      return;
    }
    res.status(200).json({
      ok: false,
      error: result.preview_error || 'preview_failed',
      preview,
    });
  } catch (e) {
    res.status(e.status || 500).json({ error: e.message || 'Preview failed' });
  }
}

export default withCors(async (req, res) => {
  const session = await requireSession(req);
  const user = await enrichUserFromDb(session);
  const resource = resolveKnowledgeResource(req);
  if (resource === 'records') {
    await handleKnowledgeRecords(req, res, user);
    return;
  }
  if (resource === 'discoveries') {
    await handleKnowledgeDiscoveries(req, res, user);
    return;
  }
  if (resource === 'link-preview') {
    await handleLinkPreview(req, res, user);
    return;
  }
  await handleKnowledgeSources(req, res, user);
});
