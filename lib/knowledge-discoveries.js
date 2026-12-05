/**
 * みんなの発見 — 研究室内 URL/動画共有（日報本文とは独立）
 */
import { getDb } from './db.js';
import { toIlikePattern } from './daily-reports.js';
import {
  canViewKnowledgeDiscoveries,
  canEditKnowledgeDiscovery,
} from './knowledge-access.js';
import { normalizeUrlInput, classifyMediaFromUrl, previewLink } from './link-preview.js';

let discoveriesTableReadyCache = null;

/** @type {Map<string, object>|null} */
let memoryStore = null;

export function __testUseMemoryDiscoveries(enabled = true) {
  memoryStore = enabled ? new Map() : null;
  discoveriesTableReadyCache = enabled ? true : null;
}

export function __testResetMemoryDiscoveries() {
  if (memoryStore) memoryStore.clear();
}

export async function isKnowledgeDiscoveriesTableReady() {
  if (memoryStore) return true;
  if (discoveriesTableReadyCache !== null) return discoveriesTableReadyCache;
  try {
    const sql = getDb();
    const rows = await sql`
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name = 'knowledge_discoveries'
      LIMIT 1
    `;
    discoveriesTableReadyCache = rows.length > 0;
  } catch {
    discoveriesTableReadyCache = false;
  }
  return discoveriesTableReadyCache;
}

export function resetKnowledgeDiscoveriesTableReadyCache() {
  discoveriesTableReadyCache = null;
}

function authorDisplayName(user) {
  return String(user.display_name || user.name || user.email || 'メンバー').trim() || 'メンバー';
}

function authorEmail(user) {
  return String(user.email || '').trim().toLowerCase();
}

