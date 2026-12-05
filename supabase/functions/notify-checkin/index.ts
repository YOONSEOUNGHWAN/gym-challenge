/**
 * 12월 헬스장 챌린지 · 인증 알림 Edge Function
 *
 *  1) DB Webhook (checkins INSERT)  → 본인을 뺀 나머지 참가자의 기기에 Web Push
 *  2) { action: 'test', participant } → 본인 기기에만 테스트 알림
 *
 *  - Webhook 호출은 x-webhook-secret 헤더로 보호한다.
 *  - VAPID · 서비스 키는 Supabase 시크릿에만 있고 응답·로그에 남기지 않는다.
 *  - iOS Safari(aes128gcm) 규칙: 빈 AAD · renotify 미사용 · 인증별 tag.
 */

const APP_URL = 'https://yoonseounghwan.github.io/gym-challenge/';
const MAX_BODY_BYTES = 16 * 1024;
const MAX_PAYLOAD_BYTES = 3000;
const RECORD_SIZE = 4096;

const PARTICIPANTS: Record<string, number> = { 윤승환: 1.0, 김지희: 1.4, 함동욱: 1.2 };

const CORS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-webhook-secret',
  'Access-Control-Max-Age': '86400',
};

type Vapid = { publicKey: string; privateKey: string; subject: string };

type Subscription = {
  id: string;
  participant: string;
  endpoint: string;
  p256dh: string;
  auth: string;
};

/* ------------------------------------------------------------------ 응답 */

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...CORS,
    },
  });
}

/** 길이가 달라도 끝까지 비교한다(타이밍으로 비밀값을 읽지 못하게) */
function safeEqual(a: unknown, b: unknown): boolean {
  const x = new TextEncoder().encode(String(a == null ? '' : a));
  const y = new TextEncoder().encode(String(b == null ? '' : b));
  let diff = x.length ^ y.length;
  const len = Math.max(x.length, y.length);
  for (let i = 0; i < len; i += 1) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}

/* ------------------------------------------------------------ base64url */

function b64urlEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(value: unknown): Uint8Array | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || !/^[A-Za-z0-9_-]+={0,2}$/.test(text)) return null;
  const body = text.replace(/=+$/, '');
  if (body.length % 4 === 1) return null;
  const padded = body.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (body.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
    return out;
  } catch (_err) {
    return null;
  }
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(String(text));
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  parts.forEach((part) => {
    out.set(part, at);
    at += part.length;
  });
  return out;
}

/* --------------------------------------------------------- 푸시 서비스 검증 */

const PUSH_HOSTS = [
  'push.apple.com',
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'notify.windows.com',
];

function isAllowedPushEndpoint(endpoint: unknown): boolean {
  if (typeof endpoint !== 'string') return false;
  const text = endpoint.trim();
  if (text.length < 20 || text.length > 1000) return false;
  let url: URL;
  try {
    url = new URL(text);
  } catch (_err) {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== '443') return false;
  const host = url.hostname.toLowerCase();
  if (!host || host.indexOf('.') < 0) return false;
  return PUSH_HOSTS.some((allowed) => host === allowed || host.endsWith('.' + allowed));
}

function normalizeSubscriptionKeys(keys: { p256dh?: unknown; auth?: unknown }) {
  const p256dh = b64urlDecode(keys.p256dh);
  const auth = b64urlDecode(keys.auth);
  if (!p256dh || p256dh.length !== 65 || p256dh[0] !== 0x04) return null;
  if (!auth || auth.length !== 16) return null;
  return { p256dh, auth };
}

/* ------------------------------------------------------------- Web Crypto */

const subtle = globalThis.crypto.subtle;

async function hkdf(ikm: Uint8Array, salt: Uint8Array, info: Uint8Array, length: number): Promise<Uint8Array> {
  const key = await subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  const bits = await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8);
  return new Uint8Array(bits);
}

async function generateServerKeys() {
  const pair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const publicKey = new Uint8Array(await subtle.exportKey('raw', pair.publicKey));
  const jwk = await subtle.exportKey('jwk', pair.privateKey);
  return {
    publicKey,
    privateJwk: { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d },
  };
}

