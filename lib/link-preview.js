/**
 * URL 正規化・種別判定・安全なメタ取得（SSRF 対策付き）。
 * 任意 iframe / 外部 HTML の挿入は行わない。動画ファイルはダウンロードしない。
 */

const PREVIEW_TIMEOUT_MS = 5000;
const PREVIEW_MAX_BYTES = 512 * 1024;
const MAX_REDIRECTS = 3;

const BLOCKED_HOSTS = new Set([
  'localhost',
  'metadata.google.internal',
  'metadata',
]);

export function normalizeUrlInput(raw) {
  const s = String(raw || '').trim();
  if (!s) return { ok: false, error: 'URL は必須です' };
  let url;
  try {
    url = new URL(s);
  } catch {
    try {
      url = new URL(`https://${s}`);
    } catch {
      return { ok: false, error: 'URL の形式が不正です' };
    }
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return { ok: false, error: 'http / https の URL のみ利用できます' };
  }
  url.hash = '';
  return { ok: true, url, href: url.toString() };
}

export function isBlockedHostname(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/\.$/, '');
  if (!host) return true;
  if (BLOCKED_HOSTS.has(host)) return true;
  if (host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (host === '0.0.0.0') return true;
  return false;
}

export function isPrivateOrLocalIp(ip) {
  const s = String(ip || '').trim().toLowerCase();
  if (!s) return true;
  if (s === '::1' || s === '0:0:0:0:0:0:0:1') return true;
  if (s.startsWith('fe80:') || s.startsWith('fc') || s.startsWith('fd')) return true;
  const m = s.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (!m) return false;
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 0) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

/** DNS 解決結果の IP がプライベートなら拒否 */
export async function assertSafeOutboundUrl(url, { lookupFn } = {}) {
  const u = url instanceof URL ? url : new URL(String(url));
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    const err = new Error('許可されていないプロトコルです');
    err.code = 'url_protocol_blocked';
    throw err;
  }
  if (isBlockedHostname(u.hostname)) {
    const err = new Error('内部ホストへのアクセスは禁止されています');
    err.code = 'url_host_blocked';
    throw err;
  }
  // リテラル IP
  if (/^\d+\.\d+\.\d+\.\d+$/.test(u.hostname) || u.hostname.includes(':')) {
    if (isPrivateOrLocalIp(u.hostname)) {
      const err = new Error('プライベート IP へのアクセスは禁止されています');
      err.code = 'url_ip_blocked';
      throw err;
    }
    return;
  }
  const lookup = lookupFn || (async (hostname) => {
    const dns = await import('node:dns/promises');
    const results = await dns.lookup(hostname, { all: true, verbatim: true });
    return results.map((r) => r.address);
  });
  let addrs;
  try {
    addrs = await lookup(u.hostname);
  } catch {
    const err = new Error('ホスト名を解決できませんでした');
    err.code = 'url_dns_failed';
    throw err;
  }
  if (!addrs?.length || addrs.some(isPrivateOrLocalIp)) {
    const err = new Error('解決先がプライベート IP のため拒否しました');
    err.code = 'url_ip_blocked';
    throw err;
  }
}

