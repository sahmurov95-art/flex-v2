import pg from "pg";
import { config } from "./server-config.ts";

const isLocal = /localhost|127\.0\.0\.1/.test(config.databaseUrl);

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  ssl: isLocal ? false : { rejectUnauthorized: false },
  max: 10,
});

export async function q<T = Record<string, unknown>>(
  text: string,
  params: unknown[] = []
): Promise<T[]> {
  const result = await pool.query(text, params);
  return result.rows as T[];
}

export async function one<T = Record<string, unknown>>(
  text: string,
  params: unknown[] = []
): Promise<T | null> {
  const rows = await q<T>(text, params);
  return rows[0] ?? null;
}

const SCHEMA = /* sql */ `
create table if not exists users (
  id            uuid primary key default gen_random_uuid(),
  email         text unique not null,
  name          text not null,
  password_hash text,
  google_sub    text,
  avatar_url    text,
  credits       integer not null default 0 check (credits >= 0),
  banned        boolean not null default false,
  created_at    timestamptz not null default now()
);

create table if not exists conversations (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references users(id) on delete cascade,
  title      text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists conversations_user_idx on conversations (user_id, updated_at desc);
create table if not exists saved_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  conversation_id uuid references conversations(id) on delete set null,
  message_id uuid,
  text text not null,
  created_at timestamptz not null default now()
);
create index if not exists saved_items_user_idx on saved_items (user_id, created_at desc);
create table if not exists doc_chunks (
  id              bigserial primary key,
  user_id         uuid references users(id) on delete cascade,
  media_id        uuid references media(id) on delete cascade,
  project_file_id uuid references project_files(id) on delete cascade,
  project_id      uuid references projects(id) on delete cascade,
  doc_name        text not null default '',
  idx             integer not null default 0,
  label           text not null default '',
  content         text not null,
  embedding       real[],
  tsv             tsvector generated always as (to_tsvector('simple', coalesce(label, '') || ' ' || content)) stored
);
create index if not exists doc_chunks_media_idx on doc_chunks (media_id);
create index if not exists doc_chunks_pfile_idx on doc_chunks (project_file_id);
create index if not exists doc_chunks_project_idx on doc_chunks (project_id);
create index if not exists doc_chunks_tsv_idx on doc_chunks using gin (tsv);
create table if not exists canvases (
  user_id    uuid not null references users(id) on delete cascade,
  key        text not null,
  title      text not null default '',
  content    text not null default '',
  updated_at timestamptz not null default now(),
  primary key (user_id, key)
);
create table if not exists doc_digests (
  media_id   uuid primary key references media(id) on delete cascade,
  text       text not null,
  created_at timestamptz not null default now()
);

create table if not exists messages (
  id              uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references conversations(id) on delete cascade,
  role            text not null check (role in ('user', 'assistant')),
  kind            text not null default 'text' check (kind in ('text', 'image', 'video', 'audio')),
  content         text not null default '',
  media_url       text,
  meta            jsonb not null default '{}'::jsonb,
  created_at      timestamptz not null default now()
);
create index if not exists messages_conv_idx on messages (conversation_id, created_at);

-- Generated media and uploads. v1 keeps bytes in Postgres; move to object storage at scale.
create table if not exists media (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid references users(id) on delete cascade,
  mime_type  text not null,
  data       bytea not null,
  created_at timestamptz not null default now()
);

create table if not exists usage_events (
  id         bigserial primary key,
  user_id    uuid references users(id) on delete set null,
  kind       text not null,
  credits    integer not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists usage_kind_idx on usage_events (kind, created_at);
create index if not exists usage_time_user_idx on usage_events (created_at, user_id);
alter table usage_events add column if not exists moderation_id text;
alter table users add column if not exists creem_customer_id text;
alter table users add column if not exists creem_wallet_id text;
alter table users add column if not exists creem_credits integer not null default 0;
-- Billing page (owner 2026-12-23 'fal kimi'): cancelled-but-running subscription + customer's own auto top-up settings.
alter table users add column if not exists plan_canceled boolean not null default false;
alter table users add column if not exists auto_topup jsonb;
alter table users add column if not exists auto_topup_err text;
-- Knowledge base: opt-in training set (no user ids) + admin/learned knowledge (learned = pending until approved).
alter table users add column if not exists improve_opt_in boolean not null default false;
create table if not exists training_examples (
  id         bigserial primary key,
  prompt     text not null,
  answer     text not null,
  created_at timestamptz not null default now()
);
create table if not exists knowledge (
  id         uuid primary key default gen_random_uuid(),
  title      text not null,
  content    text not null,
  status     text not null default 'active',
  source     text not null default 'admin',
  uses       integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
-- Temporary chats: hidden from the list, no memory, deleted after 24 hours.
alter table conversations add column if not exists temporary boolean not null default false;
create index if not exists knowledge_fts on knowledge using gin (to_tsvector('simple', title || ' ' || content));

-- Server-to-server API keys (only SHA-256 hashes are stored).
create table if not exists api_keys (
  id           uuid primary key default gen_random_uuid(),
  name         text not null,
  key_hash     text unique not null,
  hint         text not null,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at   timestamptz
);

-- Assistant profile per API key: name, instructions, knowledge base, topic restriction.
alter table api_keys add column if not exists profile jsonb not null default '{}'::jsonb;

-- Pinned chats float to the top of the sidebar.
alter table conversations add column if not exists pinned boolean not null default false;

-- Showcase gallery (admin-picked Flex results shown to everyone)
create table if not exists showcase (
  id          uuid primary key default gen_random_uuid(),
  message_id  uuid unique not null,
  kind        text not null,
  media_url   text not null,
  prompt      text not null default '',
  meta        jsonb not null default '{}'::jsonb,
  sort        integer not null default 0,
  created_at  timestamptz not null default now()
);

alter table showcase add column if not exists category text;
alter table showcase add column if not exists popular boolean not null default false;

-- Explore feed (owner 2026-12-22 TikTok-style): users may share their own videos (pending → admin approves),
-- likes + comments per post.
alter table showcase add column if not exists owner_id uuid references users(id) on delete cascade;
alter table showcase add column if not exists status text not null default 'live';
alter table showcase add column if not exists likes integer not null default 0;
alter table showcase add column if not exists comments integer not null default 0;
create index if not exists showcase_status_idx on showcase (status);
create table if not exists feed_likes (
  message_id uuid not null,
  user_id    uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (message_id, user_id)
);
create table if not exists feed_comments (
  id         uuid primary key default gen_random_uuid(),
  message_id uuid not null,
  user_id    uuid references users(id) on delete cascade,
  text       text not null,
  hidden     boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists feed_comments_msg_idx on feed_comments (message_id, created_at desc);
alter table feed_comments add column if not exists edited_at timestamptz;
-- Voice comments (owner 2026-12-22 'səsli rəy atmaq olsun'): audio in media, transcript in text (so it translates)
alter table feed_comments add column if not exists audio_url text;
alter table feed_comments add column if not exists audio_secs integer;
create table if not exists feed_comment_tr (
  comment_id uuid not null references feed_comments(id) on delete cascade,
  lang       text not null,
  text       text not null,
  primary key (comment_id, lang)
);
-- Lent algorithm (owner 2026-12-22): views / finished views / 'use' taps feed the ranking; video reports hide at 3.
alter table showcase add column if not exists views integer not null default 0;
-- Saves ('Yadda saxla' bookmark) + share counter (owner 2026-12-22 'TikTok kimi Kaydet düyməsi, kaydedilenlər bölməsi').
alter table showcase add column if not exists saves integer not null default 0;
alter table showcase add column if not exists shares integer not null default 0;
create table if not exists user_cast (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references users(id) on delete cascade,
  name       text not null,
  media_url  text not null,
  created_at timestamptz not null default now()
);
create index if not exists user_cast_user on user_cast (user_id, created_at);
create table if not exists feed_saves (
  message_id uuid not null,
  user_id    uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (message_id, user_id)
);
create index if not exists feed_saves_user_idx on feed_saves (user_id, created_at desc);
create index if not exists feed_likes_user_idx on feed_likes (user_id, created_at desc);
-- Creator rewards (server-rewards.ts): credits only, unique ref = never paid twice
create table if not exists reward_events (
  id         bigserial primary key,
  user_id    uuid not null references users(id) on delete cascade,
  kind       text not null,
  credits    integer not null,
  ref        text not null unique,
  created_at timestamptz not null default now()
);
create index if not exists reward_events_user_idx on reward_events (user_id, created_at desc);
create index if not exists reward_events_month_idx on reward_events (created_at);
alter table users add column if not exists ref_code text;
create unique index if not exists users_ref_code_idx on users (ref_code) where ref_code is not null;
alter table users add column if not exists referred_by uuid references users(id) on delete set null;
alter table showcase add column if not exists completes integer not null default 0;
alter table showcase add column if not exists uses integer not null default 0;
alter table showcase add column if not exists lite_url text; -- light streaming copy for the Lent (null = not made yet)
alter table media add column if not exists storage_key text; -- set = the bytes live in the S3 bucket (server-objstore), data is empty
alter table media alter column data drop not null;
alter table showcase add column if not exists smooth smallint not null default 0; -- 0 = 60 fps copy not tried, 1 = smooth, 2 = skipped/failed
create table if not exists feed_views (
  message_id uuid not null,
  viewer     text not null,
  day        date not null default current_date,
  watched_ms integer not null default 0,
  completed  boolean not null default false,
  primary key (message_id, viewer, day)
);
create table if not exists feed_uses (
  message_id uuid not null,
  viewer     text not null,
  primary key (message_id, viewer)
);
create table if not exists feed_video_reports (
  message_id uuid not null,
  user_id    uuid not null references users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (message_id, user_id)
);
create table if not exists feed_reports (
  comment_id uuid not null references feed_comments(id) on delete cascade,
  user_id    uuid not null references users(id) on delete cascade,
  primary key (comment_id, user_id)
);

-- Video jobs survive a server restart (owner 2026-12-22): a job running when the server stopped is marked failed
-- on boot and its credits go back (local credits automatically; a Creem wallet spend is reported to Admin → Xətalar).
create table if not exists video_jobs (
  id          uuid primary key,
  user_id     uuid not null references users(id) on delete cascade,
  status      text not null default 'running',
  media_url   text,
  message_id  uuid,
  error       text,
  cost        integer not null default 0,
  via         text not null default 'local',
  created_at  timestamptz not null default now()
);
create index if not exists video_jobs_running on video_jobs (status) where status = 'running';
-- Resumable jobs (owner 2026-12-22): fal queue URLs + what's needed to finish the job on another server instance.
alter table video_jobs add column if not exists conversation_id uuid;
alter table video_jobs add column if not exists prompt text;
alter table video_jobs add column if not exists secs integer;
alter table video_jobs add column if not exists engine text;
alter table video_jobs add column if not exists extend_src uuid;
alter table video_jobs add column if not exists fal_status text;
alter table video_jobs add column if not exists fal_response text;
alter table video_jobs add column if not exists aspect text;
alter table video_jobs add column if not exists narration jsonb;
alter table video_jobs add column if not exists tg_chat bigint;

-- Telegram bot: one linked private chat per account + one-time link codes (15 min)
alter table users add column if not exists telegram_chat_id bigint;
alter table users add column if not exists telegram_username text;
alter table users add column if not exists telegram_conv_id uuid;
create unique index if not exists users_telegram_chat on users (telegram_chat_id) where telegram_chat_id is not null;
create table if not exists telegram_links (
  code        text primary key,
  user_id     uuid not null references users(id) on delete cascade,
  expires_at  timestamptz not null
);

-- Memory: facts Flex remembers about a user across chats
alter table users add column if not exists memory_enabled boolean not null default true;
alter table users add column if not exists email_verified boolean not null default false;
alter table users add column if not exists session_version integer not null default 0;
update users set email_verified = true where google_sub is not null and email_verified = false;
create table if not exists error_reports (
  id          uuid primary key default gen_random_uuid(),
  fingerprint text unique not null,
  source      text not null,
  message     text not null,
  stack       text not null default '',
  url         text not null default '',
  user_agent  text not null default '',
  user_id     uuid,
  count       integer not null default 1,
  users       integer not null default 1,
  resolved    boolean not null default false,
  first_seen  timestamptz not null default now(),
  last_seen   timestamptz not null default now()
);
create index if not exists error_reports_last_idx on error_reports (resolved, last_seen desc);
-- real-device smoothness reports (lib-smooth → /api/perf, Admin → Sürət)
create table if not exists perf_events (
  id bigserial primary key,
  at timestamptz not null default now(),
  user_id uuid,
  route text not null,
  from_route text not null default '',
  device text not null default '',
  standalone boolean not null default false,
  swipe boolean not null default false,
  max_shift integer not null default 0,
  max_frame integer not null default 0,
  vp_change integer not null default 0,
  detail jsonb not null default '{}'::jsonb
);
create index if not exists perf_events_at_idx on perf_events (at desc);
-- Auto 'fixed' marks (owner 2026-12-25): who closed it (admin | fix | quiet), when, the fix note, how often it came back.
alter table error_reports add column if not exists resolved_by text;
alter table error_reports add column if not exists resolved_at timestamptz;
alter table error_reports add column if not exists fix_note text;
alter table error_reports add column if not exists reopened integer not null default 0;
alter table error_reports add column if not exists last_notified timestamptz;

create table if not exists teams (
  id         uuid primary key default gen_random_uuid(),
  name       text not null,
  owner_id   uuid not null references users(id) on delete cascade,
  plan       text not null default 'pro',
  seats      integer not null default 5,
  until      timestamptz not null,
  created_at timestamptz not null default now()
);
create table if not exists team_members (
  team_id   uuid not null references teams(id) on delete cascade,
  user_id   uuid not null references users(id) on delete cascade,
  role      text not null default 'member',
  joined_at timestamptz not null default now(),
  primary key (team_id, user_id)
);
create unique index if not exists team_members_user_idx on team_members (user_id);
create table if not exists team_invites (
  id         uuid primary key default gen_random_uuid(),
  team_id    uuid not null references teams(id) on delete cascade,
  email      text not null,
  token      text unique not null,
  created_at timestamptz not null default now(),
  unique (team_id, email)
);
alter table users add column if not exists team_id uuid references teams(id) on delete set null;

alter table payments add column if not exists fee_cents integer;
alter table payments add column if not exists tax_cents integer;
alter table payments add column if not exists earnings_cents integer;

create table if not exists finance_entries (
  id         uuid primary key default gen_random_uuid(),
  day        date not null,
  kind       text not null check (kind in ('income', 'expense')),
  category   text not null default '',
  amount     numeric(12, 2) not null,
  currency   text not null default 'USD',
  note       text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists finance_entries_day_idx on finance_entries (day);

create table if not exists crypto_orders (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users(id) on delete cascade,
  kind        text not null,
  item        text not null,
  period      text not null default 'month',
  amount_usd  numeric(10, 2) not null,
  invoice_id  text,
  status      text not null default 'created',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
-- Growth: UI language for e-mails, one welcome mail per user, anonymous daily visitors, video posters.
alter table users add column if not exists lang text;
alter table users add column if not exists welcome_sent_at timestamptz;
update users set welcome_sent_at = created_at where welcome_sent_at is null and created_at < now() - interval '3 days';
create table if not exists visits (
  day  date not null,
  hash text not null,
  primary key (day, hash)
);
create table if not exists media_posters (
  media_id   uuid primary key references media(id) on delete cascade,
  data       bytea not null,
  created_at timestamptz not null default now()
);
alter table media_posters add column if not exists v smallint not null default 1;

-- Local card gateways (Epoint, Payriff): one row per checkout attempt, AZN amounts.
create table if not exists gateway_orders (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references users(id) on delete cascade,
  provider    text not null,
  kind        text not null,
  item        text not null,
  period      text not null default 'month',
  amount      numeric(10, 2) not null,
  currency    text not null default 'AZN',
  ref         text,
  status      text not null default 'created',
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists gateway_orders_ref_idx on gateway_orders (provider, ref);
alter table gateway_orders add column if not exists meta jsonb;
alter table teams add column if not exists sub_id text;
alter table teams add column if not exists provider text;
create table if not exists memories (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references users(id) on delete cascade,
  content    text not null,
  created_at timestamptz not null default now()
);
create index if not exists memories_user_idx on memories (user_id, created_at);

-- Notifications (in-app list + Web Push)
create table if not exists push_subscriptions (
  id         bigserial primary key,
  user_id    uuid not null references users(id) on delete cascade,
  endpoint   text unique not null,
  created_at timestamptz not null default now()
);
create table if not exists notifications (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references users(id) on delete cascade,
  title      text not null,
  body       text not null default '',
  url        text not null default '/',
  pushed_at  timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists notifications_user_idx on notifications (user_id, created_at desc);

-- Scheduled tasks ("every morning send me a news summary")
create table if not exists scheduled_tasks (
  id              uuid primary key default gen_random_uuid(),
  user_id         uuid not null references users(id) on delete cascade,
  title           text not null,
  prompt          text not null,
  schedule        text not null default 'daily',
  hour            integer not null default 9,
  minute          integer not null default 0,
  weekday         integer,
  tz              text not null default 'Asia/Baku',
  research        boolean not null default true,
  enabled         boolean not null default true,
  conversation_id uuid references conversations(id) on delete set null,
  last_run_at     timestamptz,
  last_error      text,
  next_run_at     timestamptz,
  created_at      timestamptz not null default now()
);
create index if not exists scheduled_tasks_due_idx on scheduled_tasks (next_run_at) where enabled;

-- Projects: folders of chats with their own instructions and knowledge files
create table if not exists projects (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references users(id) on delete cascade,
  name         text not null,
  instructions text not null default '',
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists projects_user_idx on projects (user_id, updated_at desc);
create table if not exists project_files (
  id         uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  name       text not null,
  mime       text not null default '',
  size       integer not null default 0,
  content    text not null default '',
  created_at timestamptz not null default now()
);
create index if not exists project_files_idx on project_files (project_id);
alter table conversations add column if not exists project_id uuid references projects(id) on delete set null;
create index if not exists conversations_project_idx on conversations (project_id);

-- Shared chats (public read-only snapshot by link)
alter table conversations add column if not exists share_id text unique;
alter table conversations add column if not exists shared_at timestamptz;

-- Archived chats (hidden from the main list, kept)
alter table conversations add column if not exists archived boolean not null default false;

-- Support / contact messages (landing page + Settings → Support)
create table if not exists support_messages (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid,
  email       text not null,
  message     text not null,
  page        text not null default '',
  status      text not null default 'new',
  created_at  timestamptz not null default now()
);
create index if not exists support_messages_created_idx on support_messages (created_at desc);
alter table support_messages add column if not exists lang text;
alter table support_messages add column if not exists draft text;
alter table support_messages add column if not exists analysis text;
alter table support_messages add column if not exists source text not null default 'flex';
alter table support_messages add column if not exists name text;
alter table support_messages add column if not exists reply text;
alter table support_messages add column if not exists replied_at timestamptz;

-- Subscriptions
alter table users add column if not exists plan text not null default 'free';
alter table users add column if not exists plan_until timestamptz;
alter table users add column if not exists plan_period text;
alter table users add column if not exists plan_provider text;
alter table users add column if not exists plan_sub_id text;
alter table users add column if not exists plan_portal text;
alter table users add column if not exists credits_refill_at timestamptz default now();

create table if not exists payments (
  id            bigserial primary key,
  user_id       uuid references users(id) on delete set null,
  provider      text not null,
  provider_ref  text not null,
  kind          text not null,
  item          text not null default '',
  amount_cents  integer not null default 0,
  currency      text not null default 'USD',
  created_at    timestamptz not null default now(),
  unique (provider, provider_ref)
);

-- Paid AI calls for the admin cost view (amounts only, never content).
create table if not exists ai_usage (
  id            bigserial primary key,
  kind          text not null,
  model         text not null default '',
  input_tokens  bigint not null default 0,
  output_tokens bigint not null default 0,
  units         numeric not null default 0,
  user_id       uuid references users(id) on delete set null,
  created_at    timestamptz not null default now()
);
create index if not exists ai_usage_time_idx on ai_usage (created_at);

-- Linked third-party accounts (GitHub …). Tokens are AES-GCM encrypted by the app.
create table if not exists connections (
  user_id    uuid not null references users(id) on delete cascade,
  provider   text not null,
  account    text not null default '',
  token      text not null,
  scopes     text not null default '',
  created_at timestamptz not null default now(),
  primary key (user_id, provider)
);

create table if not exists settings (
  key   text primary key,
  value jsonb not null
);
-- Company knowledge base ("Baza"): price lists, standard contracts, product info used by chats via RAG.
create table if not exists kb_files (
  id         uuid primary key default gen_random_uuid(),
  owner_id   uuid not null references users(id) on delete cascade,
  team_id    uuid references teams(id) on delete cascade,
  category   text not null default 'other',
  name       text not null,
  mime       text not null default '',
  size       integer not null default 0,
  content    text not null,
  created_at timestamptz not null default now()
);
create index if not exists kb_files_owner_idx on kb_files (owner_id) where team_id is null;
create index if not exists kb_files_team_idx on kb_files (team_id);
alter table doc_chunks add column if not exists kb_file_id uuid references kb_files(id) on delete cascade;
alter table doc_chunks add column if not exists kb_scope text;
create index if not exists doc_chunks_kb_idx on doc_chunks (kb_scope) where kb_scope is not null;
alter table users add column if not exists kb_use boolean not null default true;
-- songs (2026-12-25): message kind 'audio' + song jobs (fal queue URLs → resumable after a restart)
create table if not exists music_jobs (
  id              uuid primary key,
  user_id         uuid not null references users(id) on delete cascade,
  conversation_id uuid references conversations(id) on delete set null,
  status          text not null default 'running',
  cost            int not null default 0,
  via             text not null default 'local',
  meta            jsonb not null default '{}',
  fal_status      text,
  fal_response    text,
  engine          text,
  message_id      uuid,
  error           text,
  created_at      timestamptz not null default now()
);
create index if not exists music_jobs_user_idx on music_jobs (user_id, status);
-- games (2026-12-25): one HTML file per game + its last 20 versions
create table if not exists games (
  id           uuid primary key,
  user_id      uuid not null references users(id) on delete cascade,
  title        text not null default '',
  prompt       text not null default '',
  html         text not null default '',
  version      int not null default 0,
  status       text not null default 'working',
  error        text,
  share_id     text unique,
  pending_cost int not null default 0,
  pending_via  text,
  fixes        int not null default 0,
  fixes_day    date,
  plays        int not null default 0,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists games_user_idx on games (user_id, updated_at desc);
create table if not exists game_versions (
  game_id    uuid not null references games(id) on delete cascade,
  version    int not null,
  html       text not null,
  note       text not null default '',
  created_at timestamptz not null default now(),
  primary key (game_id, version)
);
do $$ begin
  if exists (select 1 from pg_constraint where conname = 'messages_kind_check' and pg_get_constraintdef(oid) not like '%audio%') then
    alter table messages drop constraint messages_kind_check;
    alter table messages add constraint messages_kind_check check (kind in ('text', 'image', 'video', 'audio'));
  end if;
end $$;
`;

export async function migrate(): Promise<void> {
  await pool.query(SCHEMA);
}
