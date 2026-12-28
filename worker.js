/**
 * ZEUSS TAIXIU ENSEMBLE · Cloudflare Worker
 * Port từ Python (8 strategies + walk-forward + softmax weights)
 * - Có API: fetch + parse đúng (list, id, dices, point, resultTruyenThong)
 * - Không có API: fallback KV / demo records → vẫn dự đoán
 * - Luôn lưu lịch sử + đối soát ✅❌⏳ vào KV
 */

const BASE = 'https://wtxmd52.tele68.com/v1/txmd5/sessions';
const AT = '925d326ab77116c2a46aa6dcce315fc5';
const JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJjb2RlIjowLCJtZXNzYWdlIjoiU3VjZXNzIiwibmlja05hbWUiOiJraW1kYXllIiwiYWNjZXNzVG9rZW4iOiI5MjVkMzI2YWI3NzExNmMyYTQ2YWE2ZGNjZTMxNWZjNSIsImlzTG9naW4iOnRydWUsIm1vbmV5IjowLCJpZCI6Ijg3NzQ1MTAiLCJ1c2VybmFtZSI6ImtpbW5ldHZjIiwiaWF0IjoxNzk4NDMyMzEwLCJleHAiOjE3OTg0NjExMTB9.xnhDFJUdCqDmzIHJZLjmghFylZA-EDtv9tZXaI05vhQ';

const HISTORY_KEY = 'tx:ensemble_history';
const DOI_SOAT_KEY = 'tx:ensemble_doisoat';
const PENDING_KEY = 'tx:ensemble_pending';
const HISTORY_MAX = 300;
const DOI_SOAT_MAX = 30;

const TAI = 'TAI', XIU = 'XIU';

const mem = {
  history: [],       // [{phien, d1, d2, d3, tong, tx}]
  doiSoat: [],       // [{phien, du_doan, du_doan_tx, ket_qua_tx, dung, icon, trang_thai, tin_cay}]
  pending: null,
  loaded: false,
  cache: { t: 0, data: null },
  lastErr: null,
  offlineMode: false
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
function shortToTx(c) { return c === 'T' ? TAI : (c === 'X' ? XIU : null); }

/* ============ 8 STRATEGIES ============ */
class Strategy {
  constructor(name) { this.name = name; }
  update(side) {}
  predict() { return { side: TAI, prob: 0.5 }; }
}

class MarkovN extends Strategy {
  constructor(order) {
    super('markov' + order);
    this.order = order;
    this.hist = [];
    this.table = new Map();
  }
  update(side) {
    if (this.hist.length === this.order) {
      const key = this.hist.join('|');
      if (!this.table.has(key)) this.table.set(key, { T: 0, X: 0 });
      const c = this.table.get(key);
      if (side === TAI) c.T++; else c.X++;
    }
    this.hist.push(side === TAI ? 'T' : 'X');
    if (this.hist.length > this.order) this.hist.shift();
  }
  predict() {
    if (this.hist.length < this.order) return { side: TAI, prob: 0.5 };
    const key = this.hist.join('|');
    const c = this.table.get(key);
    if (!c) return { side: TAI, prob: 0.5 };
    const total = c.T + c.X;
    const pTai = total ? c.T / total : 0.5;
    return pTai >= 0.5 ? { side: TAI, prob: pTai } : { side: XIU, prob: 1 - pTai };
  }
}

class StreakStrategy extends Strategy {
  constructor(follow) {
    super(follow ? 'streak_follow' : 'streak_break');
    this.follow = follow;
    this.last = null;
    this.run = 0;
  }
  update(side) {
    if (side === this.last) this.run++;
    else { this.last = side; this.run = 1; }
  }
  predict() {
    if (this.last === null) return { side: TAI, prob: 0.5 };
    if (this.run >= 3) {
      if (this.follow) return { side: this.last, prob: 0.6 };
      return { side: this.last === TAI ? XIU : TAI, prob: 0.55 };
    }
    if (this.follow) return { side: this.last === TAI ? XIU : TAI, prob: 0.52 };
    return { side: this.last, prob: 0.52 };
  }
}

class EmaStrategy extends Strategy {
  constructor(alpha) {
    super('ema');
    this.alpha = alpha;
    this.ema = 0;
  }
  update(side) {
    const v = side === TAI ? 1 : -1;
    this.ema = this.alpha * v + (1 - this.alpha) * this.ema;
  }
  predict() {
    if (Math.abs(this.ema) < 0.05) return { side: TAI, prob: 0.5 };
    const side = this.ema > 0 ? TAI : XIU;
    const conf = Math.min(0.95, 0.5 + Math.abs(this.ema) * 0.35);
    return { side, prob: conf };
  }
}

class PatternStrategy extends Strategy {
  constructor(depth) {
    super('pattern' + depth);
    this.depth = depth;
    this.hist = [];
    this.table = new Map();
  }
  update(side) {
    this.hist.push(side === TAI ? 'T' : 'X');
    if (this.hist.length > this.depth) this.hist.shift();
    if (this.hist.length === this.depth) {
      const key = this.hist.join('|');
      // Không cần update table ở đây vì predict đã tính rolling
    }
    // Dùng rolling window để tăng hiệu quả:
    if (this.hist.length > 0) {
      const w = this.hist.slice(0, -1).join('|');
      const last = this.hist[this.hist.length - 1];
      if (this.hist.length >= this.depth) {
        const key = this.hist.slice(0, this.depth - 1).join('|');
        if (!this.table.has(key)) this.table.set(key, { T: 0, X: 0 });
        const c = this.table.get(key);
        if (last === 'T') c.T++; else c.X++;
      }
    }
  }
  predict() {
    if (this.hist.length < this.depth) return { side: TAI, prob: 0.5 };
    const key = this.hist.slice(-this.depth).join('|');
    const c = this.table.get(key);
    if (!c) return { side: TAI, prob: 0.5 };
    const total = c.T + c.X;
    const pTai = total ? c.T / total : 0.5;
    return pTai >= 0.5 ? { side: TAI, prob: pTai } : { side: XIU, prob: 1 - pTai };
  }
}

class RandomWalk extends Strategy {
  constructor() { super('freq'); this.cnt = { T: 0, X: 0 }; }
  update(side) { this.cnt[side === TAI ? 'T' : 'X']++; }
  predict() {
    const total = this.cnt.T + this.cnt.X;
    if (!total) return { side: TAI, prob: 0.5 };
    const p = this.cnt.T / total;
    return p >= 0.5 ? { side: TAI, prob: p } : { side: XIU, prob: 1 - p };
  }
}

function buildStrategies() {
  return [
    new MarkovN(1), new MarkovN(2), new MarkovN(3),
    new StreakStrategy(true), new StreakStrategy(false),
    new EmaStrategy(0.3),
    new PatternStrategy(4),
    new RandomWalk()
  ];
}

/* ============ WALK-FORWARD BACKTEST ============ */
function walkForward(records, burn = 20, maxTest = 300) {
  const strategies = buildStrategies();
  const accs = {};
  strategies.forEach(s => accs[s.name] = { correct: 0, total: 0 });
  let tested = 0;

  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (i >= burn) {
      for (const s of strategies) {
        const p = s.predict();
        if (p.side === rec.tx) accs[s.name].correct++;
        accs[s.name].total++;
      }
      tested++;
      if (tested >= maxTest) break;
    }
    for (const s of strategies) s.update(rec.tx);
  }
  return { strategies, accs };
}

