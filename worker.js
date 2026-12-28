/**
 * ZEUSS TAIXIU PREDICTOR · Cloudflare Worker (FIXED)
 * - Parse tự động mọi cấu trúc JSON của tele68
 * - Debug endpoint /debug trả raw upstream
 * - KV rolling 200 phiên, throttle 30s
 */

const UPSTREAM = 'https://wtxmd52.tele68.com/v1/txmd5/sessions';

const HISTORY_KEY = 'tx:history';
const HISTORY_MAX = 200;
const HISTORY_FLUSH_MS = 30 * 1000;
const HISTORY_DIRTY_MAX = 3;
const CACHE_TTL_MS = 3000;
const REQ_TIMEOUT_MS = 8000;
const ADMIN_KEY_DEFAULT = 'zeuss-admin-change-me';

const TAI = 'TAI', XIU = 'XI';
const mem = {
  history: [],
  lastFlush: 0,
  dirtyCount: 0,
  loaded: false,
  upstreamCache: { t: 0, data: null },
  lastError: null
};

/* ============ HELPERS ============ */
function corsHeaders(req) {
  const origin = req.headers.get('Origin') || '*';
  return {
    'Access-Control-Allow-Origin': origin === 'null' ? '*' : origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, X-Admin-Key',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
}
function jsonResp(obj, status = 200, req = null) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...corsHeaders(req)
    }
  });
}
function getKv(env) { return env && (env.TX_KV || env.KEYS_KV || env.ZEUSS_KV) || null; }

/* ============ THUẬT TOÁN (giữ nguyên) ============ */
function normalizeResult(r, diceMode = 'dice3') {
  if (r === TAI || r === XIU) return r;
  if (r === 'T' || r === 't' || r === 'tai') return TAI;
  if (r === 'X' || r === 'x' || r === 'xiu') return XIU;
  const n = Number(r);
  if (Number.isNaN(n)) return null;
  if (diceMode === 'dice2') return n >= 8 ? TAI : XIU;
  if (diceMode === 'xocdia') return n >= 3 ? TAI : XIU;
  return n >= 11 ? TAI : XIU;
}
function txStreak(seq) {
  if (seq.length === 0) return { side: null, len: 0 };
  const side = seq[seq.length - 1];
  let len = 0;
  for (let i = seq.length - 1; i >= 0; i--) {
    if (seq[i] === side) len++; else break;
  }
  return { side, len };
}
function taixiuPredict(history, diceMode = 'dice3') {
  const seq = history.map(r => normalizeResult(r, diceMode)).filter(x => x !== null);
  if (seq.length < 4) {
    return { bet: null, confidence: 0, detail: { reason: 'cần tối thiểu 4 phiên' } };
  }
  const taiCount = seq.filter(x => x === TAI).length;
  const xiuCount = seq.filter(x => x === XIU).length;
  let scoreT = 0, scoreX = 0;
  const reasons = [];
  const s = txStreak(seq);
  if (s.len >= 3) {
    const w = Math.min(35, (s.len - 2) * 10);
    if (s.side === TAI) { scoreT += w; reasons.push(`bệt TAI x${s.len} (+${w} T)`); }
    else { scoreX += w; reasons.push(`bệt XIU x${s.len} (+${w} X)`); }
  }
  if (seq.length >= 4) {
    const l4 = seq.slice(-4);
    if (l4[0] !== l4[1] && l4[1] !== l4[2] && l4[2] !== l4[3]) {
      const next = l4[3] === TAI ? XIU : TAI;
      if (next === TAI) { scoreT += 22; reasons.push('cầu 1-1 (+22 TAI)'); }
      else { scoreX += 22; reasons.push('cầu 1-1 (+22 XIU)'); }
    }
  }
  if (seq.length >= 6) {
    const l6 = seq.slice(-6);
    if (l6[0] === l6[1] && l6[1] !== l6[2] && l6[2] === l6[3] && l6[3] !== l6[4] && l6[4] === l6[5]) {
      const next = l6[5] === TAI ? TAI : XIU;
      if (next === TAI) { scoreT += 20; reasons.push('cầu 2-2 (+20 TAI)'); }
      else { scoreX += 20; reasons.push('cầu 2-2 (+20 XIU)'); }
    }
  }
  if (seq.length >= 10) {
    const diff = taiCount - xiuCount;
    const w = Math.min(15, Math.abs(diff) * 1.5);
    if (diff > 0) { scoreX += w; reasons.push(`hồi quy TAI>${xiuCount} (+${w} X)`); }
    else if (diff < 0) { scoreT += w; reasons.push(`hồi quy XIU>${taiCount} (+${w} T)`); }
  }
  const isAlternating = seq.length >= 4 && (() => {
    const l4 = seq.slice(-4);
    return l4[0] !== l4[1] && l4[1] !== l4[2] && l4[2] !== l4[3];
  })();
  const bet = scoreT >= scoreX ? TAI : XIU;
  const confidence = Math.min(95, 50 + Math.abs(scoreT - scoreX) * 1.6);
  return {
    bet, confidence,
    detail: {
      scoreT, scoreX, reasons,
      streak: s, taiCount, xiuCount, mode: diceMode,
      note: isAlternating && s.len >= 3 ? 'cảnh báo: bệt và nhảy xung đột, ưu tiên bệt' : null
    }
  };
}

