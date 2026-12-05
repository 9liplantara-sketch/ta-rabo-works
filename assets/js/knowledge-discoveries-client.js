/* みんなの発見 — lab_manager.html から呼ばれる API に合わせたクライアント */
(function (global) {
  const DISCOVERY_API = '/api/knowledge-discoveries';
  const PREVIEW_API = '/api/knowledge-link-preview';

  function esc(s) {
    if (typeof global.escapeHtml === 'function') return global.escapeHtml(s);
    return String(s ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function newKey() {
    if (global.crypto?.randomUUID) return `disc_${crypto.randomUUID()}`;
    return `disc_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  }

  function emptyItem() {
    return {
      client_item_key: newKey(),
      share: false,
      url: '',
      title: '',
      comment_text: '',
      reason_text: '',
      tags: '',
      thumbnail_url: '',
      media_kind: '',
      embed_provider: '',
      embed_id: '',
      discovery_id: null,
      status: null,
      preview_error: '',
    };
  }

  let shareItems = [];
  let feed = {
    items: [],
    offset: 0,
    hasMore: false,
    loading: false,
    filters: { q: '', media_kind: '', tag: '', author_email: '' },
    ready: null,
    error: null,
  };
  let editingDiscoveryId = null;
  let formClientKey = null;

  async function api(path, options) {
    if (typeof global.apiFetch === 'function') return global.apiFetch(path, options);
    throw new Error('apiFetch がありません');
  }

  function formatDate(iso) {
    try {
      return new Date(iso).toLocaleDateString('ja-JP', { year: 'numeric', month: 'short', day: 'numeric' });
    } catch {
      return '';
    }
  }

  function parseTags(raw) {
    return String(raw || '')
      .split(/[,、]/)
      .map((t) => t.trim())
      .filter(Boolean);
  }

  /* ── 日報フォーム共有項目 ── */
  function renderShareList() {
    const host = document.getElementById('rep-share-list');
    if (!host) return;
    if (!shareItems.length) {
      host.innerHTML = '';
      return;
    }
    host.innerHTML = shareItems.map((it, idx) => {
      const badge = it.discovery_id && it.status === 'published'
        ? '<span class="rep-share-badge">共有済み</span>'
        : it.status === 'revoked'
          ? '<span class="rep-share-badge muted">共有取り消し済</span>'
          : '';
      return `<div class="rep-share-row" data-share-idx="${idx}">
        <label class="rep-share-toggle">
          <input type="checkbox" data-f="share" ${it.share ? 'checked' : ''}>
          この URL を研究室の知見に共有する ${badge}
        </label>
        <div class="form-row" style="margin-top:.45rem">
          <label class="form-label">URL（必須）</label>
          <div class="rep-share-url-row">
            <input type="url" data-f="url" value="${esc(it.url)}" placeholder="https://…">
            <button type="button" class="btn btn-ghost" data-preview="${idx}">プレビュー</button>
          </div>
          <div class="rep-share-preview" data-preview-box="${idx}">
            ${it.thumbnail_url ? `<img class="rep-share-thumb-img" src="${esc(it.thumbnail_url)}" alt="">` : ''}
            <div>
              ${it.title ? `<div>${esc(it.title)}</div>` : ''}
              ${it.preview_error ? `<div class="rep-share-preview-warn">${esc(it.preview_error)}</div>` : ''}
            </div>
          </div>
        </div>
        <div class="form-row">
          <label class="form-label">タイトル</label>
          <input type="text" data-f="title" value="${esc(it.title)}" placeholder="取得できれば自動・修正可">
        </div>
        <div class="form-row">
          <label class="form-label">一言コメント（必須）</label>
          <input type="text" data-f="comment_text" value="${esc(it.comment_text)}" maxlength="500"
            placeholder="例：熱を加えると形が変わる木材の加工実験">
        </div>
        <div class="form-row">
          <label class="form-label">紹介する理由（任意）</label>
          <textarea data-f="reason_text" rows="2" maxlength="2000"
            placeholder="例：素材の変形を家具の可動部分に使えそうだと感じたため">${esc(it.reason_text)}</textarea>
        </div>
        <div class="form-row">
          <label class="form-label">タグ（任意）</label>
          <input type="text" data-f="tags" value="${esc(it.tags)}" placeholder="カンマ区切り">
        </div>
        <div class="rep-share-actions">
          ${it.discovery_id && it.status === 'published'
            ? `<button type="button" class="btn btn-ghost" data-revoke="${idx}">共有を取り消す</button>`
            : ''}
          <button type="button" class="btn btn-ghost rep-share-remove" data-remove="${idx}">この項目を削除</button>
        </div>
        <div class="rep-attach-help" style="margin-top:.35rem">元の日報を削除しても共有投稿は残ります（関連 ID は切れます）。共有の停止は「共有を取り消す」で行います。</div>
      </div>`;
    }).join('');

    host.querySelectorAll('.rep-share-row').forEach((row) => {
      const idx = Number(row.dataset.shareIdx);
      row.querySelectorAll('[data-f]').forEach((el) => {
        const apply = () => {
          const f = el.getAttribute('data-f');
          if (!shareItems[idx]) return;
          if (f === 'share') shareItems[idx].share = !!el.checked;
          else shareItems[idx][f] = el.value;
        };
        el.addEventListener('input', apply);
        el.addEventListener('change', apply);
      });
    });
    host.querySelectorAll('[data-preview]').forEach((btn) => {
      btn.addEventListener('click', () => previewShareRow(Number(btn.getAttribute('data-preview'))));
    });
    host.querySelectorAll('[data-remove]').forEach((btn) => {
      btn.addEventListener('click', () => {
        shareItems.splice(Number(btn.getAttribute('data-remove')), 1);
        renderShareList();
      });
    });
    host.querySelectorAll('[data-revoke]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const idx = Number(btn.getAttribute('data-revoke'));
        const it = shareItems[idx];
        if (!it?.discovery_id) return;
        try {
          await api(`${DISCOVERY_API}?id=${encodeURIComponent(it.discovery_id)}`, { method: 'DELETE' });
          it.status = 'revoked';
          it.share = false;
          renderShareList();
          renderHomeDiscoveriesSection();
          if (typeof global.showSeminarToast === 'function') global.showSeminarToast('共有を取り消しました');
        } catch (e) {
          alert(e.message || '取り消しに失敗しました');
        }
      });
    });
  }

  async function previewShareRow(idx) {
    const it = shareItems[idx];
    if (!it?.url) {
      alert('URL を入力してください');
      return;
    }
    try {
      const data = await api(PREVIEW_API, { method: 'POST', body: JSON.stringify({ url: it.url }) });
      const p = data.preview || {};
      if (p.url_normalized || p.url) it.url = p.url_normalized || p.url;
      if (p.title) it.title = p.title;
      if (p.thumbnail_url) it.thumbnail_url = p.thumbnail_url;
      if (p.media_kind) it.media_kind = p.media_kind;
      if (p.embed_provider) it.embed_provider = p.embed_provider;
      if (p.embed_id) it.embed_id = p.embed_id;
      it.preview_error = data.ok ? '' : (data.error || 'プレビュー失敗（手入力で保存可）');
    } catch (e) {
      it.preview_error = e.message || 'プレビュー失敗（手入力で保存可）';
    }
    renderShareList();
  }

  function addShareItemRow() {
    shareItems.push(emptyItem());
    renderShareList();
  }

  function clearShareForm() {
    shareItems = [];
    renderShareList();
  }

  async function loadSharesForReport(reportId) {
    shareItems = [];
    if (!reportId) {
      renderShareList();
      return;
    }
    try {
      const data = await api(`${DISCOVERY_API}?daily_report_id=${encodeURIComponent(reportId)}`);
      shareItems = (data.discoveries || []).map((d) => ({
        client_item_key: d.client_item_key || d.clientItemKey || newKey(),
        share: d.status === 'published',
        url: d.url || '',
        title: d.title || '',
        comment_text: d.comment_text || d.commentText || '',
        reason_text: d.reason_text || d.reasonText || '',
        tags: (d.tags || []).join(', '),
        thumbnail_url: d.thumbnail_url || d.thumbnailUrl || '',
        media_kind: d.media_kind || d.mediaKind || '',
        embed_provider: d.embed_provider || d.embedProvider || '',
        embed_id: d.embed_id || d.embedId || '',
        discovery_id: d.id,
        status: d.status,
        preview_error: '',
      }));
    } catch (_) { /* ignore */ }
    renderShareList();
  }

  async function syncSharesAfterReportSave(reportId) {
    const toShare = shareItems.filter((it) => it.share);
    let saved = 0;
    const failed = [];
    for (const it of toShare) {
      try {
        const payload = {
          url: it.url,
          title: it.title || undefined,
          comment_text: it.comment_text,
          reason_text: it.reason_text || null,
          tags: parseTags(it.tags),
          client_item_key: it.client_item_key,
          daily_report_id: reportId,
          thumbnail_url: it.thumbnail_url || undefined,
          media_kind: it.media_kind || undefined,
          embed_provider: it.embed_provider || undefined,
          embed_id: it.embed_id || undefined,
        };
        let data;
        if (it.discovery_id) {
          data = await api(`${DISCOVERY_API}?id=${encodeURIComponent(it.discovery_id)}`, {
            method: 'PATCH',
            body: JSON.stringify(payload),
          });
        } else {
          data = await api(DISCOVERY_API, { method: 'POST', body: JSON.stringify(payload) });
        }
        const d = data.discovery;
        if (d) {
          it.discovery_id = d.id;
          it.status = d.status;
          saved += 1;
        }
      } catch (e) {
        failed.push({ client_item_key: it.client_item_key, error: e.message });
      }
    }
    renderShareList();
    return { saved, failed };
  }

  /* ── ホーム最新動画 ── */
  async function renderHomeDiscoveriesSection() {
    const slot = document.getElementById('home-discoveries-slot');
    if (!slot) return;
    if (typeof global.getSessionToken === 'function' && !global.getSessionToken()) {
      slot.innerHTML = '';
      return;
    }
    try {
      const data = await api(`${DISCOVERY_API}?action=home-videos&limit=4`);
      const videos = data.videos || [];
      if (!videos.length) {
        slot.innerHTML = `<section class="home-discoveries">
          <div class="home-discoveries-head">
            <div>
              <div class="home-discoveries-title">研究室の知見</div>
              <p class="home-discoveries-lead">みんなが見つけた、素材・技法・表現のヒント。</p>
            </div>
          </div>
          <p class="home-discoveries-empty">まだ動画の共有はありません。日報の「研究室の知見に共有する」か、知見ページの「発見を共有」から紹介できます。</p>
          <button type="button" class="btn btn-ghost" onclick="goPage('knowledge');KnowledgeDiscoveries.openDiscoveriesTab()">すべての知見を見る</button>
        </section>`;
        return;
      }
      slot.innerHTML = `<section class="home-discoveries">
        <div class="home-discoveries-head">
          <div>
            <div class="home-discoveries-title">研究室の知見</div>
            <p class="home-discoveries-lead">みんなが見つけた、素材・技法・表現のヒント。</p>
          </div>
          <button type="button" class="btn btn-ghost" onclick="goPage('knowledge');KnowledgeDiscoveries.openDiscoveriesTab()">すべての知見を見る</button>
        </div>
        <div class="home-discoveries-grid">
          ${videos.map((v) => homeVideoCard(v)).join('')}
        </div>
      </section>`;
      slot.querySelectorAll('[data-play-discovery]').forEach((btn) => {
        btn.addEventListener('click', () => openPlayerById(btn.getAttribute('data-play-discovery'), videos));
      });
      if (global.Iconify) global.Iconify.scan(slot);
    } catch (_) {
      slot.innerHTML = '';
    }
  }

  function homeVideoCard(v) {
    const thumb = v.thumbnail_url || v.thumbnailUrl || '';
    const title = esc(v.title || '（無題）');
    const comment = esc(v.comment_text || v.commentText || '');
    const author = esc(v.author_display_name || v.authorDisplayName || '');
    const when = esc(formatDate(v.shared_at || v.sharedAt));
    return `<article class="home-discovery-card">
      <button type="button" class="home-discovery-media" data-play-discovery="${esc(v.id)}" aria-label="再生">
        ${thumb ? `<img src="${esc(thumb)}" alt="" loading="lazy">` : '<div class="kd-thumb-fallback"></div>'}
        <span class="home-discovery-play"><span class="iconify" data-icon="ph:play-circle-duotone"></span></span>
      </button>
      <div class="home-discovery-body">
        <div class="home-discovery-title">${title}</div>
        <div class="home-discovery-comment">${comment}</div>
        <div class="home-discovery-meta">${author} · ${when}</div>
      </div>
    </article>`;
  }

  function openPlayerById(id, list) {
    const d = (list || feed.items).find((x) => String(x.id) === String(id));
    if (d) openPlayer(d);
  }

  function openPlayer(d) {
    const body = document.getElementById('kd-player-body');
    const modal = document.getElementById('modal-discovery-player');
    if (!body || !modal) return;
    const provider = d.embed_provider || d.embedProvider;
    const eid = d.embed_id || d.embedId;
    const comment = esc(d.comment_text || d.commentText || '');
    if (provider === 'youtube' && eid) {
      body.innerHTML = `<div class="kd-player-frame">
        <iframe src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(eid)}" title="${esc(d.title || 'YouTube')}"
          allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen loading="lazy"></iframe>
      </div>
      <p class="kd-player-caption">${comment}</p>
      <a class="knowledge-link" href="${esc(d.url)}" target="_blank" rel="noopener">元サイトで見る</a>`;
    } else {
      body.innerHTML = `<p class="kd-player-caption">${comment || 'このサービスは埋め込み再生に対応していません。'}</p>
        <a class="btn btn-primary" href="${esc(d.url)}" target="_blank" rel="noopener">元サイトで見る</a>`;
    }
    modal.classList.add('open');
  }

  function closePlayer() {
    const body = document.getElementById('kd-player-body');
    if (body) body.innerHTML = '';
    document.getElementById('modal-discovery-player')?.classList.remove('open');
  }

  /* ── フィード ── */
  function discoveriesPanelHtml() {
    return `<div id="kd-panel-root">
      <p class="knowledge-lead">学生・教員が紹介した動画や Web ページです。管理者向けの「記録を追加」とは別に、<strong>発見を共有</strong>できます。</p>
      <div class="ks-toolbar" id="kd-toolbar"></div>
      <div class="kd-feed" id="kd-feed"></div>
      <div id="kd-feed-footer" style="margin-top:.85rem;text-align:center"></div>
    </div>`;
  }

  function bindDiscoveriesPanel() {
    const toolbar = document.getElementById('kd-toolbar');
    if (!toolbar || toolbar.dataset.bound === '1') {
      renderFeed();
      return;
    }
    toolbar.dataset.bound = '1';
    const f = feed.filters;
    const me = typeof global.getSessionUser === 'function' ? global.getSessionUser() : null;
    const canPost = !!(me && (me.role === 'student' || me.role === 'admin'));
    toolbar.innerHTML = `
      <div class="form-row"><label class="modal-label">検索</label>
        <input id="kd-filter-q" type="search" placeholder="タイトル・一言・理由" value="${esc(f.q)}"></div>
      <div class="form-row"><label class="modal-label">種類</label>
        <select id="kd-filter-kind">
          <option value="">すべて</option>
          <option value="video"${f.media_kind === 'video' ? ' selected' : ''}>動画</option>
          <option value="webpage"${f.media_kind === 'webpage' ? ' selected' : ''}>Webページ</option>
        </select></div>
      <div class="form-row"><label class="modal-label">タグ</label>
        <input id="kd-filter-tag" type="text" value="${esc(f.tag)}" placeholder="完全一致"></div>
      <div class="form-row"><label class="modal-label">投稿者</label>
        <input id="kd-filter-author" type="email" value="${esc(f.author_email)}" placeholder="メール（任意）"></div>
      <button type="button" class="btn btn-ghost" id="kd-apply">検索</button>
      ${canPost ? '<button type="button" class="btn btn-primary" id="kd-share-btn"><span class="iconify" data-icon="ph:share-network-duotone"></span> 発見を共有</button>' : ''}`;
    document.getElementById('kd-apply')?.addEventListener('click', () => {
      feed.filters = {
        q: document.getElementById('kd-filter-q')?.value || '',
        media_kind: document.getElementById('kd-filter-kind')?.value || '',
        tag: document.getElementById('kd-filter-tag')?.value || '',
        author_email: document.getElementById('kd-filter-author')?.value || '',
      };
      loadDiscoveriesFeed({ reset: true });
    });
    document.getElementById('kd-share-btn')?.addEventListener('click', () => openDiscoveryForm());
    if (global.Iconify) global.Iconify.scan(toolbar);
    renderFeed();
  }

  function feedCardHtml(d) {
    const kind = d.media_kind || d.mediaKind;
    const thumb = d.thumbnail_url || d.thumbnailUrl || '';
    const reason = d.reason_text || d.reasonText || '';
    const tags = (d.tags || []).map((t) => `<span class="knowledge-tag">${esc(t)}</span>`).join('');
    const me = typeof global.getSessionUser === 'function' ? global.getSessionUser() : null;
    const canEdit = me && (
      me.role === 'admin'
      || String(me.email || '').toLowerCase() === String(d.author_email || d.authorEmail || '').toLowerCase()
    );
    const reportNote = d.daily_report_id || d.dailyReportId
      ? '<span class="kd-report-gone">元日報との関連あり（閲覧権限がある場合のみ日報画面で確認）</span>'
      : '';
    return `<article class="kd-card" data-id="${esc(d.id)}">
      <button type="button" class="kd-media" data-play="${esc(d.id)}" aria-label="再生または開く">
        ${thumb ? `<img src="${esc(thumb)}" alt="" loading="lazy">` : '<div class="kd-thumb-fallback"></div>'}
        ${kind === 'video' ? '<span class="home-discovery-play"><span class="iconify" data-icon="ph:play-circle-duotone"></span></span>' : ''}
      </button>
      <div>
        <div class="kd-kind">${kind === 'video' ? '動画' : 'Webページ'}</div>
        <div class="kd-card-title">${esc(d.title || '（無題）')}</div>
        <div class="kd-comment">${esc(d.comment_text || d.commentText || '')}</div>
        ${reason ? `<div class="kd-reason">${esc(String(reason).slice(0, 120))}${String(reason).length > 120 ? '…' : ''}</div>` : ''}
        <div class="kd-meta">${esc(d.author_display_name || d.authorDisplayName || '')} · ${esc(formatDate(d.shared_at || d.sharedAt))}</div>
        ${tags ? `<div class="knowledge-tags">${tags}</div>` : ''}
        ${reportNote}
        <div class="kd-card-actions">
          <a class="knowledge-link" href="${esc(d.url)}" target="_blank" rel="noopener">元のURL</a>
          ${canEdit ? `<button type="button" class="btn btn-ghost" data-edit="${esc(d.id)}">編集</button>
            <button type="button" class="btn btn-ghost" data-revoke-id="${esc(d.id)}">共有取り消し</button>` : ''}
        </div>
      </div>
    </article>`;
  }

  function renderFeed() {
    const el = document.getElementById('kd-feed');
    const footer = document.getElementById('kd-feed-footer');
    if (!el) return;
    if (feed.ready === false) {
      el.innerHTML = '<div class="ks-placeholder">みんなの発見テーブルが未適用です。管理者は Neon に migration を適用してください。</div>';
    } else if (feed.loading && !feed.items.length) {
      el.innerHTML = '<div class="ks-placeholder">読み込み中…</div>';
    } else if (!feed.items.length) {
      el.innerHTML = '<div class="ks-placeholder">まだ共有がありません。</div>';
    } else {
      el.innerHTML = feed.items.map(feedCardHtml).join('');
      el.querySelectorAll('[data-play]').forEach((btn) => {
        btn.addEventListener('click', () => openPlayerById(btn.getAttribute('data-play'), feed.items));
      });
      el.querySelectorAll('[data-edit]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const d = feed.items.find((x) => String(x.id) === String(btn.getAttribute('data-edit')));
          if (d) openDiscoveryForm(d);
        });
      });
      el.querySelectorAll('[data-revoke-id]').forEach((btn) => {
        btn.addEventListener('click', async () => {
          const id = btn.getAttribute('data-revoke-id');
          await api(`${DISCOVERY_API}?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
          loadDiscoveriesFeed({ reset: true });
          renderHomeDiscoveriesSection();
        });
      });
      if (global.Iconify) global.Iconify.scan(el);
    }
    if (footer) {
      footer.innerHTML = feed.hasMore
        ? '<button type="button" class="btn btn-ghost" id="kd-more">さらに読み込む</button>'
        : '';
      document.getElementById('kd-more')?.addEventListener('click', () => loadDiscoveriesFeed({ reset: false }));
    }
  }

  async function loadDiscoveriesFeed({ reset = false } = {}) {
    if (feed.loading) return;
    if (reset) {
      feed.offset = 0;
      feed.items = [];
      feed.hasMore = false;
    }
    feed.loading = true;
    renderFeed();
    try {
      const f = feed.filters;
      const qs = new URLSearchParams({ limit: '20', offset: String(feed.offset) });
      if (f.q) qs.set('q', f.q);
      if (f.media_kind) qs.set('media_kind', f.media_kind);
      if (f.tag) qs.set('tag', f.tag);
      if (f.author_email) qs.set('author_email', f.author_email);
      const data = await api(`${DISCOVERY_API}?${qs}`);
      const batch = data.discoveries || [];
      feed.items = reset ? batch : feed.items.concat(batch);
      feed.hasMore = !!data.has_more;
      feed.offset += batch.length;
      feed.ready = data.discoveries_ready !== false;
      feed.error = null;
    } catch (e) {
      feed.error = e.message;
      if (e.status === 503) feed.ready = false;
    } finally {
      feed.loading = false;
      renderFeed();
    }
  }

  function openDiscoveriesTab() {
    const btn = document.querySelector('[data-ks-layer="discoveries"]');
    if (btn) btn.click();
    else {
      bindDiscoveriesPanel();
      loadDiscoveriesFeed({ reset: true });
    }
  }

  /* ── 直接共有フォーム ── */
  function openDiscoveryForm(existing) {
    editingDiscoveryId = existing?.id || null;
    formClientKey = existing?.client_item_key || existing?.clientItemKey || newKey();
    document.getElementById('kd-form-url').value = existing?.url || '';
    document.getElementById('kd-form-title').value = existing?.title || '';
    document.getElementById('kd-form-comment').value = existing?.comment_text || existing?.commentText || '';
    document.getElementById('kd-form-reason').value = existing?.reason_text || existing?.reasonText || '';
    document.getElementById('kd-form-tags').value = (existing?.tags || []).join(', ');
    const prev = document.getElementById('kd-form-preview');
    if (prev) prev.innerHTML = '';
    document.getElementById('modal-discovery-form')?.classList.add('open');
  }

  function closeDiscoveryForm() {
    editingDiscoveryId = null;
    document.getElementById('modal-discovery-form')?.classList.remove('open');
  }

  async function previewDiscoveryForm() {
    const url = document.getElementById('kd-form-url')?.value || '';
    if (!url) return;
    const box = document.getElementById('kd-form-preview');
    try {
      const data = await api(PREVIEW_API, { method: 'POST', body: JSON.stringify({ url }) });
      const p = data.preview || {};
      if (p.url_normalized) document.getElementById('kd-form-url').value = p.url_normalized;
      if (p.title && !document.getElementById('kd-form-title').value) {
        document.getElementById('kd-form-title').value = p.title;
      }
      if (box) {
        box.innerHTML = `${p.thumbnail_url ? `<img class="rep-share-thumb-img" src="${esc(p.thumbnail_url)}" alt="">` : ''}
          <div>${esc(p.title || '')}${!data.ok ? `<div class="rep-share-preview-warn">${esc(data.error || 'プレビュー失敗')}</div>` : ''}</div>`;
      }
    } catch (e) {
      if (box) box.innerHTML = `<div class="rep-share-preview-warn">${esc(e.message || 'プレビュー失敗')}</div>`;
    }
  }

  async function submitDiscoveryForm() {
    const payload = {
      url: document.getElementById('kd-form-url')?.value || '',
      title: document.getElementById('kd-form-title')?.value || '',
      comment_text: document.getElementById('kd-form-comment')?.value || '',
      reason_text: document.getElementById('kd-form-reason')?.value || null,
      tags: parseTags(document.getElementById('kd-form-tags')?.value || ''),
      client_item_key: formClientKey || newKey(),
    };
    try {
      if (editingDiscoveryId) {
        await api(`${DISCOVERY_API}?id=${encodeURIComponent(editingDiscoveryId)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await api(DISCOVERY_API, { method: 'POST', body: JSON.stringify(payload) });
      }
      closeDiscoveryForm();
      loadDiscoveriesFeed({ reset: true });
      renderHomeDiscoveriesSection();
      if (typeof global.showSeminarToast === 'function') global.showSeminarToast('共有を保存しました');
    } catch (e) {
      alert(e.message || '保存に失敗しました');
    }
  }

  global.KnowledgeDiscoveries = {
    addShareItemRow,
    clearShareForm,
    loadSharesForReport,
    syncSharesAfterReportSave,
    renderHomeDiscoveriesSection,
    discoveriesPanelHtml,
    bindDiscoveriesPanel,
    loadDiscoveriesFeed,
    openDiscoveriesTab,
    openDiscoveryForm,
    closeDiscoveryForm,
    previewDiscoveryForm,
    submitDiscoveryForm,
    closePlayer,
  };
})(window);
