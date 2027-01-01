/* =========================================================================
*  애니랩스 사내 관리 사이트 v1 — app.js
*  · 로그인 전에는 Supabase REST 를 전혀 호출하지 않습니다.
*  · 로그인 후 받은 access_token 으로만 /rest/v1/items 를 읽습니다(RLS authenticated).
*  · 외부 CDN 없이 fetch 로 Supabase Auth/REST 를 직접 호출합니다.
* ========================================================================= */
(function () {
 'use strict';

 var CFG = window.APP_CONFIG || {};
 var LS_SESSION = 'anilabs_internal_session_v1';
 var LS_CUR = 'anilabs_internal_currency_v1';

 var ITEM_COLS = 'id,name,category,brand,series,jp_query,gj_stock,sd_stock,gj_price,sd_price,online_price,' +
  'mc_mid,mc_sale_med,mc_sold_med,mc_sale_min,mc_sale_max,mc_sale_n,mc_sold_min,mc_sold_max,mc_sold_n,' +
  'mc_date,mc_note,img_idx,release_date,release_note,kuji_set,kuji_tier';
 var REL_COLS = 'id,title,title_ko,work_ko,ip_ko,category,kind,release_month,release_date,release_label,' +
  'online_date,online_label,shop_sale,online_sale,is_resale,price_yen,stores,cover_url,prizes,double_chance,official_url,fetched_at';
 var PRIZE_COLS = 'id,title_ja,title_ko,work_ja,work_ko,maker,maker_ko,line,chars_ja,chars_ko,' +
  'release_date,release_month,release_label,cover_url,official_url,meta';
 var PAGE = 1000;
 var CATS = ['전체', '경품피규어', '제일복권', '스케일피규어', '굿즈', '블라인드피규어'];
 var VIEWS = {
  stock: { emoji: '📦', title: '재고·가격 조회', sub: '국전 · 신도림' },
  market: { emoji: '🔍', title: '시세 검색', sub: '메루카리 중간가' },
  kuji: { emoji: '🎟️', title: '제일복권 아카이브', sub: '발매·예정 라인업' },
  archive: { emoji: '🎴', title: '보유·시세 아카이브', sub: '보유 쿠지 · 시세' },
  prize: { emoji: '🏆', title: '경품피규어 발매', sub: '반프레스토 · 세가 · 타이토 · 후류' }
 };
 var PAGE_N = 40;

 var S = {
  configured: false,
  session: null,
  items: [],
  meta: {},
  kujiSeries: [],
  pg: { stock: PAGE_N, market: PAGE_N, kuji: PAGE_N, rel: PAGE_N, prize: PAGE_N },
  pgK: {},
  releases: [],
  releasesMissing: false,
  prizes: [],
  prizesMissing: false,
  loaded: false,
  loading: false,
  loadError: '',
  view: 'stock',
  currency: 'KRW',
  loginBusy: false,
  sheetId: null,
  stock: { q: '', cat: '전체', store: '전체', sort: 'default' },
  market: { q: '', cat: '전체', scope: 'mc', sort: 'default' },
  kuji: { q: '', work: '전체', tier: '전체', status: '전체', sort: 'work' },
  rel: { q: '', status: '전체', sale: '전체', year: '전체', month: '전체', work: '전체', cls: '전체', mode: 'year', calAll: false, calDay: '', pop: 0 },
  calYm: todayIso().slice(0, 7),
  relNext: 0,
  relOpen: null,
  lb: null,
  prize: pzDefault(),
  prizeOpen: null,
  pzLb: false
 };
 var appEl = null;
 var toastTimer = null;

 /* ------------------------------------------------------------------ utils */
 /* 전 탭 40장씩 끊어 그리기 — 필터·검색·탭·연도·월·달력이 바뀌면(pgKey 변경) 자동 40으로 리셋, 더 보기 누르면 +40 */
 function pgKey(k) {
  if (k === 'stock') { var a = S.stock; return [S.view, a.q, a.cat, a.store, a.sort].join('|'); }
  if (k === 'market') { var b = S.market; return [S.view, b.q, b.cat, b.scope, b.sort].join('|'); }
  if (k === 'kuji') { var c = S.kuji; return [S.view, c.q, c.work, c.tier, c.status, c.sort].join('|'); }
  var f = k === 'rel' ? S.rel : S.prize;
  return [k, f.mode, f.q, f.year, f.month, f.work, f.calDay || '', f.calAll ? 1 : 0, S.calYm].join('|');
 }
 function pgLim(k) {
  var key = pgKey(k);
  if (S.pgK[k] !== key) { S.pgK[k] = key; S.pg[k] = PAGE_N; }
  return S.pg[k];
 }
 function moreHtml(k, shown, total) {
  if (total <= shown) return '';
  return '<div class="more-wrap"><button type="button" class="more-btn" data-act="more" data-k="' + k + '">더 보기 (' + fmt(shown) + ' / ' + fmt(total) + ')</button></div>';
 }
 function $(id) { return document.getElementById(id); }
 function qsa(sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); }
 function esc(v) {
  return String(v === null || v === undefined ? '' : v)
   .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
   .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
 }
 function fmt(n) {
  n = Math.round(Number(n) || 0);
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
 }
 function rate() {
  var r = Number(CFG.JPY_TO_KRW_RATE);
  return (r && r > 0) ? r : 9.2;
 }
 function toMoney(krw) {
  if (krw === null || krw === undefined || krw === '') return '—';
  var n = Number(krw);
  if (!(n > 0)) return '—';
  if (S.currency === 'JPY') return '≈¥' + fmt(n / rate());
  return fmt(n) + '원';
 }
 function toMid(krw) {
  if (krw === null || krw === undefined) return '—';
  var n = Number(krw);
  if (!(n > 0)) return '—';
  if (S.currency === 'JPY') return '≈¥' + fmt(n / rate());
  return fmt(n) + '원';
 }
 function dotDate(d) {
  if (!d) return '';
  var p = String(d).split('-');
  if (p.length !== 3) return String(d);
  return p[0] + '.' + p[1] + '.' + p[2];
 }
 function shortDate(d) {
  if (!d) return '';
  var p = String(d).split('-');
  if (p.length !== 3) return String(d);
  return p[1] + '.' + p[2];
 }
 function fmtRelease(d) {
  if (!d) return '';
  if (/^\d{4}$/.test(String(d))) return String(d) + '년';
  return dotDate(d);
 }

 /* ------------------------------------------------------------------ config */
 function baseUrl() { return String(CFG.SUPABASE_URL || '').replace(/\/+$/, ''); }
 function anonKey() { return String(CFG.SUPABASE_ANON_KEY || ''); }
 function sprBucket() { return String(CFG.SPRITE_BUCKET || 'product-images'); }
 function isConfigured() {
  var u = String(CFG.SUPABASE_URL || ''), k = String(CFG.SUPABASE_ANON_KEY || '');
  if (!/^https?:\/\//i.test(u)) return false;
  if (/YOUR_|placeholder|example\.com/i.test(u)) return false;
  if (!k || /YOUR_|placeholder/i.test(k)) return false;
  return true;
 }
 function spriteUrl(sheet) {
  var nn = (sheet < 10 ? '0' : '') + sheet;
  return baseUrl() + '/storage/v1/object/public/' + encodeURIComponent(sprBucket()) + '/sp_' + nn + '.jpg';
 }
 function thumbHtml(it, size) {
  var idx = it.img_idx;
  if (idx === null || idx === undefined || idx < 0 || !S.configured) {
   return '<span class="thumb ph" style="width:' + size + 'px;height:' + size + 'px" aria-hidden="true">' +
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg></span>';
  }
  var sheet = Math.floor(idx / 144), tile = idx % 144, col = tile % 12, row = Math.floor(tile / 12);
  var url = spriteUrl(sheet);
  return '<span class="thumb" style="width:' + size + 'px;height:' + size + 'px;background-image:url(\'' + url +
   '\');background-position:-' + (col * size) + 'px -' + (row * size) + 'px;background-size:' + (12 * size) + 'px ' + (12 * size) + 'px" aria-hidden="true"></span>';
 }
 function logoMark(cls) {
  return '<span class="brand-mark ' + (cls || '') + '" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M12 2.8l8 4v10.4l-8 4-8-4V6.8z"/><path d="M4 6.8l8 4 8-4M12 10.8v10.4"/></svg></span>';
 }

 /* ------------------------------------------------------------------ session */
 function loadSession() {
  try {
   var raw = localStorage.getItem(LS_SESSION);
   if (!raw) return null;
   var s = JSON.parse(raw);
   if (!s || !s.access_token) return null;
   return s;
  } catch (e) { return null; }
 }
 function saveSession(s) { try { localStorage.setItem(LS_SESSION, JSON.stringify(s)); } catch (e) {} }
 function clearSession() { try { localStorage.removeItem(LS_SESSION); } catch (e) {} }

 function jsonFetch(url, opts) {
  return fetch(url, opts).then(function (res) {
   return res.text().then(function (txt) {
    var data = null;
    try { data = txt ? JSON.parse(txt) : null; } catch (e) { data = null; }
    return { ok: res.ok, status: res.status, data: data, text: txt };
   });
  });
 }
 function authPassword(email, password) {
  return jsonFetch(baseUrl() + '/auth/v1/token?grant_type=password', {
   method: 'POST',
   headers: { 'apikey': anonKey(), 'Content-Type': 'application/json', 'Accept': 'application/json' },
   body: JSON.stringify({ email: email, password: password })
  });
 }
 function authRefresh(refreshToken) {
  return jsonFetch(baseUrl() + '/auth/v1/token?grant_type=refresh_token', {
   method: 'POST',
   headers: { 'apikey': anonKey(), 'Content-Type': 'application/json', 'Accept': 'application/json' },
   body: JSON.stringify({ refresh_token: refreshToken })
  });
 }
 function authUser(token) {
  return jsonFetch(baseUrl() + '/auth/v1/user', {
   headers: { 'apikey': anonKey(), 'Authorization': 'Bearer ' + token, 'Accept': 'application/json' }
  });
 }
 function authLogout(token) {
  return jsonFetch(baseUrl() + '/auth/v1/logout', {
   method: 'POST', headers: { 'apikey': anonKey(), 'Authorization': 'Bearer ' + token }
  });
 }
 function applyTokenResponse(d, email) {
  var prev = S.session || {};
  var s = {
   access_token: d.access_token,
   refresh_token: d.refresh_token || prev.refresh_token || '',
   expires_at: d.expires_at || (Math.floor(Date.now() / 1000) + (Number(d.expires_in) || 3600)),
   email: (d.user && d.user.email) || email || prev.email || '',
   user_id: (d.user && d.user.id) || prev.user_id || ''
  };
  S.session = s;
  saveSession(s);
  return s;
 }
 function ensureFresh() {
  var s = S.session;
  if (!s || !s.access_token) return Promise.reject({ auth: true });
  var now = Math.floor(Date.now() / 1000);
  if (s.expires_at && (s.expires_at - 60) > now) return Promise.resolve(s);
  if (!s.refresh_token) return Promise.reject({ auth: true });
  return authRefresh(s.refresh_token).then(function (r) {
   if (!r.ok || !r.data || !r.data.access_token) throw { auth: true };
   return applyTokenResponse(r.data, s.email);
  });
 }
 function apiGet(path) {
  function attempt(token) {
   return jsonFetch(baseUrl() + path, {
    headers: { 'apikey': anonKey(), 'Authorization': 'Bearer ' + token, 'Accept': 'application/json' }
   });
  }
  return ensureFresh().then(function (s) { return attempt(s.access_token); }).then(function (r) {
   if (r.status === 401 && S.session && S.session.refresh_token) {
    return authRefresh(S.session.refresh_token).then(function (rr) {
     if (!rr.ok || !rr.data || !rr.data.access_token) throw { auth: true };
     var s2 = applyTokenResponse(rr.data, S.session.email);
     return attempt(s2.access_token);
    }).then(function (r2) {
     if (r2.status === 401) throw { auth: true };
     return r2;
    });
   }
   if (r.status === 401) throw { auth: true };
   return r;
  });
 }

 /* ------------------------------------------------------------------ data api */
 function fetchItems() {
  var all = [], offset = 0;
  function page() {
   var path = '/rest/v1/items?select=' + encodeURIComponent(ITEM_COLS) + '&order=id.desc&limit=' + PAGE + '&offset=' + offset;
   return apiGet(path).then(function (r) {
    if (!r.ok) {
     var msg = (r.data && (r.data.message || r.data.error_description || r.data.hint || r.data.details)) || ('HTTP ' + r.status);
     throw { http: true, status: r.status, message: msg };
    }
    var rows = Array.isArray(r.data) ? r.data : [];
    all = all.concat(rows);
    offset += rows.length;
    if (rows.length === PAGE && offset < 20000) return page();
    return all;
   });
  }
  return page();
 }
 function fetchMeta() {
  return apiGet('/rest/v1/meta?select=key,value').then(function (r) {
   if (!r.ok || !Array.isArray(r.data)) return null;
   var m = {};
   r.data.forEach(function (row) { m[row.key] = row.value; });
   return m;
  });
 }
 function fetchKujiSeries() {
  return apiGet('/rest/v1/kuji_series?select=*&order=item_count.desc').then(function (r) {
   if (!r.ok || !Array.isArray(r.data)) return null;
   return r.data;
  });
 }
 /* Supabase PostgREST 기본 max_rows(1,000건) 제한 우회 — limit/offset 으로 끝까지 반복 조회 */
 var ALL_ROWS_PAGE = 1000;
 var ALL_ROWS_MAX_PAGES = 30; /* 안전 상한: 30,000건 */
 function fetchAllRows(pathBase, pageSize) {
  var size = pageSize || ALL_ROWS_PAGE;
  var all = [], offset = 0, pages = 0;
  function next() {
   var sep = pathBase.indexOf('?') >= 0 ? '&' : '?';
   var path = pathBase + sep + 'limit=' + size + '&offset=' + offset;
   return apiGet(path).then(function (r) {
    pages += 1;
    if (!r || !r.ok || !Array.isArray(r.data)) {
     /* 1페이지 실패(예: 테이블 404)는 ok:false → 기존 안내 배너, 중간 페이지 실패는 받은 데까지 */
     if (pages === 1) return { ok: false, rows: [] };
     return { ok: true, rows: all };
    }
    all = all.concat(r.data);
    offset += r.data.length;
    if (r.data.length === size && pages < ALL_ROWS_MAX_PAGES) return next();
    return { ok: true, rows: all };
   });
  }
  return next();
 }
 /* 1kuji.com 발매·예정 라인업 — kuji_releases.sql 실행 전(404 등)이어도 조용히 대체 */
 function fetchKujiReleases() {
  return fetchAllRows('/rest/v1/kuji_releases?select=' + encodeURIComponent(REL_COLS) + '&order=release_date.desc.nullslast,id.asc', PAGE);
 }
 /* 메이커 공식 상세 기반 경품피규어 발매·예정 라인업 — prize_releases.sql 실행 전이어도 조용히 대체 */
 function fetchPrizeReleases() {
  return fetchAllRows('/rest/v1/prize_releases?select=' + encodeURIComponent(PRIZE_COLS) + '&order=release_date.asc.nullslast,id.asc', PAGE);
 }

 function loadData() {
  if (!S.session) return;
  S.loading = true; S.loadError = '';
  renderView();
  ensureFresh().then(function () {
   return fetchItems();
  }).then(function (items) {
   S.items = items;
   return Promise.all([
    fetchMeta().catch(function () { return null; }),
    fetchKujiSeries().catch(function () { return null; }),
    fetchKujiReleases().catch(function () { return { ok: false, rows: [] }; }),
    fetchPrizeReleases().catch(function () { return { ok: false, rows: [] }; })
   ]).then(function (res) {
    if (res[0]) S.meta = res[0];
    if (res[1]) S.kujiSeries = res[1];
    if (res[2]) {
     S.releases = res[2].ok && Array.isArray(res[2].rows) ? res[2].rows : [];
     S.releasesMissing = !res[2].ok;
    } else {
     S.releases = []; S.releasesMissing = true;
    }
    if (res[3]) {
     S.prizes = res[3].ok && Array.isArray(res[3].rows) ? res[3].rows : [];
     S.prizesMissing = !res[3].ok;
    } else {
     S.prizes = []; S.prizesMissing = true;
    }
   });
  }).then(function () {
   S.loading = false; S.loaded = true;
   renderView();
  }).catch(function (err) {
   S.loading = false;
   if (err && err.auth) { handleSessionLost(); return; }
   S.loadError = (err && err.message) ? String(err.message) : '데이터를 불러오지 못했습니다. 네트워크와 Supabase 설정을 확인하세요.';
   renderView();
  });
 }
 function handleSessionLost() {
  clearSession();
  S.session = null; S.items = []; S.meta = {}; S.kujiSeries = [];
  S.releases = []; S.releasesMissing = false;
  S.prizes = []; S.prizesMissing = false; S.prizeOpen = null; S.pzLb = false;
  S.loaded = false; S.loading = false; S.loadError = '';
  closeSheet();
  renderLogin('login', '로그인 세션이 만료되었습니다. 다시 로그인해 주세요.');
 }

 /* ------------------------------------------------------------------ search / filter */
 function hay(it) {
  return (it.id + ' ' + it.name + ' ' + it.category + ' ' + (it.brand || '') + ' ' + (it.series || '') + ' ' +
   (it.jp_query || '') + ' ' + (it.kuji_set || '') + ' ' + (it.kuji_tier || '')).toLowerCase();
 }
 /* 공백 무시 검색 (전 탭 공통) — 띄어쓰기 제거 부분일치 · 토큰 모두 포함 · 축약어(최대 3조각) 매칭 */
 function fzTok(t, h) {
  var i = 0, p = 0, c = 0, s1 = 0;
  while (i < t.length) {
   var rem = t.length - i, m = Math.min(rem, 14), hit = false;
   for (; m >= 1; m--) {
    if (m === 1 && s1 && rem > 1) continue;
    var at = h.indexOf(t.slice(i, i + m), p);
    if (at < 0) continue;
    if (m === 1) s1++;
    i += m; p = at + m; c++; hit = true; break;
   }
   if (!hit || c > 3) return false;
  }
  return true;
 }
 function matchText(hay, q) {
  q = String(q === null || q === undefined ? '' : q).toLowerCase().replace(/\s+/g, ' ').trim();
  if (!q) return true;
  var hn = String(hay || '').toLowerCase().replace(/\s+/g, ''), ts = q.split(' ');
  for (var i = 0; i < ts.length; i++) {
   var t = ts[i];
   if (!t) continue;
   if (hn.indexOf(t) >= 0) continue;
   if (t.length < 4 || !fzTok(t, hn)) return false;
  }
  return true;
 }
 function match(it, q) { return matchText(hay(it), q); }

 function stockList() {
  var f = S.stock;
  var out = S.items.filter(function (it) {
   if (f.cat !== '전체' && it.category !== f.cat) return false;
   if (f.store === '국전' && !(it.gj_stock > 0)) return false;
   if (f.store === '신도림' && !(it.sd_stock > 0)) return false;
   if (f.store === '품절' && (it.gj_stock + it.sd_stock) > 0) return false;
   return match(it, f.q);
  });
  if (f.sort === 'name') out.sort(function (a, b) { return a.name.localeCompare(b.name, 'ko'); });
  else if (f.sort === 'gjStock') out.sort(function (a, b) { return b.gj_stock - a.gj_stock; });
  else if (f.sort === 'sdStock') out.sort(function (a, b) { return b.sd_stock - a.sd_stock; });
  else if (f.sort === 'gjPrice') out.sort(function (a, b) { return b.gj_price - a.gj_price; });
  else if (f.sort === 'sdPrice') out.sort(function (a, b) { return b.sd_price - a.sd_price; });
  else if (f.sort === 'midDesc') out.sort(function (a, b) { return (b.mc_mid || -1) - (a.mc_mid || -1); });
  else if (f.sort === 'midAsc') out.sort(function (a, b) {
   var x = a.mc_mid === null || a.mc_mid === undefined ? 1e12 : a.mc_mid;
   var y = b.mc_mid === null || b.mc_mid === undefined ? 1e12 : b.mc_mid;
   return x - y;
  });
  return out;
 }

 function marketList() {
  var f = S.market;
  var out = S.items.filter(function (it) {
   if (f.scope === 'mc' && it.mc_mid === null) return false;
   if (f.cat !== '전체' && it.category !== f.cat) return false;
   return match(it, f.q);
  });
  if (f.sort === 'midAsc') out.sort(function (a, b) {
   var x = a.mc_mid === null || a.mc_mid === undefined ? 1e12 : a.mc_mid;
   var y = b.mc_mid === null || b.mc_mid === undefined ? 1e12 : b.mc_mid;
   return x - y;
  });
  else if (f.sort === 'midDesc') out.sort(function (a, b) {
   var x = a.mc_mid === null || a.mc_mid === undefined ? -1 : a.mc_mid;
   var y = b.mc_mid === null || b.mc_mid === undefined ? -1 : b.mc_mid;
   return y - x;
  });
  else if (f.sort === 'recent') out.sort(function (a, b) {
   var x = a.mc_date || '', y = b.mc_date || '';
   if (x !== y) return x < y ? 1 : -1;
   return (b.mc_mid || 0) - (a.mc_mid || 0);
  });
  else if (f.sort === 'name') out.sort(function (a, b) { return a.name.localeCompare(b.name, 'ko'); });
  return out;
 }

 function tierRank(t) {
  if (!t) return 200;
  if (t === '기타') return 190;
  if (t === '더블찬스') return 180;
  if (t === '라스트원') return 170;
  var m = /^([A-Z])상$/.exec(t);
  if (m) return m[1].charCodeAt(0);
  return 160;
 }
 function tierClass(t) {
  if (t === '라스트원') return 't-last';
  if (t === '더블찬스') return 't-dc';
  if (t === 'A상') return 't-a';
  if (t === 'B상') return 't-b';
  if (t === 'C상') return 't-c';
  return '';
 }

 function kujiWorks() {
  if (S.kujiSeries && S.kujiSeries.length) {
   return S.kujiSeries.slice().sort(function (a, b) { return b.item_count - a.item_count; });
  }
  var map = {};
  S.items.forEach(function (it) {
   if (it.category !== '제일복권') return;
   var w = it.series || '기타';
   if (!map[w]) map[w] = { work: w, item_count: 0, in_stock_count: 0, out_of_stock_count: 0, mc_count: 0 };
   map[w].item_count++;
   if (it.gj_stock + it.sd_stock > 0) map[w].in_stock_count++; else map[w].out_of_stock_count++;
   if (it.mc_mid !== null && it.mc_mid !== undefined) map[w].mc_count++;
  });
  return Object.keys(map).map(function (k) { return map[k]; }).sort(function (a, b) { return b.item_count - a.item_count; });
 }

 function kujiFiltered() {
  var f = S.kuji;
  var out = S.items.filter(function (it) {
   if (it.category !== '제일복권') return false;
   if (f.work !== '전체' && (it.series || '기타') !== f.work) return false;
   if (f.tier !== '전체' && (it.kuji_tier || '기타') !== f.tier) return false;
   var tot = it.gj_stock + it.sd_stock;
   if (f.status === '재고 있음' && tot <= 0) return false;
   if (f.status === '품절' && tot > 0) return false;
   if (f.status === '시세 있음' && (it.mc_mid === null || it.mc_mid === undefined)) return false;
   return match(it, f.q);
  });
  if (f.sort === 'midDesc') out.sort(function (a, b) { return (b.mc_mid || -1) - (a.mc_mid || -1); });
  else if (f.sort === 'midAsc') out.sort(function (a, b) {
   var x = a.mc_mid === null || a.mc_mid === undefined ? 1e12 : a.mc_mid;
   var y = b.mc_mid === null || b.mc_mid === undefined ? 1e12 : b.mc_mid;
   return x - y;
  });
  else if (f.sort === 'stockDesc') out.sort(function (a, b) { return (b.gj_stock + b.sd_stock) - (a.gj_stock + a.sd_stock); });
  else if (f.sort === 'name') out.sort(function (a, b) { return a.name.localeCompare(b.name, 'ko'); });
  return out;
 }

 /* ------------------------------------------------------------------ building blocks */
 function stt(q) {
  q = Number(q) || 0;
  if (q === 0) return '<span class="stt out">품절</span>';
  if (q <= 3) return '<span class="stt low">저재고</span>';
  return '<span class="stt in">정상</span>';
 }
 function stat(label, val, cls) {
  return '<div class="stat ' + (cls || '') + '"><span>' + label + '</span><b>' + val + '</b></div>';
 }
 function options(pairs, sel) {
  return pairs.map(function (p) {
   return '<option value="' + esc(p[0]) + '"' + (p[0] === sel ? ' selected' : '') + '>' + esc(p[1]) + '</option>';
  }).join('');
 }
 function searchSvg() {
  return '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>';
 }
 /* JP simple search */
 var JP_N=/^(\u30d5\u30a3\u30ae\u30e5\u30a2|\u30a2\u30cb\u30e1|\u30d7\u30ec\u30df\u30a2\u30e0|\u3061\u3087\u3053\u3063\u3068|新品|未開封|劇場版|映画|実写|完全版|再販|masterlise|mini|online|約?\d+(\.\d+)?(cm|種|個|本|枚)?|\d+\/\d+|\u30e9\u30b9\u30c8.*賞|[A-Z]賞|[A-Z]-\d+賞|(?!pop$|up$)[a-z]{1,3}|.*\u304f\u3058|.*ver(sion)?\.?|vol\.?\d*)$/i;
 var JP_T=/^[^\w\u3040-\u30ff\u4e00-\u9fff]+|[^\w\u3040-\u30ff\u4e00-\u9fff]+$/g;
 var JP_P=/^(?:[^\s]{0,24}?\u304f\u3058(?:\u30d7\u30ec\u30df\u30a2\u30e0|ONLINE|\u30aa\u30f3\u30e9\u30a4\u30f3)(?=\s|$)|[^\s]{0,24}?\u304f\u3058|一番[^\s]{0,5}|\u3068\u308b\u30d1\u30ab[!！]?)\s*/i;
 var JP_X=/[\s－―–—～〜~]+/;
 var JP_S=/[～〜~]\s*([^～〜~]{2,24}?)\s*(?:[～〜~]|$)|(?:^|\s)[-－―–—\u30fc]\s*([^-－―–—\u30fc]{2,24}?)\s*[-－―–—\u30fc](?=\s|$)/;
 var JP_C=/[\u3040-\u30ff\u4e00-\u9fff]/;
 var JP_SG=/賞$/;
 var JP_LU=/^(?:masterlise.*|extra|plus|emoving|expiece|reprise|mini|vol\..*|ver\..*)$/i;
 function jpCap(t){return /^[A-Z][A-Z0-9.'+-]{1,5}$/.test(t)&&!/[a-z]/.test(t);}
 function jpL(t){return !JP_C.test(t)&&/[A-Za-z]/.test(t);}
 function jpCl(q){return String(q||'').replace(/【([^】]*)】/g,(m,c)=>/[\d販売予約再]/.test(c)?' ':' '+c+' ').replace(/[「」『』〈〉＜＞;；：]/g,' ').replace(/\s+/g,' ').trim();}
 function jpTk(s){return String(s).split(JP_X).map(x=>x.replace(JP_T,'')).filter(Boolean);}
 function jpSub(s){var m=s.match(JP_S);if(!m)return'';var t=(m[1]||m[2]||'').replace(JP_T,'');return t.length>=2&&t.length<=14&&!JP_N.test(t)?t:'';}
 function jpCh(n){var k=jpTk(jpCl(n)),cn=k.filter(x=>!JP_N.test(x)),j=cn.filter(x=>JP_C.test(x)),p=j.filter(x=>x.length>1&&x.length<=6)[0]||j[0]||'',cp;if(!p){cp=k.filter(jpCap);p=cp[cp.length-1]||cn[0]||k[0]||'';}if(!p)return'';p=p.replace(/\u30d5\u30a3\u30ae\u30e5\u30a2$|賞$/,'');var a=p.split(/[&＆]/);if(a[1]&&a[0].length>=2)p=a[0];if(p.length>11&&p.indexOf('\u30fb')>=0){var sg=p.split('\u30fb');p=sg[sg.length-1];}return /^[\u4e00-\u9fff]{4}$/.test(p)?p.slice(0,2):p;}
 function jpSim(q,n,t){
  q=jpCl(q);
  var raw=jpTk(q.replace(JP_P,'')),s=jpSub(q),ti=-1,i,head,rest,hk,l,g=0,cs='';
  for(i=raw.length-1;i>=0;i--){if(JP_SG.test(raw[i])||(t&&raw[i]===t)){ti=i;break;}}
  head=ti>=0?raw.slice(0,ti):raw;rest=ti>=0?raw.slice(ti+1):[];hk=head.filter(function(x){return !JP_N.test(x);});
  if(!s&&!hk.length)return q;
  if(s){l=s;i=hk.findIndex(function(x){return x.indexOf(s)>=0||s.indexOf(x)>=0;});g=i>=0?i+1:0;}
  else{
   l=hk[0];g=1;
   if(jpL(hk[0])&&jpL(hk[1])&&(l+' '+hk[1]).length<=16){l+=' '+hk[1];g=2;}
   else if(t||ti>=0){
    var run=[],lu=false,hj=false;
    for(i=1;i<head.length;i++){var hx=head[i];
     if(JP_LU.test(hx)){if(run.length){lu=true;break;}continue;}
     if(jpL(hx))run.push(hx);
     else if(run.length){hj=true;break;}
     else if(!JP_N.test(hx))break;
    }
    var srest=rest.some(function(x){return !JP_N.test(x);}),rj=run.join(' ');
    if(run.length&&(srest||hj)){if(rj.length<=24)l=rj;}
    else if(run.length>=2&&!n){var sub=run.slice(0,-1).join(' ');if(sub.length>=2&&sub.length<=24){l=sub;cs=run[run.length-1];}else cs=run[run.length-1];}
    else if(run.length===1&&lu&&!n){cs=run[0];}
    else if(run.length&&n){if(rj.length<=24)l=rj;}
    else if(run.length===1&&!n){if(rj.length<=24)l=rj;}
    if(!run.length&&l.length<=4&&hk[1]&&JP_C.test(hk[1])&&(l+' '+hk[1]).length<=16){l+=' '+hk[1];g=2;}
   }
   else if(l.length<=4&&hk[g]&&JP_C.test(hk[g])&&(l+' '+hk[g]).length<=16){l+=' '+hk[g];g++;}
   l=l.replace(/^(.{3,12}[!！]).+$/,'$1');
  }
  var c=jpCh(n||cs||rest.join(' ')||hk.slice(g).join(' '));
  if(c&&(c.length>11||c===l||(c.length<4&&(l.indexOf(c)>=0||c.indexOf(l)>=0))))c='';
  var o=l;if(t&&o.indexOf(t)<0)o+=' '+t;
  if(c&&(o+' '+c).length>28&&hk[0]&&l!==hk[0]){o=hk[0];if(t&&o.indexOf(t)<0)o+=' '+t;}
  if(c&&(o+' '+c).length<=28)o+=' '+c;
  return o.length>28?o.slice(0,28):o;
 }
 function jpTitle(q){return jpSim(q,'-','');}
 function jpItem(it){var t=it.kuji_tier||'';return jpSim(it.jp_query||it.name,'',/^[A-Z]상$/.test(t)?t[0]+'賞':t==='라스트원'?'\u30e9\u30b9\u30c8\u30ef\u30f3賞':'');}
 function jpPz(it){var w=jpCl(it.work_ja||'').replace(/^(TV)?\u30a2\u30cb\u30e1\s*/,''),c=jpCl(it.chars_ja||'').split(/[、,]/)[0].trim();if(!w)return jpTitle(it.title_ja||it.title_ko||'');return c&&c!==w&&c!==it.work_ja&&(w+' '+c).length<=28?w+' '+c:w;}
 function urlsFor(it) {
  var q = jpItem(it) || String(it.jp_query || it.name || '').trim();
  var e = encodeURIComponent(q);
  return {
   mc: 'https://jp.mercari.com/search?keyword=' + e,
   ya: 'https://auctions.yahoo.co.jp/search/search?p=' + e + '&ei=UTF-8',
   yf: 'https://paypayfleamarket.yahoo.co.jp/search/' + e,
   rk: 'https://search.rakuten.co.jp/search/mall/' + e + '/'
  };
 }
 function platformLinks(u) {
  return '<a class="go mc" href="' + esc(u.mc) + '" target="_blank" rel="noopener noreferrer">메루카리</a>' +
   '<a class="go ya" href="' + esc(u.ya) + '" target="_blank" rel="noopener noreferrer">야후옥션</a>' +
   '<a class="go yf" href="' + esc(u.yf) + '" target="_blank" rel="noopener noreferrer">야후후리마</a>' +
   '<a class="go rk" href="' + esc(u.rk) + '" target="_blank" rel="noopener noreferrer">라쿠텐</a>';
 }

 /* ------------------------------------------------------------------ list renderers */
 function scell(label, qty, price) {
  var q = Number(qty) || 0;
  return '<span class="scell' + (q === 0 ? ' dim' : '') + '"><small>' + label + '</small><b>' + fmt(q) + '개 ' + stt(q) + '</b><span class="price">' + toMoney(price) + '</span></span>';
 }
 function stockRow(it) {
  var tot = it.gj_stock + it.sd_stock;
  var meta = [it.series, it.brand].filter(Boolean).join(' · ') || '—';
  var midCell = '<span class="scell mid' + (it.mc_mid === null || it.mc_mid === undefined ? ' dim' : '') + '"><small>💱 메루카리 중간가</small><b>' +
   (it.mc_mid === null || it.mc_mid === undefined ? '—' : toMid(it.mc_mid)) + '</b><span class="price">' +
   (it.mc_date ? shortDate(it.mc_date) + ' 확인' : '시세 없음') + '</span></span>';
  return '<button type="button" class="srow" data-id="' + esc(it.id) + '">' +
   thumbHtml(it, 52) +
   '<span class="row-main">' +
    '<span class="row-top"><span class="badge" data-cat="' + esc(it.category) + '">' + esc(it.category) + '</span><span class="code">' + esc(it.id) + '</span>' +
     (tot === 0 ? '<span class="stt out">품절</span>' : (tot <= 3 ? '<span class="stt low">저재고</span>' : '')) + '</span>' +
    '<span class="row-name">' + esc(it.name) + '</span>' +
    '<span class="row-meta">' + esc(meta) + '</span>' +
   '</span>' +
   '<span class="row-stores">' + scell('국전', it.gj_stock, it.gj_price) + scell('신도림', it.sd_stock, it.sd_price) + midCell + '</span>' +
  '</button>';
 }
 function stockListHtml() {
  var list = stockList(), shown = list.slice(0, pgLim('stock'));
  var h = '<div class="result-line"><span><b>' + fmt(list.length) + '</b>종 중 <b>' + fmt(shown.length) + '</b>종 표시</span><span>항목을 누르면 상세 · 일본 4곳 검색</span>' + resetBtn('stock') + '</div>';
  if (!list.length) {
   return h + '<div class="state-box"><b>검색 결과가 없습니다</b><span>다른 검색어나 필터를 시도해 보세요.</span></div>';
  }
  h += '<div class="slist">' + shown.map(stockRow).join('') + '</div>' + moreHtml('stock', shown.length, list.length);
  return h;
 }

 function marketCard(it) {
  var u = urlsFor(it), jq = jpItem(it) || it.jp_query || '';
  var priceBox;
  if (it.mc_mid !== null && it.mc_mid !== undefined) {
   var alt = S.currency === 'JPY' ? fmt(it.mc_mid) + '원' : '≈¥' + fmt(it.mc_mid / rate());
   priceBox = '<div class="price-box">' +
    '<div class="mid-row"><span class="mid-label">메루카리 중간가 <span style="font-weight:600;color:var(--F)">(판매중·판매완료 중간)</span></span>' +
    '<span class="mid-val">' + toMid(it.mc_mid) + '<small>' + alt + '</small></span></div>' +
    '<div class="sub-prices">' +
     '<span>판매중 <b>' + toMid(it.mc_sale_med) + '</b>' + (it.mc_sale_n ? ' <em>n=' + it.mc_sale_n + '</em>' : '') + '</span>' +
     '<span>판매완료 <b>' + toMid(it.mc_sold_med) + '</b>' + (it.mc_sold_n ? ' <em>n=' + it.mc_sold_n + '</em>' : '') + '</span>' +
    '</div>' +
    '<div class="date-line">시세 확인일 ' + dotDate(it.mc_date) + '</div>' +
   '</div>';
  } else {
   priceBox = '<div class="price-box"><div class="nomc">메루카리 시세 데이터가 없는 상품입니다. 아래 일본 4곳에서 직접 검색해 보세요.</div></div>';
  }
  var meta = [it.series, it.brand].filter(Boolean).join(' · ') || '—';
  return '<article class="mcard" data-id="' + esc(it.id) + '">' +
   '<div class="mcard-head">' + thumbHtml(it, 56) +
    '<div class="mcard-info">' +
     '<div class="mcard-top"><span class="badge" data-cat="' + esc(it.category) + '">' + esc(it.category) + '</span><span class="code">' + esc(it.id) + '</span></div>' +
     '<h3 class="mcard-name">' + esc(it.name) + '</h3>' +
     '<div class="mcard-meta">' + esc(meta) + '</div>' +
    '</div>' +
   '</div>' + priceBox +
   '<div class="kw-line"><span class="kw-text" title="전체명: ' + esc(it.jp_query) + '">🇯🇵 ' + esc(jq || '—') + '</span>' +
    '<button type="button" class="copy-btn" data-copy="' + esc(jq) + '">복사</button></div>' +
   '<div class="acts">' + platformLinks(u) + '</div>' +
  '</article>';
 }
 function marketListHtml() {
  var list = marketList(), shown = list.slice(0, pgLim('market'));
  var h = '<div class="result-line"><span><b>' + fmt(list.length) + '</b>종 중 <b>' + fmt(shown.length) + '</b>종 표시</span><span>카드를 누르면 상세 · 4곳 링크는 바로 열림</span>' + resetBtn('market') + '</div>';
  if (!list.length) {
   return h + '<div class="state-box"><b>조건에 맞는 상품이 없습니다</b><span>검색어나 필터를 바꿔 보세요.</span></div>';
  }
  h += '<div class="mgrid">' + shown.map(marketCard).join('') + '</div>' + moreHtml('market', shown.length, list.length);
  return h;
 }

 function kujiCard(it) {
  var u = urlsFor(it), jq = jpItem(it) || it.jp_query || '';
  var tot = it.gj_stock + it.sd_stock;
  var dparts = [];
  if (it.release_date) dparts.push('발매 ' + fmtRelease(it.release_date));
  if (it.mc_date) dparts.push('시세 ' + shortDate(it.mc_date) + ' 확인');
  var hasMid = !(it.mc_mid === null || it.mc_mid === undefined);
  var midHtml = hasMid
   ? '<div class="kmid"><small>메루카리 중간가</small><b>' + toMid(it.mc_mid) + '</b><em>' + shortDate(it.mc_date) + '</em></div>'
   : '<div class="kmid"><small>메루카리 중간가</small><b style="color:var(--F);font-size:12px">시세 없음</b><em></em></div>';
  return '<article class="kcard" data-id="' + esc(it.id) + '">' +
   '<div class="kthumb-wrap">' + thumbHtml(it, 86) + '<span class="tier ' + tierClass(it.kuji_tier) + '">' + esc(it.kuji_tier || '기타') + '</span></div>' +
   '<div class="kcard-body">' +
    '<div class="kset">' + esc(it.kuji_set || it.series || '') + '</div>' +
    '<h3 class="kname">' + esc(it.name) + '</h3>' +
    '<div class="kstock"><span>국전 <b>' + fmt(it.gj_stock) + '</b></span><span>신도림 <b>' + fmt(it.sd_stock) + '</b></span> ' + stt(tot) + '</div>' +
    '<div class="kprice">국전 <b>' + toMoney(it.gj_price) + '</b> · 신도림 <b>' + toMoney(it.sd_price) + '</b></div>' +
    midHtml +
    (dparts.length ? '<div class="date-line">' + esc(dparts.join(' · ')) + '</div>' : '') +
    '<div class="kacts">' + platformLinks(u) + '</div>' +
    '<div class="kkw"><span class="kw-text" title="전체명: ' + esc(it.jp_query) + '">🇯🇵 ' + esc(jq) + '</span>' +
     '<button type="button" class="copy-btn" data-copy="' + esc(jq) + '">복사</button></div>' +
   '</div>' +
  '</article>';
 }
 function kujiListHtml() {
  var list = kujiFiltered(), f = S.kuji, cap = pgLim('kuji');
  var total = 0;
  S.items.forEach(function (it) { if (it.category === '제일복권') total++; });
  var h = '<div class="result-line"><span><b>' + fmt(list.length) + '</b>종 표시 <span style="color:var(--F)">· 제일복권 전체 ' + fmt(total) + '종</span></span><span>' +
   (f.work === '전체' ? '작품별 아카이브' : '작품: ' + esc(f.work)) + '</span>' + resetBtn('kuji') + '</div>';
  if (!list.length) {
   return h + '<div class="state-box"><b>조건에 맞는 제일복권 상품이 없습니다</b><span>검색어나 필터를 바꿔 보세요.</span></div>';
  }
  if (f.sort === 'work') {
   var works = kujiWorks(), order = {};
   works.forEach(function (w, i) { order[w.work] = i; });
   var groups = {}, keys = [];
   list.forEach(function (it) {
    var w = it.series || '기타';
    if (!groups[w]) { groups[w] = []; keys.push(w); }
    groups[w].push(it);
   });
   keys.sort(function (a, b) {
    var x = order[a] === undefined ? 999 : order[a], y = order[b] === undefined ? 999 : order[b];
    return x - y;
   });
   var shownN = 0;
   keys.forEach(function (w) {
    if (shownN >= cap) return;
    var g = groups[w];
    g.sort(function (a, b) {
     var t = tierRank(a.kuji_tier) - tierRank(b.kuji_tier);
     if (t) return t;
     return String(a.id) < String(b.id) ? 1 : -1;
    });
    var inS = 0, mcN = 0;
    g.forEach(function (it) { if (it.gj_stock + it.sd_stock > 0) inS++; if (it.mc_mid !== null && it.mc_mid !== undefined) mcN++; });
    var sg = g.slice(0, cap - shownN); shownN += sg.length;
    h += '<section class="kseries"><div class="kseries-head"><h2>' + esc(w) + '</h2>' +
     '<span class="cnt"><b>' + fmt(g.length) + '</b>종</span>' +
     '<span class="cnt">재고 있음 <b>' + fmt(inS) + '</b></span>' +
     '<span class="cnt">시세 <b>' + fmt(mcN) + '</b></span></div>' +
     '<div class="kgrid">' + sg.map(kujiCard).join('') + '</div></section>';
   });
   h += moreHtml('kuji', shownN, list.length);
  } else {
   var shown = list.slice(0, cap);
   h += '<div class="kgrid">' + shown.map(kujiCard).join('') + '</div>' + moreHtml('kuji', shown.length, list.length);
  }
  return h;
 }

 /* ------------------------------------------------------------------ kuji releases (1kuji.com) */
 function pad2(n) { return (n < 10 ? '0' : '') + n; }
 function todayIso() {
  var d = new Date();
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
 }
 function dayDiff(iso) {
  if (!iso) return null;
  var p = String(iso).split('-');
  if (p.length !== 3) return null;
  var t = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  var n = new Date();
  var a = new Date(n.getFullYear(), n.getMonth(), n.getDate());
  return Math.round((t.getTime() - a.getTime()) / 86400000);
 }
 function dateWithDay(iso) {
  if (!iso) return '';
  var p = String(iso).split('-');
  if (p.length !== 3) return String(iso);
  var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
  var wd = ['일', '월', '화', '수', '목', '금', '토'][d.getDay()];
  return p[0] + '.' + p[1] + '.' + p[2] + ' (' + wd + ')';
 }
 function relState(it) {
  if (it.release_date) return dayDiff(it.release_date) > 0 ? 'upcoming' : 'recent';
  if (it.online_date) return dayDiff(it.online_date) > 0 ? 'upcoming' : 'recent';
  var tm = todayIso().slice(0, 7), rm = String(it.release_month || '');
  if (rm && tm) return rm > tm ? 'upcoming' : 'recent';
  return 'recent';
 }
 function relBadges(it) {
  var h = '';
  if (it.release_date) {
   var d = dayDiff(it.release_date);
   h += d > 0 ? '<span class="dbadge wait">D-' + d + '</span>' : '<span class="dbadge done">발매됨</span>';
  } else if (it.online_date) {
   var od = dayDiff(it.online_date);
   h += od > 0 ? '<span class="dbadge wait">D-' + od + '</span>' : '<span class="dbadge online">온라인</span>';
  } else {
   h += relState(it) === 'upcoming' ? '<span class="dbadge tbd">발매 예정</span>' : '<span class="dbadge done">발매됨</span>';
  }
  if (it.release_date && it.online_sale && it.online_date && dayDiff(it.online_date) <= 0 && dayDiff(it.release_date) > 0) {
   h += '<span class="dbadge online">온라인 판매중</span>';
  }
  if (it.kind === 'mini') h += '<span class="dbadge mini">미니 쿠지</span>';
  if (it.is_resale) h += '<span class="dbadge resale">재판매</span>';
  return h;
 }
 /* 제일복권·경품 발매 정가 — 환율로 곱한 가짜 원화 금지.
   price_krw/meta.kr_price 가 있으면 최우선, 없으면 반다이남코코리아 국내 정가표(wakuwaku.app/kr × 1kuji.com 교차 검증)로 환산하고 ¥1,000 초과 특수 고가판은 엔화만 */
 function relKrw(it) {
  var m = it.meta || {}, k = Number(it.price_krw || m.kr_price || m.price_krw);
  if (k > 0) return k;
  var y = Number(it.price_yen || 0);
  if (!(y > 0) || y > 1000) return 0;
  return y <= 680 ? 11000 : y <= 750 ? 12000 : y <= 800 ? 13000 : y <= 850 ? 14000 : y <= 900 ? 15000 : 16000;
 }
 function yenPrice(y, krw) {
  if (!y) return '—';
  return (krw > 0 ? fmt(krw) + '원 · ' : '') + '¥' + fmt(y);
 }
 function relUrls(it) {
  var e = encodeURIComponent(jpTitle(it.title) || String(it.title || '').trim());
  return {
   mc: 'https://jp.mercari.com/search?keyword=' + e,
   ya: 'https://auctions.yahoo.co.jp/search/search?p=' + e + '&ei=UTF-8',
   yf: 'https://paypayfleamarket.yahoo.co.jp/search/' + e,
   rk: 'https://search.rakuten.co.jp/search/mall/' + e + '/'
  };
 }
 function relPrizeQuery(it, p) {
  return 'https://jp.mercari.com/search?keyword=' + encodeURIComponent(jpSim(it.title, p.n, p.t));
 }
 function relPrizeKo(p) { return p.name_ko || p.n || ''; }
 function relTierKo(p) { return p.t_ko || p.t || '상'; }
 function relPrizeImgs(p) {
  if (p.img_urls && p.img_urls.length) return p.img_urls;
  return p.img_url ? [p.img_url] : [];
 }
 function relPrizeText(it) {
  var pz = (it.prizes && it.prizes.length) ? it.prizes : [];
  return pz.map(function (p) { return (p.t || '') + ' ' + (p.t_ko || '') + ' ' + (p.n || '') + ' ' + (p.name_ko || ''); }).join(' ');
 }
 function relWork(it) { return String(it.work_ko || it.ip_ko || (it.title_ko || it.title) || '').trim(); }
 function relYear(it) {
  var d = String(it.release_date || it.online_date || it.release_month || '');
  return /^\d{4}/.test(d) ? d.slice(0, 4) : '';
 }
 function relMonth(it) {
  var d = String(it.release_date || it.online_date || it.release_month || '');
  var m = d.match(/^(\d{4})-(\d{2})/);
  return m ? (m[1] + '-' + m[2]) : '0000-00';
 }
 function relHay(it) {
  return [it.id, it.title, it.title_ko || '', it.work_ko || '', it.ip_ko || '', it.category || '', it.stores || '', it.release_label || '', relPrizeText(it)].join(' ');
 }
 function relMatch(it, q) { return matchText(relHay(it), q); }
 var IP_CLS = ['전체', '작품·IP', '캐릭터·마스코트', '브랜드·콜라보', '오리지널·기획'];
 var IP_CHAR = ['산리오','치이카와','스누피','디즈니','리락쿠마','포켓몬','커비','동물의 숲','미피','스밋코','쿠로미','마이멜로디','시나모롤','포차코','헬로키티','짱구','도라에몽','톰과 제리','스폰지밥','곰돌이 푸','무민','프리큐어','케로로','마리오','스플래툰','다마고치','tamagotchi','mofusand'];
 var IP_BRAND = ['로손','세븐일레븐','세븐-일레븐','패밀리마트','맥도날드','스타벅스','콜라보','카페','그린 애플','green apple','유니클로','다이소','스니커','나이키','아디다스','편의점'];
 var IP_ORIG = ['기획','오리지널','오리지날','미니어처','스위츠','스위트','디저트','음식','동물','고양이','강아지','토끼','판다','햄스터','잡화','문구','생활','인테리어','굿즈','일러스트','푸드','스낵','과자','마스코트'];
 function ipClass(s) {
  s = String(s || '').toLowerCase();
  var L = [IP_CHAR, IP_BRAND, IP_ORIG], R = ['캐릭터·마스코트', '브랜드·콜라보', '오리지널·기획'];
  for (var k = 0; k < 3; k++) for (var i = 0; i < L[k].length; i++) if (s.indexOf(L[k][i].toLowerCase()) >= 0) return R[k];
  return '작품·IP';
 }
 function relCls(it) { return ipClass([it.work_ko, it.ip_ko, it.title_ko, it.title].join(' ')); }
 function pzCls(it) { return ipClass([it.work_ko, it.title_ko, it.chars_ko, it.line, it.maker_ko].join(' ')); }
 function relBaseFiltered(skip) {
  var f = S.rel;
  skip = skip || '';
  return (S.releases || []).filter(function (it) {
   if (f.status === '발매 예정' && relState(it) !== 'upcoming') return false;
   if (f.status === '최근 발매' && relState(it) !== 'recent') return false;
   if (f.sale === '오프라인' && !it.shop_sale) return false;
   if (f.sale === '온라인' && !it.online_sale) return false;
   if (f.cls !== '전체' && relCls(it) !== f.cls) return false;
   if (skip.indexOf('year') < 0 && f.year !== '전체' && relYear(it) !== f.year) return false;
   if (skip.indexOf('month') < 0 && f.month !== '전체' && relMonth(it) !== f.month) return false;
   if (skip.indexOf('work') < 0 && f.work !== '전체' && relWork(it) !== f.work) return false;
   return relMatch(it, f.q);
  });
 }
 /* 최신 발매일순 정렬 키 — relMonth 와 같은 기준(release_date > online_date > release_month).
  날짜 없이 월만 있는 항목은 'YYYY-MM-00'(같은 달의 날짜 있는 항목 뒤), 날짜 자체가 없으면 ''(맨 뒤). */
 /* 최신 발매일순 정렬 키 — relMonth 와 같은 기준(release_date > online_date > release_month).
  날짜 없이 월만 있는 항목은 'YYYY-MM-00'(같은 달의 날짜 있는 항목 뒤), 날짜 자체가 없으면 ''(맨 뒤). */
 function relDateKey(it) {
  if (it.release_date) return String(it.release_date);
  if (it.online_date) return String(it.online_date);
  var m = String(it.release_month || '');
  return /^\d{4}-\d{2}$/.test(m) ? m + '-00' : '';
 }
 /* 내림차순(최신 먼저) · 날짜 없는 항목은 항상 뒤 */
 function relDateDesc(a, b) {
  var x = relDateKey(a), y = relDateKey(b);
  if (x === y) return 0;
  if (!x) return 1;
  if (!y) return -1;
  return x < y ? 1 : -1;
 }
 function releasesFiltered() {
  return relBaseFiltered('').sort(function (a, b) {
   var d = relDateDesc(a, b);
   if (d !== 0) return d;
   return String(a.id) < String(b.id) ? -1 : (String(a.id) > String(b.id) ? 1 : 0);
  });
 }
 function relImgHtml(url, cls, alt) {
  return '<img class="relimg ' + (cls || '') + '" src="' + esc(url) + '" alt="' + esc(alt || '') + '" loading="lazy" decoding="async" referrerpolicy="no-referrer">';
 }
 function phImgSvg() {
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>';
 }
 function relDateRows(it) {
  var dateRow = '';
  if (it.release_date) dateRow += '<span class="rd"><small>점포 발매</small><b>' + dateWithDay(it.release_date) + '</b></span>';
  else if (it.release_label && it.release_month && /^\d{4}-\d{2}/.test(String(it.release_month))) dateRow += '<span class="rd"><small>점포 발매</small><b>' + esc(pzMonthLabel(String(it.release_month).slice(0, 7)) + (/[上中下]旬/.test(it.release_label) ? ' ' + (it.release_label.indexOf('上旬') >= 0 ? '상순' : it.release_label.indexOf('中旬') >= 0 ? '중순' : '하순') : '') + ' 발매') + '</b></span>';
  else if (it.release_label) dateRow += '<span class="rd"><small>점포 발매</small><b>' + esc(it.release_label) + '</b></span>';
  else if (it.shop_sale) dateRow += '<span class="rd"><small>점포 발매</small><b>' + esc(pzMonthLabel(String(it.release_month || '').slice(0, 7))) + ' 발매</b></span>';
  else dateRow += '<span class="rd"><small>점포 판매</small><b>온라인 판매 전용</b></span>';
  if (it.online_sale) {
   if (it.online_date) dateRow += '<span class="rd"><small>온라인 판매</small><b>' + dateWithDay(it.online_date) + '</b></span>';
   else if (it.online_label) dateRow += '<span class="rd"><small>온라인 판매</small><b>' + esc(it.online_label) + '</b></span>';
  }
  return dateRow;
 }
 /* 연도별·작품별 공용 컴팩트 카드 (썸네일 + 날짜/D-N + 제목 + 한 줄 정보) */
 function yCardHtml(kind, it) {
  var isRel = kind === 'rel', pz = isRel ? (it.prizes || []).length : 0;
  var title = isRel ? (it.title_ko || it.title) : (it.title_ko || it.title_ja);
  var meta = isRel
   ? ((pz ? '경품 ' + fmt(pz) + '종' : '라인업 미공개') + (it.price_yen ? ' · 1회 ' + yenPrice(it.price_yen, relKrw(it)) : ''))
   : esc([it.maker_ko || it.maker || '', pzSizeText(it), pzKindText(it)].filter(Boolean).join(' · '));
  var d = dateOf(kind, it);
  var lbl = d ? dotDate(d) : (isRel ? (relMonth(it) !== '0000-00' ? pzMonthLabel(relMonth(it)) : '일정 미정') : (pzMonthStr(it) ? pzMonthLabel(pzMonthStr(it)) : '일정 미정'));
  return '<button type="button" class="ycard"' + (isRel ? ' data-act="rel-open" data-relid="' + esc(it.id) + '"' : ' data-act="pz-open" data-pzid="' + esc(it.id) + '"') + '>' +
   '<span class="ycov">' + (it.cover_url ? '<img src="' + esc(it.cover_url) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">' : '<span class="ycov-ph" aria-hidden="true">' + phImgSvg() + '</span>') + '</span>' +
   '<span class="ymeta"><span class="ydate">' + esc(lbl) + '</span>' + (isRel ? relBadges(it) : pzBadge(it)) + '</span>' +
   '<b class="ytitle">' + esc(title) + '</b><span class="ymeta2">' + meta + '</span></button>';
 }
 function yearListOf(kind) {
  var seen = {}, out = [];
  (kind === 'rel' ? (S.releases || []) : (S.prizes || [])).forEach(function (it) {
   var y = yearItemYear(kind, it);
   if (y && !seen[y]) { seen[y] = 1; out.push(y); }
  });
  return out.sort().reverse();
 }
 function curYear(kind) {
  var f = kind === 'rel' ? S.rel : S.prize;
  return f.year !== '전체' ? f.year : (yearListOf(kind)[0] || '');
 }
 function yearItemYear(kind, it) { return kind === 'rel' ? relYear(it) : pzYearStr(it); }
 function yearItemMonth(kind, it) { return kind === 'rel' ? relMonth(it) : pzMonthKey(it); }
 function yearBase(kind, skip) { return kind === 'rel' ? relBaseFiltered(skip) : pzItems(skip); }
 /* ---------- 연도별 뷰: < 2027년 ▾ > + 월 탭 + 카드 (검색은 상단 고정 검색바 하나) ---------- */
 function yearViewHtml(kind) {
  var f = kind === 'rel' ? S.rel : S.prize, ys = yearListOf(kind), vy = curYear(kind);
  var yl = yearBase(kind, 'year,month').filter(function (it) { return yearItemYear(kind, it) === vy; });
  var mcnt = {};
  yl.forEach(function (it) { var m = yearItemMonth(kind, it); mcnt[m] = (mcnt[m] || 0) + 1; });
  var list = (f.month === '전체' ? yl : yl.filter(function (it) { return yearItemMonth(kind, it) === f.month; })).sort(function (a, b) {
   var ka = dateOf(kind, a) || ((yearItemMonth(kind, a) || '0000-00') + '-00'), kb = dateOf(kind, b) || ((yearItemMonth(kind, b) || '0000-00') + '-00');
   if (ka !== kb) return ka < kb ? 1 : -1;
   return String(a.id) < String(b.id) ? -1 : 1;
  });
  var k2 = kind === 'rel' ? 'rel' : 'pz';
  var tabs = '<button type="button" class="mtab' + (f.month === '전체' ? ' on' : '') + '" data-fkind="' + k2 + '-month" data-fval="전체">전체</button>';
  for (var m = 12; m >= 1; m--) {
   var key = vy + '-' + pad2(m), n = mcnt[key] || 0;
   tabs += '<button type="button" class="mtab' + (f.month === key ? ' on' : '') + (n ? '' : ' dim') + '"' + (n ? '' : ' disabled aria-disabled="true"') + ' data-fkind="' + k2 + '-month" data-fval="' + key + '">' + m + '월' + (n ? ' <small>' + fmt(n) + '</small>' : '') + '</button>';
  }
  var h = '<section class="yview" aria-label="연도별 보기"><div class="yhead">' +
   '<div class="ynav"><button type="button" data-act="year-step" data-k="' + kind + '" data-d="-1" aria-label="이전 연도">‹</button>' +
    '<select class="ysel" data-select="' + k2 + '-year" aria-label="연도 선택">' + ys.map(function (y) { return '<option value="' + y + '"' + (y === vy ? ' selected' : '') + '>' + y + '년</option>'; }).join('') + '</select>' +
    '<button type="button" data-act="year-step" data-k="' + kind + '" data-d="1" aria-label="다음 연도">›</button></div>' +
   '</div>' +
   '<div class="ymonths" role="group" aria-label="월 선택">' + tabs + '</div>' +
   '<div class="ybody"><h3 class="ycnt">' + (f.month === '전체' ? '전체' : Number(f.month.slice(5, 7)) + '월') + ' <em>' + fmt(list.length) + '개</em></h3>';
  var cap = pgLim(kind), shown = list.slice(0, cap);
  h += list.length ? '<div class="ygrid">' + shown.map(function (it) { return yCardHtml(kind, it); }).join('') + '</div>' + moreHtml(kind, shown.length, list.length)
   : '<div class="state-box"><b>이 조건에 맞는 발매작이 없습니다</b><span>다른 연도·월을 고르거나 검색어를 바꿔 보세요.</span></div>';
  return h + '</div></section>';
 }
 /* ---------- 작품별 뷰: 작품 카드 그리드 → 클릭 시 그 작품의 모든 발매작 ---------- */
 function workGroups(kind, list) {
  if (kind === 'prize') return pzWorks(list);
  var map = {}, out = [];
  list.forEach(function (it) {
   var w = relWork(it) || '기타', g = map[w];
   if (!g) { g = map[w] = { work: w, items: [], latest: '', cover: '', coverKey: '' }; out.push(g); }
   g.items.push(it);
   var mo = relMonth(it); if (mo !== '0000-00' && mo > g.latest) g.latest = mo;
   if (it.cover_url) { var ck = relDateKey(it) || ''; if (!g.cover || ck >= g.coverKey) { g.cover = it.cover_url; g.coverKey = ck; } }
  });
  out.sort(function (a, b) { return (b.items.length - a.items.length) || a.work.localeCompare(b.work, 'ko'); });
  return out;
 }
 function workCardHtml(kind, g) {
  return '<button type="button" class="ipcard" data-fkind="' + (kind === 'rel' ? 'rel' : 'pz') + '-work" data-fval="' + esc(g.work) + '" aria-label="' + esc(g.work) + ' ' + fmt(g.items.length) + '종 모아 보기">' +
   '<span class="ipcov' + (g.cover ? '' : ' imgfail') + '">' + (g.cover ? '<img class="ipcov-img" src="' + esc(g.cover) + '" alt="' + esc(g.work) + '" loading="lazy" decoding="async" referrerpolicy="no-referrer">' : '') +
    '<span class="ipcov-ph" aria-hidden="true">' + phImgSvg() + '<em>공식 이미지 준비 중</em></span>' +
    '<span class="ipcnt">' + fmt(g.items.length) + '종</span></span>' +
   '<span class="ipbody"><span class="ipname">' + esc(g.work) + '</span>' +
    '<span class="ipmeta">' + (g.latest ? '최근 ' + esc(pzMonthLabel(g.latest)) : '발매월 미정') + '</span>' + (kind === 'prize' ? pzMkDistHtml(g, 2) : '') + '</span></button>';
 }
 var POP_ORDER = ['원피스', '드래곤볼', '나루토', '귀멸의 칼날', '주술회전', '나의 히어로 아카데미아', '에반게리온', '포켓몬', '하이큐!!', 'Re:제로', 'SPY×FAMILY', '홀로라이브', '죠죠의 기묘한 모험', '체인소 맨', '장송의 프리렌', '진격의 거인', '명탐정 코난', '헌터×헌터', '기동전사 건담', '마법소녀 마도카☆마기카', '우마무스메 프리티 더비', '러브라이브', '아이돌마스터', '짱구는 못말려', '세일러문', '디즈니'];
 var POP_N = 16, POP_PAGE = 8;
 /* 주요 작품 — 인기 작품 우선순위(실제 데이터에 있는 작품만) + 나머지는 종수 많은 작품으로 채움 */
 function popWorks(kind, groups) {
  var used = {}, out = [], i, k;
  for (i = 0; i < POP_ORDER.length && out.length < POP_N; i++) {
   var kw = POP_ORDER[i].toLowerCase(), pick = null;
   for (k = 0; k < groups.length; k++) {
    var w = groups[k].work, wl = w.toLowerCase();
    if (used[w]) continue;
    if (wl === kw) { pick = groups[k]; break; }
    if (!pick && wl.indexOf(kw) >= 0) pick = groups[k];
   }
   if (pick) { used[pick.work] = 1; out.push(pick); }
  }
  for (k = 0; k < groups.length && out.length < POP_N; k++) if (!used[groups[k].work]) { used[groups[k].work] = 1; out.push(groups[k]); }
  return out;
 }
 function popCardHtml(kind, g) {
  return '<button type="button" class="popcard" data-fkind="' + (kind === 'rel' ? 'rel' : 'pz') + '-work" data-fval="' + esc(g.work) + '" aria-label="' + esc(g.work) + ' ' + fmt(g.items.length) + '종 모아 보기">' +
   '<span class="popcov' + (g.cover ? '' : ' imgfail') + '">' + (g.cover ? '<img class="popcov-img" src="' + esc(g.cover) + '" alt="' + esc(g.work) + '" loading="lazy" decoding="async" referrerpolicy="no-referrer">' : '') +
    '<span class="popcov-ph" aria-hidden="true">' + phImgSvg() + '</span><span class="popcnt">' + fmt(g.items.length) + '종</span></span>' +
   '<b class="popname">' + esc(g.work) + '</b>' +
   '<span class="popmeta"><b>' + fmt(g.items.length) + '종</b>' + (g.latest ? ' · 최근 ' + esc(pzMonthLabel(g.latest)) : '') + '</span></button>';
 }
 function popSectionHtml(kind, groups) {
  var pops = popWorks(kind, groups);
  if (!pops.length) return '';
  var kk = kind === 'rel' ? 'rel' : 'prize', f = kind === 'rel' ? S.rel : S.prize;
  var pages = Math.max(1, Math.ceil(pops.length / POP_PAGE)), p = Math.min(Math.max(0, f.pop || 0), pages - 1);
  var shown = pops.slice(p * POP_PAGE, p * POP_PAGE + POP_PAGE);
  return '<section class="pops" aria-label="주요 작품"><div class="pops-h"><h2>⭐ 주요 작품</h2><span class="pops-sub">인기 작품을 큰 카드로 먼저 만나 보세요 · 카드를 누르면 그 작품만 모아 봅니다</span>' +
   (pages > 1 ? '<div class="popnav"><button type="button" data-act="pop-go" data-k="' + kk + '" data-d="-1" aria-label="이전 주요 작품"' + (p <= 0 ? ' disabled' : '') + '>‹</button><b>' + (p + 1) + ' / ' + pages + '</b><button type="button" data-act="pop-go" data-k="' + kk + '" data-d="1" aria-label="다음 주요 작품"' + (p >= pages - 1 ? ' disabled' : '') + '>›</button></div>' : '') +
   '</div><div class="popgrid">' + shown.map(function (g) { return popCardHtml(kind, g); }).join('') + '</div></section>';
 }
 function workViewHtml(kind) {
  var f = kind === 'rel' ? S.rel : S.prize, list = kind === 'rel' ? releasesFiltered() : prizesFiltered();
  if (f.work !== '전체') {
   var g = workGroups(kind, list)[0] || { cover: '', latest: '' };
   var h = '<div class="iphead"><button type="button" class="ipback" data-fkind="' + (kind === 'rel' ? 'rel' : 'pz') + '-work" data-fval="전체">← 전체 작품 보기</button>' +
    '<div class="iphero"><span class="iphero-cov' + (g.cover ? '' : ' imgfail') + '">' + (g.cover ? '<img class="iphero-img" src="' + esc(g.cover) + '" alt="' + esc(g.work || f.work) + '" loading="lazy" decoding="async" referrerpolicy="no-referrer">' : '') + '<span class="ipcov-ph" aria-hidden="true">' + phImgSvg() + '</span></span>' +
    '<div class="iphero-txt"><div class="iphero-name"><h2>' + esc(f.work) + '</h2></div><div class="iphero-meta"><b>' + fmt(list.length) + '종</b>' + (g.latest ? ' · 최근 ' + esc(pzMonthLabel(g.latest)) : '') + '</div></div></div></div>';
   if (!list.length) return h + '<div class="state-box"><b>조건에 맞는 발매작이 없습니다</b><span>검색어를 바꿔 보세요.</span></div>';
   var cap = pgLim(kind), shown = list.slice(0, cap);
   return h + '<div class="ygrid">' + shown.map(function (it) { return yCardHtml(kind, it); }).join('') + '</div>' + moreHtml(kind, shown.length, list.length);
  }
  var groups = workGroups(kind, list), cap = pgLim(kind), shown = groups.slice(0, cap);
  var rh = '<div class="result-line"><span><b>' + fmt(groups.length) + '</b>개 작품 · <b>' + fmt(list.length) + '</b>종 표시 <span style="color:var(--F)">· 작품 카드를 누르면 그 작품만 모아 봅니다</span></span>' + resetBtn(kind) + '</div>';
  if (!groups.length) return rh + '<div class="state-box"><b>조건에 맞는 작품이 없습니다</b><span>검색어나 다른 보기를 바꿔 보세요.</span></div>';
  return popSectionHtml(kind, groups) + rh + '<div class="ipgrid">' + shown.map(function (g) { return workCardHtml(kind, g); }).join('') + '</div>' + moreHtml(kind, shown.length, groups.length);
 }
 function listAreaHtml(kind) {
  var m = (kind === 'rel' ? S.rel : S.prize).mode;
  if (m === 'cal') return calAreaHtml(kind);
  if (m === 'work') return workViewHtml(kind);
  return yearViewHtml(kind);
 }
 function releasesViewHtml() {
  var all = S.releases || [];
  var up = 0, rec = 0, fetched = '', pzN = 0, pzTotal = 0;
  all.forEach(function (it) {
   if (relState(it) === 'upcoming') up++; else rec++;
   if (it.fetched_at && String(it.fetched_at) > fetched) fetched = String(it.fetched_at);
   if (it.prizes && it.prizes.length) { pzN++; pzTotal += it.prizes.length; }
  });
  var main = '<div class="vhead"><div><h1>🎟️ 제일복권 발매·예정 라인업</h1>' +
   '<div class="vhead-sub">일본 공식 1kuji.com의 최근 발매·발매 예정 라인업을 연도별·작품별로 정리해 봅니다. 오른쪽 달력에서 날짜를 누르면 그날의 큰 캘린더가 열립니다.</div>' +
   '<div class="meta-line">공식 1kuji.com 발매 메타데이터 ' + fmt(all.length) + '종' + (fetched ? ' · 수집 ' + esc(dotDate(fetched)) : '') + ' · 환율 1¥ = ' + rate() + '원</div></div></div>';
  main += '<div class="stat-row">' +
   stat('라인업 전체', fmt(all.length) + '종', 'orange') +
   stat('발매 예정', fmt(up) + '종', 'teal') +
   stat('최근 발매', fmt(rec) + '종', 'blue') +
   stat('상 구성 공개', fmt(pzN) + '종 · ' + fmt(pzTotal) + '상', '') +
  '</div>';
  if (S.releasesMissing || !all.length) {
   return main + '<div class="notice-banner"><b>발매·예정 라인업 데이터가 아직 DB에 없습니다</b>' +
    '<span>Supabase SQL Editor에서 <code>supabase/kuji_releases.sql</code> 파일 전체를 한 번 실행하면 공식 1kuji.com 라인업이 여기에 표시됩니다. 보유·시세 아카이브 탭은 그대로 사용할 수 있습니다.</span></div>';
  }
  main += relBarHtml('rel');
  main += '<div id="listArea">' + listAreaHtml('rel') + '</div>';
  return '<div class="relwrap"><div class="relmain">' + main + '</div>' + sideHtml('rel') + '</div>';
 }
 /* ------ release prize modal + lightbox ------ */
 function findRelease(id) {
  for (var i = 0; i < (S.releases || []).length; i++) if (S.releases[i].id === id) return S.releases[i];
  return null;
 }
 function relPrizeCardHtml(it, p, idx) {
  var imgs = relPrizeImgs(p);
  var hasImg = !!p.img_url;
  var imgEl = hasImg
   ? '<button type="button" class="pzimg" data-act="rel-lightbox" data-pi="' + idx + '" data-ii="0" aria-label="' + esc(relPrizeKo(p)) + ' 이미지 크게 보기">' +
     relImgHtml(p.img_url, 'pz-img', relPrizeKo(p)) +
     '<span class="pz-zoom">⤢ 크게 보기</span></button>'
   : '<span class="pzimg pz-ph" aria-hidden="true">' + phImgSvg() + '</span>';
  return '<article class="pzcard' + (hasImg ? '' : ' imgfail') + '">' +
   '<div class="pzimgwrap">' + imgEl +
    '<span class="pz-tier">' + esc(relTierKo(p)) + '</span>' +
    (imgs.length > 1 ? '<span class="pz-multi">사진 ' + imgs.length + '장</span>' : '') +
   '</div>' +
   '<div class="pzbody">' +
    '<div class="pzname-ko">' + esc(relPrizeKo(p)) + '</div>' +
    '<div class="pzname-ja">' + esc(p.n || '') + '</div>' +
    '<a class="go mc pz-go" href="' + esc(relPrizeQuery(it, p)) + '" title="' + esc(jpSim(it.title, p.n, p.t)) + '" target="_blank" rel="noopener noreferrer">메루카리 검색</a>' +
   '</div>' +
  '</article>';
 }
 function relModalHtml(it) {
  var pz = (it.prizes && it.prizes.length) ? it.prizes : [];
  var u = relUrls(it);
  var lastT = pz.length ? relTierKo(pz[pz.length - 1]) : '';
  var partial = pz.length > 0 && lastT.indexOf('라스트') !== 0;
  var body;
  if (pz.length) {
   body = '<div class="pzgrid">' + pz.map(function (p, i) { return relPrizeCardHtml(it, p, i); }).join('') + '</div>' +
    (partial ? '<div class="rm-note">※ 공식 페이지에 현재 공개된 상만 표시합니다. 나머지 상은 추후 공개됩니다.</div>' : '');
  } else {
   body = '<div class="rm-none"><b>아직 공식 페이지에 상품 이미지/구성이 공개되지 않았습니다</b>' +
    '<span>1kuji.com 공식 페이지에서 추후 공개됩니다. 아래 공식 페이지에서 확인해 보세요.</span>' +
    '<a class="go off" href="' + esc(it.official_url) + '" target="_blank" rel="noopener noreferrer">1kuji.com 공식 페이지 열기</a></div>';
  }
  return '<div class="rm-backdrop" data-act="rel-close-bg">' +
   '<section class="rmodal" role="dialog" aria-modal="true" aria-label="' + esc((it.title_ko || it.title) + ' 상 구성') + '">' +
    '<div class="rm-head">' +
     '<div class="rm-cover' + (it.cover_url ? '' : ' imgfail') + '">' +
      (it.cover_url ? relImgHtml(it.cover_url, 'rm-cover-img', it.title_ko || it.title) : '<span class="rcov-ph" aria-hidden="true">' + phImgSvg() + '</span>') +
     '</div>' +
     '<div class="rm-titlebox">' +
      '<div class="rbadges">' + relBadges(it) + '<span class="rip">' + esc(it.ip_ko || it.category || '') + '</span></div>' +
      '<h2 class="rm-title">' + esc(it.title_ko || it.title) + '</h2>' +
      '<div class="rm-title-ja">' + esc(it.title) + '</div>' +
      '<div class="rm-meta"><span class="rm-price">1회 정가 <b>' + yenPrice(it.price_yen, relKrw(it)) + '</b></span>' +
       '<span>상 구성 <b>' + (pz.length ? fmt(pz.length) + '종' : '미공개') + '</b></span>' +
       (it.double_chance ? '<em class="rm-dc">더블찬스</em>' : '') + '</div>' +
      '<div class="rdates">' + relDateRows(it) + '</div>' +
     '</div>' +
     '<button type="button" class="sheet-close rm-close" data-act="rel-close" aria-label="닫기">✕</button>' +
    '</div>' +
    '<div class="rm-links"><a class="go off" href="' + esc(it.official_url) + '" target="_blank" rel="noopener noreferrer">1kuji.com 공식 페이지</a>' +
     '<div class="acts">' + platformLinks(u) + '</div></div>' +
    '<div class="rm-body">' + body + '</div>' +
   '</section>' +
  '</div>';
 }
 function relLightboxHtml() {
  var lb = S.lb;
  if (!lb || !S.relOpen) return '';
  var it = findRelease(S.relOpen);
  if (!it) return '';
  var p = (it.prizes || [])[lb.pi];
  if (!p) return '';
  var imgs = relPrizeImgs(p);
  if (!imgs.length) return '';
  var ii = Math.max(0, Math.min(imgs.length - 1, lb.ii));
  var cap = relTierKo(p) + ' · ' + relPrizeKo(p);
  return '<div class="lb-backdrop" data-act="rel-lb-close-bg">' +
   '<div class="lb" role="dialog" aria-modal="true" aria-label="상품 이미지 확대">' +
    '<button type="button" class="sheet-close lb-close" data-act="rel-lb-close" aria-label="닫기">✕</button>' +
    (imgs.length > 1 ? '<button type="button" class="lb-nav lb-prev" data-act="rel-lb-step" data-d="-1" aria-label="이전 사진">‹</button>' : '') +
    '<img class="lb-img" src="' + esc(imgs[ii]) + '" alt="' + esc(relPrizeKo(p)) + '" loading="lazy" decoding="async" referrerpolicy="no-referrer">' +
    (imgs.length > 1 ? '<button type="button" class="lb-nav lb-next" data-act="rel-lb-step" data-d="1" aria-label="다음 사진">›</button>' : '') +
    '<div class="lb-cap"><b>' + esc(cap) + '</b><span>' + esc(p.n || '') + (imgs.length > 1 ? ' · ' + (ii + 1) + ' / ' + imgs.length : '') + '</span></div>' +
   '</div>' +
  '</div>';
 }
 function renderRelModal() {
  var root = $('relModalRoot');
  if (root) {
   var it = S.relOpen ? findRelease(S.relOpen) : null;
   root.innerHTML = it ? relModalHtml(it) : '';
  }
  if (S.relOpen || S.sheetId) document.body.style.overflow = 'hidden';
  else if (!S.lb) document.body.style.overflow = '';
 }
 function renderLightbox() {
  var root = $('lightboxRoot');
  if (root) root.innerHTML = S.lb ? relLightboxHtml() : '';
  if (S.lb || S.relOpen || S.sheetId) document.body.style.overflow = 'hidden';
  else document.body.style.overflow = '';
 }
 function openRelModal(id) {
  if (!findRelease(id)) return;
  S.relOpen = id;
  S.lb = null;
  renderRelModal();
  renderLightbox();
  var root = $('relModalRoot');
  var box = root ? root.querySelector('.rmodal') : null;
  if (box && box.scrollTo) { try { box.scrollTop = 0; } catch (e) {} }
 }
 function closeRelModal() {
  S.relOpen = null;
  S.lb = null;
  renderRelModal();
  renderLightbox();
 }
 function closeLightbox() {
  S.lb = null;
  renderLightbox();
 }
 function stepLightbox(d) {
  var lb = S.lb;
  if (!lb || !S.relOpen) return;
  var it = findRelease(S.relOpen);
  if (!it) return;
  var p = (it.prizes || [])[lb.pi];
  if (!p) return;
  var imgs = relPrizeImgs(p);
  if (!imgs.length) return;
  lb.ii = (lb.ii + d + imgs.length) % imgs.length;
  renderLightbox();
 }
 function onImgError(e) {
  var t = e.target;
  if (!t || t.tagName !== 'IMG') return;
  var box = t.closest ? t.closest('.rcov, .rm-cover, .pzimgwrap, .pzthumb, .pcov, .pm-cover, .ipcov, .iphero-cov') : null;
  if (box) box.classList.add('imgfail');
 }

 /* ------------------------------------------------------------------ prize releases (prizecal.com · 공식 메이커 상세) */
 var PZ_MAKERS = ['전체', '반프레스토', '세가', '타이토', '후류', '기타'];
 function pzDefault() {
  return { q: '', maker: '전체', cls: '전체', year: '전체', month: '전체', work: '전체', next: 0, mode: 'year', calAll: false, calDay: '', pop: 0 };
 }
 function pzMakerGroup(it) {
  var m = it.maker_ko || '';
  if (m === '반프레스토' || m === '세가' || m === '타이토' || m === '후류') return m;
  return '기타';
 }
 function pzWorkKey(it) { return it.work_ko || '기타'; }
 function pzMonthStr(it) {
  var m = String(it.release_month || '');
  if (!/^\d{4}-\d{2}$/.test(m) && it.release_date) m = String(it.release_date).slice(0, 7);
  return /^\d{4}-\d{2}$/.test(m) ? m : '';
 }
 function pzMonthKey(it) { return pzMonthStr(it) || '미정'; }
 function pzYearStr(it) { var m = pzMonthStr(it); return m ? m.slice(0, 4) : ''; }
 function pzMonthLabel(g) {
  if (g === '미정') return '발매월 미정';
  var p = String(g).split('-');
  return p[0] + '년 ' + Number(p[1]) + '월';
 }
 function pzState(it) {
  if (it.release_date) {
   var d = dayDiff(it.release_date);
   return d > 0 ? 'upcoming' : (d === 0 ? 'today' : 'done');
  }
  var tm = todayIso().slice(0, 7), rm = pzMonthStr(it);
  if (rm) return rm > tm ? 'upcoming' : (rm === tm ? 'month' : 'done');
  return 'done';
 }
 function pzBadge(it) {
  if (it.release_date) {
   var d = dayDiff(it.release_date);
   if (d > 0) return '<span class="dbadge wait">D-' + d + '</span>';
   if (d === 0) return '<span class="dbadge today">오늘</span>';
   return '<span class="dbadge done">발매됨</span>';
  }
  var st = pzState(it);
  if (st === 'upcoming') return '<span class="dbadge tbd">발매 예정</span>';
  if (st === 'month') return '<span class="dbadge online">이번 달</span>';
  return '<span class="dbadge done">발매됨</span>';
 }
 var PZ_SIZE_MAP = [
  ['\u5168\u9577', '전장'], ['\u6a2a\u5e45', '가로'], ['\u5965\u884c', '세로'],
  ['\u53f0\u5ea7\u542b\u3080', '대좌 포함'], ['\u4ed8\u5c5e\u54c1', '부속품'],
  ['\u751f\u85ac\u30bb\u30c3\u30c8', '생약 세트'], ['\u7c60', '바구니'],
  ['\u8db3\u5148\u304b\u3089\u9aea\u5148\u307e\u3067', '발끝부터 머리끝까지'],
  ['\u9aea\u5148\u304b\u3089\u5de6\u8db3\u5148\u307e\u3067', '머리끝부터 왼발끝까지'],
  ['\u9aea\u304b\u3089\u5de6\u8db3\u5148\u307e\u3067', '머리부터 왼발끝까지'],
  ['\u5c0f\u578b', '소형'], ['\u4e2d\u578b', '중형'], ['\u5927\u578b', '대형'], ['\u7d04', '약 ']
 ];
 function pzSizeText(it) {
  var s = String((it.meta && it.meta.size) || '');
  if (!s) return '';
  for (var i = 0; i < PZ_SIZE_MAP.length; i++) s = s.split(PZ_SIZE_MAP[i][0]).join(PZ_SIZE_MAP[i][1]);
  return s.replace(/\s+/g, ' ').trim();
 }
 function pzKindText(it) {
  var n = it.meta ? it.meta.kind_count_n : null;
  return n ? ('전 ' + n + '종') : '';
 }
 function pzHay(it) {
  var meta = it.meta || {};
  return [it.id, it.title_ko, it.title_ja, it.work_ko, it.work_ja, it.chars_ko, it.chars_ja, it.line,
   it.maker_ko, it.maker, it.release_label, it.release_month, meta.line_ja || '', meta.size || ''].join(' ');
 }
 function pzMatch(it, q) { return matchText(pzHay(it), q); }
 /* 검색·연도·월·작품 중 skip 에 적은 축만 빼고 거른다 */
 function pzItems(skip) {
  var f = S.prize;
  skip = skip || '';
  return (S.prizes || []).filter(function (it) {
   if (skip.indexOf('maker') < 0 && f.maker !== '전체' && pzMakerGroup(it) !== f.maker) return false;
   if (f.cls !== '전체' && pzCls(it) !== f.cls) return false;
   if (skip.indexOf('year') < 0 && f.year !== '전체' && pzYearStr(it) !== f.year) return false;
   if (skip.indexOf('month') < 0 && f.month !== '전체' && pzMonthKey(it) !== f.month) return false;
   if (skip.indexOf('work') < 0 && f.work !== '전체' && pzWorkKey(it) !== f.work) return false;
   return pzMatch(it, f.q);
  });
 }
 function pzDateKey(it) { return it.release_date || (String(it.release_month || '') + '-99'); }
 function prizesFiltered() {
  var out = pzItems('');
  out.sort(function (a, b) {
   var x = pzDateKey(a), y = pzDateKey(b);
   if (x !== y) return x < y ? -1 : 1;
   return String(a.id) < String(b.id) ? -1 : 1;
  });
  return out;
 }
 /* IP(작품) 묶음 — 대표 이미지(최신 1장) · 총 종수 · 최근 발매월 · 메이커 분포 */
 function pzWorks(list) {
  var map = {}, works = [];
  list.forEach(function (it) {
   var w = pzWorkKey(it), g = map[w];
   if (!g) { g = map[w] = { work: w, items: [], makers: {}, latest: '', cover: '', coverKey: '' }; works.push(g); }
   g.items.push(it);
   var mg = pzMakerGroup(it); g.makers[mg] = (g.makers[mg] || 0) + 1;
   var mo = pzMonthStr(it); if (mo > g.latest) g.latest = mo;
   if (it.cover_url) { var ck = pzDateKey(it); if (!g.cover || ck >= g.coverKey) { g.cover = it.cover_url; g.coverKey = ck; } }
  });
  works.forEach(function (g) {
   g.mk = Object.keys(g.makers).sort(function (a, b) { return (g.makers[b] - g.makers[a]) || a.localeCompare(b, 'ko'); });
  });
  works.sort(function (a, b) { return (b.items.length - a.items.length) || a.work.localeCompare(b.work, 'ko'); });
  return works;
 }
 function pzMkDistHtml(g, max) {
  var out = [];
  for (var i = 0; i < g.mk.length && i < max; i++) out.push('<span class="ipmk">' + esc(g.mk[i]) + ' <b>' + fmt(g.makers[g.mk[i]]) + '</b></span>');
  if (g.mk.length > max) out.push('<span class="ipmk more">+' + (g.mk.length - max) + '</span>');
  return '<span class="ipmks">' + out.join('') + '</span>';
 }
 function pzUrls(it) {
  var e = encodeURIComponent(jpPz(it) || String(it.title_ja || it.title_ko || '').trim());
  return {
   mc: 'https://jp.mercari.com/search?keyword=' + e,
   ya: 'https://auctions.yahoo.co.jp/search/search?p=' + e + '&ei=UTF-8',
   yf: 'https://paypayfleamarket.yahoo.co.jp/search/' + e,
   rk: 'https://search.rakuten.co.jp/search/mall/' + e + '/'
  };
 }
 function prizeViewHtml() {
  var all = S.prizes || [];
  var up = 0, done = 0, imgN = 0, mN = {}, monthAll = {}, fetched = '', workSeen = {};
  all.forEach(function (it) {
   if (pzState(it) === 'upcoming') up++; else done++;
   if (it.cover_url) imgN++;
   var mg = pzMakerGroup(it); mN[mg] = (mN[mg] || 0) + 1;
   var mo = pzMonthStr(it); if (mo) monthAll[mo] = (monthAll[mo] || 0) + 1;
   workSeen[pzWorkKey(it)] = 1;
   var fa = it.meta && it.meta.fetched_at; if (fa && String(fa) > fetched) fetched = String(fa);
  });
  var mkeys = Object.keys(monthAll).sort();
  var main = '<div class="vhead"><div><h1>🏆 경품피규어 발매·예정 라인업</h1>' +
   '<div class="vhead-sub">프라이즈(경품) 피규어 신작을 메이커 공식 상세 페이지 기준으로 모아 연도별·작품별로 정리해 봅니다. 오른쪽 달력에서 날짜를 누르면 그날의 큰 캘린더가 열립니다.</div>' +
   '<div class="meta-line">공식 메이커 상세 기반 ' + fmt(all.length) + '종 · ' + fmt(Object.keys(workSeen).length) + '개 IP' + (fetched ? ' · 수집 ' + esc(dotDate(fetched)) : '') +
    (mkeys.length ? ' · 발매월 ' + esc(mkeys[0] + ' ~ ' + mkeys[mkeys.length - 1]) : '') + '</div></div></div>';
  main += '<div class="stat-row">' +
   stat('라인업 전체', fmt(all.length) + '종', 'orange') +
   stat('IP(작품)', fmt(Object.keys(workSeen).length) + '개', 'teal') +
   stat('발매 예정', fmt(up) + '종', 'teal') +
   stat('발매됨', fmt(done) + '종', 'blue') +
   stat('공식 이미지', fmt(imgN) + '종', '') +
   stat('메이커', fmt(Object.keys(mN).length) + '곳', 'amber') +
  '</div>';
  if (S.prizesMissing || !all.length) {
   return main + '<div class="notice-banner"><b>경품피규어 발매·예정 데이터가 아직 DB에 없습니다</b>' +
    '<span>Supabase SQL Editor에서 <code>supabase/prize_releases.sql</code> 파일 전체를 한 번 실행하면 메이커 공식 상세 기반 경품피규어 라인업이 여기에 표시됩니다. 다른 탭은 그대로 사용할 수 있습니다.</span></div>';
  }
  main += relBarHtml('prize');
  main += '<div id="listArea">' + listAreaHtml('prize') + '</div>';
  return '<div class="relwrap"><div class="relmain">' + main + '</div>' + sideHtml('prize') + '</div>';
 }
 /* ------ prize detail modal + lightbox ------ */
 function findPrize(id) {
  for (var i = 0; i < (S.prizes || []).length; i++) if (S.prizes[i].id === id) return S.prizes[i];
  return null;
 }
 function prizeModalHtml(it) {
  var u = pzUrls(it), jq = jpPz(it) || it.title_ja || '';
  var meta = it.meta || {};
  var size = pzSizeText(it), kind = pzKindText(it);
  var dateTxt = it.release_date ? dateWithDay(it.release_date) : (it.release_label || '미정');
  var rows = [
   ['작품', it.work_ko || '—'],
   ['캐릭터', it.chars_ko || '—'],
   ['메이커', it.maker_ko || it.maker || '—'],
   ['라인', it.line || '—'],
   ['발매일', dateTxt],
   ['사이즈', size || '—'],
   ['종류', kind || '—']
  ];
  return '<div class="rm-backdrop" data-act="pz-close-bg">' +
   '<section class="rmodal pmodal" role="dialog" aria-modal="true" aria-label="' + esc((it.title_ko || it.title_ja) + ' 상세') + '">' +
    '<div class="rm-head">' +
     '<button type="button" class="rm-cover pm-cover' + (it.cover_url ? '' : ' imgfail') + '" data-act="pz-lb" aria-label="' + esc(it.title_ko || it.title_ja) + ' 이미지 크게 보기">' +
      (it.cover_url ? '<img class="rm-cover-img" src="' + esc(it.cover_url) + '" alt="' + esc(it.title_ko || it.title_ja) + '" loading="lazy" decoding="async" referrerpolicy="no-referrer">' : '') +
      '<span class="pcov-ph" aria-hidden="true">' + phImgSvg() + '<em>공식 이미지 준비 중</em></span>' +
      (it.cover_url ? '<span class="pz-zoom">⤢ 크게 보기</span>' : '') +
     '</button>' +
     '<div class="rm-titlebox">' +
      '<div class="rbadges">' + pzBadge(it) + '<span class="mkbadge mk-' + esc(meta.maker_key || 'other') + '">' + esc(it.maker_ko || '') + '</span>' + (it.line ? '<span class="rip">' + esc(it.line) + '</span>' : '') + '</div>' +
      '<h2 class="rm-title">' + esc(it.title_ko || it.title_ja) + '</h2>' +
      '<div class="rm-title-ja">' + esc(it.title_ja || '') + '</div>' +
      '<dl class="pm-facts">' + rows.map(function (r) {
       return '<div class="pm-fact"><dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd></div>';
      }).join('') + '</dl>' +
      (meta.when_ja ? '<div class="pm-when">공식 표기: ' + esc(meta.when_ja) + '</div>' : '') +
     '</div>' +
     '<button type="button" class="sheet-close rm-close" data-act="pz-close" aria-label="닫기">✕</button>' +
    '</div>' +
    '<div class="rm-links"><a class="go off" href="' + esc(it.official_url) + '" target="_blank" rel="noopener noreferrer">공식 페이지 열기 ↗</a>' +
     '<div class="acts">' + platformLinks(u) + '</div></div>' +
    '<div class="rm-body"><div class="pm-note">일본 4곳 검색어: <b>' + esc(jq) + '</b>' + (it.title_ja && it.title_ja !== jq ? '<br>원제: ' + esc(it.title_ja) : '') + '</div></div>' +
   '</section>' +
  '</div>';
 }
 function pzLightboxHtml() {
  if (!S.pzLb || !S.prizeOpen) return '';
  var it = findPrize(S.prizeOpen);
  if (!it || !it.cover_url) return '';
  return '<div class="lb-backdrop" data-act="pz-lb-close-bg">' +
   '<div class="lb" role="dialog" aria-modal="true" aria-label="공식 이미지 확대">' +
    '<button type="button" class="sheet-close lb-close" data-act="pz-lb-close" aria-label="닫기">✕</button>' +
    '<img class="lb-img" src="' + esc(it.cover_url) + '" alt="' + esc(it.title_ko || it.title_ja) + '" loading="lazy" decoding="async" referrerpolicy="no-referrer">' +
    '<div class="lb-cap"><b>' + esc(it.title_ko || it.title_ja) + '</b><span>' + esc(it.title_ja || '') + '</span></div>' +
   '</div>' +
  '</div>';
 }
 function renderPrizeModal() {
  var root = $('prizeModalRoot');
  if (root) {
   var it = S.prizeOpen ? findPrize(S.prizeOpen) : null;
   root.innerHTML = it ? prizeModalHtml(it) : '';
  }
  var lroot = $('pzLbRoot');
  if (lroot) lroot.innerHTML = S.pzLb ? pzLightboxHtml() : '';
  if (S.prizeOpen || S.pzLb || S.relOpen || S.sheetId || S.lb) document.body.style.overflow = 'hidden';
  else document.body.style.overflow = '';
 }
 function openPrizeModal(id) {
  if (!findPrize(id)) return;
  S.prizeOpen = id; S.pzLb = false;
  renderPrizeModal();
  var root = $('prizeModalRoot');
  var box = root ? root.querySelector('.pmodal') : null;
  if (box && box.scrollTo) { try { box.scrollTop = 0; } catch (e) {} }
 }
 function closePrizeModal() {
  S.prizeOpen = null; S.pzLb = false;
  renderPrizeModal();
 }

 /* 분류 · 주요 작품 타일 · 발매 캘린더 · 다음 발매 */
 function searchBox(kind, q, ph, label, cls) {
  return '<div class="search-box' + (cls ? ' ' + cls : '') + (q ? ' has-q' : '') + '">' + searchSvg() + '<input type="search" data-search="' + kind + '" value="' + esc(q) + '" placeholder="' + esc(ph) + '" autocomplete="off" aria-label="' + esc(label) + '"><button type="button" class="search-clear" data-act="clear-search" data-sk="' + kind + '" aria-label="검색어 지우기">✕</button></div>';
 }
 function resetBtn(kind) { return fDirty(kind) ? '<button type="button" class="reset-btn" data-act="reset-filters" data-rv="' + kind + '">✕ 필터 초기화</button>' : ''; }
 function resetFilters(v) {
  if (!v) return;
  if (v === 'stock') { S.stock.q = ''; S.stock.cat = '전체'; S.stock.store = '전체'; }
  else if (v === 'market') { S.market.q = ''; S.market.cat = '전체'; S.market.scope = 'mc'; }
  else if (v === 'kuji') { S.kuji.q = ''; S.kuji.work = '전체'; S.kuji.tier = '전체'; S.kuji.status = '전체'; }
  else if (v === 'rel') { S.rel.q = ''; S.rel.status = '전체'; S.rel.sale = '전체'; S.rel.cls = '전체'; S.rel.year = '전체'; S.rel.month = '전체'; S.rel.work = '전체'; S.rel.calDay = ''; S.rel.calAll = false; S.rel.pop = 0; }
  else if (v === 'prize') { S.prize.q = ''; S.prize.maker = '전체'; S.prize.cls = '전체'; S.prize.year = '전체'; S.prize.month = '전체'; S.prize.work = '전체'; S.prize.calDay = ''; S.prize.calAll = false; S.prize.pop = 0; }
  else return;
  renderView();
 }
 function dateMapOf(kind) {
  var m = {};
  (kind === 'rel' ? (S.releases || []) : (S.prizes || [])).forEach(function (it) {
   var d = kind === 'rel' ? (it.release_date || it.online_date) : it.release_date;
   if (d) m[d] = (m[d] || 0) + 1;
  });
  return m;
 }
 function dateOf(kind, it) { return (kind === 'rel' ? (it.release_date || it.online_date || '') : (it.release_date || '')) || ''; }
 function dateKo(iso, wd) {
  var p = String(iso).split('-');
  if (p.length !== 3) return String(iso);
  return p[0] + '년 ' + Number(p[1]) + '월 ' + Number(p[2]) + '일' + (wd ? ' (' + ['일', '월', '화', '수', '목', '금', '토'][new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2])).getDay()] + ')' : '');
 }
 /* ---------- 상단 고정 검색 바(검색 + 연도별 | 작품별) ---------- */
 function fDirty(kind) {
  if (kind === 'stock') { var a = S.stock; return !!(a.q || a.cat !== '전체' || a.store !== '전체'); }
  if (kind === 'market') { var b = S.market; return !!(b.q || b.cat !== '전체' || b.scope !== 'mc'); }
  if (kind === 'kuji') { var c = S.kuji; return !!(c.q || c.work !== '전체' || c.tier !== '전체' || c.status !== '전체'); }
  var f = kind === 'rel' ? S.rel : S.prize;
  return !!(f.q || f.cls !== '전체' || (kind === 'rel' ? (f.status !== '전체' || f.sale !== '전체') : f.maker !== '전체'));
 }
 function fpRow(label, body) { return '<div class="fp-row"><span class="fp-label">' + label + '</span><div class="fp-body">' + body + '</div></div>'; }
 function segHtml(fk, opts, cur, label) {
  return '<div class="seg" role="group" aria-label="' + label + '">' + opts.map(function (s) {
   return '<button type="button" class="' + (cur === s ? 'active' : '') + '" data-fkind="' + fk + '" data-fval="' + esc(s) + '">' + esc(s) + '</button>';
  }).join('') + '</div>';
 }
 function clsBarHtml(kind, cur) {
  return IP_CLS.map(function (c) { return '<button type="button" class="chip' + (cur === c ? ' active' : '') + '" data-fkind="' + kind + '-cls" data-fval="' + esc(c) + '">' + esc(c) + '</button>'; }).join('');
 }
 /* 상시 노출 필터 패널(접기 없음) — 발매 상태/판매/분류(제일복권) · 메이커/분류(경품) */
 function fpanelHtml(kind) {
  var f = kind === 'rel' ? S.rel : S.prize, h = '<div class="fpanel" id="fpanel-' + kind + '">';
  if (kind === 'rel') {
   h += fpRow('발매 상태', segHtml('rel-status', ['전체', '발매 예정', '최근 발매'], f.status, '발매 상태 필터'));
   h += fpRow('판매', segHtml('rel-sale', ['전체', '오프라인', '온라인'], f.sale, '판매 구분 필터'));
  } else {
   var makerCnt = {}, makerAllN = 0;
   pzItems('maker,date').forEach(function (it) { var g = pzMakerGroup(it); makerCnt[g] = (makerCnt[g] || 0) + 1; makerAllN++; });
   h += fpRow('메이커', '<div class="chips pz-makers">' + PZ_MAKERS.map(function (m) {
    var n = m === '전체' ? makerAllN : (makerCnt[m] || 0);
    return '<button type="button" class="chip' + (f.maker === m ? ' active' : '') + '" data-fkind="pz-maker" data-fval="' + esc(m) + '">' + esc(m) + ' <small>' + fmt(n) + '</small></button>';
   }).join('') + '</div>');
  }
  h += fpRow('분류', '<div class="chips clsbar" role="group" aria-label="상품 분류">' + clsBarHtml(kind === 'rel' ? 'rel' : 'pz', f.cls) + '</div>');
  h += '<div class="fp-foot"><button type="button" class="reset-btn" data-act="reset-filters" data-rv="' + kind + '">✕ 필터 초기화</button></div>';
  return h + '</div>';
 }
 function relBarHtml(kind) {
  /* 상단 고정 1줄(검색바 + 연도별|작품별) + 바로 아래 상시 노출 필터 패널 — 모든 모드에서 위치 동일 */
  var f = kind === 'rel' ? S.rel : S.prize;
  var modes = [['year', '연도별'], ['work', '작품별']];
  return '<div class="relhead"><div class="rbar">' +
   searchBox(kind, f.q, kind === 'rel' ? '작품·상품명 검색 (띄어쓰기 무시)' : '작품·캐릭터·제품명 검색 (띄어쓰기 무시)', kind === 'rel' ? '발매 라인업 검색' : '경품피규어 검색', '') +
   '<div class="seg ymodeg" role="group" aria-label="보기 전환">' + modes.map(function (m) { return '<button type="button" class="' + (f.mode === m[0] ? 'active' : '') + '" data-fkind="' + (kind === 'rel' ? 'rel' : 'pz') + '-mode" data-fval="' + m[0] + '">' + m[1] + '</button>'; }).join('') + '</div>' +
   '</div>' + fpanelHtml(kind) + '</div>';
 }
 /* ---------- 큰 발매 캘린더 + 날짜별 타임라인 ---------- */
 function calMap(kind) {
  var m = {}, L = kind === 'rel' ? relBaseFiltered('date') : pzItems('date');
  L.forEach(function (it) { var d = dateOf(kind, it); if (d) { (m[d] = m[d] || []).push(it); } });
  return m;
 }
 function bigCalHtml(kind) {
  var ym = S.calYm, y = Number(ym.slice(0, 4)), mo = Number(ym.slice(5, 7)), f = kind === 'rel' ? S.rel : S.prize;
  var map = calMap(kind), today = todayIso(), sel = f.calDay || '';
  var first = new Date(y, mo - 1, 1).getDay(), dim = new Date(y, mo, 0).getDate(), mCnt = 0, cells = '', i;
  Object.keys(map).forEach(function (d) { if (d.slice(0, 7) === ym) mCnt += map[d].length; });
  for (i = 0; i < first; i++) cells += '<span class="bcal-d mut"></span>';
  for (i = 1; i <= dim; i++) {
   var d = ym + '-' + pad2(i), list = map[d] || [], isT = d === today, isS = d === sel;
   var cls = 'bcal-d' + (list.length ? ' has' : ' mut') + (isT ? ' today' : '') + (isS ? ' sel' : '');
   if (!list.length) { cells += '<span class="' + cls + '"><span class="bcal-n">' + i + '</span></span>'; continue; }
   var th = '';
   for (var k = 0; k < list.length && k < 2; k++) if (list[k].cover_url) th += '<img class="bcal-th" src="' + esc(list[k].cover_url) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">';
   if (list.length > 2) th += '<span class="bcal-more">+' + (list.length - 2) + '</span>';
   cells += '<button type="button" class="' + cls + '" data-act="cal-day" data-k="' + kind + '" data-d="' + d + '" aria-label="' + d + ' 발매 ' + list.length + '건"><span class="bcal-n">' + i + '</span><span class="bcal-ths">' + th + '</span></button>';
  }
  return '<section class="bcal" aria-label="발매 캘린더">' +
   '<div class="bcal-h"><div class="bcal-nav"><button type="button" data-act="cal-step" data-k="' + kind + '" data-d="-1" aria-label="이전 달">‹</button><b>' + y + '년 ' + mo + '월</b><button type="button" data-act="cal-step" data-k="' + kind + '" data-d="1" aria-label="다음 달">›</button></div>' +
    '<button type="button" class="bcal-todaybtn" data-act="cal-today" data-k="' + kind + '">오늘</button>' +
    '<span class="bcal-cnt">이번 달 일정 <b>' + fmt(mCnt) + '건</b></span></div>' +
   '<div class="bcal-grid"><span class="cal-w sun">일</span><span class="cal-w">월</span><span class="cal-w">화</span><span class="cal-w">수</span><span class="cal-w">목</span><span class="cal-w">금</span><span class="cal-w sat">토</span>' + cells + '</div></section>';
 }
 function tlRowHtml(kind, it) {
  var isRel = kind === 'rel', pz = isRel ? (it.prizes || []).length : 0;
  var title = isRel ? (it.title_ko || it.title) : (it.title_ko || it.title_ja);
  var meta = isRel
   ? ((pz ? '경품 ' + fmt(pz) + '종' : '') + (pz && it.price_yen ? ' · ' : '') + (it.price_yen ? '1회 ' + yenPrice(it.price_yen, relKrw(it)) : ''))
   : esc([it.maker_ko || it.maker || '', pzSizeText(it), pzKindText(it)].filter(Boolean).join(' · '));
  return '<button type="button" class="tlrow"' + (isRel ? ' data-act="rel-open" data-relid="' + esc(it.id) + '"' : ' data-act="pz-open" data-pzid="' + esc(it.id) + '"') + '>' +
   '<span class="tl-thumb">' + (it.cover_url ? '<img src="' + esc(it.cover_url) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">' : '') + '</span>' +
   '<span class="tl-txt"><span class="tl-badges">' + (isRel ? relBadges(it) : pzBadge(it)) + '</span><b class="tl-title">' + esc(title) + '</b><span class="tl-meta">' + meta + '</span></span></button>';
 }
 function timelineHtml(kind) {
  var f = kind === 'rel' ? S.rel : S.prize, ym = S.calYm, today = todayIso(), curM = ym === today.slice(0, 7), sel = f.calDay || '';
  var list = kind === 'rel' ? releasesFiltered() : prizesFiltered();
  var days = {}, monthTotal = 0;
  (kind === 'rel' ? relBaseFiltered('date') : pzItems('date')).forEach(function (it) { var d = dateOf(kind, it); if (d && d.slice(0, 7) === ym) monthTotal++; });
  list.forEach(function (it) {
   var d = dateOf(kind, it);
   if (!d || d.slice(0, 7) !== ym) return;
   if (sel && d !== sel) return;
   if (!sel && curM && !f.calAll && d < today) return;
   (days[d] = days[d] || []).push(it);
  });
  var vis = Object.keys(days).sort(), visN = 0;
  vis.forEach(function (d) { visN += days[d].length; });
  var head = '<div class="tl-h"><h3>' + (sel ? dateKo(sel, true) : (vis.length ? dateKo(vis[0]) + '부터' : Number(ym.slice(5, 7)) + '월')) + ' <em>' + fmt(visN) + '</em></h3>' +
   ((sel || (curM && !f.calAll)) ? '<button type="button" class="tl-all" data-act="cal-all" data-k="' + kind + '">월 전체 보기 (' + fmt(monthTotal) + ')</button>' : '') + '</div>';
  var h = '<section class="tl" aria-label="발매 타임라인">' + head;
  if (!vis.length) {
   var mm = {};
   list.forEach(function (it) { var d = dateOf(kind, it); if (d) mm[d.slice(0, 7)] = (mm[d.slice(0, 7)] || 0) + 1; });
   var ms = Object.keys(mm).sort().reverse();
   return h + '<div class="state-box tl-empty"><b>' + (ms.length ? '이 달에는 일정이 없고, 다른 달에 결과가 있습니다' : '조건에 맞는 발매 일정이 없습니다') + '</b>' +
    (ms.length
     ? '<span>결과가 있는 달로 바로 이동하세요.</span><div class="chips tl-jump">' + ms.slice(0, 8).map(function (m) { return '<button type="button" class="chip" data-act="cal-go" data-k="' + kind + '" data-m="' + m + '">' + Number(m.slice(0, 4)) + '년 ' + Number(m.slice(5, 7)) + '월 <small>' + fmt(mm[m]) + '종</small></button>'; }).join('') + '</div>'
     : '<span>다른 달로 이동하거나 검색어를 바꿔 보세요.</span>') + '</div></section>';
  }
  var cap = pgLim(kind), shownN = 0;
  vis.forEach(function (d) {
   if (shownN >= cap) return;
   var rows = days[d].slice(0, cap - shownN); shownN += rows.length;
   h += '<div class="tl-day"><div class="tl-date"><b>' + dateKo(d, true) + '</b></div><div class="tl-rows">' + rows.map(function (it) { return tlRowHtml(kind, it); }).join('') + '</div></div>';
  });
  return h + moreHtml(kind, shownN, visN) + '</section>';
 }
 function calAreaHtml(kind) {
  var ym = S.calYm || todayIso().slice(0, 7);
  return '<div class="calbar"><button type="button" class="ipback" data-act="cal-back" data-k="' + kind + '">← 연도별로 돌아가기</button>' +
   '<span class="calbar-t">📅 발매 캘린더</span><span class="calbar-d">' + esc(ym.slice(0, 4)) + '년 ' + Number(ym.slice(5, 7)) + '월</span></div>' + bigCalHtml(kind) + timelineHtml(kind);
 }
 function stepCal(d, kind) {
  var ym = S.calYm || todayIso().slice(0, 7), y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7)) + d;
  if (m < 1) { m = 12; y -= 1; } else if (m > 12) { m = 1; y += 1; }
  S.calYm = y + '-' + pad2(m);
  var f = kind === 'rel' ? S.rel : S.prize;
  if (f && f.mode === 'cal') { renderView(); return; }
  var sd = $('side-' + kind);
  if (sd && (kind === 'rel' || kind === 'prize')) sd.outerHTML = sideHtml(kind); else renderView();
 }
 function setCalDay(kind, d, side) {
  /* 달력 날짜 클릭은 필터가 아니다 — calDay(보기 상태)만 바꾸고 필터·요약 칩·배지는 건드리지 않는다 */
  if (kind !== 'rel' && kind !== 'prize') return;
  var f = kind === 'rel' ? S.rel : S.prize;
  if (side) {
   f.mode = 'cal'; f.calDay = d || ''; f.calAll = false; f.work = '전체';
   renderView();
   try { var el = document.querySelector('.bcal-d.sel'); if (el && el.scrollIntoView) el.scrollIntoView({ block: 'center' }); } catch (e) {}
   return;
  }
  f.calDay = (!d || f.calDay === d) ? '' : d;
  renderView();
 }
 function calSideHtml(kind) {
  var ym = S.calYm || todayIso().slice(0, 7), y = Number(ym.slice(0, 4)), mo = Number(ym.slice(5, 7));
  var dmap = dateMapOf(kind), today = todayIso(), sel = (kind === 'rel' ? S.rel : S.prize).calDay || '';
  var first = new Date(y, mo - 1, 1).getDay(), dim = new Date(y, mo, 0).getDate(), monthCnt = 0, cells = '', i;
  Object.keys(dmap).forEach(function (d) { if (d.slice(0, 7) === ym) monthCnt += dmap[d]; });
  for (i = 0; i < first; i++) cells += '<span class="cal-d mut"></span>';
  for (i = 1; i <= dim; i++) {
   var d = ym + '-' + pad2(i), has = !!dmap[d], isT = d === today, isS = sel === d;
   cells += (has || isT || isS)
    ? '<button type="button" class="cal-d' + (has ? ' has' : '') + (isT ? ' today' : '') + (isS ? ' sel' : '') + '" data-act="cal-day" data-side="1" data-k="' + kind + '" data-d="' + d + '" aria-label="' + d + (has ? ' 발매 ' + dmap[d] + '건' : '') + '"><span class="cal-n">' + i + '</span></button>'
    : '<span class="cal-d mut"><span class="cal-n">' + i + '</span></span>';
  }
  var isCal = (kind === 'rel' ? S.rel : S.prize).mode === 'cal';
  return '<section class="side-card" aria-label="발매 캘린더"><div class="side-h"><b>발매 캘린더</b><div class="cal-nav"><button type="button" data-act="cal-step" data-k="' + kind + '" data-d="-1" aria-label="이전 달">‹</button><span>' + y + '년 ' + mo + '월</span><button type="button" data-act="cal-step" data-k="' + kind + '" data-d="1" aria-label="다음 달">›</button></div></div>' +
   '<div class="cal-banner">🔔 이번 달 발매 <b>' + fmt(monthCnt) + '건</b>' + (sel ? '<button type="button" class="cal-clear" data-act="cal-clear" data-k="' + kind + '">날짜 해제 ✕</button>' : '') + '</div>' +
   '<div class="cal-grid"><span class="cal-w sun">일</span><span class="cal-w">월</span><span class="cal-w">화</span><span class="cal-w">수</span><span class="cal-w">목</span><span class="cal-w">금</span><span class="cal-w sat">토</span>' + cells + '</div>' +
   '<div class="cal-legend"><span><i></i>발매일</span>' + (isCal ? '<span>날짜를 누르면 그날 타임라인</span>' : '<button type="button" class="cal-more" data-fkind="' + (kind === 'rel' ? 'rel' : 'pz') + '-mode" data-fval="cal">자세히 →</button>') + '</div></section>';
 }
 function nextSideHtml(kind) {
  var list = (kind === 'rel' ? (S.releases || []) : (S.prizes || [])).filter(function (it) { return it.release_date && dayDiff(it.release_date) >= 0; })
   .sort(function (a, b) { return a.release_date < b.release_date ? -1 : (a.release_date > b.release_date ? 1 : 0); }).slice(0, 5);
  var idx = Math.min(Math.max(0, kind === 'rel' ? S.relNext : S.prize.next), Math.max(0, list.length - 1)), it = list[idx];
  var h = '<section class="side-card" aria-label="다음 발매"><div class="side-h"><b>다음 발매</b></div>';
  if (!it) return h + '<div class="next-empty">예정된 발매가 없습니다.</div></section>';
  var dd = dayDiff(it.release_date), title = kind === 'rel' ? (it.title_ko || it.title) : (it.title_ko || it.title_ja);
  var act = kind === 'rel' ? 'rel-open" data-relid="' + esc(it.id) : 'pz-open" data-pzid="' + esc(it.id);
  h += '<button type="button" class="next-item" data-act="' + act + '"><span class="next-thumb">' + (it.cover_url ? '<img src="' + esc(it.cover_url) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer">' : '') + '</span><span class="next-txt"><small>다음 발매</small><b>' + esc(title) + '</b><span>' + esc(dateWithDay(it.release_date)) + '</span></span><span class="next-dday">' + (dd > 0 ? 'D-' + dd : '오늘') + '</span></button>';
  if (list.length > 1) h += '<div class="next-dots">' + list.map(function (x, i) { return '<button type="button" class="ndot' + (i === idx ? ' on' : '') + '" data-act="next-go" data-k="' + kind + '" data-i="' + i + '" aria-label="' + (i + 1) + '번째 다음 발매"></button>'; }).join('') + '</div>';
  return h + '</section>';
 }
 function sideHtml(kind) { return '<aside class="relside" id="side-' + kind + '">' + calSideHtml(kind) + nextSideHtml(kind) + '</aside>'; }

 /* ------------------------------------------------------------------ views */
 function stockViewHtml() {
  var f = S.stock;
  var total = S.items.length, gjSum = 0, sdSum = 0, outN = 0, lowN = 0, mcN = 0;
  var cats = {};
  CATS.forEach(function (c) { cats[c] = 0; });
  S.items.forEach(function (it) {
   gjSum += it.gj_stock; sdSum += it.sd_stock;
   var tot = it.gj_stock + it.sd_stock;
   if (tot === 0) outN++; else if (tot <= 3) lowN++;
   if (it.mc_mid !== null && it.mc_mid !== undefined) mcN++;
   if (cats[it.category] !== undefined) cats[it.category]++;
  });
  var label = S.meta.captured_label || '스냅샷';
  var h = '<div class="vhead"><div><h1>📦 재고·가격 조회</h1>' +
   '<div class="vhead-sub">국전·신도림 재고와 판매가를 나란히 확인합니다.</div>' +
   '<div class="meta-line">재고 기준 ' + esc(label) + ' · 상품 ' + fmt(total) + '종</div></div></div>';
  h += '<div class="stat-row">' +
   stat('전체 상품', fmt(total) + '종', '') +
   stat('국전 재고', fmt(gjSum) + '개', 'teal') +
   stat('신도림 재고', fmt(sdSum) + '개', 'blue') +
   stat('품절(양매장 0)', fmt(outN) + '종', 'red') +
   stat('저재고(≤3개)', fmt(lowN) + '종', 'amber') +
   stat('메루카리 시세', fmt(mcN) + '종', 'orange') +
  '</div>';
  h += '<div class="toolbar">' +
   searchBox('stock', f.q, '상품명 · 일본어 검색어 · 코드 · 작품 검색', '상품 검색') +
   '<select class="select" data-select="stock-sort" aria-label="정렬">' +
    options([['default', '기본(코드순)'], ['name', '이름순'], ['gjStock', '국전 재고 많은순'], ['sdStock', '신도림 재고 많은순'],
     ['gjPrice', '국전 판매가 높은순'], ['sdPrice', '신도림 판매가 높은순'], ['midDesc', '메루카리 시세 높은순'], ['midAsc', '메루카리 시세 낮은순']], f.sort) +
   '</select>' +
  '</div>';
  h += '<div class="toolbar"><div class="chips">' + CATS.map(function (c) {
   return '<button type="button" class="chip' + (f.cat === c ? ' active' : '') + '" data-fkind="stock-cat" data-fval="' + esc(c) + '">' + esc(c) + ' <small>' + fmt(cats[c] || 0) + '</small></button>';
  }).join('') + '</div></div>';
  var stores = ['전체', '국전', '신도림', '품절'];
  h += '<div class="toolbar"><div class="seg" role="group" aria-label="매장 필터">' + stores.map(function (s) {
   return '<button type="button" class="' + (f.store === s ? 'active' : '') + '" data-fkind="stock-store" data-fval="' + esc(s) + '">' + esc(s) + '</button>';
  }).join('') + '</div></div>';
  h += '<div id="listArea">' + stockListHtml() + '</div>';
  return h;
 }

 function marketViewHtml() {
  var f = S.market;
  var mcCount = 0;
  var cats = {};
  CATS.forEach(function (c) { cats[c] = 0; });
  S.items.forEach(function (it) {
   var has = it.mc_mid !== null && it.mc_mid !== undefined;
   if (has) mcCount++;
   if (f.scope === 'all' || has) { if (cats[it.category] !== undefined) cats[it.category]++; }
  });
  var label = S.meta.mc_label || '스냅샷';
  var h = '<div class="vhead"><div><h1>🔍 시세 검색</h1>' +
   '<div class="vhead-sub">메루카리 판매중·판매완료 중간가와 일본 4곳 바로가기.</div>' +
   '<div class="meta-line">시세 기준 ' + esc(label) + ' · 메루카리 중간가 ' + fmt(mcCount) + ' / ' + fmt(S.items.length) + '종 · 환산 환율 <b style="color:var(--A2)">1¥ = ' + rate() + '원</b>(기본값·수정 가능)</div></div></div>';
  h += '<div class="toolbar">' +
   searchBox('market', f.q, '상품명 · 일본어 검색어 · 코드 · 작품 검색', '시세 검색') +
   '<select class="select" data-select="market-sort" aria-label="정렬">' +
    options([['default', '기본(코드순)'], ['midAsc', '중간가 낮은순'], ['midDesc', '중간가 높은순'], ['recent', '최근 시세순'], ['name', '이름순']], f.sort) +
   '</select>' +
  '</div>';
  h += '<div class="toolbar"><div class="chips">' + CATS.map(function (c) {
   return '<button type="button" class="chip' + (f.cat === c ? ' active' : '') + '" data-fkind="market-cat" data-fval="' + esc(c) + '">' + esc(c) + ' <small>' + fmt(cats[c] || 0) + '</small></button>';
  }).join('') + '</div></div>';
  h += '<div class="toolbar"><div class="seg" role="group" aria-label="시세 범위">' +
   '<button type="button" class="' + (f.scope === 'mc' ? 'active' : '') + '" data-fkind="market-scope" data-fval="mc">시세 있음 ' + fmt(mcCount) + '</button>' +
   '<button type="button" class="' + (f.scope === 'all' ? 'active' : '') + '" data-fkind="market-scope" data-fval="all">전체 ' + fmt(S.items.length) + '</button>' +
  '</div></div>';
  h += '<div id="listArea">' + marketListHtml() + '</div>';
  return h;
 }

 function kujiViewHtml() {
  var f = S.kuji;
  var works = kujiWorks();
  var tot = 0, inStock = 0, mcN = 0, tierSet = {};
  S.items.forEach(function (it) {
   if (it.category !== '제일복권') return;
   tot++;
   if (it.gj_stock + it.sd_stock > 0) inStock++;
   if (it.mc_mid !== null && it.mc_mid !== undefined) mcN++;
   tierSet[it.kuji_tier || '기타'] = 1;
  });
  var tiers = ['전체'].concat(Object.keys(tierSet).sort(function (a, b) { return tierRank(a) - tierRank(b); }));
  var label = S.meta.mc_label || '스냅샷';
  var h = '<div class="vhead"><div><h1>🎴 제일복권 보유·시세 아카이브</h1>' +
   '<div class="vhead-sub">작품·상별 카드 그리드에서 재고·판매가·메루카리 중간가를 한눈에 봅니다.</div>' +
   '<div class="meta-line">제일복권 ' + fmt(tot) + '종 · 작품 ' + fmt(works.length) + '개 · 시세 기준 ' + esc(label) + ' · 환율 1¥ = ' + rate() + '원</div></div></div>';
  h += '<div class="stat-row">' +
   stat('제일복권 상품', fmt(tot) + '종', 'orange') +
   stat('작품(시리즈)', fmt(works.length) + '개', '') +
   stat('재고 있음', fmt(inStock) + '종', 'teal') +
   stat('품절', fmt(tot - inStock) + '종', 'red') +
   stat('메루카리 시세', fmt(mcN) + '종', 'blue') +
  '</div>';
  h += '<div class="kworks" role="group" aria-label="작품 선택">' +
   '<button type="button" class="chip' + (f.work === '전체' ? ' active' : '') + '" data-fkind="kuji-work" data-fval="전체">전체 <small>' + fmt(tot) + '</small></button>' +
   works.map(function (w) {
    return '<button type="button" class="chip' + (f.work === w.work ? ' active' : '') + '" data-fkind="kuji-work" data-fval="' + esc(w.work) + '">' + esc(w.work) + ' <small>' + fmt(w.item_count) + '</small></button>';
   }).join('') +
  '</div>';
  h += '<div class="toolbar">' +
   searchBox('kuji', f.q, '작품 · 세트 · 상 이름 · 코드 검색', '제일복권 검색') +
   '<select class="select" data-select="kuji-tier" aria-label="상 등급">' +
    options(tiers.map(function (t) { return [t, t === '전체' ? '전체 상' : t]; }), f.tier) + '</select>' +
   '<select class="select" data-select="kuji-sort" aria-label="정렬">' +
    options([['work', '작품별 정렬'], ['midDesc', '중간가 높은순'], ['midAsc', '중간가 낮은순'], ['stockDesc', '재고 많은순'], ['name', '이름순']], f.sort) + '</select>' +
  '</div>';
  var sts = ['전체', '재고 있음', '품절', '시세 있음'];
  h += '<div class="toolbar"><div class="seg" role="group" aria-label="상태 필터">' + sts.map(function (s) {
   return '<button type="button" class="' + (f.status === s ? 'active' : '') + '" data-fkind="kuji-status" data-fval="' + esc(s) + '">' + esc(s) + '</button>';
  }).join('') + '</div></div>';
  h += '<div id="listArea">' + kujiListHtml() + '</div>';
  return h;
 }

 function renderList() {
  var el = $('listArea');
  if (!el) return;
  if (S.view === 'stock') el.innerHTML = stockListHtml();
  else if (S.view === 'market') el.innerHTML = marketListHtml();
  else if (S.view === 'kuji') el.innerHTML = listAreaHtml('rel');
  else if (S.view === 'archive') el.innerHTML = kujiListHtml();
  else if (S.view === 'prize') el.innerHTML = listAreaHtml('prize');
 }

 function renderView() {
  if (!S.session) return;
  var viewEl = $('view');
  if (!viewEl) return;
  if (S.loading && !S.loaded) {
   viewEl.innerHTML = '<div class="state-box" style="margin-top:24px"><div class="spinner"></div><b>사내 데이터를 불러오는 중…</b><span>로그인한 직원 권한으로 Supabase에서 재고·시세를 가져옵니다.</span></div>';
   return;
  }
  if (S.loadError && !S.loaded) {
   viewEl.innerHTML = '<div class="state-box err" style="margin-top:24px"><b>데이터를 불러오지 못했습니다</b><span>' + esc(S.loadError) + '</span><button type="button" class="btn" data-act="retry-load">다시 시도</button></div>';
   return;
  }
  if (!S.items.length) {
   viewEl.innerHTML = '<div class="state-box" style="margin-top:24px"><b>표시할 상품 데이터가 없습니다</b><span>Supabase에서 schema.sql 과 시드 SQL 을 실행했는지, RLS 정책(authenticated SELECT)이 적용됐는지 확인하세요.</span><button type="button" class="btn" data-act="retry-load">다시 불러오기</button></div>';
   return;
  }
  if (S.view === 'stock') viewEl.innerHTML = stockViewHtml();
  else if (S.view === 'market') viewEl.innerHTML = marketViewHtml();
  else if (S.view === 'prize') viewEl.innerHTML = prizeViewHtml();
  else if (S.view === 'archive') viewEl.innerHTML = kujiViewHtml();
  else viewEl.innerHTML = releasesViewHtml();

  var vm = VIEWS[S.view];
  var t = $('tbTitle'); if (t) t.textContent = vm.title;
  var e = $('tbEmoji'); if (e) e.textContent = vm.emoji;
  var sub = $('tbSub'); if (sub) sub.textContent = vm.sub;
  qsa('[data-view]').forEach(function (b) {
   b.classList.toggle('active', b.getAttribute('data-view') === S.view);
  });
  qsa('[data-cur]').forEach(function (b) {
   b.classList.toggle('active', b.getAttribute('data-cur') === S.currency);
  });
  updateRateBadge();
 }
 function updateRateBadge() {
  var el = $('rateBadge');
  if (!el) return;
  el.innerHTML = '1¥ = <b>' + rate() + '원</b> 기본 환율';
 }

 /* ------------------------------------------------------------------ detail sheet */
 function findItem(id) {
  for (var i = 0; i < S.items.length; i++) if (S.items[i].id === id) return S.items[i];
  return null;
 }
 function rangeText(min, max, n) {
  var parts = [];
  if (min !== null && min !== undefined && max !== null && max !== undefined) parts.push(toMid(min) + ' ~ ' + toMid(max));
  if (n !== null && n !== undefined) parts.push('n=' + n);
  return parts.join(' · ');
 }
 function sheetHtml(it) {
  var u = urlsFor(it), jq = jpItem(it) || it.jp_query || '';
  var hasMid = !(it.mc_mid === null || it.mc_mid === undefined);
  var metaBits = [];
  metaBits.push('<span class="badge" data-cat="' + esc(it.category) + '">' + esc(it.category) + '</span>');
  metaBits.push('<span class="code">' + esc(it.id) + '</span>');
  if (it.brand) metaBits.push('<span>' + esc(it.brand) + '</span>');
  if (it.series) metaBits.push('<span>· ' + esc(it.series) + '</span>');

  var market;
  if (hasMid) {
   var alt = S.currency === 'JPY' ? fmt(it.mc_mid) + '원 기준' : '¥' + fmt(it.mc_mid / rate()) + ' 환산';
   market = '<div class="market-block">' +
    '<div class="mid-big">' + toMid(it.mc_mid) + '<small>' + alt + '</small></div>' +
    '<div class="mc-grid">' +
     '<div class="mc-cell"><small>판매중 중앙값</small><b>' + toMid(it.mc_sale_med) + '</b><span>' + (rangeText(it.mc_sale_min, it.mc_sale_max, it.mc_sale_n) || '표본 없음') + '</span></div>' +
     '<div class="mc-cell"><small>판매완료 중앙값</small><b>' + toMid(it.mc_sold_med) + '</b><span>' + (rangeText(it.mc_sold_min, it.mc_sold_max, it.mc_sold_n) || '표본 없음') + '</span></div>' +
    '</div>' +
    (it.mc_note ? '<div class="mc-note">※ ' + esc(it.mc_note) + '</div>' : '') +
   '</div>';
  } else {
   market = '<div class="market-block"><div class="nomc">메루카리 중간가 시세가 없는 상품입니다.<br>아래 일본 4곳에서 일본어 검색어로 직접 확인해 보세요.</div></div>';
  }

  var kujiInfo = '';
  if (it.category === '제일복권') {
   var rel = '미기재';
   if (it.release_date) {
    rel = fmtRelease(it.release_date);
    if (it.release_note && it.release_note !== it.release_date) rel += ' (' + it.release_note + ')';
   }
   kujiInfo = '<div class="detail-sec"><div class="detail-h"><span>제일복권 정보</span></div>' +
    '<div class="jp-block"><dl class="kv-list">' +
     '<dt>상 등급</dt><dd><span class="tier ' + tierClass(it.kuji_tier) + '" style="position:static;display:inline-block">' + esc(it.kuji_tier || '기타') + '</span></dd>' +
     '<dt>세트</dt><dd>' + esc(it.kuji_set || '—') + '</dd>' +
     '<dt>발매일</dt><dd>' + esc(rel) + '</dd>' +
    '</dl></div></div>';
  }

  var online = (it.online_price && it.online_price > 0)
   ? '<div class="dcard" style="margin-top:8px"><small>온라인 판매가</small><div class="big">' + toMoney(it.online_price) + '</div></div>'
   : '';

  return '<div class="sheet-backdrop" data-act="sheet-bg">' +
   '<aside class="sheet" role="dialog" aria-modal="true" aria-label="상품 상세">' +
    '<div class="sheet-head"><b>상품 상세 · ' + esc(it.id) + '</b><button type="button" class="sheet-close" data-act="close-sheet" aria-label="닫기">✕</button></div>' +
    '<div class="sheet-hero">' + thumbHtml(it, 128) +
     '<div style="min-width:0"><div class="sheet-name">' + esc(it.name) + '</div>' +
     '<div class="sheet-meta">' + metaBits.join('') + '</div></div>' +
    '</div>' +
    '<div class="detail-grid">' +
     '<div class="dcard"><small>국전 재고 · 판매가</small><div class="big">' + fmt(it.gj_stock) + '개 ' + stt(it.gj_stock) + '</div><div class="sub">' + toMoney(it.gj_price) + '</div></div>' +
     '<div class="dcard"><small>신도림 재고 · 판매가</small><div class="big">' + fmt(it.sd_stock) + '개 ' + stt(it.sd_stock) + '</div><div class="sub">' + toMoney(it.sd_price) + '</div></div>' +
    '</div>' + online +
    '<div class="detail-sec"><div class="detail-h"><span>메루카리 시세</span><span>' + (it.mc_date ? '확인일 ' + dotDate(it.mc_date) : '시세 없음') + '</span></div>' + market + '</div>' +
    '<div class="detail-sec"><div class="detail-h"><span>일본 4곳 검색</span><span style="font-weight:600;color:var(--F)">일본어 검색어</span></div>' +
     '<div class="jp-block">' +
      '<div class="jp-line"><div class="jp-text">' + esc(jq || '—') + '</div>' +
       '<button type="button" class="copy-btn" data-copy="' + esc(jq) + '">복사</button></div>' +
      '<div class="jp-acts">' + platformLinks(u) + '</div>' +
      (it.jp_query && it.jp_query !== jq ? '<div class="kw-line" style="margin-top:7px"><span class="kw-text">전체명: ' + esc(it.jp_query) + '</span><button type="button" class="copy-btn" data-copy="' + esc(it.jp_query) + '">복사</button></div>' : '') +
     '</div>' +
    '</div>' + kujiInfo +
   '</aside>' +
  '</div>';
 }
 function openSheet(id) {
  var it = findItem(id);
  if (!it) return;
  S.sheetId = id;
  var root = $('sheetRoot');
  if (!root) return;
  root.innerHTML = sheetHtml(it);
  document.body.style.overflow = 'hidden';
 }
 function closeSheet() {
  var root = $('sheetRoot');
  if (root) root.innerHTML = '';
  S.sheetId = null;
  document.body.style.overflow = '';
 }

 /* ------------------------------------------------------------------ login / splash */
 function renderSplash(msg) {
  if (!appEl) appEl = $('app');
  appEl.innerHTML = '<div class="splash"><div class="spinner" aria-hidden="true"></div><p>' + esc(msg || '불러오는 중…') + '</p></div>';
 }
 function renderLogin(mode, errMsg) {
  if (!appEl) appEl = $('app');
  closeSheet();
  if (mode === 'unconfigured') {
   appEl.innerHTML =
    '<div class="login-wrap"><div class="login-card">' +
     '<div class="login-brand">' + logoMark('') + '<div><small>ANILABS INTERNAL</small><b>애니랩스 사내 관리</b></div></div>' +
     '<span class="login-badge warn">⏳ Supabase 연결 대기 중</span>' +
     '<h1 class="login-title">사내 포털 설정이 필요합니다</h1>' +
     '<p class="login-sub">site/config.js 에 Supabase 프로젝트 정보를 입력하면 직원 로그인이 열립니다. 지금은 어떤 재고·시세 데이터도 불러오지 않습니다.</p>' +
     '<ol class="login-steps">' +
      '<li><span class="num">1</span><span><b>Supabase 프로젝트 생성</b> — 콘솔에서 새 프로젝트를 만듭니다.</span></li>' +
      '<li><span class="num">2</span><span><b>스키마·시드 실행</b> — supabase/schema.sql 과 시드 SQL 을 SQL Editor 에서 실행합니다.</span></li>' +
      '<li><span class="num">3</span><span><b>직원 계정 추가</b> — Authentication → Users → Add user (이메일·비밀번호).</span></li>' +
      '<li><span class="num">4</span><span><b>config.js 입력</b> — SUPABASE_URL · SUPABASE_ANON_KEY(공개 키)만 입력합니다.</span></li>' +
     '</ol>' +
     '<div class="login-note"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/></svg>' +
      '<span>관리자 비밀 키(service role)는 절대 넣지 마세요. 모든 데이터는 로그인한 직원에게만 RLS 로 열람됩니다.</span></div>' +
     '<div class="login-foot">ANILABS · INTERNAL PORTAL v1</div>' +
    '</div></div>';
   return;
  }
  appEl.innerHTML =
   '<div class="login-wrap"><div class="login-card">' +
    '<div class="login-brand">' + logoMark('') + '<div><small>ANILABS INTERNAL</small><b>애니랩스 사내 관리</b></div></div>' +
    '<h1 class="login-title">직원 로그인</h1>' +
    '<p class="login-sub">재고·가격 조회 · 메루카리 시세 · 제일복권 아카이브</p>' +
    '<div class="form-error" id="loginError" role="alert"' + (errMsg ? '' : ' hidden') + '>' + (errMsg ? '⚠ ' + esc(errMsg) : '') + '</div>' +
    '<form id="loginForm" novalidate>' +
     '<div class="field"><label for="loginEmail">이메일</label><input id="loginEmail" type="email" name="email" autocomplete="username" inputmode="email" placeholder="name@anilabs.kr" required></div>' +
     '<div class="field"><label for="loginPw">비밀번호</label><input id="loginPw" type="password" name="password" autocomplete="current-password" placeholder="비밀번호" required></div>' +
     '<button class="btn primary" type="submit" id="loginBtn">로그인</button>' +
    '</form>' +
    '<div class="login-note"><svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/></svg>' +
     '<span>직원 계정으로만 이용할 수 있습니다. 로그인 전에는 어떤 재고·시세 데이터도 표시되지 않으며, 인증 후 Supabase RLS 로 허용된 직원만 데이터를 읽습니다.</span></div>' +
    '<div class="login-foot">ANILABS · INTERNAL PORTAL v1</div>' +
   '</div></div>';
 }
 function setLoginError(msg) {
  var el = $('loginError');
  if (!el) return;
  if (msg) { el.hidden = false; el.textContent = '⚠ ' + msg; }
  else { el.hidden = true; el.textContent = ''; }
 }
 function loginErrorMessage(res) {
  var d = res && res.data ? res.data : {};
  var raw = String(d.error_description || d.msg || d.message || d.error || '').toLowerCase();
  if (res && res.status === 429) return '로그인 시도가 너무 많습니다. 잠시 후 다시 시도해 주세요.';
  if (raw.indexOf('email not confirmed') >= 0) return '이메일 인증이 완료되지 않았습니다. 관리자에게 문의하세요.';
  if (raw.indexOf('invalid') >= 0 || raw.indexOf('credentials') >= 0 || (res && res.status === 400)) return '이메일 또는 비밀번호가 올바르지 않습니다.';
  return '로그인에 실패했습니다. 이메일·비밀번호를 확인해 주세요.';
 }
 function doLogin() {
  if (S.loginBusy) return;
  var emailEl = $('loginEmail'), pwEl = $('loginPw'), btn = $('loginBtn');
  if (!emailEl || !pwEl) return;
  var email = emailEl.value.trim(), pw = pwEl.value;
  if (!email || !pw) { setLoginError('이메일과 비밀번호를 모두 입력해 주세요.'); return; }
  S.loginBusy = true;
  setLoginError('');
  if (btn) { btn.disabled = true; btn.textContent = '로그인 중…'; }
  authPassword(email, pw).then(function (res) {
   if (res.ok && res.data && res.data.access_token) {
    applyTokenResponse(res.data, email);
    S.loginBusy = false;
    S.view = 'stock'; S.loaded = false; S.loadError = '';
    S.items = []; S.meta = {}; S.kujiSeries = [];
    S.releases = []; S.releasesMissing = false;
    S.prizes = []; S.prizesMissing = false; S.prizeOpen = null; S.pzLb = false;
    S.prize = pzDefault();
    S.stock = { q: '', cat: '전체', store: '전체', sort: 'default' };
    S.market = { q: '', cat: '전체', scope: 'mc', sort: 'default' }; S.pg = { stock: PAGE_N, market: PAGE_N, kuji: PAGE_N, rel: PAGE_N, prize: PAGE_N }; S.pgK = {};
    S.kuji = { q: '', work: '전체', tier: '전체', status: '전체', sort: 'work' };
    S.rel = { q: '', status: '전체', sale: '전체', year: '전체', month: '전체', work: '전체', cls: '전체', mode: 'year', calAll: false, calDay: '', pop: 0 }; S.relOpen = null; S.lb = null;
    S.calYm = todayIso().slice(0, 7); S.relNext = 0;
    renderShell();
    loadData();
   } else {
    S.loginBusy = false;
    if (btn) { btn.disabled = false; btn.textContent = '로그인'; }
    setLoginError(loginErrorMessage(res));
   }
  }).catch(function () {
   S.loginBusy = false;
   if (btn) { btn.disabled = false; btn.textContent = '로그인'; }
   setLoginError('Supabase에 연결할 수 없습니다. URL과 네트워크를 확인해 주세요.');
  });
 }
 function doLogout() {
  var token = S.session && S.session.access_token;
  if (token && S.configured) {
   try { authLogout(token).catch(function () {}); } catch (e) {}
  }
  clearSession();
  S.session = null; S.items = []; S.meta = {}; S.kujiSeries = [];
  S.releases = []; S.releasesMissing = false;
  S.prizes = []; S.prizesMissing = false; S.prizeOpen = null; S.pzLb = false;
  S.loaded = false; S.loading = false; S.loadError = '';
  S.loginBusy = false;
  renderLogin('login', '');
 }

 /* ------------------------------------------------------------------ shell */
 function navItem(view, ico, title, sub) {
  return '<button type="button" class="nav-item" data-view="' + view + '"><span class="nav-ico">' + ico + '</span>' +
   '<span class="nav-label"><b>' + title + '</b><small>' + sub + '</small></span></button>';
 }
 function tabItem(view, ico, label) {
  return '<button type="button" class="tab-item" data-view="' + view + '"><span class="ti">' + ico + '</span><span>' + label + '</span></button>';
 }
 function initialOf(email) {
  var e = String(email || '?').trim();
  return e ? e.charAt(0).toUpperCase() : '?';
 }
 function renderShell() {
  if (!appEl) appEl = $('app');
  appEl.innerHTML =
   '<div class="app">' +
    '<aside class="sidebar">' +
     '<div class="brand">' + logoMark('sm') + '<div class="brand-text"><b>애니랩스</b><small>사내 관리</small></div></div>' +
     '<nav class="nav" aria-label="주 메뉴">' +
      navItem('stock', '📦', '재고·가격 조회', '국전 · 신도림') +
      navItem('market', '🔍', '시세 검색', '메루카리 중간가') +
      navItem('kuji', '🎟️', '제일복권 아카이브', '발매·예정 라인업') +
      navItem('archive', '🎴', '보유·시세 아카이브', '보유 쿠지 · 시세') +
      navItem('prize', '🏆', '경품피규어 발매', 'IP별 보기 · 공식 메이커 상세') +
     '</nav>' +
     '<div class="side-foot">' +
      '<div class="user-chip"><span class="user-av">' + esc(initialOf(S.session && S.session.email)) + '</span>' +
       '<div><b id="sideEmail">' + esc((S.session && S.session.email) || '') + '</b><small>직원 계정 · Supabase Auth</small></div></div>' +
      '<button type="button" class="btn ghost sm" data-act="logout">로그아웃</button>' +
     '</div>' +
    '</aside>' +
    '<div class="main">' +
     '<header class="topbar">' +
      '<div class="tb-title"><span class="tb-emoji" id="tbEmoji">📦</span><b id="tbTitle">재고·가격 조회</b><span class="tb-sub" id="tbSub">국전 · 신도림</span></div>' +
      '<div class="tb-right">' +
       '<div class="cur-toggle" role="group" aria-label="통화 전환">' +
        '<button type="button" data-cur="KRW">₩ 원</button>' +
        '<button type="button" data-cur="JPY">¥ 엔</button>' +
       '</div>' +
       '<span class="rate-badge" id="rateBadge" title="config.js의 JPY_TO_KRW_RATE 기본 환율로 환산합니다. 수정 가능."></span>' +
       '<button type="button" class="icon-btn mobile-logout" data-act="logout" aria-label="로그아웃" title="로그아웃">⎋</button>' +
      '</div>' +
     '</header>' +
     '<main class="view" id="view"></main>' +
    '</div>' +
    '<nav class="tabbar" aria-label="하단 메뉴">' +
     tabItem('stock', '📦', '재고') +
     tabItem('market', '🔍', '시세') +
     tabItem('kuji', '🎟️', '제일복권') +
     tabItem('archive', '🎴', '보유쿠지') +
     tabItem('prize', '🏆', '경품') +
    '</nav>' +
    '<div id="sheetRoot"></div>' +
    '<div id="relModalRoot"></div>' +
    '<div id="prizeModalRoot"></div>' +
    '<div id="lightboxRoot"></div>' +
    '<div id="pzLbRoot"></div>' +
    '<button type="button" class="to-top" id="toTop" data-act="to-top" aria-label="맨 위로" title="맨 위로">↑</button>' +
    '<div id="toast" class="toast" role="status" aria-live="polite"></div>' +
   '</div>';
  updateRateBadge();
 }

 /* ------------------------------------------------------------------ toast / copy */
 function toast(msg) {
  var el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { el.classList.remove('show'); }, 1900);
 }
 function copyText(text) {
  text = String(text || '');
  if (!text) return;
  function fallback() {
   try {
    var ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', '');
    ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    var ok = document.execCommand('copy');
    document.body.removeChild(ta);
    toast(ok ? '일본어 검색어를 복사했습니다' : '복사에 실패했습니다');
   } catch (e) { toast('복사에 실패했습니다'); }
  }
  if (navigator.clipboard && navigator.clipboard.writeText) {
   navigator.clipboard.writeText(text).then(function () { toast('일본어 검색어를 복사했습니다'); }, fallback);
  } else fallback();
 }

 /* ------------------------------------------------------------------ actions */
 function setView(v) {
  if (!S.session || !VIEWS[v] || S.view === v) return;
  S.view = v;
  closeRelModal();
  closePrizeModal();
  closeSheet();
  renderView();
  try { window.scrollTo(0, 0); } catch (e) {}
 }
 function setCurrency(c) {
  if (c !== 'KRW' && c !== 'JPY') return;
  if (S.currency === c) return;
  S.currency = c;
  try { localStorage.setItem(LS_CUR, c); } catch (e) {}
  if (S.session && S.loaded) renderView();
 }
 function setFilter(kind, val) {
  /* 클릭만으로 몰래 필터가 걸리지 않는다 — 여기서는 연도·월·작품·보기 전환만 다룬다 */
  if (kind === 'stock-cat') { S.stock.cat = val; }
  else if (kind === 'stock-store') { S.stock.store = val; }
  else if (kind === 'market-cat') { S.market.cat = val; }
  else if (kind === 'market-scope') { S.market.scope = val; }
  else if (kind === 'kuji-work') { S.kuji.work = val; }
  else if (kind === 'kuji-status') { S.kuji.status = val; }
  else if (kind === 'rel-status') { S.rel.status = val; }
  else if (kind === 'rel-sale') { S.rel.sale = val; }
  else if (kind === 'rel-cls') { S.rel.cls = val; }
  else if (kind === 'pz-maker') { S.prize.maker = val; }
  else if (kind === 'pz-cls') { S.prize.cls = val; }
  else if (kind === 'rel-mode') { S.rel.mode = val; S.rel.work = '전체'; S.rel.year = '전체'; S.rel.month = '전체'; S.rel.calDay = ''; S.rel.calAll = false; }
  else if (kind === 'pz-mode') { S.prize.mode = val; S.prize.work = '전체'; S.prize.year = '전체'; S.prize.month = '전체'; S.prize.calDay = ''; S.prize.calAll = false; }
  else if (kind === 'rel-year') { S.rel.year = val; if (val === '전체' || (S.rel.month !== '전체' && S.rel.month.indexOf(val) !== 0)) S.rel.month = '전체'; }
  else if (kind === 'rel-month') { S.rel.month = val; if (val !== '전체') S.rel.year = val.slice(0, 4); }
  else if (kind === 'rel-work') { S.rel.work = val; }
  else if (kind === 'pz-year') { S.prize.year = val; if (val === '전체' || (S.prize.month !== '전체' && S.prize.month.indexOf(val) !== 0)) S.prize.month = '전체'; }
  else if (kind === 'pz-month') { S.prize.month = val; if (val !== '전체') S.prize.year = val.slice(0, 4); }
  else if (kind === 'pz-work') { S.prize.work = val; }
  else return;
  if (kind.indexOf('rel-') === 0) { S.rel.calDay = ''; S.rel.calAll = false; S.rel.pop = 0; }
  if (kind.indexOf('pz-') === 0) { S.prize.calDay = ''; S.prize.calAll = false; S.prize.pop = 0; }
  renderView();
 }
 function handleAct(el, e) {
  var act = el.getAttribute('data-act');
  if (act === 'logout') { doLogout(); return; }
  if (act === 'to-top') { try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, 0); } return; }
  if (act === 'reset-filters') { resetFilters(el.getAttribute('data-rv')); return; }
  if (act === 'clear-search') {
   var sk = el.getAttribute('data-sk');
   if (S[sk]) {
    S[sk].q = ''; if (S[sk].pop !== undefined) S[sk].pop = 0;
    var sbx = el.closest ? el.closest('.search-box') : null;
    if (sbx) { sbx.classList.remove('has-q'); var sin = sbx.querySelector('input'); if (sin) { sin.value = ''; } }
    renderList();
   }
   return;
  }
  if (act === 'cal-step') { stepCal(Number(el.getAttribute('data-d')) || 0, el.getAttribute('data-k')); return; }
  if (act === 'cal-day') { setCalDay(el.getAttribute('data-k'), el.getAttribute('data-d') || '', el.getAttribute('data-side') === '1'); return; }
  if (act === 'cal-clear') { var ck0 = el.getAttribute('data-k'); if (ck0 === 'rel' || ck0 === 'prize') { (ck0 === 'rel' ? S.rel : S.prize).calDay = ''; renderView(); } return; }
  if (act === 'cal-back') { var bk = el.getAttribute('data-k'); if (bk === 'rel' || bk === 'prize') { var bf = bk === 'rel' ? S.rel : S.prize; bf.mode = 'year'; bf.calDay = ''; bf.calAll = false; bf.year = '전체'; bf.month = '전체'; bf.work = '전체'; renderView(); } return; }
  if (act === 'pop-go') { var pk = el.getAttribute('data-k'), pf = pk === 'rel' ? S.rel : S.prize; pf.pop = Math.max(0, (pf.pop || 0) + (Number(el.getAttribute('data-d')) || 0)); renderList(); return; }
  if (act === 'year-step') {
   var yk = el.getAttribute('data-k'), yf = yk === 'rel' ? S.rel : S.prize, ys = yearListOf(yk), cy = curYear(yk);
   var ny = ys[Math.max(0, Math.min(ys.length - 1, ys.indexOf(cy) + (Number(el.getAttribute('data-d')) || 1)))];
   if (ny && ny !== cy) { yf.year = ny; if (yf.month !== '전체' && yf.month.indexOf(ny) !== 0) yf.month = '전체'; renderView(); }
   return;
  }
  if (act === 'cal-today') { var tk = el.getAttribute('data-k'), tf = tk === 'rel' ? S.rel : S.prize; S.calYm = todayIso().slice(0, 7); tf.calDay = ''; tf.calAll = false; renderView(); return; }
  if (act === 'cal-all') { var ak = el.getAttribute('data-k'), af = ak === 'rel' ? S.rel : S.prize; af.calDay = ''; af.calAll = true; renderView(); return; }
  if (act === 'cal-go') { var gk = el.getAttribute('data-k'), gf = gk === 'rel' ? S.rel : S.prize; S.calYm = el.getAttribute('data-m'); gf.calDay = ''; gf.calAll = false; renderView(); return; }
  if (act === 'next-go') {
   var nk = el.getAttribute('data-k'), ni = Number(el.getAttribute('data-i')) || 0;
   if (nk === 'rel') S.relNext = ni; else S.prize.next = ni;
   var ns = $('side-' + nk);
   if (ns && (nk === 'rel' || nk === 'prize')) ns.outerHTML = sideHtml(nk); else renderView();
   return;
  }
  if (act === 'retry-load') { loadData(); return; }
  if (act === 'more') { var mk = el.getAttribute('data-k'); S.pg[mk] = (S.pg[mk] || PAGE_N) + PAGE_N; renderList(); return; }
  if (act === 'close-sheet') { closeSheet(); return; }
  if (act === 'sheet-bg') { if (e.target === el) closeSheet(); return; }
  if (act === 'rel-open') { var rid = el.getAttribute('data-relid'); if (!rid && el.closest) { var rc = el.closest('[data-relid]'); rid = rc ? rc.getAttribute('data-relid') : ''; } if (rid) openRelModal(rid); return; }
  if (act === 'rel-close') { closeRelModal(); return; }
  if (act === 'rel-close-bg') { if (e.target === el) closeRelModal(); return; }
  if (act === 'rel-lightbox') { if (!S.relOpen) return; S.lb = { relId: S.relOpen, pi: Number(el.getAttribute('data-pi')) || 0, ii: Number(el.getAttribute('data-ii')) || 0 }; renderLightbox(); return; }
  if (act === 'rel-lb-close') { closeLightbox(); return; }
  if (act === 'rel-lb-close-bg') { if (e.target === el) closeLightbox(); return; }
  if (act === 'rel-lb-step') { stepLightbox(Number(el.getAttribute('data-d')) || 0); return; }
  if (act === 'pz-open') { var pzid = el.getAttribute('data-pzid'); if (!pzid && el.closest) { var pc = el.closest('[data-pzid]'); pzid = pc ? pc.getAttribute('data-pzid') : ''; } if (pzid) openPrizeModal(pzid); return; }
  if (act === 'pz-close') { closePrizeModal(); return; }
  if (act === 'pz-close-bg') { if (e.target === el) closePrizeModal(); return; }
  if (act === 'pz-lb') { if (!S.prizeOpen) return; S.pzLb = true; renderPrizeModal(); return; }
  if (act === 'pz-lb-close') { S.pzLb = false; renderPrizeModal(); return; }
  if (act === 'pz-lb-close-bg') { if (e.target === el) { S.pzLb = false; renderPrizeModal(); } return; }
 }

 function onDocClick(e) {
  var t = e.target;
  if (!t || !t.closest) return;
  var cp = t.closest('[data-copy]');
  if (cp) { e.preventDefault(); e.stopPropagation(); copyText(cp.getAttribute('data-copy')); return; }
  var cur = t.closest('[data-cur]');
  if (cur) { setCurrency(cur.getAttribute('data-cur')); return; }
  var vw = t.closest('[data-view]');
  if (vw) { setView(vw.getAttribute('data-view')); return; }
  var act = t.closest('[data-act]');
  if (act) { handleAct(act, e); return; }
  var a = t.closest('a');
  if (a) return;
  var rcard = t.closest('.rcard[data-relid]');
  if (rcard) { openRelModal(rcard.getAttribute('data-relid')); return; }
  var pcard = t.closest('.pcard[data-pzid]');
  if (pcard) { openPrizeModal(pcard.getAttribute('data-pzid')); return; }
  var f = t.closest('[data-fkind]');
  if (f) { setFilter(f.getAttribute('data-fkind'), f.getAttribute('data-fval')); return; }
  var idEl = t.closest('[data-id]');
  if (idEl) { openSheet(idEl.getAttribute('data-id')); return; }
 }
 function onDocInput(e) {
  var t = e.target;
  if (!t || !t.dataset || !t.dataset.search) return;
  var k = t.dataset.search;
  if (!S[k]) return;
  S[k].q = t.value; if (S[k].pop !== undefined) S[k].pop = 0;
  var ins = qsa('[data-search="' + k + '"]');
  ins.forEach(function (x) { if (x !== t) x.value = t.value; var b = x.closest ? x.closest('.search-box') : null; if (b) b.classList.toggle('has-q', !!x.value); });
  renderList();
  if (!document.body.contains(t)) {   /* 연도별 뷰 안 검색창처럼 다시 그려지는 입력창은 포커스·커서 복원 */
   var ni = qsa('[data-search="' + k + '"]').filter(function (x) { return x.offsetWidth > 0; })[0];
   if (ni) { ni.focus(); try { ni.setSelectionRange(ni.value.length, ni.value.length); } catch (er) {} }
  }
 }
 function onDocChange(e) {
  var t = e.target;
  if (!t || !t.dataset || !t.dataset.select) return;
  var key = t.dataset.select, v = t.value;
  if (key === 'stock-sort') S.stock.sort = v;
  else if (key === 'market-sort') S.market.sort = v;
  else if (key === 'kuji-tier') { S.kuji.tier = v; }
  else if (key === 'kuji-sort') { S.kuji.sort = v; }
  else if (key === 'rel-year') { setFilter('rel-year', v); return; }
  else if (key === 'pz-year') { setFilter('pz-year', v); return; }
  else return;
  renderView();
 }
 function onDocSubmit(e) {
  if (e.target && e.target.id === 'loginForm') { e.preventDefault(); doLogin(); }
 }
 function onDocKey(e) {
  if (e.key === 'Escape') {
   if (S.pzLb) { S.pzLb = false; renderPrizeModal(); return; }
   if (S.prizeOpen) { closePrizeModal(); return; }
   if (S.lb) { closeLightbox(); return; }
   if (S.relOpen) { closeRelModal(); return; }
   closeSheet();
   return;
  }
  if (e.key === 'Enter' && e.target && e.target.classList && e.target.classList.contains('pcard') && e.target.getAttribute('data-pzid')) {
   openPrizeModal(e.target.getAttribute('data-pzid'));
   return;
  }
  if (S.lb && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
   stepLightbox(e.key === 'ArrowLeft' ? -1 : 1);
   return;
  }
  if (S.relOpen && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
   var pi = -1;
   if (S.lb) pi = S.lb.pi;
   var it = findRelease(S.relOpen);
   if (it && pi >= -1) {
    var pz = it.prizes || [];
    if (pz.length) {
     var cur = pi < 0 ? 0 : pi;
     var nx = Math.max(0, Math.min(pz.length - 1, cur + (e.key === 'ArrowLeft' ? -1 : 1)));
     S.lb = { relId: S.relOpen, pi: nx, ii: 0 };
     renderLightbox();
    }
   }
  }
 }

 /* ------------------------------------------------------------------ boot */
 function boot() {
  appEl = $('app');
  S.configured = isConfigured();
  try { S.currency = localStorage.getItem(LS_CUR) === 'JPY' ? 'JPY' : 'KRW'; } catch (e) { S.currency = 'KRW'; }
  if (!S.configured) { renderLogin('unconfigured'); return; }
  var sess = loadSession();
  if (!sess) { renderLogin('login', ''); return; }
  S.session = sess;
  renderSplash('로그인 상태 확인 중…');
  ensureFresh().then(function () {
   return authUser(S.session.access_token);
  }).then(function (r) {
   if (r.status === 401) throw { auth: true };
   if (!r.ok) throw { net: true };
   if (r.data && r.data.email) { S.session.email = r.data.email; saveSession(S.session); }
   renderShell();
   loadData();
  }).catch(function (err) {
   if (err && err.auth) {
    clearSession(); S.session = null;
    renderLogin('login', '로그인 세션이 만료되었습니다. 다시 로그인해 주세요.');
   } else {
    renderLogin('login', 'Supabase에 연결할 수 없습니다. 잠시 후 다시 시도해 주세요.');
   }
  });
 }

 function init() {
  document.addEventListener('click', onDocClick);
  document.addEventListener('error', onImgError, true);
  document.addEventListener('input', onDocInput);
  document.addEventListener('change', onDocChange);
  document.addEventListener('submit', onDocSubmit);
  document.addEventListener('keydown', onDocKey);
  window.addEventListener('scroll', function () {
   var b = $('toTop');
   if (b) b.classList.toggle('show', (window.pageYOffset || document.documentElement.scrollTop || 0) > 420);
  }, { passive: true });
  boot();
 }
 if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
 else init();

 /* 테스트/검증용 읽기 전용 상태 노출(토큰·세션은 노출하지 않음) */
 window.__anilabs = {
  jp: { title: jpTitle, item: jpItem, sim: jpSim, pz: jpPz, ch: jpCh },
  state: function () {
   var out = {
    configured: S.configured, loggedIn: !!S.session, email: S.session ? S.session.email : '',
    view: S.view, currency: S.currency, loaded: S.loaded, loading: S.loading,
    items: S.items.length, meta: S.meta, sheetId: S.sheetId, rate: rate(),
    stockCount: null, marketCount: null, kujiCount: null,
    kujiTab: S.view === 'archive' ? 'archive' : 'releases', releases: (S.releases || []).length, releasesMissing: !!S.releasesMissing,
    prizes: (S.prizes || []).length, prizesMissing: !!S.prizesMissing, prizeOpen: S.prizeOpen || null, pzLb: !!S.pzLb,
    releasesCount: null, prizeCount: null, relOpen: S.relOpen || null,
    relMode: S.rel.mode, pzMode: S.prize.mode, calYm: S.calYm, relCalDay: S.rel.calDay || '', pzCalDay: S.prize.calDay || '', pg: { stock: S.pg.stock, market: S.pg.market, kuji: S.pg.kuji, rel: S.pg.rel, prize: S.pg.prize },
    lb: S.lb ? { relId: S.lb.relId, pi: S.lb.pi, ii: S.lb.ii } : null,
    filters: { stock: S.stock, market: S.market, kuji: S.kuji, rel: S.rel, prize: S.prize }
   };
   if (S.loaded) {
    if (S.view === 'stock') out.stockCount = stockList().length;
    if (S.view === 'market') out.marketCount = marketList().length;
    if (S.view === 'prize') {
     out.prizeCount = prizesFiltered().length;
     out.prizeMode = S.prize.mode;
     out.prizeIp = S.prize.work;
     out.prizeIps = workGroups('prize', prizesFiltered()).length;
     out.prizeCards = document.querySelectorAll('#listArea .pcard').length;
     out.yCards = document.querySelectorAll('#listArea .ycard').length;
    }
    if (S.view === 'kuji') out.releasesCount = releasesFiltered().length;
    if (S.view === 'archive') out.kujiCount = kujiFiltered().length;
   }
   return out;
  }
 };
})();
