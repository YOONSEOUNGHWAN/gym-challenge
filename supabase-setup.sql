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
