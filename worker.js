/**
 * ZEUSS TAIXIU PREDICTOR · Cloudflare Worker
 * - Thuật toán: taixiuPredict (giữ nguyên 100%)
 * - Lịch sử: KV rolling 200 phiên / bàn, throttle 30s
 * - Endpoints:
 *   GET /predict?mode=dice3|dice2|xocdia&limit=50
 *   GET /history?limit=50
 *   GET /health
 *   POST /admin/reset   (cần header X-Admin-Key)
 */

const UPSTREAM = 'https://wtxmd52.tele68.com/v1/txmd5/sessions';

/* ================= CONFIG ================= */
const HISTORY_KEY = 'tx:history';         // KV key lưu lịch sử
const HISTORY_MAX = 200;                   // giữ tối đa 200 phiên
const HISTORY_FLUSH_MS = 30 * 1000;        // ghi KV tối thiểu 30s/lần
const HISTORY_DIRTY_MAX = 3;               // hoặc khi tích >= 3 phiên mới
const CACHE_TTL_MS = 3000;                 // cache upstream 3s
const REQ_TIMEOUT_MS = 5000;
const ADMIN_KEY_DEFAULT = 'zeuss-admin-change-me';

const TAI = 'TAI', XIU = 'XI';
const TTL_CACHE = new Map();               // in-memory cache (per isolate)

/* ================= MEMORY ================= */
const mem = {
  history: [],          // [{phien, d1, d2, d3, tong, tx, ts}]
  lastFlush: 0,
  dirtyCount: 0,
  loaded: false,
  upstreamCache: { t: 0, data: null }
};

/* ================= HELPERS ================= */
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
      'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
      ...corsHeaders(req)
    }
  });
}

function getKv(env) { return env && (env.TX_KV || env.KEYS_KV || env.ZEUSS_KV) || null; }

/* ================= THUẬT TOÁN (GIỮ NGUYÊN) ================= */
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

  // 1. Cầu bệt: bệt >=3 → theo bệt
  const s = txStreak(seq);
  if (s.len >= 3) {
    const w = Math.min(35, (s.len - 2) * 10);
    if (s.side === TAI) { scoreT += w; reasons.push(`bệt TAI x${s.len} (+${w} T)`); }
    else { scoreX += w; reasons.push(`bệt XIU x${s.len} (+${w} X)`); }
  }

  // 2. Cầu nhảy 1-1
  if (seq.length >= 4) {
    const l4 = seq.slice(-4);
    if (l4[0] !== l4[1] && l4[1] !== l4[2] && l4[2] !== l4[3]) {
      const next = l4[3] === TAI ? XIU : TAI;
      if (next === TAI) { scoreT += 22; reasons.push('cầu 1-1 (+22 TAI)'); }
      else { scoreX += 22; reasons.push('cầu 1-1 (+22 XIU)'); }
    }
  }

  // 3. Cầu 2-2
  if (seq.length >= 6) {
    const l6 = seq.slice(-6);
    if (l6[0] === l6[1] && l6[1] !== l6[2] && l6[2] === l6[3] && l6[3] !== l6[4] && l6[4] === l6[5]) {
      const next = l6[5] === TAI ? TAI : XIU;
      if (next === TAI) { scoreT += 20; reasons.push('cầu 2-2 (+20 TAI)'); }
      else { scoreX += 20; reasons.push('cầu 2-2 (+20 XIU)'); }
    }
  }

  // 4. Cân bằng hồi quy (từ 10 phiên)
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
    bet,
    confidence,
    detail: {
      scoreT, scoreX, reasons,
      streak: s,
      taiCount, xiuCount,
      mode: diceMode,
      note: isAlternating && s.len >= 3 ? 'cảnh báo: bệt và nhảy xung đột, ưu tiên bệt' : null
    }
  };
}

/* ================= UPSTREAM FETCH ================= */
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
        'Accept': 'application/json',
        'User-Agent': 'ZeussPredictor/1.0',
        'Cache-Control': 'no-store'
      },
      signal: controller.signal
    });
    clearTimeout(timer);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    mem.upstreamCache = { t: now, data };
    return data;
  } catch (e) {
    return mem.upstreamCache.data;
  }
}

/* ================= PARSE UPSTREAM ================= */
/**
 * Parse đa dạng cấu trúc:
 * - Array: [{phien, d1, d2, d3, tong, ...}, ...]
 * - {data: [...]}, {sessions: [...]}, {result: [...]}
 * - Object: { "12345": {...}, ... } → dùng key làm phien
 */
