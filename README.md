# 🏋️ 12월 헬스장 챌린지

2026년 12월 1일 ~ 12월 31일, 세 명이서 하는 **헬스장 많이 가기 내기** 모바일 웹앱(PWA)입니다.
빌드 도구 없이 순수 HTML/CSS/JS로 만들어져서 GitHub Pages 같은 정적 호스팅에 폴더째 올리면 바로 동작합니다.

## 확정된 내기 규칙

| 참가자 | 헬스장 | 홈트 |
| --- | --- | --- |
| 윤승환 | ×1.0 | ×1.0 |
| 김지희 | ×1.4 | ×1.0 |
| 함동욱 | ×1.2 | ×1.0 |

- 사진으로 인증하고, **하루 1회**만 인정됩니다. (같은 사람이 같은 날짜에 두 번 인증 불가)
- 잘못 올렸을 때는 피드에서 그 기록을 지우면 다시 올릴 수 있습니다.
- 점수 = 인증한 날의 배수 합계 (예: 지희가 헬스장 3회 = 4.2점)

## 파일 구성

```
gym-challenge/
├── index.html          화면 뼈대 (순위 · 인증하기 · 피드 · 달력)
├── styles.css          디자인 (다크/라이트, 모바일 퍼스트)
├── app.js              모든 동작 (데모 모드 / Supabase 실시간)
├── manifest.json       PWA 매니페스트 (홈 화면 추가)
├── sw.js               서비스 워커 (오프라인 앱 셸)
├── icon.svg            로고
├── icons/              홈 화면용 PNG 아이콘
├── supabase-setup.sql  Supabase에 한 번 붙여넣는 설정 스크립트
└── README.md
```

## 1. 로컬에서 먼저 확인하기

```bash
cd gym-challenge
python3 -m http.server 8000
```

폰과 컴퓨터가 같은 Wi-Fi라면 폰 브라우저에서 `http://<컴퓨터 IP>:8000` 으로 열 수 있습니다.
(파일을 더블클릭해 `file://` 로 열어도 데모 모드는 동작하지만, 서비스 워커·홈 화면 추가는 http 주소에서만 됩니다.)

**아무 설정 없이 열면 자동으로 데모 모드**로 시작합니다. 상단 배지를 누르면
"예시 데이터 넣기"로 화면을 미리 채워 볼 수 있고, 기록은 이 브라우저(localStorage)에만 저장됩니다.

## 2. 인터넷에 올리기 (GitHub Pages)

1. GitHub에 새 저장소를 만듭니다 (Public).
2. 이 폴더의 파일 전체를 저장소 루트에 올립니다.
3. 저장소 **Settings → Pages → Build and deployment → Source: Deploy from a branch**,
   Branch: `main`, 폴더: `/ (root)` 로 저장합니다.
4. 1~2분 뒤 `https://<아이디>.github.io/<저장소>/` 주소로 열립니다.
5. 폰에서 그 주소를 열고 **공유 → 홈 화면에 추가**를 누르면 앱처럼 실행됩니다.

## 3. 세 명이 기록을 함께 보기 (Supabase 연결)

데모 모드는 그 폰에만 저장됩니다. 세 명이 같은 순위를 보려면 무료 Supabase 프로젝트를 하나 연결하세요.

