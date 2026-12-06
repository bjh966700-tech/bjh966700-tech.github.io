-- Supabase 대시보드 > SQL Editor 에 붙여넣고 Run 하세요.
create table if not exists public.cheers (
  work_id text primary key,
  count   integer not null default 0
);

insert into public.cheers (work_id, count) values
  ('snake', 0), ('profile', 0), ('next', 0)
on conflict (work_id) do nothing;

-- 공개 접근 차단: 정책이 없으므로 anon 키로는 읽기/쓰기 불가.
-- Netlify Function(service role 키)만 접근합니다.
alter table public.cheers enable row level security;

create or replace function public.increment_cheer(p_work_id text)
returns integer
language sql
as $$
  update public.cheers set count = count + 1
  where work_id = p_work_id
  returning count;
$$;

revoke all on function public.increment_cheer(text) from public, anon, authenticated;

-- ===== 방명록 (2026-11-05 추가) =====
create table if not exists public.guestbook (
  id         bigint generated always as identity primary key,
  name       text not null check (char_length(name) between 1 and 20),
  message    text not null check (char_length(message) between 1 and 300),
  created_at timestamptz not null default now()
);
alter table public.guestbook enable row level security;

-- ===== 방명록 로그인 연동 (2026-11-05 추가) =====
alter table public.guestbook
  add column if not exists user_id uuid references auth.users(id) on delete set null,
  add column if not exists avatar_url text;
alter table public.guestbook drop constraint if exists guestbook_name_check;
alter table public.guestbook add constraint guestbook_name_check check (char_length(name) between 1 and 40);
-- 인증 설정(대시보드): Site URL = https://bjh-worknote.netlify.app, Redirect URL = https://bjh-worknote.netlify.app/**, GitHub provider 켜기

-- ===== 도배 방지(요청 횟수 제한) (2026-12-06 추가) =====
-- 함수가 IP를 그대로 저장하지 않고, 해시값(되돌릴 수 없는 값)만 key 에 넣는다.
create table if not exists public.rate_hits (
  key text        not null,
  at  timestamptz not null default now()
);
create index if not exists rate_hits_key_at on public.rate_hits (key, at);
alter table public.rate_hits enable row level security;  -- 정책 없음 = 함수(service role)만 접근

-- p_window 동안 p_max 번까지만 허용. 허용되면 기록을 남기고 true, 넘치면 false.
create or replace function public.hit_rate_limit(p_key text, p_window_seconds integer, p_max integer)
returns boolean
language plpgsql
as $$
declare n integer;
begin
  perform pg_advisory_xact_lock(hashtext(p_key));          -- 같은 key 동시 요청은 한 줄로 세운다
  delete from public.rate_hits where at < now() - interval '2 days';  -- 오래된 기록 정리
  select count(*) into n from public.rate_hits
   where key = p_key and at > now() - make_interval(secs => p_window_seconds);
  if n >= p_max then return false; end if;
  insert into public.rate_hits (key) values (p_key);
  return true;
end;
$$;

revoke all on function public.hit_rate_limit(text, integer, integer) from public, anon, authenticated;
