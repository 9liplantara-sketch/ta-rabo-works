import {
  listStudents,
  findStudentById,
  createStudent,
  updateStudent,
} from '../lib/db.js';
import { requireSession, enrichUserFromDb } from '../lib/auth.js';
import { withCors, readJsonBody } from '../lib/http.js';
import { handleResearchChecklist } from '../lib/research-checklist.js';
import { handleVtypeRequest } from '../lib/vtype-handler.js';
import {
  normalizeOptionalStudentEmail,
  resolveCreateLoginEnabled,
} from '../lib/student-lifecycle.js';
import {
  evaluateStudentDailyReportReadinessFromStudentRow,
  evaluateStudentDailyReportReadinessCandidate,
} from '../lib/student-daily-report-readiness.js';
import { hasNormalizedEmailDuplicate } from '../lib/student-lifecycle.js';

function mapStudentForClient(row, { isAdmin = false } = {}) {
  const base = {
    id: row.id,
    name: row.name,
    display_name: row.display_name,
    email: row.email,
    role: row.role,
    icon_color: row.icon_color,
    is_active: row.is_active,
    login_enabled: row.login_enabled,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
  if (isAdmin) base.note = row.note;
  return base;
}

const normalizeOptionalEmail = normalizeOptionalStudentEmail;

/**
 * admin-only: 全学生の日報保存可能か（identity / role / DB constraint）を
 * DB write なしで集計する。PII（name / email 本文）はレスポンスに含めない。
 *
 * GET /api/students?action=daily-report-readiness
 */
async function handleDailyReportReadinessAudit(req, res, user) {
  if (req.method !== 'GET') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  if (user.role !== 'admin') {
    res.status(403).json({ error: 'Forbidden: admin only', code: 'admin_required' });
    return;
  }

  // 必要最小列のみ取得（listStudents は lib/db.js で固定列 SELECT）
  const students = await listStudents();

  // normalized email 重複をグループ別に検出（fail-closed 判定と同じロジック）
  const emailNormMap = new Map(); // normalizedEmail → [studentIndex, ...]
  students.forEach((s, i) => {
    const ne = s.email ? String(s.email).trim().toLowerCase() : null;
    if (!ne) return;
    if (!emailNormMap.has(ne)) emailNormMap.set(ne, []);
    emailNormMap.get(ne).push(i);
  });
  const duplicateEmailGroups = [...emailNormMap.values()].filter((idxs) => idxs.length > 1).length;

  // readiness を全学生に適用（DB write なし・PII を返さない）
  const reasonCounts = {};
  let readyCount = 0;

  const details = students.map((student, i) => {
    const result = evaluateStudentDailyReportReadinessFromStudentRow({
      student,
      students,
      adminEmails: [],          // 監査はすべて student role として判定する
      emailDuplicateMode: 'failClosed',
    });
    if (result.ready) {
      readyCount += 1;
      return { index: i, ready: true, reasons: [] };
    }
    const reasons = result.reasons || [result.errorCode];
    reasons.forEach((r) => {
      reasonCounts[r] = (reasonCounts[r] || 0) + 1;
    });
    return { index: i, ready: false, reasons };
  });

  const total = students.length;
  const notReadyCount = total - readyCount;
  const validation = notReadyCount > 0 ? 'WARN' : 'OK';

  // default: 集計のみ返す。PII（name / email / internal UUID）は含めない
  res.status(200).json({
    total,
    ready: readyCount,
    not_ready: notReadyCount,
    reason_counts: reasonCounts,
    normalized_email_duplicate_groups: duplicateEmailGroups,
    validation,
    // not_ready がある場合のみ index + reasons を付与（UUID / name / email は含めない）
    ...(notReadyCount > 0
      ? { not_ready_details: details.filter((d) => !d.ready) }
      : {}),
  });
}

export default withCors(async (req, res) => {
  // Hobby plan function limit: /api/vtype is rewritten here.
  if (req.query?.resource === 'vtype') {
    await handleVtypeRequest(req, res);
    return;
  }

  const session = await requireSession(req);
  const user = await enrichUserFromDb(session);

  if (req.query?.action === 'research-checklist') {
    return handleResearchChecklist(req, res, user);
  }

  // admin-only diagnostic action（function limit 上 api/students.js に統合）
  if (req.query?.action === 'daily-report-readiness') {
    await handleDailyReportReadinessAudit(req, res, user);
    return;
  }

  if (req.method === 'GET') {
    if (user.role === 'admin') {
      const students = await listStudents();
      res.status(200).json({
        students: students.map((s) => mapStudentForClient(s, { isAdmin: true })),
      });
      return;
    }
    // student: アクティブなメンバー一覧（最小限）＋自分の詳細
    const students = await listStudents({ activeOnly: true });
    const meRow = user.studentId
      ? (students.find((s) => s.id === user.studentId) || await findStudentById(user.studentId))
      : null;
    res.status(200).json({
      students: students.map((s) => mapStudentForClient(s)),
      me: meRow ? mapStudentForClient(meRow) : null,
    });
    return;
  }

  if (req.method === 'POST') {
    if (user.role !== 'admin') {
      res.status(403).json({ error: 'Forbidden: admin only' });
      return;
    }
    const body = readJsonBody(req);
    const name = String(body.name || '').trim();
    const emailResult = normalizeOptionalEmail(body.email);
    const role = String(body.role || 'student').toLowerCase();
    if (!name) {
      res.status(400).json({ error: 'name は必須です' });
      return;
    }
    if (!emailResult.ok) {
      res.status(400).json({ error: 'email の形式が正しくありません（空欄でも登録できます）' });
      return;
    }
    if (!['student', 'admin'].includes(role)) {
      res.status(400).json({ error: 'role は student または admin' });
      return;
    }
    // login_enabled は admin のみ設定可能。メール未設定ではログイン不可のため false に矯正。
    const loginEnabled = resolveCreateLoginEnabled(emailResult.value, body.login_enabled);
    const displayName = body.display_name ? String(body.display_name).trim() : null;

    // normalized email duplicate check（DB UNIQUE 制約に加えて case/whitespace 差を事前検出）
    if (emailResult.value) {
      const allStudents = await listStudents();
      if (hasNormalizedEmailDuplicate(allStudents, emailResult.value)) {
        res.status(409).json({
          error: 'このメールアドレスは既に登録されています',
          code: 'student_email_conflict',
        });
        return;
      }

      // readiness guard: login_enabled な学生は日報保存可能な状態であること
      if (loginEnabled) {
        const candidate = {
          id: '__candidate__',
          name,
          display_name: displayName,
          email: emailResult.value,
          role,
          is_active: true,
          login_enabled: loginEnabled,
        };
        const readiness = evaluateStudentDailyReportReadinessCandidate({
          candidate,
          existingStudents: allStudents,
        });
        if (!readiness.ready) {
          res.status(400).json({
            error: 'この学生は日報を利用できる状態になっていません。メールアドレスやログイン設定を確認してください。',
            code: 'student_not_ready',
            reasons: readiness.reasons || [readiness.errorCode],
          });
          return;
        }
      }
    }

    const student = await createStudent({
      name,
      email: emailResult.value,
      role,
      displayName,
      note: body.note ? String(body.note).trim() : null,
      iconColor: body.icon_color ? String(body.icon_color).trim() : null,
      loginEnabled,
    });
    res.status(201).json({ student: mapStudentForClient(student, { isAdmin: true }) });
    return;
  }

  if (req.method === 'PATCH') {
    const body = readJsonBody(req);
    const targetId = body.id || req.query?.id;
    if (!targetId) {
      res.status(400).json({ error: 'id は必須です' });
      return;
    }

    const existing = await findStudentById(targetId);
    if (!existing) {
      res.status(404).json({ error: 'Student not found' });
      return;
    }

    if (user.role !== 'admin' && user.studentId !== targetId) {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }

    const fields = {};

    if (user.role === 'admin') {
      if (body.name !== undefined) {
        const name = String(body.name).trim();
        if (!name) { res.status(400).json({ error: 'name は空にできません' }); return; }
        fields.name = name;
      }
      if (body.display_name !== undefined) {
        const dn = String(body.display_name).trim();
        fields.displayName = dn === '' ? null : dn;
      }
      if (body.note !== undefined) {
        const n = String(body.note).trim();
        fields.note = n === '' ? null : n;
      }
      if (body.icon_color !== undefined) {
        const c = String(body.icon_color).trim();
        fields.iconColor = c === '' ? null : c;
      }
      if (body.email !== undefined) {
        // email は空欄可（null で保存 = メール未設定）。値がある場合のみ形式検証。
        const emailResult = normalizeOptionalEmail(body.email);
        if (!emailResult.ok) {
          res.status(400).json({ error: 'email の形式が正しくありません（空欄にすると未設定になります）' });
          return;
        }
        fields.email = emailResult.value;
      }
      if (body.role !== undefined) {
        const role = String(body.role).toLowerCase();
        if (!['student', 'admin'].includes(role)) {
          res.status(400).json({ error: 'role は student または admin' });
          return;
        }
        fields.role = role;
      }
      if (body.is_active !== undefined) {
        fields.isActive = Boolean(body.is_active);
      }
      // login_enabled は admin のみ変更可能。
      if (body.login_enabled !== undefined) {
        fields.loginEnabled = Boolean(body.login_enabled);
      }

      // ログイン許可を true にする場合は、更新後にメールが設定されている必要がある。
      // （メール未設定ではログインできないため矛盾を防ぐ）
      if (fields.loginEnabled === true) {
        const finalEmail = fields.email !== undefined ? fields.email : existing.email;
        if (!finalEmail) {
          res.status(400).json({ error: 'メール未設定の学生はログイン許可にできません。先に email を設定してください' });
          return;
        }
      }
      // メールを未設定(null)にする場合は、ログイン許可も自動的に false にする。
      if (fields.email === null) {
        fields.loginEnabled = false;
      }

      // 更新後の最終状態を算出
      const finalEmail = fields.email !== undefined ? fields.email : existing.email;
      const finalName = fields.name !== undefined ? fields.name : existing.name;
      const finalDisplayName = fields.displayName !== undefined ? fields.displayName : existing.display_name;
      const finalRole = fields.role !== undefined ? fields.role : existing.role;
      const finalIsActive = fields.isActive !== undefined ? fields.isActive : existing.is_active;
      const finalLoginEnabled = fields.loginEnabled !== undefined ? fields.loginEnabled : existing.login_enabled;

      // normalized email duplicate check（email 変更時のみ。自分自身は除外）
      if (fields.email !== undefined && finalEmail) {
        const allStudents = await listStudents();
        if (hasNormalizedEmailDuplicate(allStudents, finalEmail, targetId)) {
          res.status(409).json({
            error: 'このメールアドレスは既に他の学生に登録されています',
            code: 'student_email_conflict',
          });
          return;
        }
      }

      // readiness guard: ログイン可能状態の学生のみチェック（意図的 disable は許可）
      if (finalLoginEnabled && finalIsActive) {
        const candidateStudent = {
          id: targetId,
          name: finalName,
          display_name: finalDisplayName,
          email: finalEmail,
          role: finalRole,
          is_active: finalIsActive,
          login_enabled: finalLoginEnabled,
        };
        // 自分自身を除外した既存リストで評価
        const allStudents = await listStudents();
        const othersStudents = allStudents.filter((s) => String(s.id) !== String(targetId));
        const readiness = evaluateStudentDailyReportReadinessCandidate({
          candidate: candidateStudent,
          existingStudents: othersStudents,
        });
        if (!readiness.ready) {
          res.status(400).json({
            error: 'この変更により日報を利用できない状態になります。メールアドレスやログイン設定を確認してください。',
            code: 'student_not_ready',
            reasons: readiness.reasons || [readiness.errorCode],
          });
          return;
        }
      }
    } else {
      // student: 自分の name / display_name のみ。email / role / is_active / login_enabled は不可。
      if (body.name !== undefined) {
        const name = String(body.name).trim();
        if (!name) { res.status(400).json({ error: 'name は空にできません' }); return; }
        fields.name = name;
      }
      if (body.display_name !== undefined) {
        const dn = String(body.display_name).trim();
        fields.displayName = dn === '' ? null : dn;
      }
      if (body.email !== undefined || body.role !== undefined || body.is_active !== undefined || body.note !== undefined || body.login_enabled !== undefined) {
        res.status(403).json({ error: 'email / role / is_active / login_enabled / note は教員のみ変更できます' });
        return;
      }
    }

    const updated = await updateStudent(targetId, fields);
    if (!updated) {
      res.status(404).json({ error: 'Student not found' });
      return;
    }
    const isAdmin = user.role === 'admin';
    res.status(200).json({ student: mapStudentForClient(updated, { isAdmin }) });
    return;
  }

  res.status(405).json({ error: 'Method not allowed' });
});
