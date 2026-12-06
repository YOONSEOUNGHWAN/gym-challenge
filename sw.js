/* 12월 헬스장 챌린지 · 서비스 워커
   - 앱 셸은 네트워크 우선(항상 최신), 끊기면 캐시로 동작
   - 인증 알림(Web Push) 수신·표시·클릭 처리, 구독 자동 갱신 */
var CACHE = 'gym-challenge-v2';
var PUSH_KEY_CACHE = 'gym-push-key-v1';
var PUSH_LOG_CACHE = 'gym-push-log-v1';

/* VAPID 공개키(공개되어도 되는 값) — 새 구독을 만들 때만 쓴다 */
var VAPID_PUBLIC_KEY =
  'BAVAzsPo5yiGyDfRSrMb-poRxttbreZ7mdT-nbcqeTGUS9aQJ4ynPe5U92NtIUmEl7Mx37c029YvK3n73zHDTCU';

var ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.json',
  './icon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png'
];

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE).then(function (cache) {
      return cache.addAll(ASSETS).catch(function (err) {
        console.warn('[sw] precache skipped', err);
      });
    }).then(function () { return self.skipWaiting(); })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      /* 앱 셸·푸시키·푸시로그 셋만 남기고 정리 */
      return Promise.all(keys.filter(function (key) {
        return key !== CACHE && key !== PUSH_KEY_CACHE && key !== PUSH_LOG_CACHE;
      }).map(function (key) {
        return caches.delete(key);
      }));
    }).then(function () { return self.clients.claim(); })
  );
});

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (req.method !== 'GET') return;

  var url;
  try { url = new URL(req.url); } catch (e) { return; }

  /* Supabase API·Storage, CDN 등 외부 요청은 건드리지 않음 */
  if (url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(req).then(function (res) {
      if (res && res.status === 200) {
        var copy = res.clone();
        caches.open(CACHE).then(function (cache) { cache.put(req, copy); }).catch(function () {});
      }
      return res;
    }).catch(function () {
      return caches.match(req).then(function (hit) {
        if (hit) return hit;
        if (req.mode === 'navigate') return caches.match('./index.html');
        return new Response('', { status: 504, statusText: 'Offline' });
      });
    })
  );
});

/* ============================================================
   Web Push
   ============================================================ */

function readPushPayload(event) {
  if (!event.data) return {};
  try {
    var data = event.data.json();
    if (data && typeof data === 'object') return data;
  } catch (e) { /* JSON 이 아니면 text 로 */ }
  try {
    var text = event.data.text();
    if (text) return { body: text };
  } catch (e) { /* 본문 없음 */ }
  return {};
}

/* 진단용: 마지막 푸시 처리 결과를 남긴다.
   waitUntil 안에서 이 Promise 까지 기다려야 iOS 가 워커를 내리기 전에 저장된다. */
function swLog(entry) {
  try {
    return caches.open(PUSH_LOG_CACHE).then(function (cache) {
      return cache.put(
        new Request('/__last-push'),
        new Response(JSON.stringify(entry), { headers: { 'Content-Type': 'application/json' } })
      );
    }).catch(function () {});
  } catch (e) {
    return Promise.resolve(); /* 진단 로그는 실패해도 무시 */
  }
}

self.addEventListener('push', function (event) {
  var payload = readPushPayload(event);
  var title = payload.title || '12월 헬스장 챌린지';
  var options = {
    body: payload.body || '새 인증이 올라왔어요',
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png',
    tag: payload.tag || 'gym-checkin',
    data: { url: payload.url || './?tab=rank' },
    lang: 'ko'
  };

  event.waitUntil(
    self.registration.showNotification(title, options).then(function () {
      return swLog({ at: Date.now(), title: title, body: options.body, tag: options.tag, shown: true });
    }).catch(function (err) {
      /* 구형 iOS: 옵션 하나 때문에 거부되면 제목·본문만으로 한 번 더 */
      return self.registration.showNotification(title, { body: options.body, data: options.data }).then(function () {
        return swLog({ at: Date.now(), title: title, body: options.body, tag: options.tag, shown: true, fallback: true });
      }).catch(function (err2) {
        return swLog({
          at: Date.now(),
          title: title,
          tag: options.tag,
          shown: false,
          error: String((err2 && err2.message) || (err && err.message) || 'unknown')
        });
      });
    })
  );
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var target = './?tab=rank';
  try {
    if (event.notification.data && event.notification.data.url) target = event.notification.data.url;
  } catch (e) { /* 기본값 유지 */ }

  var url;
  try { url = new URL(target, self.location.origin).href; } catch (e) { url = self.location.origin; }

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      for (var i = 0; i < list.length; i += 1) {
        var client = list[i];
        if (client.url.indexOf(self.location.origin) === 0) {
          return client.focus().then(function (focused) {
            if (focused && focused.navigate) {
              return focused.navigate(url).catch(function () { return focused; });
            }
            return focused;
          });
        }
      }
      if (self.clients.openWindow) return self.clients.openWindow(url);
      return null;
    }).catch(function () { /* 열기 실패는 조용히 */ })
  );
});

self.addEventListener('pushsubscriptionchange', function (event) {
  event.waitUntil(
    caches.open(PUSH_KEY_CACHE).then(function (cache) {
      return cache.match('/__vapid-key').then(function (hit) {
        return hit ? hit.text() : VAPID_PUBLIC_KEY;
      });
    }).then(function (key) {
      return self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlB64ToUint8Array(key)
      });
    }).then(function (subscription) {
      return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clients) {
        clients.forEach(function (client) {
          try {
            client.postMessage({
              type: 'push-resubscribed',
              subscription: subscription.toJSON()
            });
          } catch (e) { /* 앱이 닫혀 있으면 다음 실행 때 다시 저장한다 */ }
        });
      });
    }).catch(function () { /* 재구독은 앱을 다시 열면 복구된다 */ })
  );
});

self.addEventListener('message', function (event) {
  var data = event.data || {};
  var respond = function (value) {
    try {
      if (event.source && event.source.postMessage) {
        event.source.postMessage({ type: 'sw-reply', request: data.type, value: value });
      }
    } catch (e) { /* 무시 */ }
  };

  if (data.type === 'sw-version') {
    respond({ cache: CACHE, hadPushHandler: true });
    return;
  }

  if (data.type === 'remember-vapid-key' && typeof data.key === 'string' && data.key) {
    caches.open(PUSH_KEY_CACHE).then(function (cache) {
      return cache.put(new Request('/__vapid-key'), new Response(data.key));
    }).catch(function () {});
    return;
  }

  if (data.type === 'last-push') {
    caches.open(PUSH_LOG_CACHE).then(function (cache) {
      return cache.match('/__last-push');
    }).then(function (hit) {
      return hit ? hit.json() : null;
    }).then(function (entry) {
      respond(entry);
    }).catch(function () { respond(null); });
    return;
  }

  if (data.type === 'clear-push-log') {
    caches.open(PUSH_LOG_CACHE).then(function (cache) {
      return cache.delete('/__last-push');
    }).catch(function () {});
  }
});

function urlB64ToUint8Array(base64String) {
  var padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  var base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  var raw = atob(base64);
  var output = new Uint8Array(raw.length);
  for (var i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}
