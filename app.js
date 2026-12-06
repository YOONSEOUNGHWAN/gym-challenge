/* ============================================================
   12월 헬스장 챌린지 · app.js
   순수 바닐라 JS · 빌드 없음 · localStorage 데모 / Supabase 실시간
   ============================================================ */
(function () {
  'use strict';

  /* ============================================================
     1. 설정 — Supabase를 쓰려면 아래 두 값을 채우세요.
        (비워 두면 자동으로 데모 모드로 동작합니다)
     ============================================================ */
  var SUPABASE_URL = 'https://tjnomwjcuxcvgfmfbtom.supabase.co';       // 예: 'https://abcd1234.supabase.co'
  var SUPABASE_ANON_KEY = 'sb_publishable_YE4Hx-_azROWrSbxjkt8wg_7to9_bZX';  // 예: 'eyJhbGciOiJIUzI1NiIsInR5cCI6...'

  var BUCKET = 'checkin-photos';
  var CHALLENGE = {
    title: '12월 헬스장 챌린지',
    year: 2026,
    month: 12,
    start: '2026-12-01',
    end: '2026-12-31'
  };

  /* 참가자 · 배수 (헬스장만 사람별 배수, 홈트는 모두 1.0) */
  var PARTICIPANTS = [
    { id: 'seunghwan', name: '윤승환', gym: 1.0, home: 1.0, color: '#8B7CFF' },
    { id: 'jihee', name: '김지희', gym: 1.4, home: 1.0, color: '#FF7A9C' },
    { id: 'dongwook', name: '함동욱', gym: 1.2, home: 1.0, color: '#FFB020' }
  ];

  var KEYS = {
    demo: 'gym-challenge.checkins.v1',
    me: 'gym-challenge.me.v1',
    theme: 'gym-challenge.theme.v1'
  };

  var WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

  /* ============================================================
     2. 상태
     ============================================================ */
  var state = {
    mode: 'demo',          // 'demo' | 'live'
    client: null,
    checkins: [],
    tab: 'rank',
    filter: 'all',
    me: null,
    theme: 'dark',
    lbId: null,
    dayDate: null,
    busy: false,
    photoBusy: false,
    draft: { participant: null, type: null, date: '', photo: null }
  };

  var refreshTimer = null;
  var toastTimer = null;

  /* ============================================================
     3. 유틸
     ============================================================ */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function toISO(date) {
    return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
  }

  function parseISO(iso) {
    var parts = String(iso).split('-');
    return new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
  }

  function todayISO() { return toISO(new Date()); }

  function isInPeriod(iso) {
    return !!iso && iso >= CHALLENGE.start && iso <= CHALLENGE.end;
  }

  function daysBetween(a, b) {
    return Math.round((parseISO(b) - parseISO(a)) / 86400000);
  }

  function fmtDateKo(iso) {
    if (!iso) return '';
    var d = parseISO(iso);
    return (d.getMonth() + 1) + '월 ' + d.getDate() + '일 (' + WEEKDAYS[d.getDay()] + ')';
  }

  function fmtTimeKo(isoDateTime) {
    if (!isoDateTime) return '';
    var d = new Date(isoDateTime);
    if (isNaN(d.getTime())) return '';
    try {
      return d.toLocaleTimeString('ko-KR', { hour: 'numeric', minute: '2-digit' });
    } catch (e) {
      return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    }
  }

  function rgba(hex, alpha) {
    var h = String(hex).replace('#', '');
    if (h.length === 3) h = h.charAt(0) + h.charAt(0) + h.charAt(1) + h.charAt(1) + h.charAt(2) + h.charAt(2);
    var n = parseInt(h, 16);
    return 'rgba(' + ((n >> 16) & 255) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + alpha + ')';
  }

  function participantByName(name) {
    for (var i = 0; i < PARTICIPANTS.length; i++) {
      if (PARTICIPANTS[i].name === name) return PARTICIPANTS[i];
    }
    return null;
  }

  function participantById(id) {
    for (var i = 0; i < PARTICIPANTS.length; i++) {
      if (PARTICIPANTS[i].id === id) return PARTICIPANTS[i];
    }
    return null;
  }

  function multiplierFor(name, type) {
    var p = participantByName(name);
    if (!p) return 1;
    return type === 'gym' ? p.gym : p.home;
  }

  function typeLabel(type) { return type === 'gym' ? '헬스장' : '홈트'; }

  function uid() {
    if (window.crypto && typeof window.crypto.randomUUID === 'function') {
      return window.crypto.randomUUID();
    }
    return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
  }

  function sortCheckins(list) {
    return list.slice().sort(function (a, b) {
      if (a.checkin_date !== b.checkin_date) return a.checkin_date < b.checkin_date ? 1 : -1;
      return String(b.created_at || '').localeCompare(String(a.created_at || ''));
    });
  }

  function scorePoints(sum) { return Math.round(sum * 10) / 10; }

  /* ============================================================
     4. 테마 · 토스트 · 로딩
     ============================================================ */
  function applyTheme(theme) {
    var saved = theme || localStorage.getItem(KEYS.theme);
    if (saved !== 'light' && saved !== 'dark') {
      saved = window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark';
    }
    state.theme = saved;
    document.documentElement.setAttribute('data-theme', saved);

    var meta = $('#metaThemeColor');
    if (!meta) {
      meta = document.createElement('meta');
      meta.id = 'metaThemeColor';
      meta.name = 'theme-color';
      document.head.appendChild(meta);
    }
    meta.setAttribute('content', saved === 'light' ? '#f3f5f7' : '#0a0c10');
  }

  function toggleTheme() {
    var next = state.theme === 'dark' ? 'light' : 'dark';
    localStorage.setItem(KEYS.theme, next);
    applyTheme(next);
  }

  function toast(message) {
    var el = $('#toast');
    el.textContent = message;
    el.hidden = false;
    window.requestAnimationFrame(function () { el.classList.add('show'); });
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(function () {
      el.classList.remove('show');
      window.setTimeout(function () { el.hidden = true; }, 240);
    }, 2400);
  }

  function showLoading(on) { $('#loading').hidden = !on; }

  function hideToast() {
    var el = $('#toast');
    if (!el || el.hidden) return;
    el.classList.remove('show');
    window.clearTimeout(toastTimer);
    window.setTimeout(function () { el.hidden = true; }, 240);
  }

  function openSheet(id) {
    $('#' + id).hidden = false;
    document.body.style.overflow = 'hidden';
  }

  function closeSheet(id) {
    $('#' + id).hidden = true;
    if ($('#lightbox').hidden) document.body.style.overflow = '';
  }

  /* ============================================================
     5. 탭
     ============================================================ */
  function showTab(tab) {
    state.tab = tab;
    $$('.screen').forEach(function (section) {
      var on = section.dataset.screen === tab;
      section.hidden = !on;
      section.classList.toggle('is-active', on);
    });
    $$('.nav-btn').forEach(function (btn) {
      btn.setAttribute('aria-selected', String(btn.dataset.tab === tab));
    });
    window.scrollTo(0, 0);
    if (tab === 'checkin') updateFormState();
  }

  /* ============================================================
     6. Supabase 연동
     ============================================================ */
  var sdkPromise = null;

  function loadSupabaseSDK() {
    if (window.supabase && window.supabase.createClient) return Promise.resolve();
    if (sdkPromise) return sdkPromise;
    sdkPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2';
      s.async = true;
      s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error('Supabase SDK를 불러오지 못했어요.')); };
      document.head.appendChild(s);
    });
    return sdkPromise;
  }

  function photoPublicUrl(path) {
    if (!path || !state.client) return '';
    return state.client.storage.from(BUCKET).getPublicUrl(path).data.publicUrl;
  }

  async function refreshLive() {
    var res = await state.client
      .from('checkins')
      .select('*')
      .order('checkin_date', { ascending: false })
      .order('created_at', { ascending: false });
    if (res.error) throw res.error;
    state.checkins = (res.data || []).map(function (row) {
      return {
        id: row.id,
        participant: row.participant,
        checkin_date: row.checkin_date,
        workout_type: row.workout_type,
        photo_path: row.photo_path,
        photo_url: photoPublicUrl(row.photo_path),
        created_at: row.created_at
      };
    });
    renderAll();
  }

  function scheduleRefresh() {
    window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(function () {
      refreshLive().catch(function (err) { console.warn('[gym] refresh failed', err); });
    }, 400);
  }

  async function initLive() {
    await loadSupabaseSDK();
    state.client = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false, autoRefreshToken: false }
    });
    await refreshLive();

    state.client
      .channel('checkins-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'checkins' }, function () {
        scheduleRefresh();
      })
      .subscribe();

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && state.mode === 'live') scheduleRefresh();
    });
  }

  /* ============================================================
     7. 데모 저장소
     ============================================================ */
  function readDemo() {
    try {
      var raw = localStorage.getItem(KEYS.demo);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) {
      console.warn('[gym] demo data parse failed', e);
      return [];
    }
  }

  function writeDemo(list) {
    try {
      localStorage.setItem(KEYS.demo, JSON.stringify(list));
      return true;
    } catch (e) {
      console.warn('[gym] demo write failed', e);
      return false;
    }
  }

  /* ============================================================
     8. 집계
     ============================================================ */
  function totalsList() {
    var buckets = PARTICIPANTS.map(function (p) {
      return { p: p, score: 0, gym: 0, home: 0, days: 0 };
    });
    var byName = {};
    buckets.forEach(function (b) { byName[b.p.name] = b; });

    state.checkins.forEach(function (c) {
      if (!isInPeriod(c.checkin_date)) return;
      var b = byName[c.participant];
      if (!b) return;
      b.score += multiplierFor(c.participant, c.workout_type);
      b.days += 1;
      if (c.workout_type === 'gym') b.gym += 1;
      else b.home += 1;
    });

    buckets.forEach(function (b) { b.score = scorePoints(b.score); });

    /* 점수 → 헬스장 횟수 → 이름 순 (동점이면 헬스장을 더 많이 간 사람이 위) */
    buckets.sort(function (a, b) {
      if (b.score !== a.score) return b.score - a.score;
      if (b.gym !== a.gym) return b.gym - a.gym;
      return a.p.name.localeCompare(b.p.name, 'ko');
    });
    return buckets;
  }

  function findCheckin(participant, date) {
    for (var i = 0; i < state.checkins.length; i++) {
      var c = state.checkins[i];
      if (c.participant === participant && c.checkin_date === date) return c;
    }
    return null;
  }

  function findCheckinById(id) {
    for (var i = 0; i < state.checkins.length; i++) {
      if (String(state.checkins[i].id) === String(id)) return state.checkins[i];
    }
    return null;
  }

  /* ============================================================
     9. 렌더 — 순위
     ============================================================ */
  function renderDday() {
    var today = todayISO();
    var text;
    if (today < CHALLENGE.start) {
      text = '시작까지 ' + daysBetween(today, CHALLENGE.start) + '일';
    } else if (today > CHALLENGE.end) {
      text = '종료';
    } else {
      text = daysBetween(today, CHALLENGE.end) + '일 남음';
    }
    $('#ddayChip').textContent = text;
  }

  function renderRank() {
    var list = totalsList();
    var hasAny = list.some(function (t) { return t.days > 0; });
    var leader = list[0];

    if (hasAny) {
      $('#heroEyebrow').textContent = '현재 1위';
      $('#heroName').textContent = leader.p.name;
      $('#heroScore').textContent = leader.score.toFixed(1);
      $('#heroMeta').textContent = '헬스장 ' + leader.gym + '회 · 홈트 ' + leader.home + '회 · ' + leader.days + '일 인증';
    } else {
      $('#heroEyebrow').textContent = '시작 전';
      $('#heroName').textContent = '아직 인증 없음';
      $('#heroScore').textContent = '0.0';
      $('#heroMeta').textContent = '첫 인증을 올리면 순위가 시작돼요';
    }

    var inPeriod = state.checkins.filter(function (c) { return isInPeriod(c.checkin_date); });
    var gymCount = inPeriod.filter(function (c) { return c.workout_type === 'gym'; }).length;
    var homeCount = inPeriod.length - gymCount;

    $('#statsRow').innerHTML =
      '<div class="stat"><b>' + inPeriod.length + '</b><span>총 인증</span></div>' +
      '<div class="stat"><b>' + gymCount + '</b><span>헬스장</span></div>' +
      '<div class="stat"><b>' + homeCount + '</b><span>홈트</span></div>';

    $('#boardSub').textContent = inPeriod.length ? '총 ' + inPeriod.length + '회 인증' : '하루 1회 인정';
    $('#board').classList.toggle('is-pre', !hasAny);

    var leaderScore = hasAny ? leader.score : 0;
    $('#board').innerHTML = list.map(function (t, index) {
      var p = t.p;
      var pct = leaderScore > 0 ? Math.round((t.score / leaderScore) * 100) : 0;
      if (pct > 0 && pct < 6) pct = 6;
      var isMe = state.me === p.name;
      return '<div class="board-row' + (index === 0 && t.days > 0 ? ' is-leader' : '') +
        '" role="button" tabindex="0" data-person="' + esc(p.name) + '" aria-label="' + esc(p.name) + ' 인증 기록 보기"' +
        ' style="--p:' + p.color + ';--p-soft:' + rgba(p.color, 0.16) + '">' +
        '<div class="rank r' + (index + 1) + '">' + (index + 1) + '</div>' +
        '<div class="board-main">' +
          '<div class="board-top">' +
            '<span class="avatar">' + esc(p.name.charAt(0)) + '</span>' +
            '<span class="board-name">' + esc(p.name) + (isMe ? '<span class="me-tag">나</span>' : '') + '</span>' +
            '<span class="board-score"><b>' + t.score.toFixed(1) + '</b><i>점</i></span>' +
          '</div>' +
          '<div class="bar"><span style="width:' + pct + '%"></span></div>' +
          '<div class="board-meta">' +
            '<span class="badge">🏋️ ×' + p.gym.toFixed(1) + '</span>' +
            '<span class="badge">🏠 ×' + p.home.toFixed(1) + '</span>' +
            '<span class="sep">·</span><span>헬스장 ' + t.gym + '회</span>' +
            '<span>홈트 ' + t.home + '회</span>' +
          '</div>' +
        '</div>' +
      '</div>';
    }).join('');

    renderDday();
  }

  /* ============================================================
     10. 렌더 — 피드
     ============================================================ */
  function renderFeed() {
    var filters = [{ id: 'all', label: '전체' }].concat(PARTICIPANTS.map(function (p) {
      return { id: p.name, label: p.name };
    }));

    $('#feedFilter').innerHTML = filters.map(function (f) {
      return '<button type="button" class="filter-pill" data-filter="' + esc(f.id) + '" aria-pressed="' +
        (state.filter === f.id) + '">' + esc(f.label) + '</button>';
    }).join('');

    var list = sortCheckins(state.checkins).filter(function (c) {
      return state.filter === 'all' || c.participant === state.filter;
    });

    var wrap = $('#feedList');
    if (!list.length) {
      wrap.innerHTML = '<div class="empty">' +
        '<span class="em">📷</span>' +
        '<b>아직 인증 사진이 없어요</b>' +
        '<p>첫 인증을 올리면 여기에 쌓여요.<br>오늘 운동 어땠어요?</p>' +
        '<button type="button" class="btn-ghost" data-go="checkin">인증하러 가기</button>' +
      '</div>';
      return;
    }

    var groups = [];
    var index = {};
    list.forEach(function (c) {
      if (!index[c.checkin_date]) {
        index[c.checkin_date] = { date: c.checkin_date, items: [] };
        groups.push(index[c.checkin_date]);
      }
      index[c.checkin_date].items.push(c);
    });

    wrap.innerHTML = groups.map(function (g) {
      var out = !isInPeriod(g.date);
      var head = '<div class="feed-day-head">' +
        '<b>' + fmtDateKo(g.date) + '</b>' +
        '<span>' + g.items.length + '건</span>' +
        (out ? '<span class="out">기간 밖 · 순위 미반영</span>' : '') +
      '</div>';

      var items = g.items.map(function (c) {
        var pts = multiplierFor(c.participant, c.workout_type);
        var p = participantByName(c.participant);
        var color = p ? p.color : '#8d99a8';
        return '<button type="button" class="feed-item" data-open="' + esc(c.id) + '">' +
          '<span class="feed-thumb">' +
            (c.photo_url ? '<img src="' + esc(c.photo_url) + '" alt="' + esc(c.participant) + ' 인증 사진" loading="lazy">' : '') +
          '</span>' +
          '<span class="feed-info">' +
            '<span class="feed-name">' + esc(c.participant) +
              '<span class="pill ' + (c.workout_type === 'gym' ? 'gym' : 'home') + '">' + typeLabel(c.workout_type) + '</span>' +
            '</span>' +
            '<span class="feed-time">' + fmtTimeKo(c.created_at) + '</span>' +
          '</span>' +
          '<span class="feed-pts">+' + pts.toFixed(1) + '<span>점</span></span>' +
        '</button>';
      }).join('');

      return '<div class="feed-day">' + head + items + '</div>';
    }).join('');
  }

  /* ============================================================
     11. 렌더 — 달력
     ============================================================ */
  function renderCalendar() {
    var first = new Date(CHALLENGE.year, CHALLENGE.month - 1, 1);
    var startPad = first.getDay();
    var daysInMonth = new Date(CHALLENGE.year, CHALLENGE.month, 0).getDate();
    var today = todayISO();

    var map = {};
    state.checkins.forEach(function (c) {
      if (!isInPeriod(c.checkin_date)) return;
      if (!map[c.checkin_date]) map[c.checkin_date] = [];
      map[c.checkin_date].push(c);
    });

    var cells = '';
    for (var i = 0; i < startPad; i++) {
      cells += '<div class="cal-cell is-empty" aria-hidden="true"></div>';
    }
    for (var d = 1; d <= daysInMonth; d++) {
      var iso = CHALLENGE.year + '-' + pad2(CHALLENGE.month) + '-' + pad2(d);
      var recs = map[iso] || [];
      var dots = PARTICIPANTS.map(function (p) {
        var found = null;
        for (var k = 0; k < recs.length; k++) {
          if (recs[k].participant === p.name) { found = recs[k]; break; }
        }
        if (!found) return '';
        return '<i class="' + (found.workout_type === 'home' ? 'home' : '') + '" style="--p:' + p.color + '"></i>';
      }).join('');

      cells += '<button type="button" class="cal-cell' + (recs.length ? ' has' : '') +
        (iso === today ? ' is-today' : '') + '" data-date="' + iso + '" ' +
        'aria-label="12월 ' + d + '일 ' + recs.length + '건">' +
        '<span class="cal-day">' + d + '</span>' +
        '<span class="cal-dots">' + dots + '</span>' +
      '</button>';
    }
    $('#calGrid').innerHTML = cells;

    /* 범례 색상 */
    $$('.cal-legend .lg-dot').forEach(function (dot, index) {
      if (PARTICIPANTS[index]) dot.style.background = PARTICIPANTS[index].color;
    });

    var list = totalsList();
    $('#calSummary').innerHTML = list.map(function (t) {
      var p = t.p;
      return '<div class="sum-row" style="--p:' + p.color + ';--p-soft:' + rgba(p.color, 0.16) + '">' +
        '<span class="sum-avatar">' + esc(p.name.charAt(0)) + '</span>' +
        '<div>' +
          '<div class="sum-name">' + esc(p.name) + (state.me === p.name ? ' <span class="me-tag">나</span>' : '') + '</div>' +
          '<div class="sum-detail">헬스장 ' + t.gym + '회 · 홈트 ' + t.home + '회 · ' + t.days + '일</div>' +
        '</div>' +
        '<div class="sum-score">' + t.score.toFixed(1) + '<span>점</span></div>' +
      '</div>';
    }).join('');
  }

  /* ============================================================
     12. 렌더 — 전체
     ============================================================ */
  function renderAll() {
    renderRank();
    renderFeed();
    renderCalendar();
    updateFormState();
  }

  /* ============================================================
     13. 인증 폼
     ============================================================ */
  function initForm() {
    var chips = $('#participantChips');
    chips.innerHTML = PARTICIPANTS.map(function (p) {
      return '<button type="button" class="chip-person" data-name="' + esc(p.name) + '" aria-pressed="false" ' +
        'style="--p:' + p.color + ';--p-soft:' + rgba(p.color, 0.16) + '">' +
        '<span class="dot">' + esc(p.name.charAt(0)) + '</span>' +
        '<span class="nm">' + esc(p.name) + '</span>' +
        '<span class="mt">헬스 ×' + p.gym.toFixed(1) + '</span>' +
      '</button>';
    }).join('');

    var savedMe = localStorage.getItem(KEYS.me);
    if (savedMe && participantByName(savedMe)) {
      state.draft.participant = savedMe;
      state.me = savedMe;
    }

    var today = todayISO();
    state.draft.date = isInPeriod(today) ? today : CHALLENGE.start;
    $('#checkinDate').value = state.draft.date;

    syncParticipantUI();
    syncTypeUI();
    updateDateHint();
    updateFormState();
  }

  function setParticipant(name) {
    state.draft.participant = name;
    state.me = name;
    localStorage.setItem(KEYS.me, name);
    if (!state.push.subscribed) state.push.participant = name;
    syncParticipantUI();
    updateFormState();
    renderRank();
    renderCalendar();
  }

  function syncParticipantUI() {
    $$('.chip-person').forEach(function (btn) {
      btn.setAttribute('aria-pressed', String(btn.dataset.name === state.draft.participant));
    });
    var p = participantByName(state.draft.participant);
    var gymMult = $('[data-mult="gym"]');
    var homeMult = $('[data-mult="home"]');
    if (p) {
      gymMult.textContent = '×' + p.gym.toFixed(1);
      homeMult.textContent = '×' + p.home.toFixed(1);
    } else {
      gymMult.textContent = '×1.0~1.4';
      homeMult.textContent = '×1.0';
    }
  }

  function setType(type) {
    state.draft.type = type;
    syncTypeUI();
    updateFormState();
  }

  function syncTypeUI() {
    $$('.type-card').forEach(function (btn) {
      btn.setAttribute('aria-pressed', String(btn.dataset.type === state.draft.type));
    });
  }

  function updateDateHint() {
    var el = $('#dateHint');
    var date = state.draft.date;
    if (!date) {
      el.textContent = '날짜를 선택해 주세요.';
      el.classList.remove('is-warn');
      return;
    }
    if (!isInPeriod(date)) {
      el.textContent = '내기 기간(12/1~12/31) 밖 날짜예요. 기록은 남지만 순위에는 들어가지 않아요.';
      el.classList.add('is-warn');
    } else {
      el.textContent = fmtDateKo(date) + ' · 하루 1회 인정';
      el.classList.remove('is-warn');
    }
  }

  function currentPoints() {
    if (!state.draft.participant || !state.draft.type) return 0;
    return multiplierFor(state.draft.participant, state.draft.type);
  }

  function updateFormState() {
    var d = state.draft;
    var dup = (d.participant && d.date) ? findCheckin(d.participant, d.date) : null;
    var ready = !!(d.participant && d.type && d.photo && d.date);

    var btn = $('#submitBtn');
    var label = $('#submitLabel');
    if (state.photoBusy) {
      label.textContent = '사진 준비 중…';
      btn.classList.add('is-busy');
    } else if (state.busy) {
      label.textContent = '올리는 중…';
      btn.classList.add('is-busy');
    } else {
      label.textContent = ready
        ? '인증 등록하기 · +' + currentPoints().toFixed(1) + '점'
        : '인증 등록하기';
      btn.classList.remove('is-busy');
    }
    btn.disabled = state.busy || state.photoBusy || !ready || !!dup;

    var alertEl = $('#formAlert');
    if (dup) {
      alertEl.className = 'alert';
      alertEl.dataset.kind = 'dup';
      alertEl.innerHTML = '이미 ' + fmtDateKo(d.date) + '에 ' + esc(d.participant) + ' 님 인증이 있어요.<br>' +
        '잘못 올렸다면 그 기록을 지우고 다시 올려주세요. ' +
        '<button type="button" class="link-btn" data-open-record="' + esc(dup.id) + '">기록 보기</button>';
      alertEl.hidden = false;
    } else if (alertEl.dataset.kind === 'dup') {
      alertEl.hidden = true;
      alertEl.innerHTML = '';
      delete alertEl.dataset.kind;
    }
  }

  function showAlert(html, kind) {
    var el = $('#formAlert');
    el.className = 'alert' + (kind === 'info' ? ' info' : '');
    el.innerHTML = html;
    el.dataset.kind = kind || 'msg';
    el.hidden = false;
  }

  function clearAlert() {
    var el = $('#formAlert');
    el.hidden = true;
    el.innerHTML = '';
    delete el.dataset.kind;
  }

  /* ---------- 사진 ---------- */
  function resizeImage(file, maxWidth, quality) {
    return new Promise(function (resolve, reject) {
      if (!file) { reject(new Error('파일이 없어요.')); return; }
      var url = URL.createObjectURL(file);
      var img = new Image();

      img.onload = function () {
        try {
          var w = img.naturalWidth || img.width;
          var h = img.naturalHeight || img.height;
          var scale = Math.min(1, maxWidth / w);
          var outW = Math.max(1, Math.round(w * scale));
          var outH = Math.max(1, Math.round(h * scale));

          var canvas = document.createElement('canvas');
          canvas.width = outW;
          canvas.height = outH;
          var ctx = canvas.getContext('2d');
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = 'high';
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, outW, outH);
          ctx.drawImage(img, 0, 0, outW, outH);

          canvas.toBlob(function (blob) {
            URL.revokeObjectURL(url);
            if (!blob) { reject(new Error('사진을 변환하지 못했어요.')); return; }
            resolve({ blob: blob, width: outW, height: outH });
          }, 'image/jpeg', quality);
        } catch (err) {
          URL.revokeObjectURL(url);
          reject(err);
        }
      };
      img.onerror = function () {
        URL.revokeObjectURL(url);
        reject(new Error('사진을 읽지 못했어요. 다른 사진으로 시도해 주세요.'));
      };
      img.src = url;
    });
  }

  function formatBytes(bytes) {
    if (!bytes && bytes !== 0) return '';
    if (bytes < 1024) return bytes + 'B';
    if (bytes < 1024 * 1024) return Math.round(bytes / 1024) + 'KB';
    return (bytes / 1024 / 1024).toFixed(1) + 'MB';
  }

  async function handlePhotoFile(file) {
    if (!file) return;
    if (!/^image\//.test(file.type)) {
      showAlert('사진 파일만 올릴 수 있어요.');
      return;
    }
    var maxWidth = state.mode === 'demo' ? 720 : 1200;
    var quality = state.mode === 'demo' ? 0.6 : 0.8;

    state.photoBusy = true;
    updateFormState();
    try {
      var out = await resizeImage(file, maxWidth, quality);
      setPhoto(out.blob, out.width, out.height, file.size);
      clearAlert();
    } catch (err) {
      showAlert(esc(err && err.message ? err.message : '사진을 처리하지 못했어요.'));
    } finally {
      state.photoBusy = false;
      updateFormState();
    }
  }

  function setPhoto(blob, width, height, origSize) {
    clearPhotoUrl();
    state.draft.photo = {
      blob: blob,
      url: URL.createObjectURL(blob),
      width: width,
      height: height,
      size: blob.size,
      origSize: origSize
    };
    $('#previewImg').src = state.draft.photo.url;
    $('#previewMeta').textContent =
      formatBytes(origSize) + ' → ' + formatBytes(blob.size) + ' · ' + width + '×' + height + '로 최적화됐어요';
    $('#preview').hidden = false;
    $('#dropzone').hidden = true;
  }

  function clearPhotoUrl() {
    if (state.draft.photo && state.draft.photo.url) {
      URL.revokeObjectURL(state.draft.photo.url);
    }
  }

  function removePhoto() {
    clearPhotoUrl();
    state.draft.photo = null;
    $('#previewImg').removeAttribute('src');
    $('#preview').hidden = true;
    $('#dropzone').hidden = false;
    $('#fileCamera').value = '';
    $('#fileAlbum').value = '';
    updateFormState();
  }

  function blobToDataURL(blob) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(reader.result); };
      reader.onerror = function () { reject(new Error('사진을 저장하지 못했어요.')); };
      reader.readAsDataURL(blob);
    });
  }

  /* ---------- 등록 ---------- */
  async function submitCheckin(event) {
    event.preventDefault();
    clearAlert();

    var d = state.draft;
    if (!d.participant) { showAlert('누구인지 먼저 선택해 주세요.'); return; }
    if (!d.type) { showAlert('헬스장인지 홈트인지 골라주세요.'); return; }
    if (!d.date) { showAlert('인증 날짜를 선택해 주세요.'); return; }
    if (!d.photo) { showAlert('인증 사진을 올려주세요.'); return; }

    var dup = findCheckin(d.participant, d.date);
    if (dup) { updateFormState(); return; }

    state.busy = true;
    updateFormState();

    try {
      if (state.mode === 'live') await createLiveCheckin();
      else await createDemoCheckin();

      var pts = multiplierFor(d.participant, d.type);
      var name = d.participant;

      removePhoto();
      d.type = null;
      syncTypeUI();
      if (isInPeriod(todayISO())) d.date = todayISO();
      $('#checkinDate').value = d.date;
      updateDateHint();

      toast('🎉 ' + name + ' · +' + pts.toFixed(1) + '점 인증 완료');
      showTab('rank');
    } catch (err) {
      console.error('[gym] checkin failed', err);
      showAlert(esc(err && err.message ? err.message : '등록에 실패했어요. 잠시 뒤 다시 시도해 주세요.'));
    } finally {
      state.busy = false;
      updateFormState();
    }
  }

  async function createDemoCheckin() {
    var d = state.draft;
    var dataUrl = await blobToDataURL(d.photo.blob);
    var record = {
      id: uid(),
      participant: d.participant,
      checkin_date: d.date,
      workout_type: d.type,
      multiplier: multiplierFor(d.participant, d.type),
      photo_path: null,
      photo_url: dataUrl,
      created_at: new Date().toISOString()
    };
    var list = readDemo();
    list.push(record);
    if (!writeDemo(list)) {
      throw new Error('이 폰의 저장 공간이 부족해요. 데모 기록을 몇 개 지우거나 Supabase를 연결해 주세요.');
    }
    state.checkins = sortCheckins(list);
    renderAll();
  }

  async function createLiveCheckin() {
    var d = state.draft;
    var p = participantByName(d.participant);
    var path = (p ? p.id : 'etc') + '/' + d.date + '-' + Date.now() + '.jpg';

    var upload = await state.client.storage.from(BUCKET).upload(path, d.photo.blob, {
      contentType: 'image/jpeg',
      cacheControl: '31536000',
      upsert: false
    });
    if (upload.error) {
      throw new Error('사진 업로드에 실패했어요: ' + upload.error.message);
    }

    var insert = await state.client.from('checkins').insert({
      participant: d.participant,
      checkin_date: d.date,
      workout_type: d.type,
      multiplier: multiplierFor(d.participant, d.type),
      photo_path: path
    }).select().single();

    if (insert.error) {
      try { await state.client.storage.from(BUCKET).remove([path]); } catch (e) { /* 무시 */ }
      if (String(insert.error.code) === '23505') {
        await refreshLive().catch(function () {});
        throw new Error('이미 그 날짜에 인증이 있어요. 피드에서 기존 기록을 지우고 다시 올려주세요.');
      }
      throw new Error('저장에 실패했어요: ' + insert.error.message);
    }

    await refreshLive();
  }

  /* ============================================================
     14. 날짜 상세 시트
     ============================================================ */
  function openDaySheet(iso) {
    state.dayDate = iso;
    var recs = sortCheckins(state.checkins.filter(function (c) { return c.checkin_date === iso; }));

    $('#daySheetTitle').textContent = fmtDateKo(iso);

    if (!recs.length) {
      $('#daySheetBody').innerHTML = '<div class="empty" style="padding:28px 16px">' +
        '<span class="em">🌙</span><b>이 날은 인증이 없어요</b>' +
        '<p>아직 아무도 운동을 안 했거나,<br>기록이 지워졌어요.</p></div>';
    } else {
      $('#daySheetBody').innerHTML = '<div class="sheet-list">' + recs.map(function (c) {
        var pts = multiplierFor(c.participant, c.workout_type);
        return '<button type="button" class="sheet-item" data-open="' + esc(c.id) + '">' +
          (c.photo_url ? '<img src="' + esc(c.photo_url) + '" alt="">' : '<span class="feed-thumb" style="width:48px;height:48px"></span>') +
          '<span>' +
            '<span class="si-name">' + esc(c.participant) + ' · ' + typeLabel(c.workout_type) + '</span>' +
            '<span class="si-meta">' + fmtTimeKo(c.created_at) + '</span>' +
          '</span>' +
          '<span class="si-pts">+' + pts.toFixed(1) + '점</span>' +
        '</button>';
      }).join('') + '</div>';
    }
    openSheet('daySheet');
  }

  /* ============================================================
     15. 사진 크게 보기 · 삭제
     ============================================================ */
  function openLightbox(id) {
    var c = findCheckinById(id);
    if (!c) return;
    hideToast();
    state.lbId = c.id;

    $('#lbTitle').textContent = c.participant + ' · ' + typeLabel(c.workout_type);
    $('#lbImg').src = c.photo_url || '';
    $('#lbImg').alt = c.participant + ' 인증 사진';
    $('#lbMeta').textContent = fmtDateKo(c.checkin_date) + ' · +' +
      multiplierFor(c.participant, c.workout_type).toFixed(1) + '점 · ' +
      fmtTimeKo(c.created_at) + (isInPeriod(c.checkin_date) ? '' : ' · 기간 밖');
    $('#lbConfirm').hidden = true;
    var canDelete = Boolean(state.me && c.participant === state.me);
    var delBtn = $('#lbDelete');
    delBtn.disabled = !canDelete;
    delBtn.style.visibility = canDelete ? 'visible' : 'hidden';
    $('#lightbox').hidden = false;
    document.body.style.overflow = 'hidden';
  }

  function closeLightbox() {
    $('#lightbox').hidden = true;
    $('#lbImg').removeAttribute('src');
    $('#lbConfirm').hidden = true;
    state.lbId = null;
    if ($('#modeSheet').hidden && $('#daySheet').hidden) document.body.style.overflow = '';
  }

  async function deleteCurrentCheckin() {
    var id = state.lbId;
    var c = findCheckinById(id);
    if (!c) return;
    if (!state.me || c.participant !== state.me) {
      toast('본인 인증 사진만 삭제할 수 있어요');
      return;
    }

    var btn = $('#lbConfirmDelete');
    btn.disabled = true;
    btn.textContent = '삭제 중…';

    try {
      if (state.mode === 'live') {
        var res = await state.client.from('checkins').delete().eq('id', c.id);
        if (res.error) throw new Error('삭제에 실패했어요: ' + res.error.message);
        if (c.photo_path) {
          try { await state.client.storage.from(BUCKET).remove([c.photo_path]); } catch (e) { /* 사진은 남아도 무방 */ }
        }
        await refreshLive();
      } else {
        var list = readDemo().filter(function (r) { return String(r.id) !== String(c.id); });
        if (!writeDemo(list)) throw new Error('이 폰의 저장 공간에 문제가 있어 삭제하지 못했어요.');
        state.checkins = sortCheckins(list);
        renderAll();
      }
      closeLightbox();
      toast('기록을 삭제했어요');
    } catch (err) {
      console.error('[gym] delete failed', err);
      toast(err && err.message ? err.message : '삭제에 실패했어요');
    } finally {
      btn.disabled = false;
      btn.textContent = '삭제';
    }
  }

  /* ============================================================
     16. 모드 안내 시트
     ============================================================ */
  function renderModeSheet() {
    var body = $('#modeSheetBody');

    if (state.mode === 'live') {
      body.innerHTML =
        '<div class="info-block">' +
          '<div class="info-title">🟢 실시간 공유 중</div>' +
          '세 명이 <b>같은 기록</b>을 보고 있어요. 누가 인증하면 몇 초 안에 모두에게 반영돼요.' +
        '</div>' +
        '<div class="info-block">' +
          '<div class="info-title">연결된 프로젝트</div>' +
          '<code>' + esc(SUPABASE_URL.replace(/^https?:\/\//, '')) + '</code>' +
        '</div>';
      return;
    }

    body.innerHTML =
      '<div class="info-block">' +
        '<div class="info-title">📱 지금은 데모 모드</div>' +
        '기록이 <b>이 폰에만</b> 저장돼요. 세 명이 함께 순위를 보려면 공유 저장소(Supabase)를 연결해 주세요. ' +
        '화면과 기능은 똑같이 동작해요.' +
      '</div>' +
      '<div class="info-block">' +
        '<div class="info-title">🔗 연결 방법 (5분)</div>' +
        '1. supabase.com에서 무료 프로젝트 만들기<br>' +
        '2. SQL Editor에 <code>supabase-setup.sql</code> 내용을 붙여 실행<br>' +
        '3. Project Settings → API의 URL·anon key를 <code>app.js</code> 맨 위에 넣고 다시 올리기' +
      '</div>' +
      '<div class="demo-tools">' +
        '<button type="button" class="btn-ghost" data-demo-seed>예시 데이터 넣기</button>' +
        '<button type="button" class="btn-ghost" data-demo-clear>데모 기록 지우기</button>' +
      '</div>';
  }

  function makeDemoPhoto(label, color, caption) {
    var canvas = document.createElement('canvas');
    canvas.width = 720;
    canvas.height = 900;
    var ctx = canvas.getContext('2d');
    var grad = ctx.createLinearGradient(0, 0, 720, 900);
    grad.addColorStop(0, color);
    grad.addColorStop(1, '#0a0c10');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 720, 900);

    ctx.globalAlpha = 0.14;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath(); ctx.arc(590, 190, 190, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(120, 700, 240, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;

    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(255,255,255,0.95)';
    ctx.font = '800 64px -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif';
    ctx.fillText(label, 360, 460);
    ctx.fillStyle = 'rgba(255,255,255,0.68)';
    ctx.font = '600 32px -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif';
    ctx.fillText(caption, 360, 520);
    ctx.font = '600 22px -apple-system, "Apple SD Gothic Neo", "Noto Sans KR", sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.4)';
    ctx.fillText('예시 사진', 360, 590);

    return canvas.toDataURL('image/jpeg', 0.62);
  }

  function seedDemoData() {
    var seeds = [
      { participant: '윤승환', date: '2026-12-01', type: 'gym' },
      { participant: '김지희', date: '2026-12-01', type: 'gym' },
      { participant: '함동욱', date: '2026-12-01', type: 'home' },
      { participant: '지희', date: '2026-12-02', type: 'home' },
      { participant: '함동욱', date: '2026-12-02', type: 'gym' },
      { participant: '윤승환', date: '2026-12-03', type: 'home' }
    ];

    var list = readDemo();
    var existing = {};
    list.forEach(function (r) { existing[r.participant + '|' + r.checkin_date] = true; });

    seeds.forEach(function (s, i) {
      var name = s.participant === '지희' ? '김지희' : s.participant;
      if (existing[name + '|' + s.date]) return;
      var p = participantByName(name);
      if (!p) return;
      list.push({
        id: uid(),
        participant: name,
        checkin_date: s.date,
        workout_type: s.type,
        multiplier: multiplierFor(name, s.type),
        photo_path: null,
        photo_url: makeDemoPhoto(
          s.type === 'gym' ? '헬스장 인증' : '홈트 인증',
          p.color,
          fmtDateKo(s.date)
        ),
        created_at: new Date(Date.now() - (seeds.length - i) * 3600000).toISOString()
      });
    });

    if (!writeDemo(list)) {
      toast('저장 공간이 부족해 예시를 넣지 못했어요');
      return;
    }
    state.checkins = sortCheckins(list);
    renderAll();
    renderModeSheet();
    toast('예시 데이터를 넣었어요');
  }

  function clearDemoData() {
    if (!window.confirm('이 폰에 저장된 데모 기록을 모두 지울까요?')) return;
    writeDemo([]);
    state.checkins = [];
    renderAll();
    renderModeSheet();
    toast('데모 기록을 지웠어요');
  }

  /* ============================================================
     16-B. 인증 알림 (iOS Web Push)
     ============================================================ */
  var PUSH_VAPID_PUBLIC_KEY =
    'BAVAzsPo5yiGyDfRSrMb-poRxttbreZ7mdT-nbcqeTGUS9aQJ4ynPe5U92NtIUmEl7Mx37c029YvK3n73zHDTCU';
  var PUSH_FUNCTION_URL = SUPABASE_URL + '/functions/v1/notify-checkin';
  var PUSH_ME_KEY = 'gym-challenge.push.participant.v1';

  state.push = {
    supported: false,
    ios: false,
    standalone: false,
    permission: 'default',
    subscribed: false,
    endpoint: '',
    participant: null,
    busy: false,
    testing: false,
    error: '',
    testResult: '',
    lastPush: null,
    serverRegistered: null,
    devices: null
  };

  var swRegistration = null;

  function pushEnv() {
    var ua = navigator.userAgent || '';
    var ios = /iPad|iPhone|iPod/.test(ua) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    var standalone = false;
    try {
      standalone = window.navigator.standalone === true ||
        !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    } catch (e) { /* 구형 브라우저 */ }
    var supported = ('serviceWorker' in navigator) && ('PushManager' in window) && ('Notification' in window);
    return { ios: ios, standalone: standalone, supported: supported };
  }

  function ensureServiceWorker() {
    if (!('serviceWorker' in navigator)) return Promise.reject(new Error('unsupported'));
    if (swRegistration) return Promise.resolve(swRegistration);
    return navigator.serviceWorker.register('sw.js', { scope: './' }).then(function (reg) {
      swRegistration = reg;
      return reg;
    });
  }

  function withTimeout(promise, ms) {
    return new Promise(function (resolve, reject) {
      var timer = window.setTimeout(function () { reject(new Error('timeout')); }, ms);
      promise.then(function (value) {
        window.clearTimeout(timer);
        resolve(value);
      }, function (err) {
        window.clearTimeout(timer);
        reject(err);
      });
    });
  }

  function urlB64ToUint8Array(base64String) {
    var padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    var base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    var raw = window.atob(base64);
    var output = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
    return output;
  }

  function askSW(type, extra) {
    return new Promise(function (resolve) {
      if (!('serviceWorker' in navigator)) { resolve(null); return; }
      var target = navigator.serviceWorker.controller;
      if (!target) resolve(null);
      if (!target) return;

      var done = false;
      var timer = window.setTimeout(finish, 2000, null);

      function onMessage(event) {
        var data = event.data || {};
        if (data.type === 'sw-reply' && data.request === type) finish(data.value);
      }
      function finish(value) {
        if (done) return;
        done = true;
        window.clearTimeout(timer);
        navigator.serviceWorker.removeEventListener('message', onMessage);
        resolve(value);
      }

      navigator.serviceWorker.addEventListener('message', onMessage);
      try {
        target.postMessage(Object.assign({ type: type }, extra || {}));
      } catch (e) {
        finish(null);
      }
    });
  }

  async function refreshPushState() {
    var env = pushEnv();
    var p = state.push;
    p.ios = env.ios;
    p.standalone = env.standalone;
    p.supported = env.supported;
    p.permission = ('Notification' in window) ? Notification.permission : 'unsupported';

    var saved = localStorage.getItem(PUSH_ME_KEY);
    if (saved && participantByName(saved)) p.participant = saved;
    if (!p.participant) p.participant = state.me;

    if (!env.supported) { syncNotifyBell(); return p; }

    try {
      var reg = await navigator.serviceWorker.getRegistration();
      if (reg) {
        var sub = await reg.pushManager.getSubscription();
        p.subscribed = !!sub;
        p.endpoint = sub ? sub.endpoint : '';
        /* 이 폰의 구독이 서버에 실제로 등록돼 있는지 확인한다 —
           iOS 가 구독을 교체했거나 서버가 만료(404/410)로 지웠으면
           앱에는 '켜짐'으로 보이는데 알림만 안 오는 상태가 된다. */
        if (sub && p.participant && state.mode === 'live') {
          await syncServerRegistration(sub, p.participant);
        }
      }
    } catch (err) {
      console.warn('[gym] push state failed', err);
    }
    syncNotifyBell();
    return p;
  }

  function devicesLabel(devices) {
    if (!devices || typeof devices !== 'object') return '';
    return Object.keys(devices).map(function (name) {
      return name + ' ' + devices[name] + '대';
    }).join(' · ');
  }

  async function pushServerStatus(endpoint, participant) {
    if (!endpoint || !participant) return null;
    try {
      var res = await fetch(SUPABASE_URL + '/rest/v1/rpc/gym_push_status', {
        method: 'POST',
        headers: {
          apikey: SUPABASE_ANON_KEY,
          Authorization: 'Bearer ' + SUPABASE_ANON_KEY,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ p_participant: participant, p_endpoint: endpoint })
      });
      if (!res.ok) return null;
      var data = await res.json();
      if (!data || typeof data !== 'object') return null;
      return { registered: data.registered === true, devices: data.devices || null };
    } catch (err) {
      return null;
    }
  }

  async function syncServerRegistration(sub, participant) {
    var status = await pushServerStatus(sub.endpoint, participant);
    if (!status) return;
    state.push.serverRegistered = status.registered;
    state.push.devices = status.devices;
    if (status.registered) return;

    /* 서버에 이 폰이 없다 → 다시 저장해 스스로 복구한다 */
    try {
      await saveSubscription(sub, participant);
      var again = await pushServerStatus(sub.endpoint, participant);
      if (again) {
        state.push.serverRegistered = again.registered;
        state.push.devices = again.devices;
      }
      if (again && again.registered) console.info('[gym] push 구독을 서버에 다시 등록했어요');
    } catch (err) {
      console.warn('[gym] push re-register failed', err);
    }
  }

  function syncNotifyBell() {
    var btn = $('#notifyBtn');
    if (!btn) return;
    btn.classList.toggle('is-on', !!state.push.subscribed);
    btn.setAttribute('aria-label', state.push.subscribed ? '인증 알림 켜짐 · 설정' : '인증 알림 꺼짐 · 설정');
  }

  function notifyChipsHtml() {
    return '<div class="chips" role="group" aria-label="이 폰 주인 고르기">' +
      PARTICIPANTS.map(function (p) {
        return '<button type="button" class="chip-person" data-name="' + esc(p.name) + '" aria-pressed="' +
          (state.push.participant === p.name) + '" style="--p:' + p.color + ';--p-soft:' + rgba(p.color, 0.16) + '">' +
          '<span class="dot">' + esc(p.name.charAt(0)) + '</span>' +
          '<span class="nm">' + esc(p.name) + '</span>' +
          '<span class="mt">알림 받기</span>' +
        '</button>';
      }).join('') + '</div>';
  }

  function renderNotifySheet() {
    var body = $('#notifySheetBody');
    if (!body) return;
    var p = state.push;

    if (state.mode !== 'live') {
      body.innerHTML =
        '<div class="notify-state"><span class="ns-emoji">📴</span><div class="ns-main">' +
          '<span class="ns-title">지금은 데모 모드예요</span>' +
          '<span class="ns-sub">공유 서버에 연결되면 다른 사람이 인증할 때 이 폰으로 알림이 와요.</span>' +
        '</div></div>';
      return;
    }

    if (p.ios && !p.standalone) {
      body.innerHTML =
        '<div class="notify-state"><span class="ns-emoji">📲</span><div class="ns-main">' +
          '<span class="ns-title">홈 화면에 추가한 뒤 알림을 켤 수 있어요</span>' +
          '<span class="ns-sub">아이폰은 Safari 탭이 아니라 <b>홈 화면 앱</b>에서만 알림이 와요. (iOS 16.4 이상)</span>' +
        '</div></div>' +
        '<ul class="notify-steps">' +
          '<li><span class="no">1</span><span>Safari 아래쪽 <b>공유</b> 버튼 누르기</span></li>' +
          '<li><span class="no">2</span><span><b>홈 화면에 추가</b> 선택</span></li>' +
          '<li><span class="no">3</span><span>홈 화면의 <b>헬스장 챌린지</b> 아이콘으로 다시 열기</span></li>' +
          '<li><span class="no">4</span><span>오른쪽 위 <b>🔔</b> → 참가자를 고르고 <b>알림 켜기</b></span></li>' +
        '</ul>';
      return;
    }

    if (!p.supported) {
      body.innerHTML =
        '<div class="notify-state"><span class="ns-emoji">🚫</span><div class="ns-main">' +
          '<span class="ns-title">이 브라우저에서는 알림을 쓸 수 없어요</span>' +
          '<span class="ns-sub">아이폰은 iOS 16.4 이상 Safari에서 홈 화면에 추가한 앱에서만 알림이 와요.</span>' +
        '</div></div>';
      return;
    }

    if (p.permission === 'denied') {
      body.innerHTML =
        '<div class="notify-state"><span class="ns-emoji">🔕</span><div class="ns-main">' +
          '<span class="ns-title">알림이 차단되어 있어요</span>' +
          '<span class="ns-sub">아이폰 <b>설정 → 알림 → 헬스장 챌린지</b> 에서 알림을 허용한 뒤 이 화면을 다시 열어 주세요.</span>' +
        '</div></div>';
      return;
    }

    var me = participantByName(p.participant);
    var others = PARTICIPANTS.filter(function (x) { return x.name !== p.participant; })
      .map(function (x) { return x.name; }).join('·');

    var html = '';

    if (p.subscribed && me) {
      html +=
        '<div class="notify-state is-on"><span class="ns-emoji">🔔</span><div class="ns-main">' +
          '<span class="ns-title">알림이 켜져 있어요 · ' + esc(me.name) + '</span>' +
          '<span class="ns-sub">' + esc(others) + ' 님이 인증하면 이 폰으로 바로 알려드려요.</span>' +
        '</div></div>' +
        notifyChipsHtml() +
        '<div class="notify-actions">' +
          ((!p.savedParticipant || p.participant === p.savedParticipant)
            ? '<button type="button" class="btn-primary small" data-push-test>' + (p.testing ? '보내는 중…' : '내 폰 테스트') + '</button>' +
              '<button type="button" class="btn-soft" data-push-off>알림 끄기</button>'
            : '<button type="button" class="btn-primary small" data-push-enable>이 폰 주인을 ' + esc(me.name) + ' 님으로 변경</button>' +
              '<button type="button" class="btn-soft" data-push-off>알림 끄기</button>') +
        '</div>' +
        '<p class="notify-foot">' +
          (p.testResult ? esc(p.testResult) + '<br>' : '') +
          (p.lastPush
            ? '마지막 수신: ' + esc(p.lastPush.title || '알림') + ' · ' + esc(fmtTimeKo(new Date(p.lastPush.at).toISOString())) +
              (p.lastPush.shown === false ? ' (표시 실패: ' + esc(p.lastPush.error || '알 수 없음') + ')' : '') +
              '<br>알림 배너가 안 보였다면 아이폰 설정 → 알림 → 헬스장 챌린지의 “조용히 전달”·알림 요약과 집중 모드를 확인해 주세요.'
            : '테스트 알림이 오지 않으면 아이폰 설정의 알림 허용과 집중 모드를 확인해 주세요.') +
          (p.serverRegistered === true
            ? '<br>서버 등록: 이 폰 정상' + (devicesLabel(p.devices) ? ' (' + esc(devicesLabel(p.devices)) + ')' : '')
            : '') +
          (p.serverRegistered === false
            ? '<br>이 폰 구독이 서버에 없어서 다시 등록했어요. 그래도 안 오면 [알림 끄기] → [알림 켜기]를 눌러 주세요.'
            : '') +
        '</p>';
    } else {
      html +=
        '<div class="notify-state"><span class="ns-emoji">🔔</span><div class="ns-main">' +
          '<span class="ns-title">누구 폰인지 먼저 골라 주세요</span>' +
          '<span class="ns-sub">고른 사람을 기준으로, 나머지 두 사람이 인증할 때 이 폰에 알림이 와요.</span>' +
        '</div></div>' +
        notifyChipsHtml() +
        '<div class="notify-actions">' +
          '<button type="button" class="btn-primary small" data-push-enable>' +
            (p.busy ? '켜는 중…' : '알림 켜기') +
          '</button>' +
        '</div>' +
        '<p class="notify-foot">설정은 이 폰에만 저장돼요. 다른 사람 폰에서는 각자 한 번씩 켜 주세요.</p>';
    }

    if (p.error) {
      html += '<p class="notify-foot" style="color:var(--warn)">' + esc(p.error) + '</p>';
    }

    body.innerHTML = html;
  }

  function subscriptionJson(subscription) {
    if (subscription && typeof subscription.toJSON === 'function') {
      return subscription.toJSON() || {};
    }
    return subscription || {};
  }

  async function deleteSubscriptionRow(endpoint) {
    if (!endpoint) return;
    await fetch(SUPABASE_URL + '/rest/v1/rpc/gym_delete_push_subscription', {
      method: 'POST',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: 'Bearer ' + SUPABASE_ANON_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ p_endpoint: endpoint })
    });
  }

  async function saveSubscription(subscription, participant) {
    var json = subscriptionJson(subscription);
    var keys = json.keys || {};
    if (!json.endpoint || !keys.p256dh || !keys.auth) {
      throw new Error('이 기기의 구독 정보를 읽지 못했어요. 알림을 다시 켜 주세요.');
    }

    /* 테이블에는 anon 권한이 없다 — SECURITY DEFINER 함수가 같은 endpoint 면 갱신한다 */
    var res = await fetch(SUPABASE_URL + '/rest/v1/rpc/gym_save_push_subscription', {
      method: 'POST',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: 'Bearer ' + SUPABASE_ANON_KEY,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        p_participant: participant,
        p_endpoint: json.endpoint,
        p_p256dh: keys.p256dh,
        p_auth: keys.auth,
        p_user_agent: (navigator.userAgent || '').slice(0, 200)
      })
    });

    if (!res.ok) {
      throw new Error('알림 구독을 서버에 저장하지 못했어요. (' + res.status + ')');
    }
  }

  function pushErrorMessage(err) {
    var name = (err && err.name) ? String(err.name) : '';
    var msg = (err && err.message) ? String(err.message) : '';
    var all = (name + ' ' + msg).toLowerCase();

    if (all.indexOf('permission') >= 0 || name === 'NotAllowedError' || name === 'SecurityError') {
      return '알림 권한이 허용되지 않았어요. 아이폰 설정 → 알림 → 헬스장 챌린지에서 허용해 주세요.';
    }
    if (all.indexOf('push service') >= 0 || all.indexOf('registration failed') >= 0 || name === 'AbortError') {
      return '이 브라우저에서는 알림을 등록하지 못했어요. 아이폰은 홈 화면에 추가한 앱에서만 알림이 와요. (iOS 16.4 이상)';
    }
    if (all.indexOf('timeout') >= 0 || all.indexOf('failed to fetch') >= 0 || all.indexOf('networkerror') >= 0) {
      return '서비스 워커를 준비하지 못했어요. 앱을 완전히 닫았다가 다시 열어 주세요.';
    }
    return '알림을 켜지 못했어요. 잠시 뒤 다시 시도해 주세요.';
  }

  async function enablePush() {
    var participant = state.push.participant;
    if (!participant) { toast('누구인지 먼저 골라 주세요'); return; }
    if (state.push.busy) return;

    state.push.busy = true;
    state.push.error = '';
    state.push.testResult = '';
    renderNotifySheet();

    try {
      /* iOS 는 사용자 제스처 안에서 권한을 물어야 한다 — 첫 await 를 권한 요청으로 */
      var permission = ('Notification' in window) ? Notification.permission : 'denied';
      if (permission !== 'granted') permission = await Notification.requestPermission();
      state.push.permission = permission;
      if (permission !== 'granted') {
        throw new Error(permission === 'denied'
          ? '알림이 차단되어 있어요. 아이폰 설정 → 알림 → 헬스장 챌린지에서 허용해 주세요.'
          : '알림 권한이 허용되지 않았어요. 다시 눌러 주세요.');
      }

      var reg = await ensureServiceWorker();
      var ready = await withTimeout(navigator.serviceWorker.ready, 8000).catch(function () { return reg; });
      var target = ready || reg;
      if (!target) throw new Error('서비스 워커를 준비하지 못했어요. 앱을 완전히 닫았다가 다시 열어 주세요.');

      var sub = await target.pushManager.getSubscription();
      if (!sub) {
        sub = await target.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlB64ToUint8Array(PUSH_VAPID_PUBLIC_KEY)
        });
      }

      await saveSubscription(sub, participant);

      state.push.subscribed = true;
      state.push.endpoint = sub.endpoint;
      state.push.savedParticipant = participant;
      localStorage.setItem(PUSH_ME_KEY, participant);
      syncNotifyBell();
      toast('🔔 ' + participant + ' 님 알림을 켰어요');
      askSW('remember-vapid-key', { key: PUSH_VAPID_PUBLIC_KEY });
    } catch (err) {
      console.error('[gym] push enable failed', err);
      state.push.error = pushErrorMessage(err);
    } finally {
      state.push.busy = false;
      renderNotifySheet();
    }
  }

  async function disablePush() {
    if (state.push.busy) return;
    state.push.busy = true;
    state.push.error = '';
    renderNotifySheet();
    try {
      var reg = await navigator.serviceWorker.getRegistration();
      var sub = reg ? await reg.pushManager.getSubscription() : null;
      if (sub) {
        await deleteSubscriptionRow(sub.endpoint).catch(function () {});
        await sub.unsubscribe().catch(function () {});
      }
      state.push.subscribed = false;
      state.push.endpoint = '';
      syncNotifyBell();
      toast('알림을 껐어요');
    } catch (err) {
      console.error('[gym] push disable failed', err);
      state.push.error = '알림을 끄지 못했어요. 잠시 뒤 다시 시도해 주세요.';
    } finally {
      state.push.busy = false;
      renderNotifySheet();
    }
  }

  async function sendTestPush() {
    if (state.push.testing) return;
    var participant = state.push.savedParticipant || state.push.participant;
    if (!participant) return;

    state.push.testing = true;
    state.push.testResult = '';
    renderNotifySheet();

    try {
      var res = await fetch(PUSH_FUNCTION_URL, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          apikey: SUPABASE_ANON_KEY,
          Authorization: 'Bearer ' + SUPABASE_ANON_KEY
        },
        body: JSON.stringify({ action: 'test', participant: participant })
      });
      var data = null;
      try { data = await res.json(); } catch (e) { /* 본문 없음 */ }

      if (res.ok && data && data.ok) {
        state.push.testResult = '테스트 알림을 보냈어요. 몇 초 안에 도착해요.';
      } else if (data && data.error === 'no_subscription') {
        state.push.testResult = '이 참가자로 저장된 구독이 없어요. [알림 켜기]를 다시 눌러 주세요.';
      } else if (data && data.error === 'too_frequent') {
        state.push.testResult = '방금 보냈어요. 조금 뒤에 다시 시도해 주세요.';
      } else if (data && data.error === 'push_not_configured') {
        state.push.testResult = '서버에 푸시 키가 아직 설정되지 않았어요.';
      } else if (data && data.mode === 'test' && data.sent === 0) {
        state.push.testResult = '알림을 보냈는데 기기까지 닿지 않았어요. 알림을 껐다가 다시 켜 주세요.';
      } else {
        state.push.testResult = '테스트 알림을 보내지 못했어요. (오류 ' + res.status + ')';
      }

      state.push.lastPush = await askSW('last-push');
    } catch (err) {
      console.error('[gym] test push failed', err);
      state.push.testResult = '알림 서버에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.';
    } finally {
      state.push.testing = false;
      renderNotifySheet();
    }
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator) || location.protocol.indexOf('http') !== 0) return;
    ensureServiceWorker().then(function () {
      refreshPushState().catch(function () {});
    }).catch(function (err) {
      console.warn('[gym] service worker 등록 실패', err);
    });
  }

  async function initPush() {
    var p = state.push;
    p.savedParticipant = localStorage.getItem(PUSH_ME_KEY) || null;
    await refreshPushState();

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', function (event) {
        var data = event.data || {};
        if (data.type === 'push-resubscribed' && data.subscription && data.subscription.endpoint) {
          var who = state.push.savedParticipant || state.push.participant;
          if (!who) return;
          saveSubscription({ endpoint: data.subscription.endpoint, toJSON: function () { return data.subscription; } }, who)
            .then(function () {
              state.push.subscribed = true;
              state.push.endpoint = data.subscription.endpoint;
              state.push.savedParticipant = who;
              syncNotifyBell();
            })
            .catch(function (err) { console.warn('[gym] resubscribe save failed', err); });
        }
      });
    }
  }

  /* ============================================================
     17. 이벤트 연결
     ============================================================ */
  function setupEvents() {
    $('#themeBtn').addEventListener('click', toggleTheme);

    $('#notifyBtn').addEventListener('click', function () {
      renderNotifySheet();
      openSheet('notifySheet');
      refreshPushState().then(function () {
        renderNotifySheet();
        askSW('last-push').then(function (entry) {
          if (!entry) return;
          state.push.lastPush = entry;
          renderNotifySheet();
        });
      });
    });

    $('#notifySheetBody').addEventListener('click', function (e) {
      var chip = e.target.closest('.chip-person');
      if (chip) {
        state.push.participant = chip.dataset.name;
        state.push.error = '';
        state.push.testResult = '';
        renderNotifySheet();
        return;
      }
      if (e.target.closest('[data-push-enable]')) { enablePush(); return; }
      if (e.target.closest('[data-push-test]')) { sendTestPush(); return; }
      if (e.target.closest('[data-push-off]')) { disablePush(); return; }
    });

    $('#modePill').addEventListener('click', function () {
      renderModeSheet();
      openSheet('modeSheet');
    });

    $$('.nav-btn').forEach(function (btn) {
      btn.addEventListener('click', function () { showTab(btn.dataset.tab); });
    });

    /* 인증 폼 */
    $('#board').addEventListener('click', function (e) {
      var row = e.target.closest('.board-row');
      if (!row || !row.dataset.person) return;
      state.filter = row.dataset.person;
      renderFeed();
      showTab('feed');
    });
    $('#board').addEventListener('keydown', function (e) {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      var row = e.target.closest('.board-row');
      if (!row || !row.dataset.person) return;
      e.preventDefault();
      row.click();
    });

    $('#participantChips').addEventListener('click', function (e) {
      var btn = e.target.closest('.chip-person');
      if (btn) setParticipant(btn.dataset.name);
    });

    $$('.type-card').forEach(function (btn) {
      btn.addEventListener('click', function () { setType(btn.dataset.type); });
    });

    $('#checkinDate').addEventListener('change', function (e) {
      state.draft.date = e.target.value;
      updateDateHint();
      updateFormState();
    });

    $('#todayBtn').addEventListener('click', function () {
      state.draft.date = todayISO();
      $('#checkinDate').value = state.draft.date;
      updateDateHint();
      updateFormState();
    });

    $('#cameraBtn').addEventListener('click', function () { $('#fileCamera').click(); });
    $('#albumBtn').addEventListener('click', function () { $('#fileAlbum').click(); });
    $('#fileCamera').addEventListener('change', function (e) { handlePhotoFile(e.target.files[0]); });
    $('#fileAlbum').addEventListener('change', function (e) { handlePhotoFile(e.target.files[0]); });
    $('#removePhotoBtn').addEventListener('click', removePhoto);

    /* 드래그 앤 드롭 (데스크톱에서 테스트할 때) */
    var dz = $('#dropzone');
    ['dragenter', 'dragover'].forEach(function (type) {
      dz.addEventListener(type, function (e) { e.preventDefault(); dz.classList.add('is-drag'); });
    });
    ['dragleave', 'drop'].forEach(function (type) {
      dz.addEventListener(type, function (e) { e.preventDefault(); dz.classList.remove('is-drag'); });
    });
    dz.addEventListener('drop', function (e) {
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]) {
        handlePhotoFile(e.dataTransfer.files[0]);
      }
    });

    $('#checkinForm').addEventListener('submit', submitCheckin);

    $('#formAlert').addEventListener('click', function (e) {
      var btn = e.target.closest('[data-open-record]');
      if (btn) {
        closeSheet('daySheet');
        openLightbox(btn.dataset.openRecord);
      }
    });

    /* 피드 */
    $('#feedFilter').addEventListener('click', function (e) {
      var btn = e.target.closest('.filter-pill');
      if (!btn) return;
      state.filter = btn.dataset.filter;
      renderFeed();
    });

    $('#feedList').addEventListener('click', function (e) {
      var go = e.target.closest('[data-go]');
      if (go) { showTab(go.dataset.go); return; }
      var item = e.target.closest('[data-open]');
      if (item) openLightbox(item.dataset.open);
    });

    /* 달력 */
    $('#calGrid').addEventListener('click', function (e) {
      var cell = e.target.closest('.cal-cell');
      if (!cell || cell.classList.contains('is-empty') || !cell.dataset.date) return;
      openDaySheet(cell.dataset.date);
    });

    /* 날짜 시트 */
    $('#daySheetBody').addEventListener('click', function (e) {
      var item = e.target.closest('[data-open]');
      if (item) {
        closeSheet('daySheet');
        openLightbox(item.dataset.open);
      }
    });

    $('#dayAddBtn').addEventListener('click', function () {
      if (state.dayDate) {
        state.draft.date = state.dayDate;
        $('#checkinDate').value = state.dayDate;
        updateDateHint();
      }
      closeSheet('daySheet');
      showTab('checkin');
    });

    /* 시트 닫기 */
    $$('[data-close]').forEach(function (el) {
      el.addEventListener('click', function () { closeSheet(el.dataset.close); });
    });

    $('#modeSheetBody').addEventListener('click', function (e) {
      if (e.target.closest('[data-demo-seed]')) seedDemoData();
      if (e.target.closest('[data-demo-clear]')) clearDemoData();
    });

    /* 라이트박스 */
    $('#lbClose').addEventListener('click', closeLightbox);
    $('#lbDelete').addEventListener('click', function () {
      $('#lbConfirm').hidden = false;
    });
    $('#lbCancel').addEventListener('click', function () {
      $('#lbConfirm').hidden = true;
    });
    $('#lbConfirmDelete').addEventListener('click', deleteCurrentCheckin);

    /* ESC */
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape') return;
      if (!$('#lightbox').hidden) closeLightbox();
      else if (!$('#notifySheet').hidden) closeSheet('notifySheet');
      else if (!$('#modeSheet').hidden) closeSheet('modeSheet');
      else if (!$('#daySheet').hidden) closeSheet('daySheet');
    });
  }

  /* ============================================================
     18. 시작
     ============================================================ */
  function setMode(mode) {
    state.mode = mode;
    $('#modePill').classList.toggle('is-live', mode === 'live');
    $('#modeText').textContent = mode === 'live' ? '공유 중' : '데모';
    $('#modePill').setAttribute('aria-label', mode === 'live' ? '실시간 공유 중 · 연결 정보' : '데모 모드 · 연결 정보');
  }

  async function init() {
    applyTheme();
    setupEvents();
    initForm();

    /* 서비스 워커·오프라인 캐시·푸시는 init 이 먼저 등록해야 한다
       (load 리스너에 걸면 Supabase 응답을 기다리는 사이 load 가 지나가 등록되지 않음) */
    registerServiceWorker();

    if (SUPABASE_URL && SUPABASE_ANON_KEY) {
      showLoading(true);
      try {
        await initLive();
        setMode('live');
      } catch (err) {
        console.error('[gym] Supabase 연결 실패, 데모 모드로 전환', err);
        state.mode = 'demo';
        state.client = null;
        setMode('demo');
        toast('공유 서버에 연결하지 못해 이 폰에만 저장해요');
      } finally {
        showLoading(false);
      }
    }

    if (state.mode === 'demo') {
      state.checkins = sortCheckins(readDemo());
    }

    setMode(state.mode);
    renderAll();

    /* ?tab=checkin 처럼 바로 열 탭 지정 (PWA 바로가기) */
    try {
      var startTab = new URLSearchParams(location.search).get('tab');
      if (startTab && ['rank', 'checkin', 'feed', 'calendar'].indexOf(startTab) >= 0) {
        showTab(startTab);
      }
    } catch (e) { /* 구형 브라우저 무시 */ }

    if ('serviceWorker' in navigator && location.protocol.indexOf('http') === 0) {
      ensureServiceWorker().catch(function (err) {
        console.warn('[gym] service worker 등록 실패', err);
      });
    }

    /* 알림 상태 복원(구독 여부·권한·이 폰 주인) */
    initPush().catch(function (err) { console.warn('[gym] push init failed', err); });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