/** RFC 8291 aes128gcm 본문. AAD 는 반드시 0바이트(iOS Safari 무음 드롭 방지) */
async function encryptPayload(payload: unknown, keys: { p256dh: unknown; auth: unknown }): Promise<Uint8Array> {
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload);
  const data = utf8(text);
  if (data.length > MAX_PAYLOAD_BYTES) throw new Error('payload_too_large');

  const keyPair = normalizeSubscriptionKeys(keys);
  if (!keyPair) throw new Error('bad_subscription_keys');

  const userKey = await subtle.importKey('raw', keyPair.p256dh, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const server = await generateServerKeys();
  const serverPrivate = await subtle.importKey(
    'jwk',
    server.privateJwk as JsonWebKey,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits'],
  );
  const ecdhSecret = new Uint8Array(
    await subtle.deriveBits({ name: 'ECDH', public: userKey }, serverPrivate, 256),
  );

  const ikm = await hkdf(
    ecdhSecret,
    keyPair.auth,
    concat(utf8('WebPush: info'), new Uint8Array([0]), keyPair.p256dh, server.publicKey),
    32,
  );

  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(ikm, salt, utf8('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(ikm, salt, utf8('Content-Encoding: nonce\0'), 12);

  const recordSize = new Uint8Array(4);
  new DataView(recordSize.buffer).setUint32(0, RECORD_SIZE, false);
  const header = concat(salt, recordSize, new Uint8Array([server.publicKey.length]), server.publicKey);

  const aesKey = await subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const cipher = new Uint8Array(
    await subtle.encrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, aesKey, concat(data, new Uint8Array([2]))),
  );
  return concat(header, cipher);
}

function vapidConfig(): Vapid | null {
  const publicKey = String(Deno.env.get('VAPID_PUBLIC_KEY') || '').trim();
  const privateKey = String(Deno.env.get('VAPID_PRIVATE_KEY') || '').trim();
  let subject = String(Deno.env.get('VAPID_SUBJECT') || '').trim();
  if (!subject) subject = 'mailto:seoung59@gmail.com';
  if (!publicKey || !privateKey) return null;
  const pub = b64urlDecode(publicKey);
  const priv = b64urlDecode(privateKey);
  if (!pub || pub.length !== 65 || pub[0] !== 0x04) return null;
  if (!priv || priv.length !== 32) return null;
  if (!/^(mailto:|https:\/\/)/.test(subject)) return null;
  return { publicKey, privateKey, subject };
}

async function vapidHeaders(vapid: Vapid, endpoint: string) {
  const aud = new URL(endpoint).origin;
  const header = b64urlEncode(utf8(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = b64urlEncode(
    utf8(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: vapid.subject })),
  );
  const signingInput = header + '.' + claims;
  const pub = b64urlDecode(vapid.publicKey)!;
  const priv = b64urlDecode(vapid.privateKey)!;
  const key = await subtle.importKey(
    'jwk',
    {
      kty: 'EC',
      crv: 'P-256',
      x: b64urlEncode(pub.slice(1, 33)),
      y: b64urlEncode(pub.slice(33, 65)),
      d: b64urlEncode(priv),
    } as JsonWebKey,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  );
  const signature = new Uint8Array(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8(signingInput)));
  return {
    Authorization: 'vapid t=' + signingInput + '.' + b64urlEncode(signature) + ', k=' + vapid.publicKey,
    TTL: '86400',
  };
}

type PushResult = { ok: boolean; status: number; expired: boolean; reason?: string };

