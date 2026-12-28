/**
 * ZEUSS TAIXIU API · Cloudflare Worker (Gọn + Đối soát)
 * Endpoint: GET /predict?mode=dice3
 */

const UPSTREAM = 'https://wtxmd52.tele68.com/v1/txmd5/sessions';
const HISTORY_KEY = 'tx:history_v2';
const HISTORY_MAX = 200;

const TAI = 'TAI', XIU = 'XIU';
const mem = {
  history: [], pending: null, loaded: false,
  cache: { t: 0, data: null }, lastErr: null
};

function cors(r) {
  const o = r?.headers.get('Origin') || '*';
  return {
    'Access-Control-Allow-Origin': o === 'null' ? '*' : o,
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,X-Admin-Key'
  };
}
function json(obj, status = 200, req = null) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors(req) }
  });
}
function getKv(env) { return env && (env.TX_KV || env.KEYS_KV || env.ZEUSS_KV) || null; }

/* ============ THUẬT TOÁN (GIỮ NGUYÊN) ============ */
function normalizeResult(r, mode = 'dice3') {
  if (r === TAI || r === XIU) return r;
  if (r === 'XI' || r === 'xi') return XIU;
  if (r === 'X' || r === 'x' || String(r).toLowerCase().includes('xiu')) return XIU;
  if (r === 'T' || r === 't' || String(r).toLowerCase().includes('tai')) return TAI;
  const n = Number(r);
  if (Number.isNaN(n)) return null;
  if (mode === 'dice2') return n >= 8 ? TAI : XIU;
  if (mode === 'xocdia') return n >= 3 ? TAI : XIU;
  return n >= 11 ? TAI : XIU;
}
function txStreak(seq) {
  if (!seq.length) return { side: null, len: 0 };
  const side = seq[seq.length - 1];
  let len = 0;
  for (let i = seq.length - 1; i >= 0; i--) { if (seq[i] === side) len++; else break; }
  return { side, len };
}
function taixiuPredict(history, mode = 'dice3') {
  const seq = history.map(r => normalizeResult(r, mode)).filter(Boolean);
  if (seq.length < 4) return { bet: null, confidence: 0, reasons: ['cần tối thiểu 4 phiên'] };
  const taiCount = seq.filter(x => x === TAI).length;
  const xiuCount = seq.filter(x => x === XIU).length;
  let scoreT = 0, scoreX = 0;
  const reasons = [];
  const s = txStreak(seq);

  // 1. Bệt >= 3
  if (s.len >= 3) {
    const w = Math.min(35, (s.len - 2) * 10);
    if (s.side === TAI) { scoreT += w; reasons.push(`bệt TÀI x${s.len} (+${w} T)`); }
    else { scoreX += w; reasons.push(`bệt XỈU x${s.len} (+${w} X)`); }
  }
  // 2. Nhảy 1-1
  if (seq.length >= 4) {
    const l4 = seq.slice(-4);
    if (l4[0] !== l4[1] && l4[1] !== l4[2] && l4[2] !== l4[3]) {
      const nxt = l4[3] === TAI ? XIU : TAI;
      if (nxt === TAI) { scoreT += 22; reasons.push('cầu 1-1 (+22 TÀI)'); }
      else { scoreX += 22; reasons.push('cầu 1-1 (+22 XỈU)'); }
    }
  }
  // 3. Cầu 2-2
  if (seq.length >= 6) {
    const l6 = seq.slice(-6);
    if (l6[0] === l6[1] && l6[1] !== l6[2] && l6[2] === l6[3] && l6[3] !== l6[4] && l6[4] === l6[5]) {
      const nxt = l6[5] === TAI ? TAI : XIU;
      if (nxt === TAI) { scoreT += 20; reasons.push('cầu 2-2 (+20 TÀI)'); }
      else { scoreX += 20; reasons.push('cầu 2-2 (+20 XỈU)'); }
    }
  }
  // 4. Hồi quy
  if (seq.length >= 10) {
    const diff = taiCount - xiuCount;
    const w = Math.min(15, Math.abs(diff) * 1.5);
    if (diff > 0) { scoreX += w; reasons.push(`hồi quy (+${w.toFixed(1)} XỈU)`); }
    else if (diff < 0) { scoreT += w; reasons.push(`hồi quy (+${w.toFixed(1)} TÀI)`); }
  }

  const bet = scoreT >= scoreX ? TAI : XIU;
  const confidence = Math.min(95, Math.round(50 + Math.abs(scoreT - scoreX) * 1.6));
  return { bet, confidence, reasons, streak: s };
}