/* ============ FETCH UPSTREAM ============ */
async function fetchUpstream(force = false) {
  const now = Date.now();
  if (!force && mem.upstreamCache.data && now - mem.upstreamCache.t < CACHE_TTL_MS) {
    return mem.upstreamCache.data;
  }
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQ_TIMEOUT_MS);
    const res = await fetch(UPSTREAM, {
      headers: {
        'Accept': 'application/json, text/plain, */*',
        'User-Agent': 'Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36',
        'Referer': 'https://tele68.com/',
        'Origin': 'https://tele68.com',
        'Cache-Control': 'no-store'
      },
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!res.ok) {
      mem.lastError = `HTTP ${res.status}`;
      throw new Error('HTTP ' + res.status);
    }
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); }
    catch (_) { mem.lastError = 'Invalid JSON'; return null; }
    mem.lastError = null;
    mem.upstreamCache = { t: now, data };
    return data;
  } catch (e) {
    mem.lastError = mem.lastError || String(e && e.message || e);
    return mem.upstreamCache.data;
  }
}

/* ============ PARSE (TỰ ĐỘNG DÒ) ============ */
/**
 * Tự động dò cấu trúc JSON:
 *  - Array trực tiếp: [...]
 *  - Object có mảng: {data:[...]}, {sessions:[...]}, {result:[...]}, {items:[...]}, {list:[...]}, {records:[...]}, {history:[...]}, {rows:[...]}, {danh_sach:[...]}
 *  - Object keyed: { "5512345": {...}, ... }
 *  - Lồng nhiều lớp: {data:{sessions:[...]}}, {data:{data:[...]}}
 */
function deepFindArray(obj, depth = 0) {
  if (depth > 5 || obj == null) return null;
  if (Array.isArray(obj)) return obj;
  if (typeof obj !== 'object') return null;

  // Ưu tiên các key phổ biến
  const preferredKeys = [
    'data', 'sessions', 'session', 'result', 'results', 'items',
    'list', 'records', 'history', 'rows', 'danh_sach', 'danhsach',
    'phien', 'phien_list', 'ket_qua', 'ketqua', 'array', 'arr', 'values'
  ];
  for (const k of preferredKeys) {
    if (obj[k] && Array.isArray(obj[k])) return obj[k];
    if (obj[k] && typeof obj[k] === 'object') {
      const deep = deepFindArray(obj[k], depth + 1);
      if (deep) return deep;
    }
  }
  // Không ưu tiên → duyệt hết
  for (const k of Object.keys(obj)) {
    if (Array.isArray(obj[k]) && obj[k].length) return obj[k];
    if (obj[k] && typeof obj[k] === 'object') {
      const deep = deepFindArray(obj[k], depth + 1);
      if (deep) return deep;
    }
  }
  return null;
}