1. [supabase.com](https://supabase.com) 에서 새 프로젝트를 만듭니다 (무료 플랜으로 충분).
2. 왼쪽 **SQL Editor** 에 `supabase-setup.sql` 내용을 **전체 복사해서 붙여넣고 Run** 합니다.
   (`checkins` 테이블, `checkin-photos` 공개 버킷, 접근 정책, 실시간 구독이 한 번에 만들어집니다.)
3. **Project Settings → API** 에서 두 값을 복사합니다.
   - `Project URL`
   - `anon` `public` key
4. `app.js` 맨 위를 채웁니다.

   ```js
   var SUPABASE_URL = 'https://xxxxxxxx.supabase.co';
   var SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6...';
   ```

5. 다시 배포하면 상단 배지가 **공유 중** 으로 바뀌고, 누가 인증할 때마다 다른 사람 화면에도 몇 초 안에 반영됩니다.

> `anon` key는 원래 공개되는 키입니다(브라우저에 들어가는 게 정상). 다만 이 앱은 로그인이 없어서
> **주소를 아는 사람은 기록을 추가·삭제할 수 있습니다.** 링크는 세 명에게만 공유하세요.
> 사진 버킷도 공개로 설정되어 링크를 아는 사람이 사진을 볼 수 있습니다.

## 4. 인증 알림 (iOS Web Push)

다른 사람이 인증하면 아이폰에 알림이 오게 하려면 아래가 준비되어 있어야 합니다.
(현재 배포본에는 이미 설정되어 있습니다 — 기록용입니다.)

1. **아이폰 준비**: iOS **16.4 이상** Safari에서 이 주소를 열고 **공유 → 홈 화면에 추가**.
   홈 화면의 **헬스장 챌린지** 아이콘으로 열고 오른쪽 위 **🔔** → 참가자 선택 → **알림 켜기**.
   (Safari 탭에서는 iOS가 웹 푸시를 허용하지 않습니다.)
2. **DB**: `supabase-setup.sql` 7번 절(`gym_push_subscriptions` + `gym_save_push_subscription` 함수)이 적용되어 있어야 합니다.
3. **Edge Function**: `supabase/functions/notify-checkin/index.ts`
   - 시크릿: `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT`, `WEBHOOK_SECRET`
   - 배포 시 `--no-verify-jwt` (DB 웹훅은 JWT가 없습니다)
4. **DB Webhook**: `public.checkins` 의 **INSERT** → 위 함수 URL로 POST,
   헤더 `x-webhook-secret: <WEBHOOK_SECRET>`. (Database → Webhooks 에서 만들거나 SQL 트리거)

보안 원칙: `VAPID_PUBLIC_KEY` 는 앱·`sw.js` 에 있어도 되는 공개값이고,
`VAPID_PRIVATE_KEY`·`SUPABASE_SERVICE_ROLE_KEY`·`WEBHOOK_SECRET` 은 **서버 시크릿에만** 둡니다.
구독 테이블은 anon 키로 읽을 수 없고(SECURITY DEFINER 함수로만 저장·해제) 푸시 endpoint 가 노출되지 않습니다.

## 동작 메모

- **사진 최적화**: 올릴 때 Canvas로 최대 가로 1200px · JPEG 0.8로 줄여서 업로드합니다.
  (데모 모드는 저장 공간을 아끼려고 720px · 0.6으로 더 작게 저장합니다.)
- **하루 1회**: `(participant, checkin_date)` 유니크 제약으로 서버에서도 막습니다.
- **날짜**: 기본값은 오늘이고, 12월 밖 날짜를 고르면 "순위에 반영되지 않는다"는 안내가 뜹니다.
  (테스트로 오늘 날짜에 올려 볼 수는 있게 해 두었습니다.)
- **삭제**: 피드에서 사진을 눌러 크게 본 뒤 휴지통 → 삭제. 사진 파일도 함께 지워집니다.
- **실시간**: Supabase Realtime 구독으로 다른 사람의 인증이 자동 반영됩니다.

## 알려진 한계

- 로그인/비밀번호가 없습니다. 세 명만 쓰는 링크 공유 전제입니다.
- 데모 모드는 브라우저 저장소를 쓰기 때문에 사진을 많이 쌓으면(약 70~90장) 용량이 부족할 수 있습니다.
  오래 쓰려면 Supabase를 연결하세요.
- iOS는 홈 화면에 추가한 뒤에도 사파리와 저장소를 공유하므로, 데모 기록이 그대로 보입니다.