/* ============ SOFTMAX WEIGHTS ============ */
function softmaxWeights(accs, temp = 0.05) {
  const rates = {};
  for (const [name, v] of Object.entries(accs)) {
    rates[name] = v.total ? v.correct / v.total : 0.5;
  }
  const mx = Math.max(...Object.values(rates));
  const exps = {};
  for (const [n, r] of Object.entries(rates)) {
    exps[n] = Math.exp((r - mx) / temp);
  }
  const z = Object.values(exps).reduce((a, b) => a + b, 0);
  const weights = {};
  for (const [n, e] of Object.entries(exps)) weights[n] = e / z;
  return { weights, rates };
}

class WeightedEnsemble {
  constructor(weights) {
    this.weights = weights;
    this.strategies = buildStrategies();
    this.smap = {};
    for (const s of this.strategies) this.smap[s.name] = s;
  }
  update(side) { for (const s of this.strategies) s.update(side); }
  predict() {
    let pTai = 0;
    for (const [name, w] of Object.entries(this.weights)) {
      const s = this.smap[name];
      const p = s.predict();
      const probTai = p.side === TAI ? p.prob : 1 - p.prob;
      pTai += w * probTai;
    }
    const side = pTai >= 0.5 ? TAI : XIU;
    const conf = pTai >= 0.5 ? pTai : 1 - pTai;
    return { side, conf };
  }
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
    mem.offlineMode = false;
    return data;
  } catch (e) {
    mem.lastErr = String(e.message || e);
    mem.offlineMode = true;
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
      d1, d2, d3, tong, tx,
      chan_le: tong != null ? (tong % 2 === 0 ? 'CHAN' : 'LE') : null
    };
  }).filter(Boolean);
}