function tryParseItem(r, idx) {
  if (r == null) return null;
  if (typeof r === 'string') {
    // Chuỗi kiểu "TXXTT" hoặc "1,2,3,15"
    const s = r.trim().toUpperCase();
    if (/^[TX]+$/.test(s)) {
      // Chuỗi TX → tạo từng item? Không xử lý ở đây, trả null
      return null;
    }
    // Có thể là "4-5-6-15" hoặc "4,5,6,15"
    const parts = s.split(/[-,\s|]/).map(x => x.trim()).filter(Boolean);
    if (parts.length >= 3) {
      const nums = parts.map(Number).filter(n => !Number.isNaN(n));
      if (nums.length >= 3) {
        const d1 = nums[0], d2 = nums[1], d3 = nums[2];
        const tong = nums[3] !== undefined ? nums[3] : (d1 + d2 + d3);
        return makeItem({ phien: idx + 1, d1, d2, d3, tong });
      }
    }
    return null;
  }
  if (typeof r !== 'object') return null;

  // Dò các key phổ biến (không phân biệt hoa thường)
  const lower = {};
  for (const k of Object.keys(r)) lower[k.toLowerCase()] = r[k];
  const pick = (...keys) => {
    for (const k of keys) {
      for (const kk of Object.keys(lower)) {
        if (kk === k.toLowerCase() || kk.includes(k.toLowerCase())) {
          if (lower[kk] !== undefined && lower[kk] !== null && lower[kk] !== '') return lower[kk];
        }
      }
    }
    return undefined;
  };

  // Tìm phiên
  const phien = pick('phien', 'session', 'id', 'ma_phien', 'round', 'roundid', 'issue', 'period', 'draw_id', 'drawid');

  // Tìm 3 xúc xắc
  let d1 = pick('d1', 'dice1', 'dice_1', 'xuc_xac_1', 'xucxac1', 'xx1', 'x1', 'b1', 'ball1', 'a', 'v1');
  let d2 = pick('d2', 'dice2', 'dice_2', 'xuc_xac_2', 'xucxac2', 'xx2', 'x2', 'b2', 'ball2', 'b', 'v2');
  let d3 = pick('d3', 'dice3', 'dice_3', 'xuc_xac_3', 'xucxac3', 'xx3', 'x3', 'b3', 'ball3', 'c', 'v3');

  // Mảng dice: [d1,d2,d3] hoặc {dice:[...]}
  const diceArr = pick('dice', 'xuc_xac', 'xucxac', 'dices', 'xúc_xắc');
  if (Array.isArray(diceArr) && diceArr.length >= 3) {
    d1 = diceArr[0]; d2 = diceArr[1]; d3 = diceArr[2];
  } else if (typeof diceArr === 'string') {
    const parts = diceArr.split(/[-,\s|]/).map(x => Number(x.trim())).filter(n => !Number.isNaN(n));
    if (parts.length >= 3) { d1 = parts[0]; d2 = parts[1]; d3 = parts[2]; }
  }

  // Tổng
  let tong = pick('tong', 'total', 'sum', 'tong_diem', 'tongdiem', 'point', 'score');

  // Nếu không có tong nhưng có 3 xúc xắc → tính
  if (tong === undefined && d1 !== undefined && d2 !== undefined && d3 !== undefined) {
    tong = Number(d1) + Number(d2) + Number(d3);
  }
  // Nếu không có 3 xúc xắc nhưng có tong → vẫn dùng được
  if (tong !== undefined && tong !== null && !Number.isNaN(Number(tong))) {
    tong = Number(tong);
  } else {
    tong = null;
  }
  if (tong === null && d1 === undefined) return null;

  // TX
  let tx = pick('tx', 'tai_xiu', 'taixiu', 'ket_qua', 'ketqua', 'result', 'ket_qua_tx');
  return makeItem({
    phien: phien !== undefined ? String(phien) : String(idx + 1),
    d1: d1 !== undefined ? Number(d1) : null,
    d2: d2 !== undefined ? Number(d2) : null,
    d3: d3 !== undefined ? Number(d3) : null,
    tong,
    tx,
    ts: pick('ts', 'time', 'timestamp', 'created_at', 'createdat', 'thoi_gian')
  });
}

