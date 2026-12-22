import { getDb, findStudentByEmail, mapStudentRow } from './db.js';
import { getAdminEmails, mapStudentToUser } from './auth.js';
import { monthKey } from './vtype.js';

function monthStartIso() {
  return `${monthKey()}-01T00:00:00.000Z`;
}

export function createNeonVtypeStore() {
  return {
    kind: 'neon',
    async getUser(email) {
      const normalized = String(email || '').toLowerCase();
      const admins = getAdminEmails();
      const student = await findStudentByEmail(normalized);
      const sql = getDb();
      let vtypeEnabled = true;
      if (student?.id) {
        const rows = await sql`SELECT vtype_enabled FROM students WHERE id = ${student.id} LIMIT 1`;
        if (rows[0] && rows[0].vtype_enabled === false) vtypeEnabled = false;
      }
      if (admins.includes(normalized)) {
        if (student && student.is_active) {
          const user = mapStudentToUser(student);
          user.role = 'admin';
          user.vtype_enabled = vtypeEnabled;
          return user;
        }
        return {
          id: null,
          studentId: null,
          email: normalized,
          name: normalized,
          role: 'admin',
          is_active: true,
          login_enabled: true,
          vtype_enabled: vtypeEnabled,
        };
      }
      if (!student) return null;
      const user = mapStudentRow(student);
      user.studentId = student.id;
      user.vtype_enabled = vtypeEnabled;
      return user;
    },
    async saveHandoff(row) {
      const sql = getDb();
      await sql`
        INSERT INTO vtype_handoff_codes
          (code_hash, email, student_id, code_challenge, redirect_uri, expires_at)
        VALUES
          (${row.code_hash}, ${row.email}, ${row.student_id}, ${row.code_challenge}, ${row.redirect_uri}, ${row.expires_at})
      `;
    },
    async consumeHandoff(codeHash) {
      const sql = getDb();
      const rows = await sql`
        UPDATE vtype_handoff_codes
        SET used_at = NOW()
        WHERE code_hash = ${codeHash}
          AND used_at IS NULL
          AND expires_at > NOW()
        RETURNING code_hash, email, student_id, code_challenge, redirect_uri, expires_at
      `;
      return rows[0] || null;
    },
    async getSetting(key) {
      const sql = getDb();
      const rows = await sql`SELECT value FROM vtype_settings WHERE key = ${key} LIMIT 1`;
      return rows[0]?.value ?? null;
    },
    async setSetting(key, value) {
      const sql = getDb();
      await sql`
        INSERT INTO vtype_settings (key, value) VALUES (${key}, ${String(value)})
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value
      `;
    },
    async getUserLimit(email) {
      const sql = getDb();
      const rows = await sql`
        SELECT monthly_audio_seconds_limit FROM vtype_user_limits WHERE email = ${email} LIMIT 1
      `;
      return rows[0] || { monthly_audio_seconds_limit: 0 };
    },
    async setUserLimit(email, seconds) {
      const sql = getDb();
      await sql`
        INSERT INTO vtype_user_limits (email, monthly_audio_seconds_limit, updated_at)
        VALUES (${email}, ${seconds}, NOW())
        ON CONFLICT (email) DO UPDATE SET monthly_audio_seconds_limit = EXCLUDED.monthly_audio_seconds_limit, updated_at = NOW()
      `;
    },
    async setVtypeEnabled(email, enabled) {
      const sql = getDb();
      await sql`UPDATE students SET vtype_enabled = ${enabled}, updated_at = NOW() WHERE lower(email) = ${email}`;
    },
    async usedSeconds(email) {
      const sql = getDb();
      const rows = await sql`
        SELECT COALESCE(SUM(audio_seconds), 0) AS seconds
        FROM vtype_usage_events
        WHERE email = ${email} AND created_at >= ${monthStartIso()}
      `;
      return Number(rows[0]?.seconds || 0);
    },
    async userUsage(email) {
      const sql = getDb();
      const rate = Number((await this.getSetting('usd_jpy')) || 150);
      const limit = await this.getUserLimit(email);
      const rows = await sql`
        SELECT
          COALESCE(SUM(CASE WHEN kind = 'transcribe' THEN 1 ELSE 0 END), 0) AS dictations,
          COALESCE(SUM(audio_seconds), 0) AS audio_seconds,
          COALESCE(SUM(estimated_usd), 0) AS estimated_usd
        FROM vtype_usage_events
        WHERE email = ${email} AND created_at >= ${monthStartIso()}
      `;
      return {
        dictations: Number(rows[0]?.dictations || 0),
        audioSeconds: Number(rows[0]?.audio_seconds || 0),
        estimatedYen: Math.round(Number(rows[0]?.estimated_usd || 0) * rate),
        monthlyAudioSecondsLimit: Number(limit.monthly_audio_seconds_limit || 0),
      };
    },
    async reserve({ email, usd, seconds }) {
      const sql = getDb();
      const cap = Number((await this.getSetting('monthly_yen_cap')) || 1000);
      const rate = Number((await this.getSetting('usd_jpy')) || 150);
      const key = monthKey();
      await sql`
        INSERT INTO vtype_budget_months (month_key, spent_usd, reserved_usd)
        VALUES (${key}, 0, 0)
        ON CONFLICT (month_key) DO NOTHING
      `;
      const expired = await sql`
        UPDATE vtype_reservations
        SET settled = TRUE
        WHERE settled = FALSE AND expires_at <= NOW()
        RETURNING reserved_usd
      `;
      const released = expired.reduce((sum, row) => sum + Number(row.reserved_usd || 0), 0);
      if (released > 0) {
        await sql`
          UPDATE vtype_budget_months
          SET reserved_usd = GREATEST(0, reserved_usd - ${released})
          WHERE month_key = ${key}
        `;
      }
      const updated = await sql`
        UPDATE vtype_budget_months
        SET reserved_usd = reserved_usd + ${usd}
        WHERE month_key = ${key}
          AND (spent_usd + reserved_usd + ${usd}) * ${rate} <= ${cap}
        RETURNING reserved_usd
      `;
      if (!updated[0]) return null;
      const rows = await sql`
        INSERT INTO vtype_reservations (email, reserved_usd, reserved_seconds, expires_at)
        VALUES (${email}, ${usd}, ${seconds}, NOW() + INTERVAL '3 minutes')
        RETURNING id
      `;
      return { id: rows[0].id, reservedUsd: usd };
    },
    async settle({ reservationId, email, kind, audioSeconds, billedSeconds, inputTokens, outputTokens, estimatedUsd }) {
      const sql = getDb();
      const rows = await sql`
        UPDATE vtype_reservations
        SET settled = TRUE
        WHERE id = ${reservationId} AND email = ${email} AND settled = FALSE
        RETURNING reserved_usd
      `;
      if (!rows[0]) return false;
      const key = monthKey();
      await sql`
        UPDATE vtype_budget_months
        SET reserved_usd = GREATEST(0, reserved_usd - ${rows[0].reserved_usd}),
            spent_usd = spent_usd + ${estimatedUsd}
        WHERE month_key = ${key}
      `;
      await sql`
        INSERT INTO vtype_usage_events
          (email, kind, audio_seconds, billed_seconds, input_tokens, output_tokens, estimated_usd)
        VALUES
          (${email}, ${kind}, ${audioSeconds}, ${billedSeconds}, ${inputTokens}, ${outputTokens}, ${estimatedUsd})
      `;
      return true;
    },
    async release({ reservationId, email }) {
      const sql = getDb();
      const rows = await sql`
        UPDATE vtype_reservations
        SET settled = TRUE
        WHERE id = ${reservationId} AND email = ${email} AND settled = FALSE
        RETURNING reserved_usd
      `;
      if (!rows[0]) return false;
      await sql`
        UPDATE vtype_budget_months
        SET reserved_usd = GREATEST(0, reserved_usd - ${rows[0].reserved_usd})
        WHERE month_key = ${monthKey()}
      `;
      return true;
    },
    async recordError(email, path, status, code) {
      const sql = getDb();
      await sql`
        INSERT INTO vtype_error_events (email, path, status, code)
        VALUES (${email}, ${path}, ${status}, ${code})
      `;
    },
    async ledgerSnapshot(email) {
      const result = await this.ledgerSnapshotWithAccess(email);
      return result.snapshot;
    },
    // One database round trip returns the user, budget, settings, limit, and usage.
    // The user row is read once and is also used for the access decision.
    async ledgerSnapshotWithAccess(email) {
      const normalized = String(email || '').toLowerCase();
      const admins = getAdminEmails();
      const isAdmin = admins.includes(normalized);
      const sql = getDb();
      const key = monthKey();
      const [studentRows, , month, settingRows, limitRows, usedRows] = await sql.transaction([
        sql`
          SELECT id, name, email, role, display_name, note, icon_color,
                 enrolled_at, is_active, login_enabled, created_at, updated_at,
                 COALESCE(vtype_enabled, TRUE) AS vtype_enabled
          FROM students
          WHERE email IS NOT NULL AND lower(email) = ${normalized}
          LIMIT 1
        `,
        sql`
          INSERT INTO vtype_budget_months (month_key, spent_usd, reserved_usd)
          VALUES (${key}, 0, 0)
          ON CONFLICT (month_key) DO NOTHING
        `,
        sql`
          SELECT spent_usd, reserved_usd FROM vtype_budget_months WHERE month_key = ${key} LIMIT 1
        `,
        sql`
          SELECT key, value FROM vtype_settings
          WHERE key IN ('groq_yen_cap', 'monthly_yen_cap', 'infra_reserve_yen', 'total_ops_yen_cap', 'usd_jpy')
        `,
        sql`
          SELECT monthly_audio_seconds_limit FROM vtype_user_limits
          WHERE email = COALESCE((
            SELECT CASE
              WHEN ${isAdmin} AND s.is_active IS NOT TRUE THEN ${normalized}
              ELSE s.email
            END
            FROM students s
            WHERE s.email IS NOT NULL AND lower(s.email) = ${normalized}
            LIMIT 1
          ), ${normalized})
          LIMIT 1
        `,
        sql`
          SELECT COALESCE(SUM(audio_seconds), 0) AS seconds
          FROM vtype_usage_events
          WHERE email = COALESCE((
            SELECT CASE
              WHEN ${isAdmin} AND s.is_active IS NOT TRUE THEN ${normalized}
              ELSE s.email
            END
            FROM students s
            WHERE s.email IS NOT NULL AND lower(s.email) = ${normalized}
            LIMIT 1
          ), ${normalized})
            AND created_at >= ${monthStartIso()}
        `,
      ]);

      const row = studentRows[0] || null;
      const student = mapStudentRow(row);
      const vtypeEnabled = row ? row.vtype_enabled !== false : true;
      let user = null;
      if (admins.includes(normalized)) {
        if (student && student.is_active) {
          user = mapStudentToUser(student);
          user.role = 'admin';
          user.vtype_enabled = vtypeEnabled;
        } else {
          user = {
            id: null,
            studentId: null,
            email: normalized,
            name: normalized,
            role: 'admin',
            is_active: true,
            login_enabled: true,
            vtype_enabled: vtypeEnabled,
          };
        }
      } else if (student) {
        user = student;
        user.studentId = student.id;
        user.vtype_enabled = vtypeEnabled;
      }

      const settings = new Map(settingRows.map((item) => [item.key, item.value]));
      const setting = (name) => settings.get(name) ?? null;
      const groqYenCap = Number(setting('groq_yen_cap') || setting('monthly_yen_cap') || 700);
      const infraReserveYen = Number(setting('infra_reserve_yen') || 100);
      const totalOpsYenCap = Number(setting('total_ops_yen_cap') || 800);
      const usdJpy = Number(setting('usd_jpy') || 150);
      const limit = limitRows[0] || { monthly_audio_seconds_limit: 0 };
      const allowed = Boolean(user)
        && user.vtype_enabled !== false
        && (
          (user.email && admins.includes(String(user.email).toLowerCase()))
          || Boolean(student && student.is_active && student.login_enabled && ['admin', 'student'].includes(student.role))
        );
      return {
        allowed,
        user,
        snapshot: {
          email: user?.email || email,
          admin: user?.role === 'admin',
          vtypeEnabled: user ? user.vtype_enabled !== false : false,
          monthKey: key,
          monthlyYenCap: groqYenCap,
          groqYenCap,
          infraReserveYen,
          totalOpsYenCap,
          usdJpy,
          spentUsd: Number(month[0]?.spent_usd || 0),
          reservedUsd: Number(month[0]?.reserved_usd || 0),
          monthlyAudioSecondsLimit: Number(limit.monthly_audio_seconds_limit || 0),
          usedSeconds: Number(usedRows[0]?.seconds || 0),
        },
      };
    },
    async applyFlush(events) {
      const sql = getDb();
      const accepted = [];
      for (const event of Array.isArray(events) ? events : []) {
        const eventId = String(event.eventId || '');
        if (!eventId) continue;
        const existing = await sql`
          SELECT event_id FROM vtype_usage_events WHERE event_id = ${eventId} LIMIT 1
        `;
        if (existing[0]) {
          accepted.push(eventId);
          continue;
        }
        const email = String(event.email || '').toLowerCase();
        const kind = event.kind === 'format' ? 'format' : 'transcribe';
        const estimatedUsd = Math.max(0, Number(event.estimatedUsd || 0));
        const key = String(event.monthKey || monthKey());
        await sql`
          INSERT INTO vtype_budget_months (month_key, spent_usd, reserved_usd)
          VALUES (${key}, 0, 0)
          ON CONFLICT (month_key) DO NOTHING
        `;
        await sql`
          INSERT INTO vtype_usage_events
            (email, kind, audio_seconds, billed_seconds, input_tokens, output_tokens, estimated_usd, event_id)
          VALUES (
            ${email},
            ${kind},
            ${Number(event.audioSeconds || 0)},
            ${Number(event.billedSeconds || 0)},
            ${Number(event.inputTokens || 0)},
            ${Number(event.outputTokens || 0)},
            ${estimatedUsd},
            ${eventId}
          )
        `;
        await sql`
          UPDATE vtype_budget_months
          SET spent_usd = spent_usd + ${estimatedUsd}
          WHERE month_key = ${key}
        `;
        accepted.push(eventId);
      }
      return accepted;
    },
    async summary() {
      const sql = getDb();
      const start = monthStartIso();
      const rate = Number((await this.getSetting('usd_jpy')) || 150);
      const cap = Number((await this.getSetting('groq_yen_cap')) || (await this.getSetting('monthly_yen_cap')) || 700);
      const totals = await sql`
        SELECT
          COUNT(DISTINCT email) AS users,
          COALESCE(SUM(CASE WHEN kind = 'transcribe' THEN 1 ELSE 0 END), 0) AS dictations,
          COALESCE(SUM(audio_seconds), 0) AS audio_seconds,
          COALESCE(SUM(input_tokens), 0) AS input_tokens,
          COALESCE(SUM(output_tokens), 0) AS output_tokens,
          COALESCE(SUM(estimated_usd), 0) AS estimated_usd
        FROM vtype_usage_events
        WHERE created_at >= ${start}
      `;
      const users = await sql`
        SELECT s.email,
          COALESCE(s.vtype_enabled, TRUE) AS vtype_enabled,
          COALESCE(l.monthly_audio_seconds_limit, 0) AS monthly_audio_seconds_limit,
          COALESCE(SUM(CASE WHEN e.kind = 'transcribe' THEN 1 ELSE 0 END), 0) AS dictations,
          COALESCE(SUM(e.audio_seconds), 0) AS audio_seconds,
          COALESCE(SUM(e.input_tokens), 0) AS input_tokens,
          COALESCE(SUM(e.output_tokens), 0) AS output_tokens,
          COALESCE(SUM(e.estimated_usd), 0) AS estimated_usd
        FROM students s
        LEFT JOIN vtype_user_limits l ON l.email = lower(s.email)
        LEFT JOIN vtype_usage_events e
          ON e.email = lower(s.email) AND e.created_at >= ${start}
        WHERE s.email IS NOT NULL AND s.is_active = TRUE
        GROUP BY s.email, s.vtype_enabled, l.monthly_audio_seconds_limit
        ORDER BY s.email
      `;
      const errors = await sql`
        SELECT path, status, code, COUNT(*) AS count
        FROM vtype_error_events
        WHERE created_at >= ${start}
        GROUP BY path, status, code
        ORDER BY count DESC
      `;
      const month = await sql`SELECT reserved_usd FROM vtype_budget_months WHERE month_key = ${monthKey()}`;
      return {
        monthStart: start,
        monthlyYenCap: cap,
        usdJpy: rate,
        reservedUsd: Number(month[0]?.reserved_usd || 0),
        totals: {
          users: Number(totals[0]?.users || 0),
          dictations: Number(totals[0]?.dictations || 0),
          audioSeconds: Number(totals[0]?.audio_seconds || 0),
          inputTokens: Number(totals[0]?.input_tokens || 0),
          outputTokens: Number(totals[0]?.output_tokens || 0),
          estimatedYen: Math.round(Number(totals[0]?.estimated_usd || 0) * rate),
        },
        users: users.map((row) => ({
          email: row.email,
          dictations: Number(row.dictations || 0),
          audioSeconds: Number(row.audio_seconds || 0),
          inputTokens: Number(row.input_tokens || 0),
          outputTokens: Number(row.output_tokens || 0),
          estimatedUsd: Number(row.estimated_usd || 0),
          estimatedYen: Math.round(Number(row.estimated_usd || 0) * rate),
          vtypeEnabled: row.vtype_enabled !== false,
          monthlyAudioSecondsLimit: Number(row.monthly_audio_seconds_limit || 0),
        })),
        errors,
      };
    },
  };
}