/* ============ DEMO FALLBACK ============ */
function generateDemoRecords(n = 200) {
  const out = [];
  let sid = 999000000;
  let last = Math.random() < 0.5 ? TAI : XIU;
  for (let i = 0; i < n; i++) {
    let side = Math.random() < 0.6 ? last : (last === TAI ? XIU : TAI);
    last = side;
    let d1, d2, d3, tong, tx;
    do {
      d1 = 1 + Math.floor(Math.random() * 6);
      d2 = 1 + Math.floor(Math.random() * 6);
      d3 = 1 + Math.floor(Math.random() * 6);
      tong = d1 + d2 + d3;
      tx = tong >= 11 ? TAI : XIU;
    } while (tx !== side);
    out.push({
      phien: String(sid + i),
      d1, d2, d3, tong, tx,
      chan_le: tong % 2 === 0 ? 'CHAN' : 'LE'
    });
  }
  return out;
}

/* ============ KV ============ */
async function loadKv(env) {
  if (mem.loaded) return;
  mem.loaded = true;
  const kv = getKv(env);
  if (!kv) return;
  try {
    const [hist, doiSoat, pending] = await Promise.all([
      kv.get(HISTORY_KEY, { type: 'json' }),
      kv.get(DOI_SOAT_KEY, { type: 'json' }),
      kv.get(PENDING_KEY, { type: 'json' })
    ]);
    if (Array.isArray(hist)) mem.history = hist.slice(0, HISTORY_MAX);
    if (Array.isArray(doiSoat)) mem.doiSoat = doiSoat.slice(0, DOI_SOAT_MAX);
    if (pending) mem.pending = pending;
  } catch (_) {}
}
async function saveKv(env, ctx) {
  const kv = getKv(env);
  if (!kv) return;
  const jobs = [
    kv.put(HISTORY_KEY, JSON.stringify(mem.history.slice(0, HISTORY_MAX)), { expirationTtl: 7 * 86400 }).catch(() => {}),
    kv.put(DOI_SOAT_KEY, JSON.stringify(mem.doiSoat.slice(0, DOI_SOAT_MAX)), { expirationTtl: 7 * 86400 }).catch(() => {}),
    kv.put(PENDING_KEY, JSON.stringify(mem.pending || null), { expirationTtl: 7 * 86400 }).catch(() => {})
  ];
  if (ctx?.waitUntil) ctx.waitUntil(Promise.all(jobs));
  else await Promise.all(jobs);
}

/* ============ MERGE ============ */
function mergeSessions(sessions) {
  if (!sessions.length) return;
  const map = new Map(mem.history.map(h => [String(h.phien), h]));
  for (const s of sessions) {
    map.set(String(s.phien), Object.assign({}, map.get(String(s.phien)) || {}, s));
  }
  const all = Array.from(map.values()).sort((a, b) => Number(b.phien) - Number(a.phien));
  mem.history = all.slice(0, HISTORY_MAX);
}