function makeItem(o) {
  const { phien, d1, d2, d3, tong, tx: txRaw, ts } = o;
  let tx = null;
  if (txRaw !== undefined && txRaw !== null) {
    const s = String(txRaw).toUpperCase().trim();
    if (s === 'T' || s === 'TAI' || s === 'TÀI' || s.startsWith('T')) tx = TAI;
    else if (s === 'X' || s === 'XIU' || s === 'XỈU' || s.startsWith('X')) tx = XIU;
  }
  if (!tx && tong !== null && tong !== undefined) {
    tx = tong >= 11 ? TAI : XIU;
  }
  if (!tx) return null;
  return {
    phien: phien !== undefined && phien !== null ? String(phien) : null,
    d1: d1 !== undefined && d1 !== null && !Number.isNaN(d1) ? Number(d1) : null,
    d2: d2 !== undefined && d2 !== null && !Number.isNaN(d2) ? Number(d2) : null,
    d3: d3 !== undefined && d3 !== null && !Number.isNaN(d3) ? Number(d3) : null,
    tong,
    tx,
    chan_le: tong !== null ? (tong % 2 === 0 ? 'CHAN' : 'LE') : null,
    ts: ts || null
  };
}

/**
 * Parse toàn bộ upstream → array sessions
 */
function parseSessions(raw) {
  if (!raw) return [];

  // Trường hợp 1: chuỗi TX đơn thuần (vd "TXXTTXXT...")
  if (typeof raw === 'string') {
    const s = raw.trim().toUpperCase();
    if (/^[TX]{4,}$/.test(s)) {
      // Tạo item giả với phien tăng dần
      const arr = [];
      for (let i = 0; i < s.length; i++) {
        arr.push({
          phien: String(i + 1),
          d1: null, d2: null, d3: null,
          tong: null,
          tx: s[i] === 'T' ? TAI : XIU,
          chan_le: null,
          ts: null
        });
      }
      return arr;
    }
    return [];
  }

  // Trường hợp 2: object có field chuỗi TX (vd {lichsu:"TXXTT..."})
  if (typeof raw === 'object' && !Array.isArray(raw)) {
    for (const k of Object.keys(raw)) {
      const v = raw[k];
      if (typeof v === 'string' && /^[TX]{4,}$/i.test(v.trim())) {
        const s = v.trim().toUpperCase();
        const arr = [];
        for (let i = 0; i < s.length; i++) {
          arr.push({
            phien: String(i + 1),
            d1: null, d2: null, d3: null,
            tong: null,
            tx: s[i] === 'T' ? TAI : XIU,
            chan_le: null,
            ts: null
          });
        }
        return arr;
      }
    }
  }

  // Trường hợp 3: tìm mảng sâu
  const arr = deepFindArray(raw);
  if (arr && arr.length) {
    // Nếu phần tử là object hoặc string
    const items = [];
    for (let i = 0; i < arr.length; i++) {
      const item = tryParseItem(arr[i], i);
      if (item) items.push(item);
    }
    if (items.length) return items;

    // Có thể arr là mảng string TX
    if (typeof arr[0] === 'string') {
      const joined = arr.join('').toUpperCase();
      if (/^[TX]+$/.test(joined)) {
        const out = [];
        for (let i = 0; i < joined.length; i++) {
          out.push({
            phien: String(i + 1),
            d1: null, d2: null, d3: null,
            tong: null,
            tx: joined[i] === 'T' ? TAI : XIU,
            chan_le: null,
            ts: null
          });
        }
        return out;
      }
    }
  }

  // Trường hợp 4: object keyed { "5512345": {...}, "5512344": {...} }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const keys = Object.keys(raw);
    const keyed = [];
    for (const k of keys) {
      const v = raw[k];
      if (v && typeof v === 'object') {
        const item = tryParseItem(v, keyed.length);
        if (item) {
          if (!item.phien) item.phien = k;
          keyed.push(item);
        }
      }
    }
    if (keyed.length) return keyed;
  }

  return [];
}

