-- ============================================================
--  12월 헬스장 챌린지 · Supabase 초기 설정
--  Supabase 대시보드 → SQL Editor 에 이 파일 전체를 붙여넣고 RUN 하세요.
--  여러 번 실행해도 안전합니다.
-- ============================================================

-- 1) UUID 생성 확장 (이미 있으면 그대로)
create extension if not exists "pgcrypto";

-- 2) 인증 기록 테이블 -----------------------------------------
create table if not exists public.checkins (
  id           uuid primary key default gen_random_uuid(),
  participant  text        not null,                 -- 윤승환 / 김지희 / 함동욱
  checkin_date date        not null,                 -- 인증 날짜 (하루 1회)
  workout_type text        not null
               check (workout_type in ('gym', 'home')),
  multiplier   numeric(3,1) not null default 1.0,    -- 적용 배수 (헬스장만 다름)
  photo_path   text,                                 -- storage 객체 경로
  created_at   timestamptz not null default now(),
  constraint checkins_unique_day unique (participant, checkin_date)
);

create index if not exists checkins_date_idx on public.checkins (checkin_date desc);

-- 3) 행 수준 보안(RLS) ---------------------------------------
--  로그인 없이 쓰는 3인용 앱이라 anon 키로 읽기/쓰기/삭제를 허용합니다.
--  링크를 아는 사람은 기록을 추가·삭제할 수 있으니 링크는 세 명에게만 공유하세요.
alter table public.checkins enable row level security;

drop policy if exists "checkins_read"   on public.checkins;
drop policy if exists "checkins_insert" on public.checkins;
drop policy if exists "checkins_delete" on public.checkins;

create policy "checkins_read"
  on public.checkins for select
  using (true);

create policy "checkins_insert"
  on public.checkins for insert
  with check (true);

create policy "checkins_delete"
  on public.checkins for delete
  using (true);

-- 4) 사진 저장 버킷 ------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'checkin-photos',
  'checkin-photos',
  true,
  5242880,                                            -- 5MB
  array['image/jpeg', 'image/png', 'image/webp', 'image/heic']
)
on conflict (id) do update
  set public = true,
      file_size_limit = 5242880,
      allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/heic'];

drop policy if exists "checkin_photos_read"   on storage.objects;
drop policy if exists "checkin_photos_insert" on storage.objects;
drop policy if exists "checkin_photos_delete" on storage.objects;

create policy "checkin_photos_read"
  on storage.objects for select
  using (bucket_id = 'checkin-photos');

create policy "checkin_photos_insert"
  on storage.objects for insert
  with check (bucket_id = 'checkin-photos');

create policy "checkin_photos_delete"
  on storage.objects for delete
  using (bucket_id = 'checkin-photos');

-- 5) 실시간 구독 ---------------------------------------------
--  누가 인증하면 다른 사람 화면에도 몇 초 안에 반영됩니다.
do $$
begin
  alter publication supabase_realtime add table public.checkins;
exception
  when duplicate_object then null;   -- 이미 추가되어 있으면 통과
  when undefined_object then null;   -- realtime publication 이 없으면 통과
end $$;

-- 6) 확인용 (선택) -------------------------------------------
-- select * from public.checkins order by checkin_date desc;

