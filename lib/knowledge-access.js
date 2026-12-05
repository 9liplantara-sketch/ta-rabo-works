/**
 * 研究室の知見 — アクセス制御（server-side · UI/将来AI 共通）
 *
 * 重要: 将来 AI がデータを取得する際も、この layer を経由すること。
 * `SELECT * FROM daily_reports` を直接 AI へ渡さないこと。
 * private 日報は知見・AI 分析の対象外（admin でも例外なし）。
 */

export const KNOWLEDGE_ELIGIBLE_DAILY_VISIBILITIES = ['lab', 'public'];

export const KNOWLEDGE_RECORD_VISIBILITY = ['lab', 'admin'];

/** 日報が研究室の知見 feed に載せられるか（private は絶対除外） */
export function isDailyReportEligibleForKnowledge(row) {
  if (!row) return false;
  return KNOWLEDGE_ELIGIBLE_DAILY_VISIBILITIES.includes(String(row.visibility || '').toLowerCase());
}

/** knowledge_records の閲覧権限 */
export function canViewKnowledgeRecord(user, record) {
  if (!user || !record) return false;
  const vis = String(record.visibility || 'lab').toLowerCase();
  if (vis === 'admin') return user.role === 'admin';
  return true;
}

/** unified source ViewModel の閲覧可否 */
export function canUseSourceForKnowledge(user, source) {
  if (!user || !source) return false;
  if (source.sourceKind === 'daily_report') {
    return isDailyReportEligibleForKnowledge(source);
  }
  if (source.sourceKind === 'knowledge_record') {
    return canViewKnowledgeRecord(user, source);
  }
  return false;
}

/** manual record の write 権限（既存: 管理者のみ。学生向け共有では緩めない） */
export function canWriteKnowledgeRecord(user) {
  return !!user && user.role === 'admin';
}

/** みんなの発見: 承認済みセッション（student / admin）が閲覧・投稿可 */
export function canViewKnowledgeDiscoveries(user) {
  if (!user) return false;
  if (user.role === 'admin') return true;
  if (user.role === 'student') return user.is_active !== false && user.login_enabled !== false;
  return false;
}

export function canCreateKnowledgeDiscovery(user) {
  return canViewKnowledgeDiscoveries(user);
}

/** 本人または管理者のみ編集・共有取り消し */
export function canEditKnowledgeDiscovery(user, discovery) {
  if (!user || !discovery) return false;
  if (user.role === 'admin') return true;
  const email = String(user.email || '').trim().toLowerCase();
  const author = String(discovery.authorEmail || discovery.author_email || '').trim().toLowerCase();
  if (email && author && email === author) return true;
  const sid = user.studentId || user.id || null;
  const asid = discovery.authorStudentId || discovery.author_student_id || null;
  if (sid && asid && String(sid) === String(asid)) return true;
  return false;
}

/** @deprecated use canViewKnowledgeDiscoveries */
export function canUseKnowledgeDiscoveries(user) {
  return canViewKnowledgeDiscoveries(user);
}

/** @deprecated use canEditKnowledgeDiscovery */
export function canManageKnowledgeDiscovery(user, discovery) {
  return canEditKnowledgeDiscovery(user, discovery);
}