async function sendPush(sub: Subscription, payload: unknown, vapid: Vapid): Promise<PushResult> {
  if (!isAllowedPushEndpoint(sub.endpoint)) return { ok: false, status: 0, expired: true };
  const keys = normalizeSubscriptionKeys({ p256dh: sub.p256dh, auth: sub.auth });
  if (!keys) return { ok: false, status: 0, expired: true };

  let body: Uint8Array;
  try {
    body = await encryptPayload(payload, { p256dh: sub.p256dh, auth: sub.auth });
  } catch (_err) {
    return { ok: false, status: 0, expired: false };
  }

  const headers = Object.assign(
    {
      'Content-Type': 'application/octet-stream',
      'Content-Encoding': 'aes128gcm',
      Urgency: 'high',
    },
    await vapidHeaders(vapid, sub.endpoint),
  );

  try {
    const res = await fetch(sub.endpoint, {
      method: 'POST',
      headers,
      body,
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) {
      try {
        await res.body?.cancel();
      } catch (_err) {
        /* 본문은 쓰지 않는다 */
      }
    }
    const out: PushResult = { ok: res.ok, status: res.status, expired: res.status === 404 || res.status === 410 };
    if (!res.ok) {
      /* 푸시 서비스가 왜 거절했는지(예: BadJwtToken) 짧게 남긴다 — 비밀값은 담기지 않는다 */
      try {
        out.reason = String((await res.text()) || '').trim().slice(0, 120);
      } catch (_err) {
        /* 본문 없음 */
      }
    }
    return out;
  } catch (_err) {
    return { ok: false, status: 0, expired: false };
  }
}
/* ------------------------------------------------------------------- DB */

function dbBase() {
  const url = String(Deno.env.get('SUPABASE_URL') || '').replace(/\/+$/, '');
  const key = String(Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '');
  if (!url || !key) return null;
  return { url, key };
}

async function loadSubscriptions(): Promise<Subscription[]> {
  const db = dbBase();
  if (!db) return [];
  const res = await fetch(
    db.url +
      '/rest/v1/gym_push_subscriptions?select=id,participant,endpoint,p256dh,auth&order=created_at.asc&limit=500',
    {
      headers: { apikey: db.key, Authorization: 'Bearer ' + db.key, Accept: 'application/json' },
      signal: AbortSignal.timeout(8000),
    },
  );
  if (!res.ok) return [];
  const rows = await res.json().catch(() => null);
  if (!Array.isArray(rows)) return [];
  return rows.filter(
    (row: Record<string, unknown>) =>
      row && typeof row.id === 'string' && typeof row.endpoint === 'string' && typeof row.participant === 'string',
  ) as Subscription[];
}

async function deleteSubscriptions(ids: string[]): Promise<number> {
  if (!ids.length) return 0;
  const db = dbBase();
  if (!db) return 0;
  const list = ids
    .filter((id) => /^[0-9a-fA-F-]{36}$/.test(id))
    .map((id) => '"' + id + '"')
    .join(',');
  if (!list) return 0;
  const res = await fetch(db.url + '/rest/v1/gym_push_subscriptions?id=in.(' + encodeURIComponent(list) + ')', {
    method: 'DELETE',
    headers: {
      apikey: db.key,
      Authorization: 'Bearer ' + db.key,
      Prefer: 'return=minimal',
    },
    signal: AbortSignal.timeout(8000),
  });
  return res.ok ? ids.length : 0;
}

/* ------------------------------------------------------------- 알림 내용 */

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

function fmtDateKo(iso: unknown): string {
  const parts = String(iso || '').split('-');
  if (parts.length !== 3) return '';
  const y = Number(parts[0]);
  const m = Number(parts[1]);
  const d = Number(parts[2]);
  if (!y || !m || !d || m < 1 || m > 12 || d < 1 || d > 31) return '';
  const day = WEEKDAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
  return m + '월 ' + d + '일 (' + day + ')';
}

function fmtTimeKo(now: Date): string {
  try {
    return new Intl.DateTimeFormat('ko-KR', {
      timeZone: 'Asia/Seoul',
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(now);
  } catch (_err) {
    return '';
  }
}

function safeTag(id: unknown): string {
  const clean = String(id == null ? '' : id).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
  return clean ? 'gym-checkin-' + clean : 'gym-checkin';
}

function buildCheckinPayload(record: Record<string, unknown>) {
  const participant = String(record.participant || '').trim();
  const type = record.workout_type === 'home' ? 'home' : 'gym';
  const given = Number(record.multiplier);
  const mult = Number.isFinite(given) && given > 0
    ? Math.round(given * 10) / 10
    : type === 'gym'
    ? PARTICIPANTS[participant] ?? 1.0
    : 1.0;

  const emoji = type === 'gym' ? '🏋️' : '🏠';
  const label = type === 'gym' ? '헬스장' : '홈트';
  const title =
    emoji + ' ' + participant + ' 님이 ' + label + ' 인증 완료!' + (type === 'gym' ? ' (×' + mult.toFixed(1) + ')' : '');
  const body = [fmtDateKo(record.checkin_date), '+' + mult.toFixed(1) + '점'].filter(Boolean).join(' · ');

  return {
    title,
    body: body || '순위가 바뀌었는지 확인해 보세요',
    url: APP_URL + '?tab=rank',
    tag: safeTag(record.id),
    participant: record.participant,
    workout_type: type,
  };
}

function buildTestPayload(participant: string) {
  const when = fmtTimeKo(new Date());
  return {
    title: '🔔 알림 테스트',
    body: participant + ' 님 폰으로 알림이 잘 도착했어요.' + (when ? ' (' + when + ')' : ''),
    url: APP_URL + '?tab=rank',
    tag: 'gym-test',
  };
}

/* --------------------------------------------------------------- 전송부 */

async function notify(subscriptions: Subscription[], payload: unknown) {
  const vapid = vapidConfig();
  if (!vapid) return { configured: false, sent: 0, failed: 0, removed: 0 };
  const results = await Promise.all(
    subscriptions.map(async (sub) => {
      const result = await sendPush(sub, payload, vapid);
      return { sub, result };
    }),
  );

  const expired = results.filter((r) => r.result.expired).map((r) => r.sub.id);
  const removed = await deleteSubscriptions(expired);
  const sent = results.filter((r) => r.result.ok).length;
  return {
    configured: true,
    sent,
    failed: results.length - sent,
    removed,
    statuses: results.map((r) => r.result.status),
    reasons: results.filter((r) => r.result.reason).map((r) => r.result.reason).slice(0, 3),
  };
}

/* --------------------------------------------------------------- 요청 처리 */

/** 테스트 알림 남용 방지 — 참가자별 5초에 1회(아이솔레이트 단위 근사치) */
const lastTest = new Map<string, number>();

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405);

  const text = await req.text().catch(() => '');
  if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) return json({ ok: false, error: 'too_large' }, 413);

  let body: Record<string, unknown> = {};
  if (text.trim()) {
    try {
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>;
    } catch (_err) {
      return json({ ok: false, error: 'bad_request' }, 400);
    }
  }

  const webhookSecret = String(Deno.env.get('WEBHOOK_SECRET') || '');
  const headerSecret = req.headers.get('x-webhook-secret') || '';
  const isWebhook = webhookSecret.length >= 16 && safeEqual(headerSecret, webhookSecret);

  /* 1) DB Webhook — checkins INSERT */
  if (isWebhook && (body.type || body.record)) {
    if (body.type !== 'INSERT') return json({ ok: true, skipped: 'not_insert' });
    const record = (body.record || {}) as Record<string, unknown>;
    const owner = String(record.participant || '').trim();
    if (!owner) return json({ ok: false, error: 'bad_record' }, 400);

    const all = await loadSubscriptions();
    const targets = all.filter((sub) => sub.participant !== owner);
    const payload = buildCheckinPayload(record);
    const result = await notify(targets, payload);
    return json({ ok: true, mode: 'checkin', targets: targets.length, ...result });
  }

  /* 2) 앱에서 부르는 테스트 발송 */
  if (body.action === 'test') {
    const participant = String(body.participant || '').trim();
    if (!(participant in PARTICIPANTS)) return json({ ok: false, error: 'bad_participant' }, 400);

    const anon = String(Deno.env.get('SUPABASE_ANON_KEY') || '');
    const auth = req.headers.get('authorization') || '';
    const bearer = auth.toLowerCase().startsWith('bearer ') ? auth.slice(7).trim() : '';
    const authorized = isWebhook || (anon && safeEqual(bearer, anon));
    if (!authorized) return json({ ok: false, error: 'unauthorized' }, 401);

    const now = Date.now();
    const last = lastTest.get(participant) || 0;
    if (now - last < 5000) return json({ ok: false, error: 'too_frequent' }, 429);
    lastTest.set(participant, now);

    const all = await loadSubscriptions();
    const targets = all.filter((sub) => sub.participant === participant);
    if (!targets.length) return json({ ok: false, error: 'no_subscription', mode: 'test' }, 404);

    const result = await notify(targets, buildTestPayload(participant));
    return json({ ok: result.sent > 0, mode: 'test', targets: targets.length, ...result });
  }

  return json({ ok: false, error: 'unauthorized' }, 401);
});
