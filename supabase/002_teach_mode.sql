-- Migration for "Teach me" mode. Run once in the Supabase SQL editor
-- BEFORE deploying the app version that adds teach mode: uploads include a
-- `variant` column, and PostgREST rejects rows with unknown columns.

alter table public.clips drop constraint if exists clips_source_check;
alter table public.clips add constraint clips_source_check check (source in ('seed', 'play', 'teach'));

alter table public.clips add column if not exists variant text
  check (variant in ('standing', 'turn_left', 'turn_right', 'other_hand'));
