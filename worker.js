/**
 * ZEUSS TAIXIU API · Cloudflare Worker
 * GET /predict?mode=dice3
 * GET /history
 * GET /health
 */

const BASE = 'https://wtxmd52.tele68.com/v1/txmd5/sessions';
const AT = '925d326ab77116c2a46aa6dcce315fc5';
const JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJjb2RlIjowLCJtZXNzYWdlIjoiU3VjY2VzcyIsIm5pY2tOYW1lIjoia2ltZGF5ZSIsImFjY2Vzc1Rva2VuIjoiOTI1ZDMyNmFiNzcxMTZjMmE0NmFhNmRjY2UzMTVmYzUiLCJpc0xvZ2luIjp0cnVlLCJtb25leSI6MCwiaWQiOiI4Nzc0NTEwIiwidXNlcm5hbWUiOiJraW1uZXR2YyIsImlhdCI6MTc5ODQzMjMxMCwiZXhwIjoxNzk4NDYxMTEwfQ.xnhDFJUdCqDmzIHJZLjmghFylZA-EDtv9tZXaI05vhQ';

const HISTORY_KEY = 'tx:history_v4';
const HISTORY_MAX = 200;
const DOI_SOAT_MAX = 30; // lưu tối đa 30 phiên đối soát gần nhất
const TAI = 'TAI', XIU = 'XIU';

const mem = {
  history: [],          // lịch sử phiên (mới -> cũ)
  doiSoat: [],          // lịch sử đối soát ✅❌⏳ (mới -> cũ)
  pending: null,        // phiên đang chờ kết quả
  loaded: false,
  cache: { t: 0, data: null },
  lastErr: null
};

/* ============ HELPERS ============ */
function cors(r) {
  const o = r?.headers.get('Origin') || '*';
  return {
    'Access-Control-Allow-Origin': o === 'null' ? '*' : o,
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,X-Admin-Key'
  };
}
function json(obj, status = 200, req = null) {
  return new Response(JSON.stringify(obj, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...cors(req)
    }
  });
}
function getKv(env) { return env && (env.TX_KV || env.KEYS_KV || env.ZEUSS_KV) || null; }
function txShort(tx) { return tx === TAI ? 'T' : (tx === XIU ? 'X' : ''); }