export function classifyMediaFromUrl(href) {
  const { ok, url } = normalizeUrlInput(href);
  if (!ok) return { media_kind: 'webpage', embed_provider: null, embed_id: null };
  const host = url.hostname.replace(/^www\./, '').toLowerCase();

  // YouTube
  if (host === 'youtube.com' || host === 'm.youtube.com' || host === 'music.youtube.com') {
    const id = url.searchParams.get('v');
    if (id && /^[\w-]{6,32}$/.test(id)) {
      return { media_kind: 'video', embed_provider: 'youtube', embed_id: id };
    }
    const shorts = url.pathname.match(/^\/shorts\/([\w-]{6,32})/);
    if (shorts) {
      return { media_kind: 'video', embed_provider: 'youtube', embed_id: shorts[1] };
    }
    const embed = url.pathname.match(/^\/embed\/([\w-]{6,32})/);
    if (embed) {
      return { media_kind: 'video', embed_provider: 'youtube', embed_id: embed[1] };
    }
  }
  if (host === 'youtu.be') {
    const id = url.pathname.replace(/^\//, '').split('/')[0];
    if (id && /^[\w-]{6,32}$/.test(id)) {
      return { media_kind: 'video', embed_provider: 'youtube', embed_id: id };
    }
  }

  // Vimeo（埋め込み可否はクライアント側で判断。種別は video）
  if (host === 'vimeo.com' || host === 'player.vimeo.com') {
    const m = url.pathname.match(/\/(?:video\/)?(\d{6,12})/);
    if (m) {
      return { media_kind: 'video', embed_provider: 'vimeo', embed_id: m[1] };
    }
  }

  return { media_kind: 'webpage', embed_provider: null, embed_id: null };
}

export function youtubeThumbnailUrl(videoId) {
  return `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
}

function extractMeta(html, prop) {
  const patterns = [
    new RegExp(`<meta[^>]+property=["']${prop}["'][^>]+content=["']([^"']+)["']`, 'i'),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+property=["']${prop}["']`, 'i'),
    new RegExp(`<meta[^>]+name=["']${prop}["'][^>]+content=["']([^"']+)["']`, 'i'),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+name=["']${prop}["']`, 'i'),
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m?.[1]) return decodeHtmlEntities(m[1].trim());
  }
  return '';
}

function extractTitleTag(html) {
  const m = html.match(/<title[^>]*>([^<]*)<\/title>/i);
  return m?.[1] ? decodeHtmlEntities(m[1].trim()) : '';
}

function decodeHtmlEntities(s) {
  return String(s)
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

/**
 * @returns {Promise<{
 *   ok: boolean,
 *   url: string,
 *   url_normalized: string,
 *   media_kind: 'video'|'webpage',
 *   title: string,
 *   thumbnail_url: string|null,
 *   embed_provider: string|null,
 *   embed_id: string|null,
 *   preview_error?: string
 * }>}
 */
export async function previewLink(rawUrl, opts = {}) {
  const norm = normalizeUrlInput(rawUrl);
  if (!norm.ok) {
    return {
      ok: false,
      url: String(rawUrl || ''),
      url_normalized: '',
      media_kind: 'webpage',
      title: '',
      thumbnail_url: null,
      embed_provider: null,
      embed_id: null,
      preview_error: norm.error,
    };
  }

  const classified = classifyMediaFromUrl(norm.href);
  const base = {
    ok: true,
    url: norm.href,
    url_normalized: norm.href,
    media_kind: classified.media_kind,
    title: '',
    thumbnail_url: null,
    embed_provider: classified.embed_provider,
    embed_id: classified.embed_id,
  };

  if (classified.embed_provider === 'youtube' && classified.embed_id) {
    base.title = `YouTube 動画 (${classified.embed_id})`;
    base.thumbnail_url = youtubeThumbnailUrl(classified.embed_id);
  }

  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  if (!fetchImpl) {
    return { ...base, preview_error: base.title ? undefined : 'fetch_unavailable' };
  }

  try {
    await assertSafeOutboundUrl(norm.url, { lookupFn: opts.lookupFn });
  } catch (e) {
    return {
      ...base,
      ok: false,
      preview_error: e.message || 'url_blocked',
    };
  }

  // YouTube は oEmbed（公式）でタイトル取得を試行。失敗しても投稿可能。
  if (classified.embed_provider === 'youtube' && classified.embed_id) {
    try {
      const oembed = new URL('https://www.youtube.com/oembed');
      oembed.searchParams.set('url', `https://www.youtube.com/watch?v=${classified.embed_id}`);
      oembed.searchParams.set('format', 'json');
      await assertSafeOutboundUrl(oembed, { lookupFn: opts.lookupFn });
      const res = await fetchWithLimits(oembed.toString(), { fetchImpl, lookupFn: opts.lookupFn });
      if (res.ok) {
        const data = JSON.parse(res.bodyText);
        if (data.title) base.title = String(data.title).slice(0, 300);
        if (data.thumbnail_url) base.thumbnail_url = String(data.thumbnail_url);
      }
    } catch {
      // keep fallback title/thumb
    }
    return base;
  }

  // 一般 Web: HTML 先頭のみ読み、og:title / title
  try {
    const res = await fetchWithLimits(norm.href, { fetchImpl, lookupFn: opts.lookupFn });
    if (!res.ok) {
      return { ...base, preview_error: `fetch_status_${res.status}` };
    }
    const html = res.bodyText;
    const ogTitle = extractMeta(html, 'og:title') || extractTitleTag(html);
    const ogImage = extractMeta(html, 'og:image');
    if (ogTitle) base.title = ogTitle.slice(0, 300);
    if (ogImage) {
      try {
        base.thumbnail_url = new URL(ogImage, norm.href).toString().slice(0, 2000);
      } catch {
        /* ignore */
      }
    }
    if (!base.title) base.title = norm.url.hostname;
    return base;
  } catch (e) {
    if (!base.title) base.title = norm.url.hostname;
    return {
      ...base,
      preview_error: e.message || 'preview_failed',
    };
  }
}

async function fetchWithLimits(href, { fetchImpl, lookupFn }) {
  let current = href;
  for (let i = 0; i <= MAX_REDIRECTS; i += 1) {
    const u = new URL(current);
    await assertSafeOutboundUrl(u, { lookupFn });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PREVIEW_TIMEOUT_MS);
    let res;
    try {
      res = await fetchImpl(current, {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          Accept: 'text/html,application/json;q=0.9,*/*;q=0.8',
          'User-Agent': 'ta-rabo-works-link-preview/1.0',
        },
      });
    } finally {
      clearTimeout(timer);
    }

    if ([301, 302, 303, 307, 308].includes(res.status)) {
      const loc = res.headers.get('location');
      if (!loc) {
        const err = new Error('redirect_missing_location');
        throw err;
      }
      current = new URL(loc, current).toString();
      continue;
    }

    const reader = res.body?.getReader?.();
    let bodyText = '';
    if (reader) {
      const chunks = [];
      let total = 0;
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > PREVIEW_MAX_BYTES) {
          try { reader.cancel(); } catch { /* ignore */ }
          break;
        }
        chunks.push(value);
      }
      bodyText = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8');
    } else {
      const buf = Buffer.from(await res.arrayBuffer());
      bodyText = buf.slice(0, PREVIEW_MAX_BYTES).toString('utf8');
    }

    return { ok: res.ok, status: res.status, bodyText };
  }
  const err = new Error('too_many_redirects');
  throw err;
}
