import { createHash } from 'node:crypto';
import { stages } from '../data/research-checklist.js';
import { findStudentById, getDb } from './db.js';
import { readJsonBody } from './http.js';

const tasks = new Map(stages.flatMap(stage => stage.tasks.map(([key, label]) => [key, label])));
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
// UUIDv5 namespace private to this checklist. One ordinary student_progress milestone
// per student and item makes independent checks atomic and repeated saves idempotent.
const namespace = Buffer.from('d52230f52ffc48c2a92a4d324338d7a5', 'hex');

function milestoneId(studentId, key) {
  const hash = createHash('sha1').update(namespace).update(studentId + '/' + key).digest();
  hash[6] = (hash[6] & 15) | 80;
  hash[8] = (hash[8] & 63) | 128;
  const h = hash.subarray(0, 16).toString('hex');
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-');
}

export async function handleResearchChecklist(req, res, user) {
  res.setHeader('Cache-Control', 'private, no-store');
  const target = req.query.student === 'me' ? user.studentId : req.query.student;
  if (!target || !uuid.test(target)) return res.status(400).json({ error: '学生を選んでください。' });
  const own = target === user.studentId;
  if (!own && user.role !== 'admin') return res.status(403).json({ error: '閲覧できません。' });
  if (req.method !== 'GET' && req.method !== 'PATCH') return res.status(405).json({ error: 'Method not allowed' });
  if (req.method === 'PATCH' && !own) return res.status(403).json({ error: 'チェックは学生本人が更新します。' });
  const student = await findStudentById(target);
  if (!student || student.role !== 'student' || !student.is_active) {
    return res.status(404).json({ error: '対象の学生が見つかりません。' });
  }
  const sql = getDb();
  if (req.method === 'GET') {
    const keys = new Map([...tasks.keys()].map(key => [milestoneId(student.id, key), key]));
    const rows = await sql`SELECT id FROM student_progress WHERE student_id = ${student.id}
      AND status = 'done' AND id = ANY(${[...keys.keys()]}::uuid[])`;
    return res.status(200).json({ name: student.display_name || student.name, editable: own,
      checked: rows.map(row => keys.get(row.id)) });
  }

  const { key, done } = readJsonBody(req) || {};
  if (!tasks.has(key) || typeof done !== 'boolean') return res.status(400).json({ error: 'チェック項目を確認してください。' });
  const id = milestoneId(student.id, key);
  await sql`INSERT INTO student_progress (id, student_id, student_name, student_email, research_theme, next_task, status)
    VALUES (${id}, ${student.id}, ${student.name}, ${student.email || ''}, '研究・制作チェックリスト', ${tasks.get(key)}, ${done ? 'done' : 'not_started'})
    ON CONFLICT (id) DO UPDATE SET status = EXCLUDED.status, updated_at = NOW()
    WHERE student_progress.student_id = EXCLUDED.student_id`;
  return res.status(200).json({ key, done });
}
