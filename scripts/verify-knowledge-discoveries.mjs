#!/usr/bin/env node
/**
 * みんなの発見 — 権限・重複防止・URL安全・ホーム動画順序（メモリ）
 */
import {
  canViewKnowledgeDiscoveries,
  canCreateKnowledgeDiscovery,
  canEditKnowledgeDiscovery,
  canWriteKnowledgeRecord,
} from '../lib/knowledge-access.js';
import {
  __testUseMemoryDiscoveries,
  __testResetMemoryDiscoveries,
  createKnowledgeDiscovery,
  updateKnowledgeDiscovery,
  setKnowledgeDiscoveryStatus,
  listKnowledgeDiscoveries,
  listLatestVideoDiscoveries,
  syncDiscoveriesFromDailyReport,
} from '../lib/knowledge-discoveries.js';
import {
  normalizeUrlInput,
  classifyMediaFromUrl,
  isPrivateOrLocalIp,
  isBlockedHostname,
  assertSafeOutboundUrl,
  previewLink,
} from '../lib/link-preview.js';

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

const admin = { role: 'admin', email: 'admin@example.com', name: 'Admin', display_name: '教員A' };
const student = {
  role: 'student',
  email: 's@example.com',
  name: 'Student',
  display_name: '学生B',
  studentId: '11111111-1111-1111-1111-111111111111',
  is_active: true,
  login_enabled: true,
};
const other = {
  role: 'student',
  email: 'o@example.com',
  name: 'Other',
  studentId: '22222222-2222-2222-2222-222222222222',
  is_active: true,
  login_enabled: true,
};

console.log('\n=== permissions ===\n');
assert(canViewKnowledgeDiscoveries(student), 'student can view discoveries');
assert(canCreateKnowledgeDiscovery(student), 'student can create discoveries');
assert(canViewKnowledgeDiscoveries(admin), 'admin can view discoveries');
assert(!canWriteKnowledgeRecord(student), 'student cannot write knowledge_records (unchanged)');
assert(canWriteKnowledgeRecord(admin), 'admin can write knowledge_records');

__testUseMemoryDiscoveries(true);
__testResetMemoryDiscoveries();

console.log('\n=== create / duplicate / order ===\n');

const d1 = await createKnowledgeDiscovery(student, {
  url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  comment_text: '熱を加えると形が変わる木材の加工実験',
  reason_text: '家具の可動部分に使えそう',
  tags: ['素材', '技法'],
  client_item_key: 'key-1',
  daily_report_id: null,
  title: 'Video One',
}, { fetchPreview: false });

assert(d1.media_kind === 'video', 'youtube classified as video');
assert(d1.embed_provider === 'youtube', 'youtube provider');
assert(d1.status === 'published', 'published');

const sharedAt1 = d1.shared_at;

const d1b = await createKnowledgeDiscovery(student, {
  url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  comment_text: '更新コメント',
  client_item_key: 'key-1',
  title: 'Video One Updated',
}, { fetchPreview: false });

assert(d1b.id === d1.id, 'same client_item_key does not duplicate');
assert(d1b.comment_text === '更新コメント', 'retry updates content');
assert(String(d1b.shared_at) === String(sharedAt1), 'edit does not bump shared_at');

await new Promise((r) => setTimeout(r, 5));

const d2 = await createKnowledgeDiscovery(admin, {
  url: 'https://example.com/article',
  comment_text: 'Webメモ',
  client_item_key: 'key-web',
  title: 'Article',
}, { fetchPreview: false });
assert(d2.media_kind === 'webpage', 'webpage kind');

const videos = await listLatestVideoDiscoveries(student, 4);
assert(videos.length === 1, 'home videos only video kind');
assert(videos[0].id === d1.id, 'latest video is discovery 1');

const feed = await listKnowledgeDiscoveries(student, { limit: 10 });
assert(feed.discoveries.length === 2, 'feed has both');

console.log('\n=== edit permissions ===\n');
let denied = false;
try {
  await updateKnowledgeDiscovery(other, d1.id, { comment_text: 'hijack', url: d1.url, title: d1.title });
} catch (e) {
  denied = e.status === 403;
}
assert(denied, 'other student cannot edit');

await updateKnowledgeDiscovery(admin, d1.id, {
  comment_text: 'admin edit',
  url: d1.url,
  title: d1.title,
});
const afterAdmin = (await listKnowledgeDiscoveries(student, {})).discoveries.find((x) => x.id === d1.id);
assert(afterAdmin.comment_text === 'admin edit', 'admin can edit');
assert(String(afterAdmin.shared_at) === String(sharedAt1), 'admin edit keeps shared_at');

await setKnowledgeDiscoveryStatus(student, d1.id, 'revoked');
const videos2 = await listLatestVideoDiscoveries(student, 4);
assert(videos2.length === 0, 'revoked removed from home videos');
const feed2 = await listKnowledgeDiscoveries(student, {});
assert(!feed2.discoveries.some((x) => x.id === d1.id), 'revoked removed from feed');

console.log('\n=== sync from daily report ===\n');
__testResetMemoryDiscoveries();
const sync = await syncDiscoveriesFromDailyReport(student, '33333333-3333-3333-3333-333333333333', [
  { share: false, url: 'https://example.com/x', comment_text: 'no', client_item_key: 's0' },
  {
    share: true,
    url: 'https://youtu.be/abcdefghijk',
    comment_text: 'yes',
    client_item_key: 's1',
    title: 'Y',
  },
], { fetchPreview: false });
assert(sync[0].skipped, 'share off skipped');
assert(sync[1].ok, 'share on saved');
const sync2 = await syncDiscoveriesFromDailyReport(student, '33333333-3333-3333-3333-333333333333', [
  {
    share: true,
    url: 'https://youtu.be/abcdefghijk',
    comment_text: 'yes again',
    client_item_key: 's1',
    title: 'Y',
  },
], { fetchPreview: false });
assert(sync2[0].discovery_id === sync[1].discovery_id, 'report resave does not duplicate');

console.log('\n=== URL safety ===\n');
assert(isPrivateOrLocalIp('127.0.0.1'), '127 blocked');
assert(isPrivateOrLocalIp('10.0.0.1'), '10.x blocked');
assert(isBlockedHostname('localhost'), 'localhost blocked');
assert(normalizeUrlInput('https://example.com/a').ok, 'https ok');
assert(!normalizeUrlInput('ftp://example.com').ok, 'ftp rejected');
assert(classifyMediaFromUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ').embed_id === 'dQw4w9WgXcQ', 'yt id');

let blocked = false;
try {
  await assertSafeOutboundUrl(new URL('http://127.0.0.1/'));
} catch {
  blocked = true;
}
assert(blocked, 'literal loopback blocked');

const previewFailOk = await previewLink('https://example.com', {
  fetchImpl: async () => {
    throw new Error('network');
  },
  lookupFn: async () => ['93.184.216.34'],
});
assert(previewFailOk.title || previewFailOk.preview_error, 'preview failure still returns structure');

console.log(`\nKnowledge discoveries: ${passed} passed, ${failed} failed\n`);
process.exit(failed ? 1 : 0);