/* ============ FETCH & PARSE ============ */
async function fetchUpstream(force = false) {
  const now = Date.now();
  if (!force && mem.cache.data && now - mem.cache.t < 3000) return mem.cache.data;
  try {
    const res = await fetch(UPSTREAM, {
      headers: { 'Accept': 'application/json', 'User-Agent': 'Mozilla/5.0' }
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    mem.cache = { t: now, data };
    mem.lastErr = null;
    return data;
  } catch (e) {
    mem.lastErr = String(e.message || e);
    return mem.cache.data;
  }
}

function parseSessions(raw) {
  if (!raw) return [];
  let arr = [];
  if (Array.isArray(raw)) arr = raw;
  else if (Array.isArray(raw.data)) arr = raw.data;
  else if (Array.isArray(raw.sessions)) arr = raw.sessions;
  else if (raw.data && typeof raw.data === 'object') {
    arr = Object.entries(raw.data).map(([k, v]) => Object.assign({ phien: k }, v));
  } else if (raw.data?.sessions && Array.isArray(raw.data.sessions)) arr = raw.data.sessions;
  else if (raw.data?.list && Array.isArray(raw.data.list)) arr = raw.data.list;

  // Nếu API trả chuỗi TX (vd: "XIXITAI...")
  if (!arr.length) {
    const str = raw.lichsu_ || raw.history || raw.data?.lichsu_ || raw.data?.history;
    if (typeof str === 'string' && /^[TX]+$/i.test(str.trim())) {
      const s = str.trim().toUpperCase();
      return s.split('').map((ch, i) => ({
        phien: String(i + 1), d1: null, d2: null, d3: null,
        tong: null, tx: ch, chan_le: null
      }));
    }
  }

  return arr.map((r, i) => {
    if (!r || typeof r !== 'object') return null;
    const phien = r.phien ?? r.session ?? r.id ?? r.ma_phien ?? r.round ?? String(i + 1);
    let d1 = r.d1 ?? r.dice1 ?? r.xuc_xac_1 ?? null;
    let d2 = r.d2 ?? r.dice2 ?? r.xuc_xac_2 ?? null;
    let d3 = r.d3 ?? r.dice3 ?? r.xuc_xac_3 ?? null;
    if (Array.isArray(r.dice)) [d1, d2, d3] = r.dice;
    if (Array.isArray(r.xuc_xac)) [d1, d2, d3] = r.xuc_xac;

    let tong = r.tong ?? r.total ?? r.sum ?? null;
    if (tong == null && d1 != null && d2 != null && d3 != null) {
      tong = Number(d1) + Number(d2) + Number(d3);
    }
    tong = tong != null ? Number(tong) : null;

    let txRaw = r.tx ?? r.ket_qua ?? r.result ?? null;
    let tx = null;
    if (txRaw != null) {
      const s = String(txRaw).toUpperCase().trim();
      if (s.startsWith('T')) tx = TAI;
      else if (s.startsWith('X')) tx = XIU;
    }
    if (!tx && tong != null) tx = tong >= 11 ? TAI : XIU;
    if (!tx) return null;

    return {
      phien: String(phien),
      d1: d1 != null ? Number(d1) : null,
      d2: d2 != null ? Number(d2) : null,
      d3: d3 != null ? Number(d3) : null,
      tong,
      tx,
      chan_le: tong != null ? (tong % 2 === 0 ? 'CHAN' : 'LE') : null
    };
  }).filter(Boolean);
}

/* ============ KV ============ */
async function loadKv(env) {
  if (mem.loaded) return;
  mem.loaded = true;
  const kv = getKv(env);
  if (!kv) return;
  try {
    const saved = await kv.get(HISTORY_KEY, { type: 'json' });
    if (saved && Array.isArray(saved.history)) mem.history = saved.history.slice(0, HISTORY_MAX);
    if (saved && saved.pending) mem.pending = saved.pending;
  } catch (_) {}
}
async function saveKv(env, ctx) {
  const kv = getKv(env);
  if (!kv) return;
  const payload = JSON.stringify({ history: mem.history.slice(0, HISTORY_MAX), pending: mem.pending });
  const p = kv.put(HISTORY_KEY, payload, { expirationTtl: 7 * 86400 }).catch(() => {});
  if (ctx?.waitUntil) ctx.waitUntil(p); else await p;
}

/* ============ MERGE + ĐỐI SOÁT ============ */
function mergeSessions(sessions) {
  if (!sessions.length) return;
  const map = new Map(mem.history.map(h => [String(h.phien), h]));
  for (const s of sessions) {
    const k = String(s.phien);
    map.set(k, Object.assign({}, map.get(k) || {}, s));
  }
  const all = Array.from(map.values()).sort((a, b) => Number(b.phien) - Number(a.phien));
  mem.history = all.slice(0, HISTORY_MAX);
}

// Kiểm tra phiên pending đã có kết quả chưa -> đánh dấu ĐÚNG / SAI
function settlePending() {
  if (!mem.pending) return;
  const latest = mem.history[0];
  if (!latest) return;
  if (String(latest.phien) === String(mem.pending.phien)) {
    const actual = latest.tx === TAI ? 'T' : 'X';
    mem.pending.ket_qua_tx = actual;
    mem.pending.trang_thai = (actual === mem.pending.du_doan_tx) ? '✅ ĐÚNG' : '❌ SAI';
    mem.pending.icon = (actual === mem.pending.du_doan_tx) ? '✅' : '❌';
    mem.pending = mem.pending; // giữ lại để hiển thị
  }
}

/* ============ MAIN ============ */
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(request) });

    await loadKv(env);
    const raw = await fetchUpstream(url.searchParams.get('force') === '1');
    const sessions = parseSessions(raw);
    if (sessions.length) mergeSessions(sessions);
    settlePending();

    if (path === '/health') {
      return json({ status: 'ok', history: mem.history.length, upstream_ok: !!raw, error: mem.lastErr }, 200, request);
    }

    if (path === '/predict') {
      const mode = (url.searchParams.get('mode') || 'dice3').toLowerCase();
      const latest = mem.history[0] || null;
      const prev = mem.history[1] || null;
      const seqNewToOld = mem.history.map(x => x.tx);
      const seqOldToNew = seqNewToOld.slice().reverse();
      const pred = taixiuPredict(seqOldToNew, mode);

      const nextPhien = latest ? String(Number(latest.phien) + 1) : '1';
      const du_doan_tx = pred.bet === TAI ? 'T' : (pred.bet === XIU ? 'X' : null);
      const du_doan = pred.bet === TAI ? 'TÀI' : (pred.bet === XIU ? 'XỈU' : null);

      // Nếu chưa có pending cho phiên nextPhien này -> tạo mới (⏳)
      let pendingOut = mem.pending;
      const isNewRound = !mem.pending || String(mem.pending.phien) !== nextPhien;
      if (isNewRound && du_doan_tx) {
        mem.pending = {
          phien: nextPhien,
          du_doan,
          du_doan_tx,
          tin_cay: pred.confidence,
          trang_thai: '⏳ CHỜ KẾT QUẢ',
          icon: '⏳',
          ket_qua_tx: null
        };
        pendingOut = mem.pending;
      }

      const streakInfo = txStreak(seqOldToNew);
      const cau_hien_tai = streakInfo.side
        ? `${streakInfo.side === TAI ? 'TÀI' : 'XỈU'} x${streakInfo.len}`
        : 'chưa có';

      const response = {
        success: true,
        phien_#: nextPhien,
        lichsu_: seqNewToOld.join(''),
        cau_hien_tai,
        du_doan,
        tin_cay: pred.confidence,
        phien_truoc_#: latest ? latest.phien : null,
        d1: latest?.d1 ?? null,
        d2: latest?.d2 ?? null,
        d3: latest?.d3 ?? null,
        tong: latest?.tong ?? null,
        chan_le: latest?.chan_le ?? null,
        cho_ket_qua: pendingOut ? {
          icon: pendingOut.icon,
          trang_thai: pendingOut.trang_thai,
          phien: pendingOut.phien,
          du_doan: pendingOut.du_doan,
          ket_qua: pendingOut.ket_qua_tx
        } : { icon: '⏳', trang_thai: '⏳ CHỜ KẾT QUẢ', phien: nextPhien, du_doan, ket_qua: null },
        ly_do: pred.reasons
      };

      if (ctx?.waitUntil) ctx.waitUntil(saveKv(env, ctx)); else await saveKv(env, ctx);
      return json(response, 200, request);
    }

    if (path === '/history') {
      return json({
        success: true,
        total: mem.history.length,
        history: mem.history.slice(0, 50).map(x => ({
          phien: x.phien, d1: x.d1, d2: x.d2, d3: x.d3, tong: x.tong,
          tx: x.tx === TAI ? 'T' : 'X', chan_le: x.chan_le
        }))
      }, 200, request);
    }

    return json({ success: false, error: 'Not Found' }, 404, request);
  }
};