function parseSessions(raw) {
  let arr = [];
  if (Array.isArray(raw)) arr = raw;
  else if (raw && Array.isArray(raw.data)) arr = raw.data;
  else if (raw && Array.isArray(raw.sessions)) arr = raw.sessions;
  else if (raw && Array.isArray(raw.result)) arr = raw.result;
  else if (raw && Array.isArray(raw.items)) arr = raw.items;
  else if (raw && raw.data && typeof raw.data === 'object') {
    arr = Object.entries(raw.data).map(([k, v]) => Object.assign({ phien: k }, v));
  }

  return arr.map(r => {
    if (!r || typeof r !== 'object') return null;
    // Lấy phiên - nhiều key có thể dùng: phien, session, id, ma_phien
    let phien = r.phien ?? r.session ?? r.id ?? r.ma_phien ?? r.round ?? null;
    // Lấy 3 xúc xắc - có thể trong d1,d2,d3 hoặc dice1,dice2,dice3 hoặc xuc_xac_1...
    let d1 = r.d1 ?? r.dice1 ?? r.xuc_xac_1 ?? r.dice_1 ?? r.x1 ?? null;
    let d2 = r.d2 ?? r.dice2 ?? r.xuc_xac_2 ?? r.dice_2 ?? r.x2 ?? null;
    let d3 = r.d3 ?? r.dice3 ?? r.xuc_xac_3 ?? r.dice_3 ?? r.x3 ?? null;
    // Có thể API trả mảng dice: [d1, d2, d3]
    if (Array.isArray(r.dice) && r.dice.length >= 3) {
      d1 = r.dice[0]; d2 = r.dice[1]; d3 = r.dice[2];
    }
    if (Array.isArray(r.xuc_xac) && r.xuc_xac.length >= 3) {
      d1 = r.xuc_xac[0]; d2 = r.xuc_xac[1]; d3 = r.xuc_xac[2];
    }
    // Tổng
    let tong = r.tong ?? r.total ?? r.sum ?? null;
    if (tong === null && d1 !== null && d2 !== null && d3 !== null) {
      tong = Number(d1) + Number(d2) + Number(d3);
    }
    if (tong === null) return null;
    tong = Number(tong);
    if (Number.isNaN(tong)) return null;

    // Tx
    let tx = r.tx ?? r.ket_qua ?? r.result ?? null;
    if (tx !== null) {
      if (String(tx).toUpperCase().startsWith('T')) tx = TAI;
      else if (String(tx).toUpperCase().startsWith('X')) tx = XIU;
      else tx = null;
    }
    if (!tx) tx = tong >= 11 ? TAI : XIU;

    return {
      phien: phien !== null ? String(phien) : null,
      d1: d1 !== null ? Number(d1) : null,
      d2: d2 !== null ? Number(d2) : null,
      d3: d3 !== null ? Number(d3) : null,
      tong,
      tx,
      chan_le: (tong % 2 === 0) ? 'CHAN' : 'LE',
      ts: r.ts ?? r.time ?? r.created_at ?? null
    };
  }).filter(Boolean);
}

/* ================= KV HISTORY ================= */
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
      expirationTtl: 7 * 86400 // 7 ngày
    });
    mem.dirtyCount = 0;
    mem.lastFlush = now;
  } catch (_) {}
}

/* ================= MERGE SESSIONS ================= */
/**
 * So sánh phiên mới từ upstream với history trong RAM:
 * - Nếu phiên chưa có → thêm vào
 * - Cập nhật nếu đã có nhưng thiếu d1/d2/d3
 * - Sắp xếp theo phiên giảm dần
 */
function mergeSessions(sessions) {
  if (!sessions || !sessions.length) return;
  const byPhien = new Map();
  // Nạp từ RAM trước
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
      // Cập nhật nếu thiếu
      const merged = Object.assign({}, prev, s);
      if (prev.tong !== null && s.tong === null) merged.tong = prev.tong;
      if (prev.tx && !s.tx) merged.tx = prev.tx;
      byPhien.set(key, merged);
    }
  }
  // Sắp xếp theo phien (numeric nếu có)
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

/* ================= FORMAT RESPONSE ================= */
function buildResponse(mode = 'dice3', limit = 50) {
  const sorted = mem.history.slice().sort((a, b) => {
    const pa = Number(a.phien) || 0;
    const pb = Number(b.phien) || 0;
    if (pa && pb && pa !== pb) return pb - pa; // giảm dần
    return String(b.phien).localeCompare(String(a.phien));
  });

  const latest = sorted[0] || null;
  const prev = sorted[1] || null;
  const seq = sorted.map(x => x.tx).filter(Boolean); // mới → cũ
  // taixiuPredict cần oldest → newest
  const seqOldToNew = seq.slice().reverse();
  const pred = taixiuPredict(seqOldToNew, mode);

  const nextPhien = latest && Number(latest.phien)
    ? String(Number(latest.phien) + 1)
    : (latest ? latest.phien + '_next' : '1');

  // Lịch sử dạng chuỗi T/X (mới → cũ)
  const lichsu_str = seq.join('');
  // Streak
  const streakInfo = txStreak(seqOldToNew);
  const cau_hien_tai = streakInfo.side
    ? `${streakInfo.side === TAI ? 'TÀI' : 'XỈU'} x${streakInfo.len}`
    : 'chưa có';

  // Kết quả phiên trước
  const phien_truoc = latest ? {
    phien: latest.phien,
    d1: latest.d1, d2: latest.d2, d3: latest.d3,
    tong: latest.tong,
    tx: latest.tx,
    chan_le: latest.chan_le
  } : null;

  // Danh sách gần đây (mới → cũ)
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
      d1: '?', d2: '?', d3: '?', tong: '?', tx: pred.bet === TAI ? 'T' : 'X'
    } : null
  };
}

/* ================= MAIN ================= */
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(request) });
    }

    // Load history from KV
    await loadHistoryFromKv(env);

    // Fetch upstream
    const upstream = await fetchUpstream(false);
    const sessions = parseSessions(upstream);
    if (sessions.length) {
      mergeSessions(sessions);
      // Ghi KV (throttle)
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
        upstream_ok: sessions.length > 0,
        kv_bound: !!getKv(env),
        time: new Date().toISOString()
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
