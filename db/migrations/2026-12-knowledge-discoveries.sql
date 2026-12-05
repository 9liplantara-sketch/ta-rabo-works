-- みんなの発見（研究室内 URL/動画共有）
-- Neon SQL Editor で手動実行（本番はユーザー確認後）。
-- 既存 knowledge_records の権限は変更しない。冪等: IF NOT EXISTS

CREATE TABLE IF NOT EXISTS knowledge_discoveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),

  url TEXT NOT NULL,
  url_normalized TEXT NOT NULL,
  media_kind TEXT NOT NULL,
  title TEXT NOT NULL,
  comment_text TEXT NOT NULL,
  reason_text TEXT,
  tags TEXT[] NOT NULL DEFAULT '{}',

  thumbnail_url TEXT,
  embed_provider TEXT,
  embed_id TEXT,

  status TEXT NOT NULL DEFAULT 'published',

  author_email TEXT NOT NULL,
  author_student_id UUID REFERENCES students (id) ON DELETE SET NULL,
  author_display_name TEXT NOT NULL,
  author_role TEXT NOT NULL,

  daily_report_id UUID REFERENCES daily_reports (id) ON DELETE SET NULL,
  client_item_key TEXT,

  shared_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),

  CONSTRAINT knowledge_discoveries_media_kind_check CHECK (
    media_kind IN ('video', 'webpage')
  ),
  CONSTRAINT knowledge_discoveries_status_check CHECK (
    status IN ('published', 'revoked', 'deleted')
  ),
  CONSTRAINT knowledge_discoveries_author_role_check CHECK (
    author_role IN ('student', 'admin')
  ),
  CONSTRAINT knowledge_discoveries_comment_len CHECK (char_length(comment_text) BETWEEN 1 AND 500),
  CONSTRAINT knowledge_discoveries_title_len CHECK (char_length(title) BETWEEN 1 AND 300),
  CONSTRAINT knowledge_discoveries_reason_len CHECK (
    reason_text IS NULL OR char_length(reason_text) <= 2000
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_knowledge_discoveries_idempotency
  ON knowledge_discoveries (client_item_key)
  WHERE client_item_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_knowledge_discoveries_shared_at
  ON knowledge_discoveries (shared_at DESC)
  WHERE status = 'published';

CREATE INDEX IF NOT EXISTS idx_knowledge_discoveries_media_shared
  ON knowledge_discoveries (media_kind, shared_at DESC)
  WHERE status = 'published';

CREATE INDEX IF NOT EXISTS idx_knowledge_discoveries_author_email
  ON knowledge_discoveries (author_email);

CREATE INDEX IF NOT EXISTS idx_knowledge_discoveries_daily_report
  ON knowledge_discoveries (daily_report_id)
  WHERE daily_report_id IS NOT NULL;

DROP TRIGGER IF EXISTS trg_knowledge_discoveries_updated_at ON knowledge_discoveries;
CREATE TRIGGER trg_knowledge_discoveries_updated_at
  BEFORE UPDATE ON knowledge_discoveries
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

COMMENT ON TABLE knowledge_discoveries IS
  '研究室内「みんなの発見」共有投稿。日報本文とは独立。shared_at は初回共有時刻（編集で進めない）。';

COMMENT ON COLUMN knowledge_discoveries.client_item_key IS
  'クライアント生成の冪等キー。再試行・再保存で重複作成しない。';