-- ============================================================
--  7) 인증 알림(Web Push) 구독 테이블
--     기기 1대 = endpoint 1개. 참가자 이름으로 묶어 둔다.
--     endpoint 는 그 기기에 푸시를 보낼 수 있는 주소라 아무나 읽으면 안 된다.
--     → 테이블에는 anon 권한을 주지 않고, 아래 SECURITY DEFINER 함수로만
--       저장(upsert)·해제한다. (service_role 은 알림 발송을 위해 직접 읽는다)
-- ============================================================
create table if not exists public.gym_push_subscriptions (
  id          uuid primary key default gen_random_uuid(),
  participant text        not null
              check (participant in ('윤승환', '김지희', '함동욱')),
  endpoint    text        not null unique,          -- 푸시 서비스 구독 주소
  p256dh      text        not null,                 -- 브라우저 공개키
  auth        text        not null,                 -- 브라우저 인증 시크릿
  user_agent  text,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index if not exists gym_push_subs_participant_idx
  on public.gym_push_subscriptions (participant);

alter table public.gym_push_subscriptions enable row level security;
--  정책은 만들지 않는다 → anon 으로는 select/insert/update/delete 모두 불가.
--  service_role 은 RLS 를 우회하므로 Edge Function 이 그대로 읽고 지운다.

revoke all on public.gym_push_subscriptions from anon, authenticated;
grant select, insert, update, delete on public.gym_push_subscriptions to service_role;

-- 7-1) 저장(같은 기기면 갱신) — 앱은 이 함수만 부른다
create or replace function public.gym_save_push_subscription(
  p_participant text,
  p_endpoint    text,
  p_p256dh      text,
  p_auth        text,
  p_user_agent  text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_participant is null or p_participant not in ('윤승환', '김지희', '함동욱') then
    raise exception 'bad_participant';
  end if;
  if p_endpoint is null or length(p_endpoint) < 20 or length(p_endpoint) > 1000
     or p_endpoint !~ '^https://' then
    raise exception 'bad_endpoint';
  end if;
  if p_p256dh is null or length(p_p256dh) < 80 or length(p_p256dh) > 200 then
    raise exception 'bad_p256dh';
  end if;
  if p_auth is null or length(p_auth) < 16 or length(p_auth) > 64 then
    raise exception 'bad_auth';
  end if;

  insert into public.gym_push_subscriptions (participant, endpoint, p256dh, auth, user_agent)
  values (p_participant, p_endpoint, p_p256dh, p_auth, left(coalesce(p_user_agent, ''), 200))
  on conflict (endpoint) do update
    set participant = excluded.participant,
        p256dh      = excluded.p256dh,
        auth        = excluded.auth,
        user_agent  = excluded.user_agent,
        updated_at  = now();
end $$;

-- 7-2) 해제 — 이 기기의 endpoint 만 지운다
create or replace function public.gym_delete_push_subscription(p_endpoint text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_endpoint is null or length(p_endpoint) < 20 then
    return;
  end if;
  delete from public.gym_push_subscriptions where endpoint = p_endpoint;
end $$;

revoke all on function public.gym_save_push_subscription(text, text, text, text, text) from public;
revoke all on function public.gym_delete_push_subscription(text) from public;
grant execute on function public.gym_save_push_subscription(text, text, text, text, text) to anon, authenticated;
grant execute on function public.gym_delete_push_subscription(text) to anon, authenticated;

-- 7-3) 진단 — 이 기기(endpoint)가 서버에 등록돼 있는지, 참가자별 기기 수
--      앱은 앱을 열 때마다 이 값을 확인하고, 이 폰의 구독이 서버에 없으면
--      (iOS 가 구독을 교체했거나 서버에서 만료로 지워졌을 때) 스스로 다시 저장한다.
--      endpoint 는 푸시 주소라 응답에 담지 않고 일치 여부만 돌려준다.
create or replace function public.gym_push_status(p_participant text, p_endpoint text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  mine integer;
  counts jsonb;
begin
  select count(*) into mine
    from public.gym_push_subscriptions
   where participant = p_participant
     and endpoint = coalesce(p_endpoint, '');
  select coalesce(jsonb_object_agg(participant, cnt), '{}'::jsonb) into counts
    from (select participant, count(*) as cnt from public.gym_push_subscriptions group by participant) t;
  return jsonb_build_object('registered', mine > 0, 'devices', counts);
end $$;

revoke all on function public.gym_push_status(text, text) from public;
grant execute on function public.gym_push_status(text, text) to anon, authenticated;

-- ============================================================
--  8) DB Webhook — checkins 에 새 인증이 들어오면 Edge Function 호출
--     대시보드 Database → Webhooks 에서 만드는 것이 기본이고,
--     아래 SQL 은 같은 것을 직접 만드는 방법입니다(supabase_functions 스키마가
--     있는 프로젝트에서만 동작).  둘 중 하나만 만드세요 — 둘 다 만들면
--     알림이 두 번 갑니다.
--       · URL: https://tjnomwjcuxcvgfmfbtom.supabase.co/functions/v1/notify-checkin
--       · events: INSERT / table: public.checkins
--       · header: x-webhook-secret = Edge Function 시크릿 WEBHOOK_SECRET 값
-- ============================================================
-- drop trigger if exists gym_checkins_notify on public.checkins;
-- create trigger gym_checkins_notify
--   after insert on public.checkins
--   for each row execute function supabase_functions.http_request(
--     'https://tjnomwjcuxcvgfmfbtom.supabase.co/functions/v1/notify-checkin',
--     'POST',
--     '{"Content-Type":"application/json","x-webhook-secret":"WEBHOOK_SECRET_값"}',
--     '{}',
--     '5000'
--   );

-- 9) 확인용 (선택) -------------------------------------------
-- select participant, count(*) from public.gym_push_subscriptions group by 1;
-- select tgname, tgenabled from pg_trigger where tgname in ('gym_checkins_notify');
