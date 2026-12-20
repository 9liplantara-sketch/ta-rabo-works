-- VType usage and handoff only. No audio, transcripts, or API keys.
-- Do not apply to production without confirmation.

ALTER TABLE students
  ADD COLUMN IF NOT EXISTS vtype_enabled BOOLEAN NOT NULL DEFAULT TRUE;

CREATE TABLE IF NOT EXISTS vtype_handoff_codes (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code_hash       TEXT NOT NULL UNIQUE,
  email           TEXT NOT NULL,
  student_id      UUID,
  code_challenge  TEXT NOT NULL,
  redirect_uri    TEXT NOT NULL,
  expires_at      TIMESTAMPTZ NOT NULL,
  used_at         TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS vtype_user_limits (
  email                         TEXT PRIMARY KEY,
  monthly_audio_seconds_limit   INTEGER NOT NULL DEFAULT 0,
  updated_at                    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS vtype_settings (
  key    TEXT PRIMARY KEY,
  value  TEXT NOT NULL
);

INSERT INTO vtype_settings (key, value) VALUES ('monthly_yen_cap', '1000')
  ON CONFLICT (key) DO NOTHING;
INSERT INTO vtype_settings (key, value) VALUES ('usd_jpy', '150')
  ON CONFLICT (key) DO NOTHING;

CREATE TABLE IF NOT EXISTS vtype_budget_months (
  month_key      TEXT PRIMARY KEY,
  spent_usd      DOUBLE PRECISION NOT NULL DEFAULT 0,
  reserved_usd   DOUBLE PRECISION NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS vtype_reservations (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email              TEXT NOT NULL,
  reserved_usd       DOUBLE PRECISION NOT NULL,
  reserved_seconds   DOUBLE PRECISION NOT NULL DEFAULT 0,
  expires_at         TIMESTAMPTZ NOT NULL,
  settled            BOOLEAN NOT NULL DEFAULT FALSE,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS vtype_usage_events (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email            TEXT NOT NULL,
  kind             TEXT NOT NULL,
  audio_seconds    DOUBLE PRECISION NOT NULL DEFAULT 0,
  billed_seconds   DOUBLE PRECISION NOT NULL DEFAULT 0,
  input_tokens     INTEGER NOT NULL DEFAULT 0,
  output_tokens    INTEGER NOT NULL DEFAULT 0,
  estimated_usd    DOUBLE PRECISION NOT NULL DEFAULT 0,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS vtype_error_events (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email       TEXT,
  path        TEXT NOT NULL,
  status      INTEGER NOT NULL,
  code        TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_vtype_usage_month ON vtype_usage_events (created_at);
CREATE INDEX IF NOT EXISTS idx_vtype_usage_email ON vtype_usage_events (email, created_at);