export function mapDiscoveryRow(row) {
  if (!row) return null;
  const mapped = {
    id: row.id,
    url: row.url,
    url_normalized: row.url_normalized,
    media_kind: row.media_kind,
    title: row.title,
    comment_text: row.comment_text,
    reason_text: row.reason_text ?? null,
    tags: Array.isArray(row.tags) ? row.tags : [],
    thumbnail_url: row.thumbnail_url ?? null,
    embed_provider: row.embed_provider ?? null,
    embed_id: row.embed_id ?? null,
    status: row.status,
    author_email: row.author_email,
    author_student_id: row.author_student_id ?? null,
    author_display_name: row.author_display_name,
    author_role: row.author_role,
    daily_report_id: row.daily_report_id ?? null,
    client_item_key: row.client_item_key ?? null,
    shared_at: row.shared_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  // camelCase aliases（フロント互換）
  mapped.urlNormalized = mapped.url_normalized;
  mapped.mediaKind = mapped.media_kind;
  mapped.commentText = mapped.comment_text;
  mapped.reasonText = mapped.reason_text;
  mapped.thumbnailUrl = mapped.thumbnail_url;
  mapped.embedProvider = mapped.embed_provider;
  mapped.embedId = mapped.embed_id;
  mapped.authorEmail = mapped.author_email;
  mapped.authorStudentId = mapped.author_student_id;
  mapped.authorDisplayName = mapped.author_display_name;
  mapped.authorRole = mapped.author_role;
  mapped.dailyReportId = mapped.daily_report_id;
  mapped.clientItemKey = mapped.client_item_key;
  mapped.sharedAt = mapped.shared_at;
  mapped.createdAt = mapped.created_at;
  mapped.updatedAt = mapped.updated_at;
  return mapped;
}

function parseTags(raw) {
  if (raw == null || raw === '') return [];
  if (Array.isArray(raw)) {
    return raw.map((t) => String(t).trim()).filter(Boolean).slice(0, 12);
  }
  return String(raw)
    .split(/[,、]/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 12);
}

export function validateDiscoveryInput(body = {}, { requireUrl = true } = {}) {
  const errors = [];
  let url = null;
  let urlNormalized = null;
  if (requireUrl || body.url != null) {
    const norm = normalizeUrlInput(body.url);
    if (!norm.ok) errors.push(norm.error);
    else {
      url = norm.href;
      urlNormalized = norm.href;
    }
  }

  const comment = String(body.comment_text ?? body.commentText ?? '').trim();
  if (!comment) errors.push('一言コメントは必須です');
  if (comment.length > 500) errors.push('一言コメントは500文字以内にしてください');

  let reason = body.reason_text ?? body.reasonText;
  if (reason != null) {
    reason = String(reason).trim();
    if (!reason) reason = null;
    else if (reason.length > 2000) errors.push('紹介理由は2000文字以内にしてください');
  } else {
    reason = null;
  }

  let title = String(body.title ?? '').trim();
  if (title.length > 300) errors.push('タイトルは300文字以内にしてください');

  const tags = parseTags(body.tags);

  const clientItemKeyRaw = body.client_item_key ?? body.clientItemKey ?? null;
  const clientItemKey = clientItemKeyRaw != null && String(clientItemKeyRaw).trim()
    ? String(clientItemKeyRaw).trim().slice(0, 120)
    : null;

  const dailyReportIdRaw = body.daily_report_id ?? body.dailyReportId ?? null;
  const dailyReportId = dailyReportIdRaw != null && String(dailyReportIdRaw).trim()
    ? String(dailyReportIdRaw).trim()
    : null;

  if (errors.length) {
    const err = new Error(errors[0]);
    err.status = 400;
    err.errors = errors;
    throw err;
  }

  return {
    url,
    urlNormalized,
    comment,
    reason,
    title,
    tags,
    clientItemKey,
    dailyReportId,
    thumbnail_url: body.thumbnail_url ?? body.thumbnailUrl ?? null,
    embed_provider: body.embed_provider ?? body.embedProvider ?? null,
    embed_id: body.embed_id ?? body.embedId ?? null,
    media_kind: body.media_kind ?? body.mediaKind ?? null,
  };
}

async function enrichFromPreview(input, { fetchPreview = true, previewOpts } = {}) {
  let media_kind = input.media_kind;
  let embed_provider = input.embed_provider;
  let embed_id = input.embed_id;
  let thumbnail_url = input.thumbnail_url ? String(input.thumbnail_url).slice(0, 2000) : null;
  let title = input.title;

  const classified = classifyMediaFromUrl(input.urlNormalized || input.url);
  if (!media_kind) media_kind = classified.media_kind;
  if (!embed_provider) embed_provider = classified.embed_provider;
  if (!embed_id) embed_id = classified.embed_id;

  if (fetchPreview && input.url) {
    try {
      const preview = await previewLink(input.url, previewOpts);
      if (!title && preview.title) title = preview.title;
      if (!thumbnail_url && preview.thumbnail_url) thumbnail_url = preview.thumbnail_url;
      if (!embed_provider && preview.embed_provider) embed_provider = preview.embed_provider;
      if (!embed_id && preview.embed_id) embed_id = preview.embed_id;
      if (preview.media_kind) media_kind = preview.media_kind;
    } catch {
      /* プレビュー失敗でも投稿可 */
    }
  }

  if (!title) {
    try {
      title = new URL(input.urlNormalized || input.url).hostname;
    } catch {
      title = '共有リンク';
    }
  }

  return {
    ...input,
    title: String(title).slice(0, 300),
    media_kind: media_kind === 'video' ? 'video' : 'webpage',
    embed_provider: embed_provider || null,
    embed_id: embed_id || null,
    thumbnail_url,
  };
}

function memoryList(params) {
  let rows = [...memoryStore.values()].map(mapDiscoveryRow);
  rows = rows.filter((r) => r.status === (params.status || 'published'));
  if (params.mediaKind) rows = rows.filter((r) => r.media_kind === params.mediaKind);
  if (params.authorEmail) {
    const ae = params.authorEmail.toLowerCase();
    rows = rows.filter((r) => r.author_email === ae);
  }
  if (params.dailyReportId) {
    rows = rows.filter((r) => String(r.daily_report_id) === String(params.dailyReportId));
  }
  if (params.tag) {
    const t = params.tag.toLowerCase();
    rows = rows.filter((r) => (r.tags || []).some((x) => String(x).toLowerCase() === t));
  }
  if (params.q) {
    const q = params.q.toLowerCase();
    rows = rows.filter((r) =>
      [r.title, r.comment_text, r.reason_text, r.url].some((x) => String(x || '').toLowerCase().includes(q)));
  }
  rows.sort((a, b) => new Date(b.shared_at) - new Date(a.shared_at) || String(b.id).localeCompare(String(a.id)));
  const slice = rows.slice(params.offset, params.offset + params.limit);
  return { rows: slice, has_more: rows.length > params.offset + params.limit };
}

export function parseDiscoveryListParams(query = {}) {
  const limit = Math.min(Math.max(Number(query.limit) || 20, 1), 50);
  const offset = Math.max(Number(query.offset) || 0, 0);
  const q = String(query.q || '').trim();
  const mediaKind = String(query.media_kind || query.mediaKind || '').trim() || null;
  if (mediaKind && mediaKind !== 'video' && mediaKind !== 'webpage') {
    const err = new Error('media_kind は video / webpage のいずれかです');
    err.status = 400;
    throw err;
  }
  const tag = String(query.tag || '').trim() || null;
  const authorEmail = String(query.author_email || query.authorEmail || '').trim().toLowerCase() || null;
  const dailyReportId = String(query.daily_report_id || query.dailyReportId || '').trim() || null;
  return {
    limit,
    offset,
    q,
    mediaKind,
    tag,
    authorEmail,
    dailyReportId,
    status: 'published',
  };
}

export async function listKnowledgeDiscoveries(user, query = {}) {
  if (!canViewKnowledgeDiscoveries(user)) {
    const err = new Error('Forbidden');
    err.status = 403;
    throw err;
  }
  const ready = await isKnowledgeDiscoveriesTableReady();
  if (!ready) {
    return { discoveries: [], limit: 20, offset: 0, has_more: false, discoveries_ready: false };
  }

  const params = parseDiscoveryListParams(query);

  if (memoryStore) {
    const { rows, has_more } = memoryList(params);
    return {
      discoveries: rows,
      limit: params.limit,
      offset: params.offset,
      has_more,
      discoveries_ready: true,
    };
  }

  const sql = getDb();
  const qPattern = toIlikePattern(params.q);
  const tag = params.tag;
  const rows = await sql`
    SELECT id, url, url_normalized, media_kind, title, comment_text, reason_text, tags,
           thumbnail_url, embed_provider, embed_id, status,
           author_email, author_student_id, author_display_name, author_role,
           daily_report_id, client_item_key, shared_at, created_at, updated_at
    FROM knowledge_discoveries
    WHERE status = 'published'
      AND (${params.mediaKind}::text IS NULL OR media_kind = ${params.mediaKind})
      AND (${params.authorEmail}::text IS NULL OR author_email = ${params.authorEmail})
      AND (${params.dailyReportId}::uuid IS NULL OR daily_report_id = ${params.dailyReportId}::uuid)
      AND (${tag}::text IS NULL OR ${tag} = ANY(tags))
      AND (${qPattern}::text IS NULL OR (
        title ILIKE ${qPattern} ESCAPE '\\'
        OR comment_text ILIKE ${qPattern} ESCAPE '\\'
        OR reason_text ILIKE ${qPattern} ESCAPE '\\'
        OR url ILIKE ${qPattern} ESCAPE '\\'
      ))
    ORDER BY shared_at DESC, id DESC
    LIMIT ${params.limit + 1}
    OFFSET ${params.offset}
  `;
  const hasMore = rows.length > params.limit;
  const page = hasMore ? rows.slice(0, params.limit) : rows;
  return {
    discoveries: page.map(mapDiscoveryRow),
    limit: params.limit,
    offset: params.offset,
    has_more: hasMore,
    discoveries_ready: true,
  };
}

export async function listLatestVideoDiscoveries(user, limit = 4) {
  const result = await listKnowledgeDiscoveries(user, {
    media_kind: 'video',
    limit,
    offset: 0,
  });
  return result.discoveries || [];
}

export async function listDiscoveriesForDailyReport(user, dailyReportId) {
  if (!canViewKnowledgeDiscoveries(user)) {
    const err = new Error('Forbidden');
    err.status = 403;
    throw err;
  }
  // 編集フォーム用: published + revoked（deleted 除外）
  if (memoryStore) {
    const rows = [...memoryStore.values()]
      .map(mapDiscoveryRow)
      .filter((r) => r.daily_report_id === dailyReportId && r.status !== 'deleted')
      .sort((a, b) => new Date(b.shared_at) - new Date(a.shared_at));
    return rows;
  }
  const sql = getDb();
  const rows = await sql`
    SELECT id, url, url_normalized, media_kind, title, comment_text, reason_text, tags,
           thumbnail_url, embed_provider, embed_id, status,
           author_email, author_student_id, author_display_name, author_role,
           daily_report_id, client_item_key, shared_at, created_at, updated_at
    FROM knowledge_discoveries
    WHERE daily_report_id = ${dailyReportId}::uuid
      AND status IN ('published', 'revoked')
    ORDER BY shared_at DESC
  `;
  return rows.map(mapDiscoveryRow);
}

export async function findDiscoveryById(id) {
  if (memoryStore) {
    return mapDiscoveryRow(memoryStore.get(String(id)) || null);
  }
  const sql = getDb();
  const rows = await sql`
    SELECT id, url, url_normalized, media_kind, title, comment_text, reason_text, tags,
           thumbnail_url, embed_provider, embed_id, status,
           author_email, author_student_id, author_display_name, author_role,
           daily_report_id, client_item_key, shared_at, created_at, updated_at
    FROM knowledge_discoveries
    WHERE id = ${id}
    LIMIT 1
  `;
  return mapDiscoveryRow(rows[0] || null);
}

export async function findDiscoveryByClientItemKey(key) {
  if (!key) return null;
  if (memoryStore) {
    for (const row of memoryStore.values()) {
      if (row.client_item_key === key) return mapDiscoveryRow(row);
    }
    return null;
  }
  const sql = getDb();
  const rows = await sql`
    SELECT id, url, url_normalized, media_kind, title, comment_text, reason_text, tags,
           thumbnail_url, embed_provider, embed_id, status,
           author_email, author_student_id, author_display_name, author_role,
           daily_report_id, client_item_key, shared_at, created_at, updated_at
    FROM knowledge_discoveries
    WHERE client_item_key = ${key}
    LIMIT 1
  `;
  return mapDiscoveryRow(rows[0] || null);
}

export async function findKnowledgeDiscoveryById(id) {
  return findDiscoveryById(id);
}

export async function createKnowledgeDiscovery(user, body, opts = {}) {
  if (!canViewKnowledgeDiscoveries(user)) {
    const err = new Error('Forbidden');
    err.status = 403;
    throw err;
  }
  const ready = await isKnowledgeDiscoveriesTableReady();
  if (!ready) {
    const err = new Error('knowledge_discoveries テーブルが未適用です');
    err.status = 503;
    throw err;
  }

  const input = validateDiscoveryInput(body, { requireUrl: true });
  if (input.clientItemKey) {
    const existing = await findDiscoveryByClientItemKey(input.clientItemKey);
    if (existing && existing.status === 'published') {
      // 再試行・再保存: 同一キーは更新（shared_at は維持）
      return updateKnowledgeDiscovery(user, existing.id, {
        url: input.url,
        comment_text: input.comment,
        reason_text: input.reason,
        title: input.title || existing.title,
        tags: input.tags,
        thumbnail_url: input.thumbnail_url || existing.thumbnail_url,
        media_kind: input.media_kind || existing.media_kind,
        embed_provider: input.embed_provider || existing.embed_provider,
        embed_id: input.embed_id || existing.embed_id,
      });
    }
    if (existing && (existing.status === 'revoked' || existing.status === 'deleted')) {
      const enrichedExisting = await enrichFromPreview(input, {
        fetchPreview: opts.fetchPreview !== false,
        previewOpts: opts.previewOpts,
      });
      await updateKnowledgeDiscovery(user, existing.id, {
        url: enrichedExisting.url,
        comment_text: enrichedExisting.comment,
        reason_text: enrichedExisting.reason,
        title: enrichedExisting.title,
        tags: enrichedExisting.tags,
        thumbnail_url: enrichedExisting.thumbnail_url,
        media_kind: enrichedExisting.media_kind,
        embed_provider: enrichedExisting.embed_provider,
        embed_id: enrichedExisting.embed_id,
      });
      return setKnowledgeDiscoveryStatus(user, existing.id, 'published');
    }
  }

  const enriched = await enrichFromPreview(input, {
    fetchPreview: opts.fetchPreview !== false,
    previewOpts: opts.previewOpts,
  });

  const now = new Date().toISOString();
  const row = {
    id: opts.id || crypto.randomUUID(),
    url: enriched.url,
    url_normalized: enriched.urlNormalized,
    media_kind: enriched.media_kind,
    title: enriched.title,
    comment_text: enriched.comment,
    reason_text: enriched.reason,
    tags: enriched.tags,
    thumbnail_url: enriched.thumbnail_url,
    embed_provider: enriched.embed_provider,
    embed_id: enriched.embed_id,
    status: 'published',
    author_email: authorEmail(user),
    author_student_id: user.studentId || user.id || null,
    author_display_name: authorDisplayName(user),
    author_role: user.role === 'admin' ? 'admin' : 'student',
    daily_report_id: enriched.dailyReportId,
    client_item_key: enriched.clientItemKey,
    shared_at: now,
    created_at: now,
    updated_at: now,
  };

  if (memoryStore) {
    if (enriched.clientItemKey) {
      for (const [id, prev] of memoryStore.entries()) {
        if (prev.client_item_key === enriched.clientItemKey) {
          const restored = {
            ...prev,
            ...row,
            id: prev.id,
            shared_at: prev.status === 'published' ? prev.shared_at : now,
            created_at: prev.created_at,
          };
          memoryStore.set(id, restored);
          return mapDiscoveryRow(restored);
        }
      }
    }
    memoryStore.set(row.id, row);
    return mapDiscoveryRow(row);
  }

  const sql = getDb();
  try {
    const inserted = await sql`
      INSERT INTO knowledge_discoveries (
        url, url_normalized, media_kind, title, comment_text, reason_text, tags,
        thumbnail_url, embed_provider, embed_id, status,
        author_email, author_student_id, author_display_name, author_role,
        daily_report_id, client_item_key
      ) VALUES (
        ${row.url}, ${row.url_normalized}, ${row.media_kind}, ${row.title},
        ${row.comment_text}, ${row.reason_text}, ${row.tags},
        ${row.thumbnail_url}, ${row.embed_provider}, ${row.embed_id}, 'published',
        ${row.author_email}, ${row.author_student_id}, ${row.author_display_name}, ${row.author_role},
        ${row.daily_report_id}, ${row.client_item_key}
      )
      RETURNING id, url, url_normalized, media_kind, title, comment_text, reason_text, tags,
                thumbnail_url, embed_provider, embed_id, status,
                author_email, author_student_id, author_display_name, author_role,
                daily_report_id, client_item_key, shared_at, created_at, updated_at
    `;
    return mapDiscoveryRow(inserted[0]);
  } catch (e) {
    if (enriched.clientItemKey) {
      const again = await findDiscoveryByClientItemKey(enriched.clientItemKey);
      if (again) {
        // 再試行時: 同一キーがあれば更新して返す（shared_at は維持）
        return updateKnowledgeDiscovery(user, again.id, {
          url: enriched.url,
          comment_text: enriched.comment,
          reason_text: enriched.reason,
          title: enriched.title,
          tags: enriched.tags,
          thumbnail_url: enriched.thumbnail_url,
          media_kind: enriched.media_kind,
          embed_provider: enriched.embed_provider,
          embed_id: enriched.embed_id,
        });
      }
    }
    throw e;
  }
}

export async function updateKnowledgeDiscovery(user, id, body) {
  const existing = await findDiscoveryById(id);
  if (!existing || existing.status === 'deleted') {
    const err = new Error('Not found');
    err.status = 404;
    throw err;
  }
  if (!canEditKnowledgeDiscovery(user, existing)) {
    const err = new Error('Forbidden');
    err.status = 403;
    throw err;
  }

  const patch = validateDiscoveryInput(
    {
      url: body.url != null ? body.url : existing.url,
      comment_text: body.comment_text ?? body.commentText ?? existing.comment_text,
      reason_text: body.reason_text !== undefined || body.reasonText !== undefined
        ? (body.reason_text ?? body.reasonText)
        : existing.reason_text,
      title: body.title !== undefined ? body.title : existing.title,
      tags: body.tags !== undefined ? body.tags : existing.tags,
      thumbnail_url: body.thumbnail_url ?? body.thumbnailUrl ?? existing.thumbnail_url,
      media_kind: body.media_kind ?? body.mediaKind ?? existing.media_kind,
      embed_provider: body.embed_provider ?? body.embedProvider ?? existing.embed_provider,
      embed_id: body.embed_id ?? body.embedId ?? existing.embed_id,
    },
    { requireUrl: true },
  );

  const enriched = await enrichFromPreview(patch, {
    fetchPreview: body.url != null && String(body.url).trim() !== existing.url,
  });

  if (memoryStore) {
    const prev = memoryStore.get(String(id));
    const next = {
      ...prev,
      url: enriched.url,
      url_normalized: enriched.urlNormalized,
      media_kind: enriched.media_kind,
      title: enriched.title,
      comment_text: enriched.comment,
      reason_text: enriched.reason,
      tags: enriched.tags,
      thumbnail_url: enriched.thumbnail_url,
      embed_provider: enriched.embed_provider,
      embed_id: enriched.embed_id,
      updated_at: new Date().toISOString(),
      // shared_at は更新しない
    };
    memoryStore.set(String(id), next);
    return mapDiscoveryRow(next);
  }

  const sql = getDb();
  const rows = await sql`
    UPDATE knowledge_discoveries SET
      url = ${enriched.url},
      url_normalized = ${enriched.urlNormalized},
      media_kind = ${enriched.media_kind},
      title = ${enriched.title},
      comment_text = ${enriched.comment},
      reason_text = ${enriched.reason},
      tags = ${enriched.tags},
      thumbnail_url = ${enriched.thumbnail_url},
      embed_provider = ${enriched.embed_provider},
      embed_id = ${enriched.embed_id},
      updated_at = NOW()
    WHERE id = ${id}
    RETURNING id, url, url_normalized, media_kind, title, comment_text, reason_text, tags,
              thumbnail_url, embed_provider, embed_id, status,
              author_email, author_student_id, author_display_name, author_role,
              daily_report_id, client_item_key, shared_at, created_at, updated_at
  `;
  return mapDiscoveryRow(rows[0]);
}

export async function setKnowledgeDiscoveryStatus(user, id, status) {
  const nextStatus = String(status || '').trim();
  if (!['published', 'revoked', 'deleted'].includes(nextStatus)) {
    const err = new Error('status が不正です');
    err.status = 400;
    throw err;
  }
  const existing = await findDiscoveryById(id);
  if (!existing || existing.status === 'deleted') {
    const err = new Error('Not found');
    err.status = 404;
    throw err;
  }
  if (!canEditKnowledgeDiscovery(user, existing)) {
    const err = new Error('Forbidden');
    err.status = 403;
    throw err;
  }

  if (memoryStore) {
    const prev = memoryStore.get(String(id));
    const next = { ...prev, status: nextStatus, updated_at: new Date().toISOString() };
    memoryStore.set(String(id), next);
    return mapDiscoveryRow(next);
  }

  const sql = getDb();
  const rows = await sql`
    UPDATE knowledge_discoveries
    SET status = ${nextStatus}, updated_at = NOW()
    WHERE id = ${id}
    RETURNING id, url, url_normalized, media_kind, title, comment_text, reason_text, tags,
              thumbnail_url, embed_provider, embed_id, status,
              author_email, author_student_id, author_display_name, author_role,
              daily_report_id, client_item_key, shared_at, created_at, updated_at
  `;
  return mapDiscoveryRow(rows[0]);
}

export async function revokeKnowledgeDiscovery(user, id) {
  return setKnowledgeDiscoveryStatus(user, id, 'revoked');
}

/**
 * 日報保存後: 選択された共有項目を upsert。共有オフの既存は取り消さない
 * （明示的な取り消しのみ）。返却は成功/失敗の明細。
 */
export async function syncDiscoveriesFromDailyReport(user, dailyReportId, items = [], opts = {}) {
  const results = [];
  for (const item of items) {
    if (!item || !item.share) {
      results.push({
        client_item_key: item?.client_item_key || item?.clientItemKey || null,
        skipped: true,
        reason: 'share_off',
      });
      continue;
    }
    try {
      const discovery = await createKnowledgeDiscovery(
        user,
        {
          ...item,
          daily_report_id: dailyReportId,
          client_item_key: item.client_item_key || item.clientItemKey,
        },
        opts,
      );
      results.push({
        client_item_key: discovery.client_item_key,
        discovery_id: discovery.id,
        ok: true,
        discovery,
      });
    } catch (e) {
      results.push({
        client_item_key: item.client_item_key || item.clientItemKey || null,
        ok: false,
        error: e.message || 'share_failed',
        status: e.status || 500,
      });
    }
  }
  return results;
}