/* ============ KV ============ */
async function loadHistoryFromKv(env) {
  if (mem.loaded) return;
  mem.loaded = true;
  const kv = getKv(env);
  if (!kv) return;
  try {
    const raw = await kv.get(HISTORY_KEY, { type: 'json' });
    if (Array.isArray(raw) && raw.length) {
      mem.history = raw.slice(0, HISTORY_MAX);
    }
  } catch (_) {}
}
async function flushHistoryToKv(env, force = false) {
  const kv = getKv(env);
  if (!kv) return;
  const now = Date.now();
  if (!force) {
    if (mem.dirtyCount < HISTORY_DIRTY_MAX) return;
    if (now - mem.lastFlush < HISTORY_FLUSH_MS) return;
  }
  try {
    await kv.put(HISTORY_KEY, JSON.stringify(mem.history.slice(0, HISTORY_MAX)), {
      expirationTtl: 7 * 86400
    });
    mem.dirtyCount = 0;
    mem.lastFlush = now;
  } catch (_) {}
}

/* ============ MERGE ============ */
function mergeSessions(sessions) {
  if (!sessions || !sessions.length) return;
  const byPhien = new Map();
  for (const h of mem.history) {
    if (h.phien) byPhien.set(String(h.phien), h);
  }
  let newCount = 0;
  for (const s of sessions) {
    if (!s.phien) continue;
    const key = String(s.phien);
    const prev = byPhien.get(key);
    if (!prev) {
      byPhien.set(key, s);
      newCount++;
    } else {
      const merged = Object.assign({}, prev, s);
      if (prev.tong !== null && s.tong === null) merged.tong = prev.tong;
      if (prev.tx && !s.tx) merged.tx = prev.tx;
      if (prev.d1 !== null && s.d1 === null) merged.d1 = prev.d1;
      if (prev.d2 !== null && s.d2 === null) merged.d2 = prev.d2;
      if (prev.d3 !== null && s.d3 === null) merged.d3 = prev.d3;
      byPhien.set(key, merged);
    }
  }
  const all = Array.from(byPhien.values());
  all.sort((a, b) => {
    const pa = Number(a.phien) || 0;
    const pb = Number(b.phien) || 0;
    if (pa && pb && pa !== pb) return pb - pa;
    return String(b.phien).localeCompare(String(a.phien));
  });
  mem.history = all.slice(0, HISTORY_MAX);
  if (newCount > 0) mem.dirtyCount += newCount;
}

/* ============ BUILD RESPONSE ============ */
function buildResponse(mode = 'dice3', limit = 50) {
  const sorted = mem.history.slice().sort((a, b) => {
    const pa = Number(a.phien) || 0;
    const pb = Number(b.phien) || 0;
    if (pa && pb && pa !== pb) return pb - pa;
    return String(b.phien).localeCompare(String(a.phien));
  });

  const latest = sorted[0] || null;
  const prev = sorted[1] || null;
  const seq = sorted.map(x => x.tx).filter(Boolean);
  const seqOldToNew = seq.slice().reverse();
  const pred = taixiuPredict(seqOldToNew, mode);

  const nextPhien = latest && Number(latest.phien)
    ? String(Number(latest.phien) + 1)
    : (latest ? latest.phien + '_next' : '1');

  const lichsu_str = seq.join('');
  const streakInfo = txStreak(seqOldToNew);
  const cau_hien_tai = streakInfo.side
    ? `${streakInfo.side === TAI ? 'TÀI' : 'XỈU'} x${streakInfo.len}`
    : 'chưa có';

  const phien_truoc = latest ? {
    phien: latest.phien,
    d1: latest.d1, d2: latest.d2, d3: latest.d3,
    tong: latest.tong,
    tx: latest.tx,
    chan_le: latest.chan_le
  } : null;

  const history_list = sorted.slice(0, limit).map(x => ({
    phien: x.phien,
    d1: x.d1, d2: x.d2, d3: x.d3,
    tong: x.tong,
    tx: x.tx === TAI ? 'T' : (x.tx === XIU ? 'X' : null),
    chan_le: x.chan_le
  }));

  return {
    success: true,
    phien_next: nextPhien,
    phien_truoc,
    lichsu_: lichsu_str,
    cau_hien_tai,
    du_doan: pred.bet === TAI ? 'TAI' : (pred.bet === XIU ? 'XIU' : null),
    du_doan_tx: pred.bet === TAI ? 'T' : (pred.bet === XIU ? 'X' : null),
    tin_cay: Math.round(pred.confidence),
    detail: pred.detail,
    mode,
    total_history: mem.history.length,
    history: history_list,
    next_phien_full: latest ? {
      d1: '?', d2: '?', d3: '?', tong: '?',
      tx: pred.bet === TAI ? 'T' : 'X'
    } : null
  };
}

