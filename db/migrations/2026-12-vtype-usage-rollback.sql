-- Rollback for 2026-12-vtype-usage.sql
-- Do not run against production without confirmation.
-- Existing login columns and daily-report data are left unchanged.

DROP TABLE IF EXISTS vtype_error_events;
DROP TABLE IF EXISTS vtype_usage_events;
DROP TABLE IF EXISTS vtype_reservations;
DROP TABLE IF EXISTS vtype_budget_months;
DROP TABLE IF EXISTS vtype_user_limits;
DROP TABLE IF EXISTS vtype_handoff_codes;
DROP TABLE IF EXISTS vtype_settings;

ALTER TABLE students
  DROP COLUMN IF EXISTS vtype_enabled;
