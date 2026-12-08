-- MimeMind: table for uploaded play clips.
-- Run once in the Supabase dashboard: SQL Editor → New query → paste → Run.
-- (This is the full, current schema for a fresh project. Existing projects
-- apply the numbered migration files instead, e.g. 002_teach_mode.sql.)
--
-- Security model: the browser uses the public "anon" key, so anyone could call
-- this API. Row-level security therefore allows INSERT only. Nobody can read,
-- update or delete through the public API; only you can, in the dashboard.
-- The CHECK constraints reject malformed or oversized payloads.

create table if not exists public.clips (
  id              uuid primary key,
  device_id       uuid not null,
  action_id       text not null check (action_id ~ '^[a-z0-9_]{1,40}$'),
  source          text not null constraint clips_source_check check (source in ('seed', 'play', 'teach')),
  confirmed       boolean not null,
  outcome         text check (outcome in ('correct', 'timeout', 'intro')),
  variant         text check (variant in ('standing', 'turn_left', 'turn_right', 'other_hand')),
  framing_mode    text not null check (framing_mode in ('sitting', 'standing')),
  aspect          real not null check (aspect between 0.3 and 4),
  capture_fps     real not null check (capture_fps between 0 and 120),
  duration_ms     real not null check (duration_ms between 0 and 10000),
  frame_count     integer not null check (frame_count between 10 and 600),
  app_version     text not null check (length(app_version) <= 20),
  schema_version  integer not null,
  recorded_at     timestamptz not null,
  received_at     timestamptz not null default now(),
  times           jsonb not null check (jsonb_typeof(times) = 'array' and jsonb_array_length(times) = frame_count),
  -- 33 landmarks × (x, y, z, visibility) per frame
  landmarks       jsonb not null check (
    jsonb_typeof(landmarks) = 'array' and jsonb_array_length(landmarks) = frame_count * 132
  ),
  -- Belt and braces against huge payloads (~600 frames of data is well under this).
  constraint clips_payload_size check (pg_column_size(landmarks) < 2000000)
);

alter table public.clips enable row level security;

-- Newer Supabase projects don't grant table privileges to the public roles
-- automatically. RLS policies only filter what a role is already allowed to
-- do, so the anon role needs INSERT itself. Nothing else is granted.
grant insert on table public.clips to anon;

-- Anyone may add clips…
drop policy if exists "anon can insert clips" on public.clips;
create policy "anon can insert clips" on public.clips
  for insert to anon
  with check (true);

-- …and there are deliberately no SELECT / UPDATE / DELETE policies, so the
-- public API can't read or change anything.

create index if not exists clips_action_idx on public.clips (action_id);
create index if not exists clips_device_idx on public.clips (device_id);