/* ============ THUẬT TOÁN ============ */
function normalizeResult(r, mode = 'dice3') {
  if (r === TAI || r === XIU) return r;
  if (r === 'XI' || r === 'xi' || r === 'X' || r === 'x') return XIU;
  if (r === 'T' || r === 't') return TAI;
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
  for (let i = seq.length - 1; i >= 0; i--) {
    if (seq[i] === side) len++; else break;
  }
  return { side, len };
}
function taixiuPredict(history, mode = 'dice3') {
  const seq = history.map(r => normalizeResult(r, mode)).filter(Boolean);
  if (seq.length < 4) {
    return { bet: null, confidence: 0, reasons: ['cần tối thiểu 4 phiên'] };
  }
  const taiCount = seq.filter(x => x === TAI).length;
  const xiuCount = seq.filter(x => x === XIU).length;
  let scoreT = 0, scoreX = 0;
  const reasons = [];
  const s = txStreak(seq);

  if (s.len >= 3) {
    const w = Math.min(35, (s.len - 2) * 10);
    if (s.side === TAI) { scoreT += w; reasons.push(`bệt TÀI x${s.len} (+${w} T)`); }
    else { scoreX += w; reasons.push(`bệt XỈU x${s.len} (+${w} X)`); }
  }
  if (seq.length >= 4) {
    const l4 = seq.slice(-4);
    if (l4[0] !== l4[1] && l4[1] !== l4[2] && l4[2] !== l4[3]) {
      const nxt = l4[3] === TAI ? XIU : TAI;
      if (nxt === TAI) { scoreT += 22; reasons.push('cầu 1-1 (+22 TÀI)'); }
      else { scoreX += 22; reasons.push('cầu 1-1 (+22 XỈU)'); }
    }
  }
  if (seq.length >= 6) {
    const l6 = seq.slice(-6);
    if (l6[0] === l6[1] && l6[1] !== l6[2] && l6[2] === l6[3] && l6[3] !== l6[4] && l6[4] === l6[5]) {
      const nxt = l6[5] === TAI ? TAI : XIU;
      if (nxt === TAI) { scoreT += 20; reasons.push('cầu 2-2 (+20 TÀI)'); }
      else { scoreX += 20; reasons.push('cầu 2-2 (+20 XỈU)'); }
    }
  }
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

/* ============ FETCH UPSTREAM ============ */
async function fetchUpstream(force = false) {
  const now = Date.now();
  if (!force && mem.cache.data && now - mem.cache.t < 3000) return mem.cache.data;
  const url = `${BASE}?cp=R&cl=R&pf=web&at=${AT}`;
  try {
    const res = await fetch(url, {
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${JWT}`,
        'User-Agent': 'Mozilla/5.0',
        'Referer': 'https://tele68.com/',
        'Origin': 'https://tele68.com'
      }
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

/* ============ PARSE ============ */
function parseSessions(raw) {
  if (!raw) return [];
  const arr = Array.isArray(raw.list) ? raw.list
    : Array.isArray(raw.data) ? raw.data
    : Array.isArray(raw) ? raw
    : [];
  return arr.map(r => {
    if (!r || typeof r !== 'object') return null;
    const phien = r.id ?? r.phien ?? r.session ?? null;
    let d1 = null, d2 = null, d3 = null;
    if (Array.isArray(r.dices) && r.dices.length >= 3) {
      d1 = Number(r.dices[0]); d2 = Number(r.dices[1]); d3 = Number(r.dices[2]);
    }
    let tong = r.point ?? r.tong ?? r.total ?? null;
    if (tong == null && d1 != null && d2 != null && d3 != null) tong = d1 + d2 + d3;
    tong = tong != null ? Number(tong) : null;

    let tx = null;
    const txRaw = r.resultTruyenThong ?? r.tx ?? r.ket_qua ?? null;
    if (txRaw != null) {
      const s = String(txRaw).toUpperCase().trim();
      if (s === 'TAI' || s === 'T' || s === 'TÀI') tx = TAI;
      else if (s === 'XIU' || s === 'X' || s === 'XỈU') tx = XIU;
    }
    if (!tx && tong != null) tx = tong >= 11 ? TAI : XIU;
    if (!tx) return null;

    return {
      phien: String(phien),
      d1, d2, d3,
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
    if (saved) {
      if (Array.isArray(saved.history)) mem.history = saved.history.slice(0, HISTORY_MAX);
      if (Array.isArray(saved.doiSoat)) mem.doiSoat = saved.doiSoat.slice(0, DOI_SOAT_MAX);
      if (saved.pending) mem.pending = saved.pending;
    }
  } catch (_) {}
}
async function saveKv(env, ctx) {
  const kv = getKv(env);
  if (!kv) return;
  const payload = JSON.stringify({
    history: mem.history.slice(0, HISTORY_MAX),
    doiSoat: mem.doiSoat.slice(0, DOI_SOAT_MAX),
    pending: mem.pending
  });
  const p = kv.put(HISTORY_KEY, payload, { expirationTtl: 7 * 86400 }).catch(() => {});
  if (ctx?.waitUntil) ctx.waitUntil(p); else await p;
}

/* ============ MERGE + ĐỐI SOÁT ============ */
function mergeSessions(sessions) {
  if (!sessions.length) return;
  const map = new Map(mem.history.map(h => [String(h.phien), h]));
  for (const s of sessions) {
    map.set(String(s.phien), Object.assign({}, map.get(String(s.phien)) || {}, s));
  }
  const all = Array.from(map.values()).sort((a, b) => Number(b.phien) - Number(a.phien));
  mem.history = all.slice(0, HISTORY_MAX);
}

// Đối soát phiên đang chờ -> ghi vào mem.doiSoat
function settlePending() {
  if (!mem.pending) return;
  const latest = mem.history[0];
  if (!latest) return;
  if (String(latest.phien) !== String(mem.pending.phien)) return;

  const actualTx = txShort(latest.tx);
  const isCorrect = actualTx === mem.pending.du_doan_tx;
  const icon = isCorrect ? '✅' : '❌';
  const trangThai = isCorrect ? '✅ ĐÚNG' : '❌ SAI';

  // Nếu đã có trong doiSoat -> cập nhật; nếu chưa -> thêm mới
  const idx = mem.doiSoat.findIndex(x => String(x.phien) === String(mem.pending.phien));
  const record = {
    phien: String(mem.pending.phien),
    du_doan: mem.pending.du_doan,
    du_doan_tx: mem.pending.du_doan_tx,
    tin_cay: mem.pending.tin_cay,
    ket_qua_tx: actualTx,
    ket_qua: latest.tx === TAI ? 'TÀI' : 'XỈU',
    dung: isCorrect,
    icon,
    trang_thai: trangThai
  };
  if (idx >= 0) mem.doiSoat[idx] = record;
  else mem.doiSoat.unshift(record);

  // Sắp xếp mới -> cũ, giới hạn
  mem.doiSoat.sort((a, b) => Number(b.phien) - Number(a.phien));
  mem.doiSoat = mem.doiSoat.slice(0, DOI_SOAT_MAX);

  // Cập nhật pending với kết quả
  mem.pending.ket_qua_tx = actualTx;
  mem.pending.icon = icon;
  mem.pending.trang_thai = trangThai;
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
      return json({
        status: 'ok',
        history: mem.history.length,
        doi_soat: mem.doiSoat.length,
        upstream_ok: !!raw,
        parsed_now: sessions.length,
        error: mem.lastErr
      }, 200, request);
    }

    if (path === '/predict') {
      const mode = (url.searchParams.get('mode') || 'dice3').toLowerCase();
      const latest = mem.history[0] || null;
      const seqNewToOld = mem.history.map(x => txShort(x.tx));
      const seqOldToNew = seqNewToOld.slice().reverse().map(c => c === 'T' ? TAI : XIU);
      const pred = taixiuPredict(seqOldToNew, mode);

      const nextPhien = latest ? String(Number(latest.phien) + 1) : '1';
      const du_doan_tx = pred.bet === TAI ? 'T' : (pred.bet === XIU ? 'X' : null);
      const du_doan = pred.bet === TAI ? 'TÀI' : (pred.bet === XIU ? 'XỈU' : null);

      // Nếu là phiên mới -> tạo pending mới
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
      }

      // Streak hiện tại
      const streakInfo = txStreak(seqOldToNew);
      const cau_hien_tai = streakInfo.side
        ? `${streakInfo.side === TAI ? 'TÀI' : 'XỈU'} x${streakInfo.len}`
        : 'chưa có';

      // Lịch sử dạng chuỗi ngắn TXTXTX...
      const lichsu_short = seqNewToOld.join('');

      // Đối soát gần nhất
      const latestDoiSoat = mem.doiSoat[0] || null;

      const response = {
        success: true,
        "phien_#": nextPhien,
        lichsu_: lichsu_short,
        cau_hien_tai,
        du_doan,
        tin_cay: pred.confidence,
        "phien_truoc_#": latest ? latest.phien : null,
        d1: latest?.d1 ?? null,
        d2: latest?.d2 ?? null,
        d3: latest?.d3 ?? null,
        tong: latest?.tong ?? null,
        chan_le: latest?.chan_le ?? null,
        cho_ket_qua: mem.pending ? {
          icon: mem.pending.icon,
          trang_thai: mem.pending.trang_thai,
          phien: mem.pending.phien,
          du_doan: mem.pending.du_doan,
          ket_qua: mem.pending.ket_qua_tx
        } : {
          icon: '⏳',
          trang_thai: '⏳ CHỜ KẾT QUẢ',
          phien: nextPhien,
          du_doan,
          ket_qua: null
        },
        lich_su_doi_soat: mem.doiSoat.slice(0, 15), // 15 phiên gần nhất
        tong_ket_doi_soat: {
          tong: mem.doiSoat.length,
          dung: mem.doiSoat.filter(x => x.dung === true).length,
          sai: mem.doiSoat.filter(x => x.dung === false).length,
          ty_le: mem.doiSoat.length > 0
            ? Math.round((mem.doiSoat.filter(x => x.dung === true).length / mem.doiSoat.length) * 100)
            : 0
        },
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
          phien: x.phien,
          d1: x.d1, d2: x.d2, d3: x.d3,
          tong: x.tong,
          tx: txShort(x.tx),
          chan_le: x.chan_le
        }))
      }, 200, request);
    }

    if (path === '/doisoat') {
      return json({
        success: true,
        total: mem.doiSoat.length,
        list: mem.doiSoat
      }, 200, request);
    }

    return json({ success: false, error: 'Not Found' }, 404, request);
  }
};
