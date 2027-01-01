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
 var LIMIT_STOCK = 60;
 var LIMIT_MARKET = 48;

 var S = {
  configured: false,
  session: null,
  items: [],
  meta: {},
  kujiSeries: [],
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
  stock: { q: '', cat: '전체', store: '전체', sort: 'default', limit: LIMIT_STOCK },
  market: { q: '', cat: '전체', scope: 'mc', sort: 'default', limit: LIMIT_MARKET },
  kuji: { q: '', work: '전체', tier: '전체', status: '전체', sort: 'work' },
  rel: { q: '', status: '전체', view: 'date', year: '전체', group: '전체', init: '전체', featAll: false, date: '전체', cls: '전체', featPage: 0 },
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
 function terms(q) {
  q = String(q === null || q === undefined ? '' : q).trim().toLowerCase();
  return q ? q.split(/\s+/) : [];
 }
 function hay(it) {
  return (it.id + ' ' + it.name + ' ' + it.category + ' ' + (it.brand || '') + ' ' + (it.series || '') + ' ' +
   (it.jp_query || '') + ' ' + (it.kuji_set || '') + ' ' + (it.kuji_tier || '')).toLowerCase();
 }
 function match(it, ts) {
  if (!ts.length) return true;
  var h = hay(it);
  for (var i = 0; i < ts.length; i++) { if (h.indexOf(ts[i]) < 0) return false; }
  return true;
 }

 function stockList() {
  var f = S.stock, ts = terms(f.q);
  var out = S.items.filter(function (it) {
   if (f.cat !== '전체' && it.category !== f.cat) return false;
   if (f.store === '국전' && !(it.gj_stock > 0)) return false;
   if (f.store === '신도림' && !(it.sd_stock > 0)) return false;
   if (f.store === '품절' && (it.gj_stock + it.sd_stock) > 0) return false;
   return match(it, ts);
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
  var f = S.market, ts = terms(f.q);
  var out = S.items.filter(function (it) {
   if (f.scope === 'mc' && it.mc_mid === null) return false;
   if (f.cat !== '전체' && it.category !== f.cat) return false;
   return match(it, ts);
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
  var f = S.kuji, ts = terms(f.q);
  var out = S.items.filter(function (it) {
   if (it.category !== '제일복권') return false;
   if (f.work !== '전체' && (it.series || '기타') !== f.work) return false;
   if (f.tier !== '전체' && (it.kuji_tier || '기타') !== f.tier) return false;
   var tot = it.gj_stock + it.sd_stock;
   if (f.status === '재고 있음' && tot <= 0) return false;
   if (f.status === '품절' && tot > 0) return false;
   if (f.status === '시세 있음' && (it.mc_mid === null || it.mc_mid === undefined)) return false;
   return match(it, ts);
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
 var JP_P=/^(?:[^\s]{0,24}?\u304f\u3058|一番[^\s]{0,5}|\u3068\u308b\u30d1\u30ab[!！]?)\s*/i;
 var JP_X=/[\s－―–—～〜~]+/;
 var JP_S=/[～〜~]\s*([^～〜~]{2,24}?)\s*(?:[～〜~]|$)|(?:^|\s)[-－―–—\u30fc]\s*([^-－―–—\u30fc]{2,24}?)\s*[-－―–—\u30fc](?=\s|$)/;
 var JP_C=/[\u3040-\u30ff\u4e00-\u9fff]/;
 function jpL(t){return !JP_C.test(t)&&/[A-Za-z]/.test(t);}
 function jpCl(q){return String(q||'').replace(/【([^】]*)】/g,(m,c)=>/[\d販売予約再]/.test(c)?' ':' '+c+' ').replace(/[「」『』〈〉＜＞;；：]/g,' ').replace(/\s+/g,' ').trim();}
 function jpTk(s){return String(s).split(JP_X).map(x=>x.replace(JP_T,'')).filter(Boolean);}
 function jpSub(s){var m=s.match(JP_S);if(!m)return'';var t=(m[1]||m[2]||'').replace(JP_T,'');return t.length>=2&&t.length<=14&&!JP_N.test(t)?t:'';}
 function jpCh(n){var k=jpTk(jpCl(n)).filter(x=>!JP_N.test(x)),j=k.filter(x=>JP_C.test(x)),p=j.filter(x=>x.length>1&&x.length<=6)[0]||j[0]||k[0]||'',a;if(!p)return'';p=p.replace(/\u30d5\u30a3\u30ae\u30e5\u30a2$|\u8cde$/,'');a=p.split(/[&＆]/);if(a[1]&&a[0].length>=2)p=a[0];return /^[\u4e00-\u9fff]{4}$/.test(p)?p.slice(0,2):p;}
 function jpSim(q,n,t){q=jpCl(q);var s=jpSub(q),k=jpTk(q.replace(JP_P,'')).filter(x=>!JP_N.test(x)),l,r,g=0;if(!s&&!k.length)return q;if(s){l=s;var j=k.findIndex(x=>s.indexOf(x)>=0||x.indexOf(s)>=0);r=j>=0?k.slice(j+1):k;}else{l=k[0];if(jpL(k[0])&&jpL(k[1])&&(l+' '+k[1]).length<=16){l+=' '+k[1];g=1;}if(l.length<=4&&k[g+1]&&JP_C.test(k[g+1])&&(l+' '+k[g+1]).length<=16){l+=' '+k[g+1];g++;}l=l.replace(/^(.{3,12}[!！]).+$/,'$1');r=k.slice(g+1);}var c=jpCh(n||r.join(' '));if(c&&(c.length>11||c===l||l.indexOf(c)>=0||c.indexOf(l)>=0))c='';var o=l;if(t&&o.indexOf(t)<0)o+=' '+t;if(c&&(o+' '+c).length<=28)o+=' '+c;return o.length>28?o.slice(0,28):o;}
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
  var list = stockList(), shown = list.slice(0, S.stock.limit);
  var h = '<div class="result-line"><span><b>' + fmt(list.length) + '</b>종 중 <b>' + fmt(shown.length) + '</b>종 표시</span><span>항목을 누르면 상세 · 일본 4곳 검색</span>' + resetBtn('stock', !!(S.stock.q || S.stock.cat !== '전체' || S.stock.store !== '전체')) + '</div>';
  if (!list.length) {
   return h + '<div class="state-box"><b>검색 결과가 없습니다</b><span>다른 검색어나 필터를 시도해 보세요.</span></div>';
  }
  h += '<div class="slist">' + shown.map(stockRow).join('') + '</div>';
  if (list.length > shown.length) {
   h += '<div class="more-wrap"><button type="button" class="more-btn" data-act="more-stock">더 보기 · ' + fmt(list.length - shown.length) + '종 남음</button></div>';
  }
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
  var list = marketList(), shown = list.slice(0, S.market.limit);
  var h = '<div class="result-line"><span><b>' + fmt(list.length) + '</b>종 중 <b>' + fmt(shown.length) + '</b>종 표시</span><span>카드를 누르면 상세 · 4곳 링크는 바로 열림</span>' + resetBtn('market', !!(S.market.q || S.market.cat !== '전체' || S.market.scope !== 'mc')) + '</div>';
  if (!list.length) {
   return h + '<div class="state-box"><b>조건에 맞는 상품이 없습니다</b><span>검색어나 필터를 바꿔 보세요.</span></div>';
  }
  h += '<div class="mgrid">' + shown.map(marketCard).join('') + '</div>';
  if (list.length > shown.length) {
   h += '<div class="more-wrap"><button type="button" class="more-btn" data-act="more-market">더 보기 · ' + fmt(list.length - shown.length) + '종 남음</button></div>';
  }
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
  var list = kujiFiltered(), f = S.kuji;
  var total = 0;
  S.items.forEach(function (it) { if (it.category === '제일복권') total++; });
  var h = '<div class="result-line"><span><b>' + fmt(list.length) + '</b>종 표시 <span style="color:var(--F)">· 제일복권 전체 ' + fmt(total) + '종</span></span><span>' +
   (f.work === '전체' ? '작품별 아카이브' : '작품: ' + esc(f.work)) + '</span>' + resetBtn('kuji', !!(f.q || f.work !== '전체' || f.tier !== '전체' || f.status !== '전체')) + '</div>';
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
   keys.forEach(function (w) {
    var g = groups[w];
    g.sort(function (a, b) {
     var t = tierRank(a.kuji_tier) - tierRank(b.kuji_tier);
     if (t) return t;
     return String(a.id) < String(b.id) ? 1 : -1;
    });
    var inS = 0, mcN = 0;
    g.forEach(function (it) { if (it.gj_stock + it.sd_stock > 0) inS++; if (it.mc_mid !== null && it.mc_mid !== undefined) mcN++; });
    h += '<section class="kseries"><div class="kseries-head"><h2>' + esc(w) + '</h2>' +
     '<span class="cnt"><b>' + fmt(g.length) + '</b>종</span>' +
     '<span class="cnt">재고 있음 <b>' + fmt(inS) + '</b></span>' +
     '<span class="cnt">시세 <b>' + fmt(mcN) + '</b></span></div>' +
     '<div class="kgrid">' + g.map(kujiCard).join('') + '</div></section>';
   });
  } else {
   h += '<div class="kgrid">' + list.map(kujiCard).join('') + '</div>';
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
 function yenPrice(y) {
  if (!y) return '—';
  if (S.currency === 'JPY') return '¥' + fmt(y);
  return fmt(Math.round(y * rate())) + '원 <small>¥' + fmt(y) + '</small>';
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
 var REL_INITIALS = ['ㄱ', 'ㄴ', 'ㄷ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅅ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ', 'A-Z', '0-9'];
 var REL_CHO = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ';
 function relWork(it) { return String(it.work_ko || it.ip_ko || (it.title_ko || it.title) || '').trim(); }
 /* 대표 만화·애니 작품 그룹 — work_ko 가 조금씩 달라도(포켓몬 / 포켓몬 30주년, 건담 시리즈 등) 하나로 묶는다 */
 var REL_FEATURED_RULES = [
  ['원피스', '원피스'], ['onepiece', '원피스'], ['드래곤볼', '드래곤볼'],
  ['히어로 아카데미아', '나의 히어로 아카데미아'], ['홀로라이브', '홀로라이브'], ['나루토', '나루토'],
  ['주술회전', '주술회전'], ['귀멸', '귀멸의 칼날'], ['죠죠', '죠죠의 기묘한 모험'],
  ['포켓몬', '포켓몬'], ['건담', '건담'], ['에반게리온', '에반게리온'], ['하이큐', '하이큐!!'],
  ['진격의 거인', '진격의 거인'], ['헌터', '헌터×헌터'], ['블루 아카이브', '블루 아카이브'],
  ['체인소', '체인소 맨'], ['학원 아이돌마스터', '학원 아이돌마스터'], ['토이 스토리', '토이 스토리'],
  ['짱구', '짱구는 못말려'], ['mofusand', 'mofusand'], ['고지라', '고지라'], ['나츠메', '나츠메 우인장'],
  ['nikke', '승리의 여신: NIKKE'], ['다마고치', '다마고치'], ['tamagotchi', '다마고치'],
  ['디즈니', '디즈니'], ['프리큐어', '프리큐어'], ['우마무스메', '우마무스메 프리티 더비'],
  ['카드캡터', '카드캡터 사쿠라'], ['스트리트 파이터', '스트리트 파이터'], ['킹덤', '킹덤'],
  ['마리오', '슈퍼 마리오'], ['곰돌이 푸', '곰돌이 푸'], ['fate', 'Fate/Grand Order'],
  ['냥코', '냥코 대전쟁'], ['5등분', '5등분의 신부'], ['해리 포터', '해리 포터'], ['bleach', 'BLEACH'],
  ['페르소나', '페르소나'], ['가면라이더', '가면라이더'], ['울트라맨', '울트라맨'], ['도라에몽', '도라에몽'],
  ['최애의 아이', '최애의 아이'], ['프리렌', '장송의 프리렌'], ['블루 록', '블루 록'], ['도쿄 구울', '도쿄 구울'],
  ['death note', 'DEATH NOTE'], ['은혼', '은혼'], ['베르세르크', '베르세르크'], ['공각기동대', '공각기동대'],
  ['톰과 제리', '톰과 제리'], ['스폰지밥', '스폰지밥'], ['스플래툰', '스플래툰'], ['동물의 숲', '동물의 숲'],
  ['커비', '별의 커비'], ['무민', '무민'], ['근육맨', '근육맨'], ['스미코', '스미코구라시'],
  ['오란', '오란고교 호스트부'], ['리락쿠마', '리락쿠마'], ['오분구', '오분구와 함께'],
  ['카와이소니', '카와이소니!'], ['파워퍼프', '파워퍼프 걸즈'], ['to love', 'To LOVE'], ['아이카츠', '아이카츠!'],
  ['케로로', '케로로 중사'], ['바키', '바키'], ['유☆유☆', '유☆유☆백서'], ['카이지', '카이지'],
  ['오버로드', '오버로드'], ['단다단', '단다단'], ['마리지', '마리지 톡신'], ['카구라바치', '카구라바치'],
  ['붕괴', '붕괴: 스타레일'], ['fairy tail', 'FAIRY TAIL'], ['메이드 인 어비스', '메이드 인 어비스'],
  ['약사', '약사의 혼잣말'], ['슬라임', '전생했더니 슬라임이었던 건에 대하여']
 ];
 var REL_FEATURED = [];
 (function () {
  for (var i = 0; i < REL_FEATURED_RULES.length; i++) {
   var g = REL_FEATURED_RULES[i][1];
   if (g && REL_FEATURED.indexOf(g) < 0) REL_FEATURED.push(g);
  }
 })();
 function featuredGroup(it) {
  var s = relWork(it).toLowerCase();
  if (!s) return '';
  for (var i = 0; i < REL_FEATURED_RULES.length; i++) {
   if (s.indexOf(REL_FEATURED_RULES[i][0]) >= 0) return REL_FEATURED_RULES[i][1];
  }
  return '';
 }
 function relInitial(str) {
  var s = String(str || '').trim();
  if (!s) return '';
  var ch = s.charAt(0), c = ch.charCodeAt(0);
  if (c >= 0xAC00 && c <= 0xD7A3) {
   var cho = REL_CHO.charAt(Math.floor((c - 0xAC00) / 588));
   var map = { 'ㄲ': 'ㄱ', 'ㄸ': 'ㄷ', 'ㅃ': 'ㅂ', 'ㅆ': 'ㅅ', 'ㅉ': 'ㅈ' };
   return map[cho] || cho;
  }
  if (/[A-Za-z]/.test(ch)) return 'A-Z';
  if (/[0-9]/.test(ch)) return '0-9';
  return '';
 }
 function relInitRank(v) { var i = REL_INITIALS.indexOf(v); return i < 0 ? 99 : i; }
 function relYear(it) {
  var d = String(it.release_date || it.online_date || it.release_month || '');
  return /^\d{4}/.test(d) ? d.slice(0, 4) : '';
 }
 function relMonth(it) {
  var d = String(it.release_date || it.online_date || it.release_month || '');
  var m = d.match(/^(\d{4})-(\d{2})/);
  return m ? (m[1] + '-' + m[2]) : '0000-00';
 }
 function relMatch(it, ts) {
  if (!ts.length) return true;
  var h = (it.id + ' ' + it.title + ' ' + (it.title_ko || '') + ' ' + (it.work_ko || '') + ' ' + (it.ip_ko || '') + ' ' + (it.category || '') + ' ' +
   (it.stores || '') + ' ' + (it.release_label || '') + ' ' + relPrizeText(it)).toLowerCase();
  for (var i = 0; i < ts.length; i++) { if (h.indexOf(ts[i]) < 0) return false; }
  return true;
 }
 function relBaseFiltered(skipInit, skipGroup) {
  var f = S.rel, ts = terms(f.q);
  return (S.releases || []).filter(function (it) {
   if (f.status === '발매 예정' && relState(it) !== 'upcoming') return false;
   if (f.status === '최근 발매' && relState(it) !== 'recent') return false;
   if (f.year && f.year !== '전체' && relYear(it) !== f.year) return false;
   if (f.cls && f.cls !== '전체' && relCls(it) !== f.cls) return false;
   if (f.date && f.date !== '전체' && relDateKey(it) !== f.date) return false;
   if (!skipGroup && f.group && f.group !== '전체' && featuredGroup(it) !== f.group) return false;
   if (!skipInit && f.init && f.init !== '전체' && relInitial(relWork(it)) !== f.init) return false;
   return relMatch(it, ts);
  });
 }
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
  var f = S.rel;
  var out = relBaseFiltered(false);
  if (f.view === 'work') {
   out.sort(function (a, b) {
    var ia = relInitRank(relInitial(relWork(a))), ib = relInitRank(relInitial(relWork(b)));
    if (ia !== ib) return ia - ib;
    var c = relWork(a).localeCompare(relWork(b), 'ko');
    if (c !== 0) return c;
    /* 같은 작품 안의 시리즈도 최신 발매일이 먼저 */
    var d = relDateDesc(a, b);
    if (d !== 0) return d;
    var c2 = String(a.title_ko || a.title).localeCompare(String(b.title_ko || b.title), 'ko');
    if (c2 !== 0) return c2;
    return String(a.id) < String(b.id) ? -1 : (String(a.id) > String(b.id) ? 1 : 0);
   });
  } else {
   /* 발매일순 — 최신 발매일(2027/2026)이 위, 2009년이 아래 */
   out.sort(function (a, b) {
    var d = relDateDesc(a, b);
    if (d !== 0) return d;
    return String(a.id) < String(b.id) ? -1 : (String(a.id) > String(b.id) ? 1 : 0);
   });
  }
  return out;
 }
 function relImgHtml(url, cls, alt) {
  return '<img class="relimg ' + (cls || '') + '" src="' + esc(url) + '" alt="' + esc(alt || '') + '" loading="lazy" decoding="async" referrerpolicy="no-referrer">';
 }
 function phImgSvg() {
  return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>';
 }
 function relCoverHtml(it) {
  return '<div class="rcov' + (it.cover_url ? '' : ' imgfail') + '">' +
   (it.cover_url ? relImgHtml(it.cover_url, 'rcov-img', it.title_ko || it.title) : '') +
   '<span class="rcov-ph" aria-hidden="true">' + phImgSvg() + '<em>대표 이미지 준비 중</em></span>' +
   '<div class="rcov-badges">' + relBadges(it) + '</div>' +
   '<span class="rip rcov-ip">' + esc(relWork(it) || it.category || '') + '</span>' +
  '</div>';
 }
 function relDateRows(it) {
  var dateRow = '';
  if (it.release_date) dateRow += '<span class="rd"><small>점포 발매</small><b>' + dateWithDay(it.release_date) + '</b></span>';
  else if (it.release_label) dateRow += '<span class="rd"><small>점포 발매</small><b>' + esc(it.release_label) + '</b></span>';
  else if (it.shop_sale) dateRow += '<span class="rd"><small>점포 발매</small><b>' + esc(String(it.release_month || '').replace('-', '.')) + ' 예정</b></span>';
  else dateRow += '<span class="rd"><small>점포 판매</small><b>온라인 판매 전용</b></span>';
  if (it.online_sale) {
   if (it.online_date) dateRow += '<span class="rd"><small>온라인 판매</small><b>' + dateWithDay(it.online_date) + '</b></span>';
   else if (it.online_label) dateRow += '<span class="rd"><small>온라인 판매</small><b>' + esc(it.online_label) + '</b></span>';
  }
  return dateRow;
 }
 function releaseCard(it) {
  var u = relUrls(it);
  var pz = (it.prizes && it.prizes.length) ? it.prizes : [];
  var thumbs;
  if (pz.length) {
   var picks = [];
   for (var i = 0; i < pz.length && picks.length < 4; i++) { if (pz[i].img_url) picks.push(pz[i]); }
   thumbs = '<div class="rpzbar">' +
    '<div class="rpzthumbs">' + picks.map(function (p) {
     return '<span class="pzthumb' + (p.img_url ? '' : ' imgfail') + '">' +
      (p.img_url ? relImgHtml(p.img_url, '', relPrizeKo(p)) : '') +
      '<span class="pzt">' + esc(relTierKo(p)) + '</span></span>';
    }).join('') +
    (pz.length > picks.length ? '<span class="pzmore">+' + fmt(pz.length - picks.length) + '</span>' : '') +
    '</div>' +
    '<button type="button" class="pzopen" data-act="rel-open" data-relid="' + esc(it.id) + '">상 구성 ' + fmt(pz.length) + '종 보기 →</button>' +
   '</div>';
  } else {
   thumbs = '<div class="rpzbar rpzempty">' +
    '<span class="pznone">아직 공식 페이지에 상품 이미지/구성이 공개되지 않았습니다</span>' +
    '<button type="button" class="pzopen" data-act="rel-open" data-relid="' + esc(it.id) + '">상세 보기 →</button>' +
   '</div>';
  }
  return '<article class="rcard" data-relid="' + esc(it.id) + '">' +
   relCoverHtml(it) +
   '<div class="rbody">' +
    '<h3 class="rtitle">' + esc(it.title_ko || it.title) + '</h3>' +
    '<div class="rtitle-ja">' + esc(it.title) + '</div>' +
    '<div class="rdates">' + relDateRows(it) + '</div>' +
    '<div class="rprice-row"><div class="rprice"><small>1회 정가</small><b>' + yenPrice(it.price_yen) + '</b></div>' +
     '<div class="rpc"><small>경품</small><b>' + (pz.length ? fmt(pz.length) + '종' : '미공개') + '</b>' +
      (it.double_chance ? '<em>더블찬스</em>' : '') + '</div></div>' +
    thumbs +
    '<div class="rlinks"><a class="go off" href="' + esc(it.official_url) + '" target="_blank" rel="noopener noreferrer">1kuji.com 공식 페이지</a>' +
     '<div class="acts">' + platformLinks(u) + '</div></div>' +
   '</div>' +
  '</article>';
 }
 function releaseListHtml() {
  var list = releasesFiltered();
  var f = S.rel;
  var mode = f.view === 'work' ? '작품·자음순' : '발매일순';
  var bits = [mode];
  if (f.group && f.group !== '전체') bits.push('작품 ' + f.group);
  if (f.init !== '전체') bits.push('초성 ' + f.init);
  if (f.year !== '전체') bits.push(f.year + '년');
  if (f.cls !== '전체') bits.push(f.cls);
  if (f.date !== '전체') bits.push(f.date + ' 발매');
  bits.push('공식 1kuji.com');
  var h = '<div class="result-line"><span><b>' + fmt(list.length) + '</b>종 표시 <span style="color:var(--F)">· ' + esc(bits.join(' · ')) + '</span></span><span>카드를 누르면 상별 상품 이미지 · 일본 4곳 링크는 바로 열림</span>' + resetBtn('rel', !!(f.q || f.status !== '전체' || f.year !== '전체' || f.group !== '전체' || f.init !== '전체' || f.date !== '전체' || f.cls !== '전체')) + '</div>';
  if (!list.length) {
   return h + '<div class="state-box"><b>조건에 맞는 라인업이 없습니다</b><span>검색어나 필터(연도 · 초성 · 상태)를 바꿔 보세요.</span></div>';
  }
  if (f.view === 'work') {
   var groups = [], gmap = {};
   list.forEach(function (it) {
    var w = relWork(it) || '기타';
    if (!gmap[w]) { gmap[w] = { work: w, init: relInitial(w), items: [] }; groups.push(gmap[w]); }
    gmap[w].items.push(it);
   });
   h += groups.map(function (g) {
    return '<section class="rwgroup">' +
     '<div class="rwhead"><span class="rinit">' + esc(g.init || '·') + '</span>' +
      '<h3 class="rwname">' + esc(g.work) + '</h3>' +
      '<span class="rwcount">' + fmt(g.items.length) + '종</span>' +
      (g.items.length > 1 ? '<span class="rwmulti">같은 작품 묶음</span>' : '') +
     '</div>' +
     '<div class="rgrid">' + g.items.map(releaseCard).join('') + '</div>' +
    '</section>';
   }).join('');
   return h;
  }
  var months = [], mmap = {};
  list.forEach(function (it) {
   var m = relMonth(it);
   if (!mmap[m]) { mmap[m] = { key: m, items: [] }; months.push(mmap[m]); }
   mmap[m].items.push(it);
  });
  h += months.map(function (g) {
   var ok = /^\d{4}-\d{2}$/.test(g.key) && g.key !== '0000-00';
   var y = g.key.slice(0, 4), mo = g.key.slice(5, 7);
   var lbl = ok ? (y + '년 ' + Number(mo) + '월') : '발매월 미정';
   var upcoming = g.items.every(function (x) { return relState(x) === 'upcoming'; });
   return '<section class="rwgroup rmonth">' +
    '<div class="rwhead"><span class="rinit">' + esc(ok ? (Number(mo) + '월') : '미정') + '</span>' +
     '<h3 class="rwname">' + esc(lbl) + '</h3>' +
     '<span class="rwcount">' + fmt(g.items.length) + '종</span>' +
     '<span class="rwmulti">' + (upcoming ? '발매 예정' : '발매') + '</span>' +
    '</div>' +
    '<div class="rgrid">' + g.items.map(releaseCard).join('') + '</div>' +
   '</section>';
  }).join('');
  return h;
 }
 function releasesViewHtml() {
  var f = S.rel, all = S.releases || [];
  var up = 0, rec = 0, fetched = '', pzN = 0, pzTotal = 0, imgN = 0;
  var yearCnt = {}, initCnt = {};
  all.forEach(function (it) {
   if (relState(it) === 'upcoming') up++; else rec++;
   if (it.fetched_at && String(it.fetched_at) > fetched) fetched = String(it.fetched_at);
   if (it.prizes && it.prizes.length) {
    pzN++;
    pzTotal += it.prizes.length;
    it.prizes.forEach(function (p) { if (p.img_url) imgN++; });
   }
   var y = relYear(it); if (y) yearCnt[y] = (yearCnt[y] || 0) + 1;
  });
  // 초성 개수는 현재 상태·연도·검색 필터가 적용된 목록 기준(초성 필터 제외)
  relBaseFiltered(true).forEach(function (it) {
   var ini = relInitial(relWork(it)); if (ini) initCnt[ini] = (initCnt[ini] || 0) + 1;
  });
  var initTotal = 0;
  REL_INITIALS.forEach(function (x) { initTotal += (initCnt[x] || 0); });
  var years = ['전체'].concat(Object.keys(yearCnt).sort().reverse());
  var groupCnt = {}, groupTotal = 0;
  relBaseFiltered(true, true).forEach(function (it) {
   groupTotal++;
   var g = featuredGroup(it);
   if (g) groupCnt[g] = (groupCnt[g] || 0) + 1;
  });
  var featKeys = REL_FEATURED.filter(function (g) { return groupCnt[g]; });
  if (f.group && f.group !== '전체' && featKeys.indexOf(f.group) < 0) featKeys.push(f.group);

  var main = '';
  main += '<div class="vhead"><div><h1>🎟️ 제일복권 발매·예정 라인업</h1>' +
   '<div class="vhead-sub">일본 공식 1kuji.com의 최근 발매·발매 예정 라인업을 대표 이미지·한글 번역·상별 상품 이미지와 함께, 작품별·자음순으로도 정리해 봅니다.</div>' +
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
  var sts = ['전체', '발매 예정', '최근 발매'];
  main += '<div class="relhead">' +
   searchBox('rel', f.q, '작품 · 시리즈 · 상품명 검색 (한국어/일본어)', '발매 라인업 검색', 'rel-search') +
   '<div class="chips clsbar" role="group" aria-label="상품 분류">' + clsBarHtml('rel', f.cls) + '</div>' +
   '<div class="relctl">' +
    '<div class="seg rel-viewseg" role="group" aria-label="보기 방식">' +
     '<button type="button" class="' + (f.view === 'date' ? 'active' : '') + '" data-fkind="rel-view" data-fval="date">📅 발매일순</button>' +
     '<button type="button" class="' + (f.view === 'work' ? 'active' : '') + '" data-fkind="rel-view" data-fval="work">🔤 작품·자음순</button>' +
    '</div>' +
    '<div class="seg rel-statusseg" role="group" aria-label="발매 상태 필터">' + sts.map(function (s) {
     return '<button type="button" class="' + (f.status === s ? 'active' : '') + '" data-fkind="rel-status" data-fval="' + esc(s) + '">' + esc(s) + '</button>';
    }).join('') + '</div>' +
   '</div>' +
   '<div class="relfilter relyearfilter"><span class="relflabel">발매 연도</span>' +
    '<div class="relyearrow">' +
     '<button type="button" class="chip relyear-all' + (f.year === '전체' ? ' active' : '') + '" data-fkind="rel-year" data-fval="전체">전체 <small>' + fmt(all.length) + '</small></button>' +
     '<div class="relyears" role="listbox" aria-label="발매 연도 스크롤 선택" tabindex="0">' +
      years.filter(function (y) { return y !== '전체'; }).map(function (y) {
       var cnt = yearCnt[y] || 0;
       return '<button type="button" role="option" aria-selected="' + (f.year === y ? 'true' : 'false') + '" class="ryear' + (f.year === y ? ' active' : '') + '" data-fkind="rel-year" data-fval="' + esc(y) + '">' + esc(y) + '년 <small>' + fmt(cnt) + '종</small></button>';
      }).join('') +
     '</div>' +
     '<select class="relyear-select" data-select="rel-year" aria-label="발매 연도 선택">' +
      '<option value="전체"' + (f.year === '전체' ? ' selected' : '') + '>전체 (' + fmt(all.length) + '종)</option>' +
      years.filter(function (y) { return y !== '전체'; }).map(function (y) {
       var cnt = yearCnt[y] || 0;
       return '<option value="' + esc(y) + '"' + (f.year === y ? ' selected' : '') + '>' + esc(y) + '년 (' + fmt(cnt) + '종)</option>';
      }).join('') +
     '</select>' +
     '<span class="relyearhint" aria-hidden="true">↕<br>스크롤</span>' +
    '</div>' +
   '</div>' +
   '<div class="relfilter"><span class="relflabel">작품 초성</span><div class="chips rel-inits">' +
    '<button type="button" class="chip initchip' + (f.init === '전체' ? ' active' : '') + '" data-fkind="rel-init" data-fval="전체">전체</button>' +
    REL_INITIALS.map(function (ini) {
     var n = initCnt[ini] || 0;
     return '<button type="button" class="chip initchip' + (f.init === ini ? ' active' : '') + (n ? '' : ' dim') + '" data-fkind="rel-init" data-fval="' + esc(ini) + '">' + esc(ini) + (n ? ' <small>' + fmt(n) + '</small>' : '') + '</button>';
    }).join('') +
   '</div></div>' +
  '</div>';
  var FEAT_LIMIT = 18;
  var shownKeys = featKeys.slice();
  var hiddenN = 0;
  if (!f.featAll && shownKeys.length > FEAT_LIMIT) {
   hiddenN = shownKeys.length - FEAT_LIMIT;
   shownKeys = shownKeys.slice(0, FEAT_LIMIT);
   if (f.group && f.group !== '전체' && shownKeys.indexOf(f.group) < 0) {
    shownKeys.push(f.group);
    hiddenN--;
   }
  }
  main += tilesHtml('rel');
  main += '<div class="relfeat" role="group" aria-label="대표 만화·애니 작품 그룹">' +
   '<div class="relfeat-head"><span class="relfeat-title">⭐ 인기 작품 바로가기</span><span class="relfeat-sub">대표 만화·애니 작품만 모아 보기 · 다시 누르면 해제</span></div>' +
   '<div class="relfeat-chips">' +
    '<button type="button" class="chip featchip' + ((f.group || '전체') === '전체' ? ' active' : '') + '" data-fkind="rel-group" data-fval="전체">전체 <small>' + fmt(groupTotal) + '</small></button>' +
    shownKeys.map(function (g) {
     return '<button type="button" class="chip featchip' + (f.group === g ? ' active' : '') + '" data-fkind="rel-group" data-fval="' + esc(g) + '">' + esc(g) + ' <small>' + fmt(groupCnt[g] || 0) + '종</small></button>';
    }).join('') +
    ((featKeys.length > FEAT_LIMIT)
     ? '<button type="button" class="chip featmore" data-fkind="rel-featmore">' + (f.featAll ? '접기 ▲' : '＋ 작품 ' + fmt(hiddenN) + '개 더 보기 ▼') + '</button>'
     : '') +
   '</div>' +
  '</div>';
  main += '<div id="listArea">' + releaseListHtml() + '</div>';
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
      '<div class="rm-meta"><span class="rm-price">1회 정가 <b>' + yenPrice(it.price_yen) + '</b></span>' +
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
    '<img class="lb-img" src="' + esc(imgs[ii]) + '" alt="' + esc(relPrizeKo(p)) + '" referrerpolicy="no-referrer">' +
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
 var PZ_MONTH_FIRST = 12;
 var PZ_MONTH_STEP = 24;
 function pzDefault() {
  return { q: '', maker: '전체', year: '전체', month: '전체', sort: 'work', work: '전체', init: '전체', featAll: false, shown: {}, date: '전체', cls: '전체', featPage: 0, next: 0 };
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
   it.maker_ko, it.maker, it.release_label, it.release_month, meta.line_ja || '', meta.size || ''].join(' ').toLowerCase();
 }
 function pzMatch(it, ts) {
  if (!ts.length) return true;
  var h = pzHay(it);
  for (var i = 0; i < ts.length; i++) { if (h.indexOf(ts[i]) < 0) return false; }
  return true;
 }
 /* 현재 필터(검색·메이커·연도·월·작품·초성)에서 skip 에 적은 축만 빼고 거른다 */
 function pzItems(skip) {
  var f = S.prize, ts = terms(f.q);
  skip = skip || '';
  return (S.prizes || []).filter(function (it) {
   if (skip.indexOf('maker') < 0 && f.maker !== '전체' && pzMakerGroup(it) !== f.maker) return false;
   if (skip.indexOf('year') < 0 && f.year !== '전체' && pzYearStr(it) !== f.year) return false;
   if (skip.indexOf('month') < 0 && f.month !== '전체' && pzMonthKey(it) !== f.month) return false;
   if (f.cls && f.cls !== '전체' && pzCls(it) !== f.cls) return false;
   if (f.date && f.date !== '전체' && String(it.release_date || '') !== f.date) return false;
   if (skip.indexOf('work') < 0 && f.work !== '전체' && pzWorkKey(it) !== f.work) return false;
   if (skip.indexOf('init') < 0 && f.init !== '전체' && relInitial(it.work_ko || '') !== f.init) return false;
   return pzMatch(it, ts);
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
   if (!g) { g = map[w] = { work: w, init: relInitial(w), items: [], makers: {}, latest: '', cover: '', coverKey: '' }; works.push(g); }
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
 function pzCoverHtml(it) {
  return '<div class="pcov' + (it.cover_url ? '' : ' imgfail') + '">' +
   (it.cover_url ? '<img class="pcov-img" src="' + esc(it.cover_url) + '" alt="' + esc(it.title_ko || it.title_ja) + '" loading="lazy" decoding="async" referrerpolicy="no-referrer">' : '') +
   '<span class="pcov-ph" aria-hidden="true">' + phImgSvg() + '<em>공식 이미지 준비 중</em></span>' +
   '<div class="pcov-badges">' + pzBadge(it) + '</div>' +
   '<span class="mkbadge mk-' + esc((it.meta && it.meta.maker_key) || 'other') + ' pz-mk">' + esc(it.maker_ko || it.maker || '') + '</span>' +
  '</div>';
 }
 function prizeCard(it) {
  var spec = [pzSizeText(it), pzKindText(it)].filter(Boolean).join(' · ');
  return '<article class="rcard pcard" data-pzid="' + esc(it.id) + '" tabindex="0" role="button" aria-label="' + esc((it.title_ko || it.title_ja) + ' 상세 보기') + '">' +
   pzCoverHtml(it) +
   '<div class="rbody">' +
    '<h3 class="rtitle">' + esc(it.title_ko || it.title_ja) + '</h3>' +
    '<div class="rtitle-ja">' + esc(it.title_ja || '') + '</div>' +
    '<div class="pm-row">' +
     (it.work_ko ? '<span class="pm-work">' + esc(it.work_ko) + '</span>' : '') +
     (it.chars_ko ? '<span class="pm-char">' + esc(it.chars_ko) + '</span>' : '') +
    '</div>' +
    '<div class="pm-foot">' +
     '<span class="pm-date">' + (it.release_date ? dateWithDay(it.release_date) : esc(it.release_label || '')) + '</span>' +
     (spec ? '<span class="pm-spec">' + esc(spec) + '</span>' : '') +
    '</div>' +
    (it.line ? '<div class="pm-tags"><span class="rip pm-line">' + esc(it.line) + '</span></div>' : '') +
   '</div>' +
  '</article>';
 }
 function pzIpCard(g) {
  return '<button type="button" class="ipcard" data-fkind="pz-work" data-fval="' + esc(g.work) + '" aria-label="' + esc(g.work) + ' ' + fmt(g.items.length) + '종 모아 보기">' +
   '<span class="ipcov' + (g.cover ? '' : ' imgfail') + '">' +
    (g.cover ? '<img class="ipcov-img" src="' + esc(g.cover) + '" alt="' + esc(g.work) + '" loading="lazy" decoding="async" referrerpolicy="no-referrer">' : '') +
    '<span class="ipcov-ph" aria-hidden="true">' + phImgSvg() + '<em>공식 이미지 준비 중</em></span>' +
    (g.init ? '<span class="ipinit">' + esc(g.init) + '</span>' : '') +
    '<span class="ipcnt">' + fmt(g.items.length) + '종</span>' +
   '</span>' +
   '<span class="ipbody">' +
    '<span class="ipname">' + esc(g.work) + '</span>' +
    '<span class="ipmeta">' + (g.latest ? '최근 ' + esc(pzMonthLabel(g.latest)) : '발매월 미정') + '</span>' +
    pzMkDistHtml(g, 2) +
   '</span>' +
  '</button>';
 }
 function pzIpGridHtml(list) {
  var works = pzWorks(list);
  var h = '<div class="result-line"><span><b>' + fmt(works.length) + '</b>개 IP · <b>' + fmt(list.length) + '</b>종 <span style="color:var(--F)">· 작품 카드를 누르면 그 IP만 모아 봅니다</span></span><span>최신 공식 이미지 · 총 종수 · 최근 발매월 · 메이커 분포</span>' + resetBtn('prize', pzDirty()) + '</div>';
  if (!works.length) return h + '<div class="state-box"><b>조건에 맞는 경품피규어가 없습니다</b><span>검색어나 필터(초성 · 메이커 · 발매 연도/월)를 바꿔 보세요.</span></div>';
  return h + '<div class="ipgrid">' + works.map(pzIpCard).join('') + '</div>';
 }
 function pzIpDetailHtml(list) {
  var f = S.prize;
  var all = (S.prizes || []).filter(function (it) { return pzWorkKey(it) === f.work; });
  var g = pzWorks(all)[0];
  if (!g) return pzIpGridHtml(list);
  var h = '<div class="iphead">' +
   '<button type="button" class="ipback" data-fkind="pz-work" data-fval="전체">← 전체 IP 보기</button>' +
   '<div class="iphero">' +
    '<span class="iphero-cov' + (g.cover ? '' : ' imgfail') + '">' +
     (g.cover ? '<img class="iphero-img" src="' + esc(g.cover) + '" alt="' + esc(g.work) + '" loading="lazy" decoding="async" referrerpolicy="no-referrer">' : '') +
     '<span class="ipcov-ph" aria-hidden="true">' + phImgSvg() + '</span>' +
    '</span>' +
    '<div class="iphero-txt">' +
     '<div class="iphero-name">' + (g.init ? '<span class="rinit">' + esc(g.init) + '</span>' : '') + '<h2>' + esc(g.work) + '</h2></div>' +
     '<div class="iphero-meta"><b>' + fmt(g.items.length) + '종</b>' + (g.latest ? ' · 최근 ' + esc(pzMonthLabel(g.latest)) : '') + '</div>' +
     pzMkDistHtml(g, 6) +
    '</div>' +
   '</div>' +
  '</div>';
  var bits = ['IP별 보기', '작품 ' + g.work];
  if (f.maker !== '전체') bits.push('메이커 ' + f.maker);
  if (f.year !== '전체') bits.push(f.year + '년');
  if (f.month !== '전체') bits.push(pzMonthLabel(f.month));
  h += '<div class="result-line"><span><b>' + fmt(list.length) + '</b>종 표시' + (list.length !== g.items.length ? ' <span style="color:var(--F)">/ 전체 ' + fmt(g.items.length) + '종</span>' : '') + ' <span style="color:var(--F)">· ' + esc(bits.join(' · ')) + '</span></span><span>카드를 누르면 공식 이미지 · 상세 · 일본 4곳 시세 바로검색</span>' + resetBtn('prize', pzDirty()) + '</div>';
  if (!list.length) return h + '<div class="state-box"><b>조건에 맞는 경품피규어가 없습니다</b><span>검색어나 필터(메이커 · 발매 연도/월)를 바꿔 보세요.</span></div>';
  return h + '<div class="rgrid">' + list.map(prizeCard).join('') + '</div>';
 }
 function prizeListHtml() {
  var list = prizesFiltered();
  var f = S.prize;
  if (f.sort === 'work') {
   if (f.work !== '전체') return pzIpDetailHtml(list);
   return pzIpGridHtml(list);
  }
  var bits = ['발매일순'];
  if (f.maker !== '전체') bits.push('메이커 ' + f.maker);
  if (f.year !== '전체') bits.push(f.year + '년');
  if (f.month !== '전체') bits.push(pzMonthLabel(f.month));
  if (f.work !== '전체') bits.push('작품 ' + f.work);
  if (f.cls !== '전체') bits.push(f.cls);
  if (f.date !== '전체') bits.push(f.date + ' 발매');
  bits.push('공식 메이커 상세');
  var h = '<div class="result-line"><span><b>' + fmt(list.length) + '</b>종 표시 <span style="color:var(--F)">· ' + esc(bits.join(' · ')) + '</span></span><span>카드를 누르면 공식 이미지 · 상세 · 일본 4곳 시세 바로검색</span>' + resetBtn('prize', pzDirty()) + '</div>';
  if (!list.length) {
   return h + '<div class="state-box"><b>조건에 맞는 경품피규어가 없습니다</b><span>검색어나 필터(메이커 · 발매 연도/월 · 작품)를 바꿔 보세요.</span></div>';
  }
  var months = [], mmap = {};
  list.forEach(function (it) {
   var m = pzMonthKey(it);
   if (!mmap[m]) { mmap[m] = { key: m, items: [] }; months.push(mmap[m]); }
   mmap[m].items.push(it);
  });
  h += months.map(function (g) {
   var ok = /^\d{4}-\d{2}$/.test(g.key);
   var upcoming = g.items.every(function (x) { return pzState(x) === 'upcoming'; });
   var lim = (f.shown && f.shown[g.key]) || PZ_MONTH_FIRST;
   var shown = g.items.slice(0, lim);
   var rest = g.items.length - shown.length;
   return '<section class="rwgroup rmonth">' +
    '<div class="rwhead"><span class="rinit">' + esc(ok ? (Number(g.key.slice(5, 7)) + '월') : '미정') + '</span>' +
     '<h3 class="rwname">' + esc(pzMonthLabel(g.key)) + '</h3>' +
     '<span class="rwcount">' + fmt(g.items.length) + '종</span>' +
     '<span class="rwmulti">' + (upcoming ? '발매 예정' : '발매') + '</span>' +
    '</div>' +
    '<div class="rgrid">' + shown.map(prizeCard).join('') + '</div>' +
    (rest > 0 ? '<div class="pzmore-wrap"><button type="button" class="btn ghost sm pzmorebtn" data-act="pz-more" data-mval="' + esc(g.key) + '">이 달의 ' + fmt(rest) + '종 더 보기 ▾</button></div>' : '') +
   '</section>';
  }).join('');
  return h;
 }
 function prizeViewHtml() {
  var f = S.prize, all = S.prizes || [];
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
  var makerCnt = {};
  pzItems('maker').forEach(function (it) { var g = pzMakerGroup(it); makerCnt[g] = (makerCnt[g] || 0) + 1; });
  var makerAllN = 0; Object.keys(makerCnt).forEach(function (k) { makerAllN += makerCnt[k]; });
  var yearCnt = {};
  pzItems('year,month').forEach(function (it) { var y = pzYearStr(it); if (y) yearCnt[y] = (yearCnt[y] || 0) + 1; });
  var yearKeys = Object.keys(yearCnt).sort().reverse();
  var yearTotal = 0; yearKeys.forEach(function (y) { yearTotal += yearCnt[y]; });
  var monthCnt = {};
  pzItems('month').forEach(function (it) { var k = pzMonthKey(it); monthCnt[k] = (monthCnt[k] || 0) + 1; });
  var monthKeys = Object.keys(monthCnt).sort();
  var monthTotal = 0; monthKeys.forEach(function (k) { monthTotal += monthCnt[k]; });
  var initCnt = {};
  pzWorks(pzItems('init')).forEach(function (g) { if (g.init) initCnt[g.init] = (initCnt[g.init] || 0) + 1; });
  var workCnt = {}, workTotal = 0;
  pzItems('work').forEach(function (it) { workTotal++; var w = pzWorkKey(it); workCnt[w] = (workCnt[w] || 0) + 1; });
  var workKeys = Object.keys(workCnt).sort(function (a, b) { return (workCnt[b] - workCnt[a]) || a.localeCompare(b, 'ko'); });
  var W_LIMIT = 14;
  var shownWorks = workKeys.slice();
  var hiddenWorks = 0;
  if (!f.featAll && shownWorks.length > W_LIMIT) {
   hiddenWorks = shownWorks.length - W_LIMIT;
   shownWorks = shownWorks.slice(0, W_LIMIT);
   if (f.work !== '전체' && shownWorks.indexOf(f.work) < 0) { shownWorks.push(f.work); hiddenWorks--; }
  }
  var h = '', main = '<div class="vhead"><div><h1>🏆 경품피규어 발매·예정 라인업</h1>' +
   '<div class="vhead-sub">프라이즈(경품) 피규어 신작을 메이커 공식 상세 페이지 기준으로 모아 발매일·한글 번역·공식 이미지와 함께 봅니다. IP(작품)별로 묶어서 탐색할 수 있습니다.</div>' +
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
   return h + main + '<div class="notice-banner"><b>경품피규어 발매·예정 데이터가 아직 DB에 없습니다</b>' +
    '<span>Supabase SQL Editor에서 <code>supabase/prize_releases.sql</code> 파일 전체를 한 번 실행하면 메이커 공식 상세 기반 경품피규어 라인업이 여기에 표시됩니다. 다른 탭은 그대로 사용할 수 있습니다.</span></div>';
  }
  main += '<div class="relhead">' +
   searchBox('prize', f.q, '작품 · 캐릭터 · 라인 · 제품명 검색 (한국어/일본어)', '경품피규어 검색', 'rel-search') +
   '<div class="chips clsbar" role="group" aria-label="상품 분류">' + clsBarHtml('pz', f.cls) + '</div>' +
   '<div class="relctl">' +
    '<div class="seg rel-viewseg pz-viewseg" role="group" aria-label="보기 방식">' +
     '<button type="button" class="' + (f.sort === 'date' ? 'active' : '') + '" data-fkind="pz-sort" data-fval="date">📅 발매일순</button>' +
     '<button type="button" class="' + (f.sort === 'work' ? 'active' : '') + '" data-fkind="pz-sort" data-fval="work">🗂️ IP(작품)별</button>' +
    '</div>' +
    '<span class="pzmode-hint">' + (f.sort === 'work' ? (f.work === '전체' ? '작품 카드를 누르면 그 IP만 모아 봅니다 · 초성으로 빠르게 찾기' : '‘' + esc(f.work) + '’ 작품만 보고 있어요') : '발매일이 빠른 달부터 월별로 묶어 표시합니다') + '</span>' +
   '</div>' +
   '<div class="relfilter"><span class="relflabel">메이커</span><div class="chips pz-makers">' +
    PZ_MAKERS.map(function (m) {
     var n = m === '전체' ? makerAllN : (makerCnt[m] || 0);
     return '<button type="button" class="chip' + (f.maker === m ? ' active' : '') + '" data-fkind="pz-maker" data-fval="' + esc(m) + '">' + esc(m) + ' <small>' + fmt(n || 0) + '</small></button>';
    }).join('') +
   '</div></div>' +
   '<div class="relfilter"><span class="relflabel">발매 연도</span><div class="chips pz-years" role="group" aria-label="발매 연도 필터">' +
    '<button type="button" class="chip' + (f.year === '전체' ? ' active' : '') + '" data-fkind="pz-year" data-fval="전체">전체 <small>' + fmt(yearTotal) + '</small></button>' +
    yearKeys.map(function (y) {
     return '<button type="button" class="chip' + (f.year === y ? ' active' : '') + '" data-fkind="pz-year" data-fval="' + esc(y) + '">' + esc(y) + '년 <small>' + fmt(yearCnt[y] || 0) + '</small></button>';
    }).join('') +
   '</div></div>' +
   '<div class="relfilter"><span class="relflabel">발매 월</span><div class="chips pz-months" role="group" aria-label="발매 월 필터">' +
    '<button type="button" class="chip' + (f.month === '전체' ? ' active' : '') + '" data-fkind="pz-month" data-fval="전체">전체 <small>' + fmt(monthTotal) + '</small></button>' +
    monthKeys.map(function (k) {
     var lab = k === '미정' ? '미정' : (f.year === '전체' ? pzMonthLabel(k) : (Number(k.slice(5, 7)) + '월'));
     return '<button type="button" class="chip' + (f.month === k ? ' active' : '') + '" data-fkind="pz-month" data-fval="' + esc(k) + '">' + esc(lab) + ' <small>' + fmt(monthCnt[k] || 0) + '</small></button>';
    }).join('') +
   '</div></div>' +
   (f.sort === 'work' && f.work === '전체'
    ? '<div class="relfilter"><span class="relflabel">작품 초성</span><div class="chips rel-inits pz-inits" role="group" aria-label="작품 초성 필터">' +
      '<button type="button" class="chip initchip' + (f.init === '전체' ? ' active' : '') + '" data-fkind="pz-init" data-fval="전체">전체</button>' +
      REL_INITIALS.map(function (ini) {
       var n = initCnt[ini] || 0;
       if (!n && f.init !== ini) return '<button type="button" class="chip initchip off" disabled aria-disabled="true" data-fkind="pz-init" data-fval="' + esc(ini) + '">' + esc(ini) + '</button>';
       return '<button type="button" class="chip initchip' + (f.init === ini ? ' active' : '') + '" data-fkind="pz-init" data-fval="' + esc(ini) + '">' + esc(ini) + ' <small>' + fmt(n) + '</small></button>';
      }).join('') +
     '</div></div>'
    : '') +
  '</div>';
  main += tilesHtml('prize');
  main += '<div class="relfeat" role="group" aria-label="인기 작품 바로가기">' +
   '<div class="relfeat-head"><span class="relfeat-title">⭐ 인기 작품 바로가기</span><span class="relfeat-sub">건수 많은 작품만 모아 보기 · 다시 누르면 해제</span></div>' +
   '<div class="relfeat-chips">' +
    '<button type="button" class="chip featchip' + (f.work === '전체' ? ' active' : '') + '" data-fkind="pz-work" data-fval="전체">전체 <small>' + fmt(workTotal) + '</small></button>' +
    shownWorks.map(function (w) {
     return '<button type="button" class="chip featchip' + (f.work === w ? ' active' : '') + '" data-fkind="pz-work" data-fval="' + esc(w) + '">' + esc(w) + ' <small>' + fmt(workCnt[w] || 0) + '종</small></button>';
    }).join('') +
    ((workKeys.length > W_LIMIT)
     ? '<button type="button" class="chip featmore" data-fkind="pz-featmore">' + (f.featAll ? '접기 ▲' : '＋ 작품 ' + fmt(hiddenWorks) + '개 더 보기 ▼') + '</button>'
     : '') +
   '</div>' +
  '</div>';
  main += '<div id="listArea">' + prizeListHtml() + '</div>';
  return h + '<div class="relwrap"><div class="relmain">' + main + '</div>' + sideHtml('prize') + '</div>';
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
      (it.cover_url ? '<img class="rm-cover-img" src="' + esc(it.cover_url) + '" alt="' + esc(it.title_ko || it.title_ja) + '" referrerpolicy="no-referrer">' : '') +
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
    '<img class="lb-img" src="' + esc(it.cover_url) + '" alt="' + esc(it.title_ko || it.title_ja) + '" referrerpolicy="no-referrer">' +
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
 var IP_CLS = ['전체', '작품·IP', '캐릭터·마스코트', '브랜드·콜라보', '오리지널·기획'];
 var IP_CHAR = ['산리오', '치이카와', '스누피', '디즈니', '리락쿠마', '포켓몬', '커비', '동물의 숲', '미피', '스밋코', '쿠로미', '마이멜로디', '시나모롤', '포차코', '헬로키티', '짱구', '도라에몽', '톰과 제리', '스폰지밥', '곰돌이 푸', '무민', '프리큐어', '케로로', '마리오', '스플래툰', '다마고치', 'tamagotchi', 'mofusand'];
 var IP_BRAND = ['로손', '세븐일레븐', '세븐-일레븐', '패밀리마트', '맥도날드', '스타벅스', '콜라보', '카페', '그린 애플', 'green apple', '유니클로', '다이소', '스니커', '나이키', '아디다스', '편의점'];
 var IP_ORIG = ['기획', '오리지널', '오리지날', '미니어처', '스위츠', '스위트', '디저트', '음식', '동물', '고양이', '강아지', '토끼', '판다', '햄스터', '잡화', '문구', '생활', '인테리어', '굿즈', '일러스트', '푸드', '스낵', '과자', '마스코트'];
 function ipClass(s) {
  s = String(s || '').toLowerCase();
  var L = [IP_CHAR, IP_BRAND, IP_ORIG], R = ['캐릭터·마스코트', '브랜드·콜라보', '오리지널·기획'];
  for (var k = 0; k < 3; k++) for (var i = 0; i < L[k].length; i++) if (s.indexOf(L[k][i].toLowerCase()) >= 0) return R[k];
  return '작품·IP';
 }
 function relCls(it) { return ipClass([it.work_ko, it.ip_ko, it.title_ko, it.title].join(' ')); }
 function pzCls(it) { return ipClass([it.work_ko, it.title_ko, it.chars_ko, it.line, it.maker_ko].join(' ')); }
 function clsBarHtml(kind, cur) {
  return IP_CLS.map(function (c) { return '<button type="button" class="chip' + (cur === c ? ' active' : '') + '" data-fkind="' + kind + '-cls" data-fval="' + esc(c) + '">' + esc(c) + '</button>'; }).join('');
 }
 function searchBox(kind, q, ph, label, cls) {
  return '<div class="search-box' + (cls ? ' ' + cls : '') + (q ? ' has-q' : '') + '">' + searchSvg() + '<input type="search" data-search="' + kind + '" value="' + esc(q) + '" placeholder="' + esc(ph) + '" autocomplete="off" aria-label="' + esc(label) + '"><button type="button" class="search-clear" data-act="clear-search" data-sk="' + kind + '" aria-label="검색어 지우기">✕</button></div>';
 }
 function resetBtn(kind, dirty) { return dirty ? '<button type="button" class="reset-btn" data-act="reset-filters" data-rv="' + kind + '">✕ 필터 초기화</button>' : ''; }
 function pzDirty() {
  var f = S.prize;
  return !!(f.q || f.maker !== '전체' || f.year !== '전체' || f.month !== '전체' || f.work !== '전체' || f.init !== '전체' || f.date !== '전체' || f.cls !== '전체');
 }
 function resetFilters(v) {
  if (!v) return;
  if (v === 'stock') { S.stock.q = ''; S.stock.cat = '전체'; S.stock.store = '전체'; S.stock.limit = LIMIT_STOCK; }
  else if (v === 'market') { S.market.q = ''; S.market.cat = '전체'; S.market.scope = 'mc'; S.market.limit = LIMIT_MARKET; }
  else if (v === 'kuji') { S.kuji.q = ''; S.kuji.work = '전체'; S.kuji.tier = '전체'; S.kuji.status = '전체'; }
  else if (v === 'rel') { S.rel.q = ''; S.rel.status = '전체'; S.rel.year = '전체'; S.rel.group = '전체'; S.rel.init = '전체'; S.rel.date = '전체'; S.rel.cls = '전체'; S.rel.featPage = 0; }
  else if (v === 'prize') { S.prize.q = ''; S.prize.maker = '전체'; S.prize.year = '전체'; S.prize.month = '전체'; S.prize.work = '전체'; S.prize.init = '전체'; S.prize.date = '전체'; S.prize.cls = '전체'; S.prize.featPage = 0; S.prize.shown = {}; }
  else return;
  renderView();
 }
 function tileGroups(kind) {
  if (kind === 'rel') {
   var cnt = {}, cover = {}, key = {};
   relBaseFiltered(true, true).forEach(function (it) {
    var g = featuredGroup(it);
    if (!g) return;
    cnt[g] = (cnt[g] || 0) + 1;
    var ck = relDateKey(it);
    if (it.cover_url && (!cover[g] || ck >= key[g])) { cover[g] = it.cover_url; key[g] = ck; }
   });
   return REL_FEATURED.filter(function (g) { return cnt[g]; }).map(function (g) { return { name: g, cnt: cnt[g], cover: cover[g] || '' }; }).sort(function (a, b) { return b.cnt - a.cnt; });
  }
  return pzWorks(pzItems('work')).slice(0, 24).map(function (g) { return { name: g.work, cnt: g.items.length, cover: g.cover || '' }; });
 }
 function tilesHtml(kind) {
  var all = tileGroups(kind);
  if (!all.length) return '';
  var f = kind === 'rel' ? S.rel : S.prize, per = 8, pages = Math.max(1, Math.ceil(all.length / per));
  var pg = Math.min(Math.max(0, f.featPage || 0), pages - 1), cur = kind === 'rel' ? f.group : f.work, fk = kind === 'rel' ? 'rel-group' : 'pz-work';
  var items = all.slice(pg * per, pg * per + per).map(function (t) {
   return '<button type="button" class="iptile' + (cur === t.name ? ' on' : '') + '" data-fkind="' + fk + '" data-fval="' + esc(t.name) + '" aria-label="' + esc(t.name) + ' ' + fmt(t.cnt) + '개 모아 보기"><span class="iptile-img' + (t.cover ? '' : ' ph') + '">' + (t.cover ? '<img src="' + esc(t.cover) + '" alt="" loading="lazy" decoding="async" referrerpolicy="no-referrer" onerror="this.style.display=\'none\'">' : esc(t.name.charAt(0))) + '</span><span class="iptile-foot"><b>' + esc(t.name) + '</b><small>' + fmt(t.cnt) + '개</small></span></button>';
  }).join('');
  return '<section class="iptiles" id="tiles-' + kind + '" aria-label="주요 작품"><div class="iptiles-head"><h2>주요 작품</h2><div class="tpage"><button type="button" data-act="feat-page" data-k="' + kind + '" data-p="-1" aria-label="이전 페이지">‹</button><b>' + (pg + 1) + ' / ' + pages + '</b><button type="button" data-act="feat-page" data-k="' + kind + '" data-p="1" aria-label="다음 페이지">›</button></div></div><div class="ipgrid-tiles">' + items + '</div></section>';
 }
 function pageFeat(kind, dir) {
  var pages = Math.max(1, Math.ceil(tileGroups(kind).length / 8)), f = kind === 'rel' ? S.rel : S.prize;
  var p = (f.featPage || 0) + dir, el = $('tiles-' + kind);
  f.featPage = p < 0 ? pages - 1 : (p >= pages ? 0 : p);
  if (el) el.outerHTML = tilesHtml(kind); else renderView();
 }
 function dateMapOf(kind) {
  var m = {};
  (kind === 'rel' ? (S.releases || []) : (S.prizes || [])).forEach(function (it) {
   var d = kind === 'rel' ? (it.release_date || it.online_date) : it.release_date;
   if (d) m[d] = (m[d] || 0) + 1;
  });
  return m;
 }
 function stepCal(d, kind) {
  var ym = S.calYm || todayIso().slice(0, 7), y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7)) + d;
  if (m < 1) { m = 12; y -= 1; } else if (m > 12) { m = 1; y += 1; }
  S.calYm = y + '-' + pad2(m);
  var sd = $('side-' + kind);
  if (sd && (kind === 'rel' || kind === 'prize')) sd.outerHTML = sideHtml(kind); else renderView();
 }
 function setCalDay(kind, d) {
  if (kind !== 'rel' && kind !== 'prize') return;
  var f = kind === 'rel' ? S.rel : S.prize;
  f.date = (!d || f.date === d) ? '전체' : d;
  if (kind === 'prize') S.prize.shown = {};
  renderView();
 }
 function calSideHtml(kind) {
  var ym = S.calYm || todayIso().slice(0, 7), y = Number(ym.slice(0, 4)), mo = Number(ym.slice(5, 7));
  var dmap = dateMapOf(kind), today = todayIso(), sel = kind === 'rel' ? S.rel.date : S.prize.date;
  var first = new Date(y, mo - 1, 1).getDay(), dim = new Date(y, mo, 0).getDate(), monthCnt = 0, cells = '', i;
  Object.keys(dmap).forEach(function (d) { if (d.slice(0, 7) === ym) monthCnt += dmap[d]; });
  for (i = 0; i < first; i++) cells += '<span class="cal-d mut"></span>';
  for (i = 1; i <= dim; i++) {
   var d = ym + '-' + pad2(i), has = !!dmap[d], isT = d === today, isS = sel === d;
   cells += (has || isT || isS)
    ? '<button type="button" class="cal-d' + (has ? ' has' : '') + (isT ? ' today' : '') + (isS ? ' sel' : '') + '" data-act="cal-day" data-k="' + kind + '" data-d="' + d + '" aria-label="' + d + (has ? ' 발매 ' + dmap[d] + '건' : '') + '"><span class="cal-n">' + i + '</span></button>'
    : '<span class="cal-d mut"><span class="cal-n">' + i + '</span></span>';
  }
  return '<section class="side-card" aria-label="발매 캘린더"><div class="side-h"><b>발매 캘린더</b><div class="cal-nav"><button type="button" data-act="cal-step" data-k="' + kind + '" data-d="-1" aria-label="이전 달">‹</button><span>' + y + '년 ' + mo + '월</span><button type="button" data-act="cal-step" data-k="' + kind + '" data-d="1" aria-label="다음 달">›</button></div></div>' +
   '<div class="cal-banner">🔔 이번 달 발매 <b>' + fmt(monthCnt) + '건</b>' + (sel !== '전체' ? '<button type="button" class="cal-clear" data-act="cal-day" data-k="' + kind + '" data-d="' + esc(sel) + '">날짜 해제 ✕</button>' : '') + '</div>' +
   '<div class="cal-grid"><span class="cal-w sun">일</span><span class="cal-w">월</span><span class="cal-w">화</span><span class="cal-w">수</span><span class="cal-w">목</span><span class="cal-w">금</span><span class="cal-w sat">토</span>' + cells + '</div>' +
   '<div class="cal-legend"><span><i></i>발매일</span><span>날짜를 누르면 그날 발매만</span></div></section>';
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
  else if (S.view === 'kuji') el.innerHTML = releaseListHtml();
  else if (S.view === 'archive') el.innerHTML = kujiListHtml();
  else if (S.view === 'prize') el.innerHTML = prizeListHtml();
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
  syncYearPicker();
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
    S.stock = { q: '', cat: '전체', store: '전체', sort: 'default', limit: LIMIT_STOCK };
    S.market = { q: '', cat: '전체', scope: 'mc', sort: 'default', limit: LIMIT_MARKET };
    S.kuji = { q: '', work: '전체', tier: '전체', status: '전체', sort: 'work' };
    S.rel = { q: '', status: '전체', view: 'date', year: '전체', group: '전체', init: '전체', featAll: false, date: '전체', cls: '전체', featPage: 0 }; S.relOpen = null; S.lb = null;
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
  if (kind === 'stock-cat') { S.stock.cat = val; S.stock.limit = LIMIT_STOCK; }
  else if (kind === 'stock-store') { S.stock.store = val; S.stock.limit = LIMIT_STOCK; }
  else if (kind === 'market-cat') { S.market.cat = val; S.market.limit = LIMIT_MARKET; }
  else if (kind === 'market-scope') { S.market.scope = val; S.market.limit = LIMIT_MARKET; }
  else if (kind === 'kuji-work') { S.kuji.work = val; }
  else if (kind === 'kuji-status') { S.kuji.status = val; }
  else if (kind === 'rel-status') { S.rel.status = val; }
  else if (kind === 'rel-cls') { S.rel.cls = val; S.rel.featPage = 0; }
  else if (kind === 'pz-cls') { S.prize.cls = val; S.prize.featPage = 0; S.prize.shown = {}; }
  else if (kind === 'rel-view') { S.rel.view = val; }
  else if (kind === 'rel-year') { S.rel.year = val; }
  else if (kind === 'rel-group') { S.rel.group = (val !== '전체' && S.rel.group === val) ? '전체' : val; S.rel.featPage = 0; }
  else if (kind === 'rel-featmore') { S.rel.featAll = !S.rel.featAll; }
  else if (kind === 'rel-init') { S.rel.init = val; }
  else if (kind === 'pz-maker') { S.prize.maker = val; S.prize.shown = {}; }
  else if (kind === 'pz-year') { S.prize.year = val; if (val !== '전체' && S.prize.month !== '전체' && S.prize.month.indexOf(val) !== 0) S.prize.month = '전체'; S.prize.shown = {}; }
  else if (kind === 'pz-month') { S.prize.month = val; S.prize.shown = {}; }
  else if (kind === 'pz-sort') { S.prize.sort = val; if (val === 'date') S.prize.work = '전체'; S.prize.shown = {}; }
  else if (kind === 'pz-work') { S.prize.work = (val !== '전체' && S.prize.work === val) ? '전체' : val; S.prize.shown = {}; S.prize.featPage = 0; }
  else if (kind === 'pz-init') { S.prize.init = val; S.prize.shown = {}; }
  else if (kind === 'pz-featmore') { S.prize.featAll = !S.prize.featAll; }
  else return;
  renderView();
 }
 /* 발매 연도 세로 스크롤 선택기: 마우스 휠 1칸 = 이전/다음 연도, 터치 스크롤은 가운데에 멈춘 연도를 선택 */
 var relWheelTs = 0;
 var relScrollTimer = null;
 var relScrollMuteUntil = 0;   // 코드가 scrollTop 을 맞춘 직후의 scroll 이벤트가 선택을 덮어쓰지 않도록 잠시 무시
 function relYearList() {
  var seen = {}, out = [];
  (S.releases || []).forEach(function (it) { var y = relYear(it); if (y && !seen[y]) { seen[y] = 1; out.push(y); } });
  out.sort(); out.reverse();
  return out;
 }
 function stepRelYear(dir) {
  var ys = relYearList();
  if (!ys.length) return;
  var cur = ys.indexOf(S.rel.year);
  var nx = cur < 0 ? (dir > 0 ? 0 : ys.length - 1) : Math.max(0, Math.min(ys.length - 1, cur + dir));
  if (ys[nx] === S.rel.year) return;
  S.rel.year = ys[nx];
  renderView();
 }
 function onDocWheel(e) {
  if (!e.target || !e.target.closest) return;
  if (!e.target.closest('.relyears') || S.view !== 'kuji') return;
  e.preventDefault();
  if (Math.abs(e.deltaY) < 1) return;
  var now = Date.now();
  if (now - relWheelTs < 160) return;
  relWheelTs = now;
  stepRelYear(e.deltaY > 0 ? 1 : -1);
 }
 function onDocScroll(e) {
  var box = e.target;
  if (!box || !box.classList || !box.classList.contains('relyears')) return;
  if (S.view !== 'kuji') return;
  if (Date.now() < relScrollMuteUntil) return;
  clearTimeout(relScrollTimer);
  relScrollTimer = setTimeout(function () {
   if (Date.now() < relScrollMuteUntil) return;
   var btns = Array.prototype.slice.call(box.querySelectorAll('.ryear'));
   if (!btns.length) return;
   var br = box.getBoundingClientRect();
   var mid = br.top + box.clientHeight / 2;
   var best = null, bd = 1e9;
   btns.forEach(function (b) {
    var r = b.getBoundingClientRect();
    var c = r.top + r.height / 2, d = Math.abs(c - mid);
    if (d < bd) { bd = d; best = b; }
   });
   var y = best ? best.getAttribute('data-fval') : '';
   if (y && y !== S.rel.year) { S.rel.year = y; renderView(); }
  }, 150);
 }
 function syncYearPicker() {
  var box = document.querySelector('.relyears');
  if (!box) return;
  var act = box.querySelector('.ryear.active');
  var target = 0;
  if (act) {
   target = box.scrollTop + (act.getBoundingClientRect().top - box.getBoundingClientRect().top)
    - (box.clientHeight - act.offsetHeight) / 2;
   target = Math.max(0, target);
  }
  if (Math.abs(box.scrollTop - target) < 0.5) return;
  relScrollMuteUntil = Date.now() + 500;
  clearTimeout(relScrollTimer);
  box.scrollTop = target;
 }
 function handleAct(el, e) {
  var act = el.getAttribute('data-act');
  if (act === 'logout') { doLogout(); return; }
  if (act === 'to-top') { try { window.scrollTo({ top: 0, behavior: 'smooth' }); } catch (e) { window.scrollTo(0, 0); } return; }
  if (act === 'reset-filters') { resetFilters(el.getAttribute('data-rv')); return; }
  if (act === 'clear-search') {
   var sk = el.getAttribute('data-sk');
   if (S[sk]) {
    S[sk].q = '';
    if (sk === 'stock') S.stock.limit = LIMIT_STOCK;
    if (sk === 'market') S.market.limit = LIMIT_MARKET;
    var sbx = el.closest ? el.closest('.search-box') : null;
    if (sbx) { sbx.classList.remove('has-q'); var sin = sbx.querySelector('input'); if (sin) { sin.value = ''; } }
    renderList();
   }
   return;
  }
  if (act === 'cal-step') { stepCal(Number(el.getAttribute('data-d')) || 0, el.getAttribute('data-k')); return; }
  if (act === 'cal-day') { setCalDay(el.getAttribute('data-k'), el.getAttribute('data-d') || ''); return; }
  if (act === 'feat-page') { pageFeat(el.getAttribute('data-k'), Number(el.getAttribute('data-p')) || 0); return; }
  if (act === 'next-go') {
   var nk = el.getAttribute('data-k'), ni = Number(el.getAttribute('data-i')) || 0;
   if (nk === 'rel') S.relNext = ni; else S.prize.next = ni;
   var ns = $('side-' + nk);
   if (ns && (nk === 'rel' || nk === 'prize')) ns.outerHTML = sideHtml(nk); else renderView();
   return;
  }
  if (act === 'retry-load') { loadData(); return; }
  if (act === 'more-stock') { S.stock.limit += LIMIT_STOCK; renderList(); return; }
  if (act === 'more-market') { S.market.limit += LIMIT_MARKET; renderList(); return; }
  if (act === 'close-sheet') { closeSheet(); return; }
  if (act === 'sheet-bg') { if (e.target === el) closeSheet(); return; }
  if (act === 'rel-open') { var rid = el.getAttribute('data-relid'); if (!rid && el.closest) { var rc = el.closest('[data-relid]'); rid = rc ? rc.getAttribute('data-relid') : ''; } if (rid) openRelModal(rid); return; }
  if (act === 'rel-close') { closeRelModal(); return; }
  if (act === 'rel-close-bg') { if (e.target === el) closeRelModal(); return; }
  if (act === 'rel-lightbox') { if (!S.relOpen) return; S.lb = { relId: S.relOpen, pi: Number(el.getAttribute('data-pi')) || 0, ii: Number(el.getAttribute('data-ii')) || 0 }; renderLightbox(); return; }
  if (act === 'rel-lb-close') { closeLightbox(); return; }
  if (act === 'rel-lb-close-bg') { if (e.target === el) closeLightbox(); return; }
  if (act === 'rel-lb-step') { stepLightbox(Number(el.getAttribute('data-d')) || 0); return; }
  if (act === 'pz-more') { var pmk = el.getAttribute('data-mval') || ''; var pcur = (S.prize.shown && S.prize.shown[pmk]) || PZ_MONTH_FIRST; S.prize.shown[pmk] = pcur + PZ_MONTH_STEP; renderList(); return; }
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
  S[k].q = t.value;
  if (k === 'stock') S.stock.limit = LIMIT_STOCK;
  if (k === 'market') S.market.limit = LIMIT_MARKET;
  var sbx = t.closest ? t.closest('.search-box') : null;
  if (sbx) sbx.classList.toggle('has-q', !!t.value);
  renderList();
 }
 function onDocChange(e) {
  var t = e.target;
  if (!t || !t.dataset || !t.dataset.select) return;
  var key = t.dataset.select, v = t.value;
  if (key === 'stock-sort') { S.stock.sort = v; S.stock.limit = LIMIT_STOCK; }
  else if (key === 'market-sort') { S.market.sort = v; S.market.limit = LIMIT_MARKET; }
  else if (key === 'kuji-tier') { S.kuji.tier = v; }
  else if (key === 'kuji-sort') { S.kuji.sort = v; }
  else if (key === 'rel-year') { setFilter('rel-year', v); return; }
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
  document.addEventListener('wheel', onDocWheel, { passive: false });
  document.addEventListener('scroll', onDocScroll, true);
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
  jp: { title: jpTitle, item: jpItem, sim: jpSim, pz: jpPz },
  state: function () {
   var out = {
    configured: S.configured, loggedIn: !!S.session, email: S.session ? S.session.email : '',
    view: S.view, currency: S.currency, loaded: S.loaded, loading: S.loading,
    items: S.items.length, meta: S.meta, sheetId: S.sheetId, rate: rate(),
    stockCount: null, marketCount: null, kujiCount: null,
    kujiTab: S.view === 'archive' ? 'archive' : 'releases', releases: (S.releases || []).length, releasesMissing: !!S.releasesMissing,
    prizes: (S.prizes || []).length, prizesMissing: !!S.prizesMissing, prizeOpen: S.prizeOpen || null, pzLb: !!S.pzLb,
    releasesCount: null, prizeCount: null, relOpen: S.relOpen || null,
    lb: S.lb ? { relId: S.lb.relId, pi: S.lb.pi, ii: S.lb.ii } : null,
    filters: { stock: S.stock, market: S.market, kuji: S.kuji, rel: S.rel, prize: S.prize }
   };
   if (S.loaded) {
    if (S.view === 'stock') out.stockCount = stockList().length;
    if (S.view === 'market') out.marketCount = marketList().length;
    if (S.view === 'prize') {
     out.prizeCount = prizesFiltered().length;
     out.prizeMode = S.prize.sort;
     out.prizeIp = S.prize.work;
     out.prizeIps = pzWorks(prizesFiltered()).length;
     out.prizeCards = document.querySelectorAll('#listArea .pcard').length;
    }
    if (S.view === 'kuji') out.releasesCount = releasesFiltered().length;
    if (S.view === 'archive') out.kujiCount = kujiFiltered().length;
   }
   return out;
  }
 };
})();