/* ============ MAIN ============ */
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    await loadHistoryFromKv(env);

    const forceFetch = url.searchParams.get('force') === '1';
    const upstream = await fetchUpstream(forceFetch);
    const sessions = parseSessions(upstream);

    if (sessions.length) {
      mergeSessions(sessions);
      if (ctx && typeof ctx.waitUntil === 'function') {
        ctx.waitUntil(flushHistoryToKv(env, false));
      } else {
        await flushHistoryToKv(env, false);
      }
    }

    if (path === '/health' || path === '/') {
      return jsonResp({
        status: 'ok',
        service: 'zeuss-taixiu-predictor',
        history_loaded: mem.history.length,
        upstream_ok: !!upstream,
        parsed_count: sessions.length,
        last_error: mem.lastError,
        kv_bound: !!getKv(env),
        time: new Date().toISOString()
      }, 200, request);
    }

    // DEBUG: trả raw upstream để biết cấu trúc JSON
    if (path === '/debug') {
      const up = await fetchUpstream(true);
      return jsonResp({
        upstream_raw: up,
        parsed_count: sessions.length,
        parsed_sample: sessions.slice(0, 5),
        last_error: mem.lastError,
        history_len: mem.history.length
      }, 200, request);
    }

    if (path === '/predict') {
      const mode = (url.searchParams.get('mode') || 'dice3').toLowerCase();
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || 50)));
      if (!['dice3', 'dice2', 'xocdia'].includes(mode)) {
        return jsonResp({ success: false, error: 'mode phải là dice3 | dice2 | xocdia' }, 400, request);
      }
      const out = buildResponse(mode, limit);
      return jsonResp(out, 200, request);
    }

    if (path === '/history') {
      const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit') || 100)));
      const sorted = mem.history.slice().sort((a, b) => {
        const pa = Number(a.phien) || 0;
        const pb = Number(b.phien) || 0;
        if (pa && pb && pa !== pb) return pb - pa;
        return String(b.phien).localeCompare(String(a.phien));
      }).slice(0, limit);
      return jsonResp({
        success: true,
        total: mem.history.length,
        returned: sorted.length,
        history: sorted.map(x => ({
          phien: x.phien,
          d1: x.d1, d2: x.d2, d3: x.d3,
          tong: x.tong,
          tx: x.tx === TAI ? 'T' : (x.tx === XIU ? 'X' : null),
          chan_le: x.chan_le
        }))
      }, 200, request);
    }

    if (request.method === 'POST' && path === '/admin/reset') {
      const adminKey = request.headers.get('X-Admin-Key') || '';
      const expected = (env && env.ADMIN_KEY) || ADMIN_KEY_DEFAULT;
      if (adminKey !== expected) {
        return jsonResp({ success: false, error: 'Unauthorized' }, 401, request);
      }
      mem.history = [];
      mem.dirtyCount = 0;
      mem.loaded = true;
      const kv = getKv(env);
      if (kv) await kv.delete(HISTORY_KEY).catch(() => {});
      return jsonResp({ success: true, message: 'Đã reset lịch sử' }, 200, request);
    }

    if (request.method === 'POST' && path === '/admin/flush') {
      const adminKey = request.headers.get('X-Admin-Key') || '';
      const expected = (env && env.ADMIN_KEY) || ADMIN_KEY_DEFAULT;
      if (adminKey !== expected) {
        return jsonResp({ success: false, error: 'Unauthorized' }, 401, request);
      }
      await flushHistoryToKv(env, true);
      return jsonResp({ success: true, message: 'Đã flush KV', size: mem.history.length }, 200, request);
    }

    return jsonResp({ success: false, error: 'Not Found' }, 404, request);
  }
};