/* ============ ĐỐI SOÁT ============ */
function settlePending() {
  if (!mem.pending) return;
  const latest = mem.history[0];
  if (!latest) return;
  if (String(latest.phien) !== String(mem.pending.phien)) return;

  const actualTx = txShort(latest.tx);
  const isCorrect = actualTx === mem.pending.du_doan_tx;
  const icon = isCorrect ? '✅' : '❌';
  const trangThai = isCorrect ? '✅ ĐÚNG' : '❌ SAI';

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
    trang_thai: trangThai,
    ts: Date.now()
  };
  if (idx >= 0) mem.doiSoat[idx] = record;
  else mem.doiSoat.unshift(record);

  mem.doiSoat.sort((a, b) => Number(b.phien) - Number(a.phien));
  mem.doiSoat = mem.doiSoat.slice(0, DOI_SOAT_MAX);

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
    let sessions = parseSessions(raw);

    if (sessions.length) {
      mergeSessions(sessions);
    } else {
      // === KHÔNG VÀO ĐƯỢC API ===
      // 1. Có history từ KV -> vẫn chạy
      // 2. Không có -> sinh demo
      if (mem.history.length < 30) {
        const demo = generateDemoRecords(200);
        mergeSessions(demo);
        mem.offlineMode = true;
      }
    }

    settlePending();

    if (path === '/health') {
      return json({
        status: 'ok',
        offline_mode: mem.offlineMode,
        history: mem.history.length,
        doi_soat: mem.doiSoat.length,
        upstream_ok: !!raw && sessions.length > 0,
        error: mem.lastErr
      }, 200, request);
    }

    if (path === '/predict') {
      const latest = mem.history[0] || null;
      const records = mem.history.slice().reverse(); // cũ -> mới cho thuật toán
      const n = records.length;
      if (n < 30) {
        return json({
          success: false,
          error: 'du lieu qua it (<30 phien)',
          n
        }, 200, request);
      }

      const { strategies, accs } = walkForward(records);
      const { weights, rates } = softmaxWeights(accs);

      const ens = new WeightedEnsemble(weights);
      for (const rec of records) ens.update(rec.tx);
      const pred = ens.predict();

      const nextPhien = latest ? String(Number(latest.phien) + 1) : '1';
      const du_doan = pred.side === TAI ? 'TÀI' : 'XỈU';
      const du_doan_tx = pred.side === TAI ? 'T' : 'X';

      // Tạo pending mới nếu sang phiên mới
      const isNewRound = !mem.pending || String(mem.pending.phien) !== nextPhien;
      if (isNewRound) {
        mem.pending = {
          phien: nextPhien,
          du_doan,
          du_doan_tx,
          tin_cay: Math.round(pred.conf * 100),
          trang_thai: '⏳ CHỜ KẾT QUẢ',
          icon: '⏳',
          ket_qua_tx: null
        };
      }

      // Chuỗi TX ngắn gọn: mới -> cũ
      const seqNewToOld = mem.history.map(x => txShort(x.tx)).join('');

      // Per-strategy
      const perStrategy = ens.strategies.map(s => {
        const p = s.predict();
        return {
          name: s.name,
          side: p.side,
          conf: round4(p.prob),
          weight: round4(weights[s.name] || 0),
          acc: round4(rates[s.name] || 0)
        };
      });

      const response = {
        success: true,
        offline_mode: mem.offlineMode,
        phien_next: nextPhien,
        phien_truoc: latest ? {
          phien: latest.phien,
          d1: latest.d1, d2: latest.d2, d3: latest.d3,
          tong: latest.tong,
          tx: txShort(latest.tx),
          chan_le: latest.chan_le
        } : null,
        lichsu_: seqNewToOld,
        du_doan,
        du_doan_tx,
        tin_cay: Math.round(pred.conf * 100),
        n_input: n,
        n_backtest: Math.min(300, Math.max(0, n - 20)),
        weights: objRound(weights, 4),
        strategy_accuracy: objRound(rates, 4),
        per_strategy: perStrategy,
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
        lich_su_doi_soat: mem.doiSoat.slice(0, 15),
        tong_ket_doi_soat: {
          tong: mem.doiSoat.length,
          dung: mem.doiSoat.filter(x => x.dung === true).length,
          sai: mem.doiSoat.filter(x => x.dung === false).length,
          ty_le: mem.doiSoat.length > 0
            ? Math.round((mem.doiSoat.filter(x => x.dung === true).length / mem.doiSoat.length) * 100)
            : 0
        },
        next_hint: `phien sau: ${du_doan} (${(pred.conf * 100).toFixed(1)}%)`
      };

      await saveKv(env, ctx);
      return json(response, 200, request);
    }

    if (path === '/history') {
      return json({
        success: true,
        total: mem.history.length,
        history: mem.history.slice(0, 50).map(x => ({
          phien: x.phien,
          d1: x.d1, d2: x.d2, d3: x.d3, tong: x.tong,
          tx: txShort(x.tx),
          chan_le: x.chan_le
        }))
      }, 200, request);
    }

    if (path === '/doisoat') {
      return json({
        success: true,
        total: mem.doiSoat.length,
        tong_ket: {
          dung: mem.doiSoat.filter(x => x.dung === true).length,
          sai: mem.doiSoat.filter(x => x.dung === false).length,
          ty_le: mem.doiSoat.length > 0
            ? Math.round((mem.doiSoat.filter(x => x.dung === true).length / mem.doiSoat.length) * 100)
            : 0
        },
        list: mem.doiSoat
      }, 200, request);
    }

    if (request.method === 'POST' && path === '/admin/reset') {
      const adminKey = request.headers.get('X-Admin-Key') || '';
      const expected = (env && env.ADMIN_KEY) || 'zeuss-admin-change-me';
      if (adminKey !== expected) return json({ success: false, error: 'Unauthorized' }, 401, request);
      mem.history = []; mem.doiSoat = []; mem.pending = null;
      const kv = getKv(env);
      if (kv) {
        await Promise.all([
          kv.delete(HISTORY_KEY).catch(() => {}),
          kv.delete(DOI_SOAT_KEY).catch(() => {}),
          kv.delete(PENDING_KEY).catch(() => {})
        ]);
      }
      return json({ success: true, message: 'Đã reset toàn bộ' }, 200, request);
    }

    return json({ success: false, error: 'Not Found' }, 404, request);
  }
};

/* ============ UTILS ============ */
function round4(n) { return Math.round(n * 10000) / 10000; }
function objRound(obj, digits) {
  const out = {};
  const f = Math.pow(10, digits);
  for (const [k, v] of Object.entries(obj)) out[k] = Math.round(v * f) / f;
  return out;
}
