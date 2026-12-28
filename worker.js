/**
 * ZEUSS TAIXIU ENSEMBLE v2 · Cloudflare Worker (TỔNG NÂNG CẤP)
 * - 12 Strategies + Bayesian Markov + Gap Rhythm + Entropy + Drift Trend + Anti-Streak
 * - Adaptive weighting theo accuracy gần đây
 * - Confidence calibration chống overfit
 * - UI xúc xắc 3D CSS
 */

const BASE = 'https://wtxmd52.tele68.com/v1/txmd5/sessions';
const AT = '925d326ab77116c2a46aa6dcce315fc5';
const JWT = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJjb2RlIjowLCJtZXNzYWdlIjoiU3VjZXNzIiwibmlja05hbWUiOiJraW1kYXllIiwiYWNjZXNzVG9rZW4iOiI5MjVkMzI2YWI3NzExNmMyYTQ2YWE2ZGNjZTMxNWZjNSIsImlzTG9naW4iOnRydWUsIm1vbmV5IjowLCJpZCI6Ijg3NzQ1MTAiLCJ1c2VybmFtZSI6ImtpbW5ldHZjIiwiaWF0IjoxNzk4NDMyMzEwLCJleHAiOjE3OTg0NjExMTB9.xnhDFJUdCqDmzIHJZLjmghFylZA-EDtv9tZXaI05vhQ';

const HISTORY_KEY = 'tx:ensemble_history_v2';
const DOI_SOAT_KEY = 'tx:ensemble_doisoat_v2';
const PENDING_KEY = 'tx:ensemble_pending_v2';
const HISTORY_MAX = 500;
const DOI_SOAT_MAX = 50;
const TAI = 'TAI', XIU = 'XIU';

const mem = {
  history: [], doiSoat: [], pending: null, loaded: false,
  cache: { t: 0, data: null }, lastErr: null, offlineMode: false
};

/* ============ HELPERS ============ */
function cors() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Max-Age': '86400'
  };
}
function json(obj, status = 200) {
  return new Response(JSON.stringify(obj, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...cors()
    }
  });
}
function getKv(env) { return env && (env.TX_KV || env.KEYS_KV || env.ZEUSS_KV) || null; }
function txShort(tx) { return tx === TAI ? 'T' : (tx === XIU ? 'X' : ''); }
function round4(n) { return Math.round(n * 10000) / 10000; }
function objRound(obj, digits) {
  const out = {}; const f = Math.pow(10, digits);
  for (const [k, v] of Object.entries(obj)) out[k] = Math.round(v * f) / f;
  return out;
}
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

/* ============ 12 STRATEGIES ============ */
class Strategy {
  constructor(name) { this.name = name; this.recentHits = []; this.recentTotal = 0; }
  update(side) {}
  predict() { return { side: TAI, prob: 0.5, weight: 1 }; }
  recordHit(isHit) {
    this.recentHits.push(isHit ? 1 : 0);
    if (this.recentHits.length > 50) this.recentHits.shift();
    this.recentTotal++;
  }
  getRecentAccuracy() {
    if (this.recentHits.length < 5) return null;
    return this.recentHits.reduce((a, b) => a + b, 0) / this.recentHits.length;
  }
}

/* 1-3. Bayesian Markov (order 1,2,3) */
class BayesianMarkov extends Strategy {
  constructor(order, prior = 1) {
    super('bayes_markov' + order);
    this.order = order;
    this.prior = prior;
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
    if (this.hist.length < this.order) return { side: TAI, prob: 0.5, weight: 1 };
    const key = this.hist.join('|');
    const c = this.table.get(key) || { T: 0, X: 0 };
    const total = c.T + c.X;
    // Bayesian smoothing với prior
    const pTai = (c.T + this.prior) / (total + 2 * this.prior);
    return pTai >= 0.5 ? { side: TAI, prob: pTai, weight: 1 } : { side: XIU, prob: 1 - pTai, weight: 1 };
  }
}

/* 4. Streak Follow (bệt) */
class StreakFollow extends Strategy {
  constructor() { super('streak_follow'); this.last = null; this.run = 0; }
  update(side) { if (side === this.last) this.run++; else { this.last = side; this.run = 1; } }
  predict() {
    if (this.last === null) return { side: TAI, prob: 0.5, weight: 1 };
    if (this.run >= 4) return { side: this.last, prob: clamp(0.5 + this.run * 0.04, 0.5, 0.75), weight: 1.5 };
    if (this.run === 3) return { side: this.last, prob: 0.58, weight: 1.2 };
    return { side: this.last, prob: 0.52, weight: 0.8 };
  }
}

/* 5. Streak Break (gãy bệt) */
class StreakBreak extends Strategy {
  constructor() { super('streak_break'); this.last = null; this.run = 0; }
  update(side) { if (side === this.last) this.run++; else { this.last = side; this.run = 1; } }
  predict() {
    if (this.last === null) return { side: TAI, prob: 0.5, weight: 1 };
    if (this.run >= 5) return { side: this.last === TAI ? XIU : TAI, prob: 0.6, weight: 1.4 };
    if (this.run >= 3) return { side: this.last === TAI ? XIU : TAI, prob: 0.55, weight: 1.1 };
    return { side: this.last === TAI ? XIU : TAI, prob: 0.52, weight: 0.7 };
  }
}

/* 6. EMA */
class EmaStrategy extends Strategy {
  constructor(alpha = 0.3) { super('ema'); this.alpha = alpha; this.ema = 0; }
  update(side) { const v = side === TAI ? 1 : -1; this.ema = this.alpha * v + (1 - this.alpha) * this.ema; }
  predict() {
    if (Math.abs(this.ema) < 0.05) return { side: TAI, prob: 0.5, weight: 1 };
    const side = this.ema > 0 ? TAI : XIU;
    return { side, prob: clamp(0.5 + Math.abs(this.ema) * 0.4, 0.5, 0.85), weight: 1 };
  }
}

/* 7. Pattern depth 4 */
class PatternStrategy extends Strategy {
  constructor(depth = 4) { super('pattern' + depth); this.depth = depth; this.hist = []; this.table = new Map(); }
  update(side) {
    this.hist.push(side === TAI ? 'T' : 'X');
    if (this.hist.length > this.depth) this.hist.shift();
    if (this.hist.length === this.depth) {
      const key = this.hist.slice(0, this.depth - 1).join('|');
      if (!this.table.has(key)) this.table.set(key, { T: 0, X: 0 });
      const c = this.table.get(key);
      if (this.hist[this.depth - 1] === 'T') c.T++; else c.X++;
    }
  }
  predict() {
    if (this.hist.length < this.depth) return { side: TAI, prob: 0.5, weight: 1 };
    const key = this.hist.slice(-this.depth).join('|');
    const c = this.table.get(key) || { T: 0, X: 0 };
    const total = c.T + c.X;
    if (total < 2) return { side: TAI, prob: 0.5, weight: 1 };
    const pTai = c.T / total;
    return pTai >= 0.5 ? { side: TAI, prob: pTai, weight: 1 } : { side: XIU, prob: 1 - pTai, weight: 1 };
  }
}

/* 8. Global Frequency */
class FrequencyStrategy extends Strategy {
  constructor() { super('freq'); this.cnt = { T: 0, X: 0 }; }
  update(side) { this.cnt[side === TAI ? 'T' : 'X']++; }
  predict() {
    const total = this.cnt.T + this.cnt.X;
    if (total < 20) return { side: TAI, prob: 0.5, weight: 1 };
    const p = this.cnt.T / total;
    return p >= 0.5 ? { side: TAI, prob: p, weight: 1 } : { side: XIU, prob: 1 - p, weight: 1 };
  }
}

/* 9. Gap Rhythm — khoảng cách giữa các lần đổi cầu */
class GapRhythmStrategy extends Strategy {
  constructor() { super('gap_rhythm'); this.seq = []; this.gaps = []; this.lastChange = 0; }
  update(side) {
    const s = side === TAI ? 'T' : 'X';
    if (this.seq.length > 0 && s !== this.seq[this.seq.length - 1]) {
      this.gaps.push(this.seq.length - this.lastChange);
      this.lastChange = this.seq.length;
      if (this.gaps.length > 20) this.gaps.shift();
    }
    this.seq.push(s);
    if (this.seq.length > 200) { this.seq.shift(); this.lastChange--; }
  }
  predict() {
    if (this.gaps.length < 3) return { side: TAI, prob: 0.5, weight: 1 };
    const avgGap = this.gaps.reduce((a, b) => a + b, 0) / this.gaps.length;
    const curGap = this.seq.length - this.lastChange;
    const last = this.seq[this.seq.length - 1];
    // Nếu khoảng cách hiện tại gần bằng avgGap → sắp đổi
    if (curGap >= avgGap - 1 && curGap <= avgGap + 1) {
      const next = last === 'T' ? XIU : TAI;
      return { side: next, prob: 0.58, weight: 1.3 };
    }
    // Nếu chưa tới gap → theo cầu hiện tại
    if (curGap < avgGap - 1) {
      const next = last === 'T' ? TAI : XIU;
      return { side: next, prob: 0.55, weight: 1.0 };
    }
    return { side: TAI, prob: 0.5, weight: 0.8 };
  }
}

/* 10. Entropy — đo độ ngẫu nhiên */
class EntropyStrategy extends Strategy {
  constructor() { super('entropy'); this.seq = []; }
  update(side) {
    this.seq.push(side === TAI ? 'T' : 'X');
    if (this.seq.length > 30) this.seq.shift();
  }
  predict() {
    if (this.seq.length < 10) return { side: TAI, prob: 0.5, weight: 1 };
    // Đếm số lần đổi
    let changes = 0;
    for (let i = 1; i < this.seq.length; i++) if (this.seq[i] !== this.seq[i - 1]) changes++;
    const rate = changes / (this.seq.length - 1);
    // Nếu rate < 0.35 → cầu bệt → theo bệt
    // Nếu rate > 0.65 → cầu nhảy → theo nhảy
    const last = this.seq[this.seq.length - 1];
    if (rate < 0.35) return { side: last === 'T' ? TAI : XIU, prob: 0.58, weight: 1.2 };
    if (rate > 0.65) return { side: last === 'T' ? XIU : TAI, prob: 0.58, weight: 1.2 };
    return { side: TAI, prob: 0.5, weight: 0.8 };
  }
}

/* 11. Drift Trend */
class DriftStrategy extends Strategy {
  constructor(window = 20) { super('drift' + window); this.window = window; this.seq = []; }
  update(side) {
    this.seq.push(side === TAI ? 'T' : 'X');
    if (this.seq.length > this.window * 2) this.seq.shift();
  }
  predict() {
    if (this.seq.length < this.window) return { side: TAI, prob: 0.5, weight: 1 };
    const recent = this.seq.slice(-this.window);
    const tCount = recent.filter(c => c === 'T').length;
    const ratio = tCount / recent.length;
    // Nếu lệch > 0.55 → trend rõ
    if (ratio > 0.55) return { side: TAI, prob: clamp(0.5 + (ratio - 0.5) * 1.4, 0.5, 0.75), weight: 1 };
    if (ratio < 0.45) return { side: XIU, prob: clamp(0.5 + (0.5 - ratio) * 1.4, 0.5, 0.75), weight: 1 };
    return { side: TAI, prob: 0.5, weight: 0.8 };
  }
}

/* 12. Anti-Streak (bẻ cầu) — chỉ kích hoạt khi bệt > 5 */
class AntiStreakStrategy extends Strategy {
  constructor() { super('anti_streak'); this.last = null; this.run = 0; }
  update(side) { if (side === this.last) this.run++; else { this.last = side; this.run = 1; } }
  predict() {
    if (this.run >= 6) return { side: this.last === TAI ? XIU : TAI, prob: 0.62, weight: 1.4 };
    if (this.run >= 5) return { side: this.last === TAI ? XIU : TAI, prob: 0.55, weight: 1.1 };
    return { side: TAI, prob: 0.5, weight: 0.5 };
  }
}

function buildStrategies() {
  return [
    new BayesianMarkov(1), new BayesianMarkov(2), new BayesianMarkov(3),
    new StreakFollow(), new StreakBreak(),
    new EmaStrategy(0.3),
    new PatternStrategy(4),
    new FrequencyStrategy(),
    new GapRhythmStrategy(),
    new EntropyStrategy(),
    new DriftStrategy(20),
    new AntiStreakStrategy()
  ];
}

/* ============ WALK-FORWARD + ADAPTIVE WEIGHTS ============ */
function walkForward(records, burn = 30, maxTest = 400) {
  const strategies = buildStrategies();
  const accs = {};
  strategies.forEach(s => accs[s.name] = { correct: 0, total: 0, recentCorrect: 0, recentTotal: 0 });
  const window = 30;
  const recentBuf = {};
  strategies.forEach(s => recentBuf[s.name] = []);

  let tested = 0;
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (i >= burn) {
      for (const s of strategies) {
        const p = s.predict();
        const isHit = p.side === rec.tx;
        accs[s.name].total++;
        if (isHit) accs[s.name].correct++;
        // recent accuracy
        recentBuf[s.name].push(isHit ? 1 : 0);
        if (recentBuf[s.name].length > window) recentBuf[s.name].shift();
        accs[s.name].recentTotal = recentBuf[s.name].length;
        accs[s.name].recentCorrect = recentBuf[s.name].reduce((a, b) => a + b, 0);
      }
      tested++;
      if (tested >= maxTest) break;
    }
    for (const s of strategies) s.update(rec.tx);
  }
  return { strategies, accs };
}

function computeAdaptiveWeights(accs, temp = 0.06) {
  const rates = {};
  for (const [name, v] of Object.entries(accs)) {
    // Dùng recent accuracy (đã gộp cả dài hạn) để phản ánh xu hướng gần đây
    const longRate = v.total ? v.correct / v.total : 0.5;
    const recentRate = v.recentTotal >= 10 ? v.recentCorrect / v.recentTotal : longRate;
    // Blend: 60% recent + 40% long
    rates[name] = 0.6 * recentRate + 0.4 * longRate;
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
  constructor(weights, strategies) {
    this.weights = weights;
    this.strategies = strategies || buildStrategies();
    this.smap = {};
    for (const s of this.strategies) this.smap[s.name] = s;
  }
  update(side) { for (const s of this.strategies) s.update(side); }
  predict() {
    let totalWeight = 0;
    let pTai = 0;
    const details = [];
    for (const [name, w] of Object.entries(this.weights)) {
      const s = this.smap[name];
      if (!s) continue;
      const p = s.predict();
      const probTai = p.side === TAI ? p.prob : 1 - p.prob;
      const effectiveWeight = w * (p.weight || 1);
      pTai += effectiveWeight * probTai;
      totalWeight += effectiveWeight;
      details.push({ name, side: p.side, prob: p.prob, probTai, weight: w, eff: effectiveWeight });
    }
    if (totalWeight === 0) return { side: TAI, conf: 0.5, details };
    const normalized = pTai / totalWeight;
    const side = normalized >= 0.5 ? TAI : XIU;
    const rawConf = normalized >= 0.5 ? normalized : 1 - normalized;
    // Confidence calibration: smooth curve, cap tại 0.88 để tránh overfit
    const calibrated = 0.5 + (rawConf - 0.5) * 0.85;
    const conf = clamp(calibrated, 0.5, 0.88);
    return { side, conf, details };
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
      phien: String(phien), d1, d2, d3, tong, tx,
      chan_le: tong != null ? (tong % 2 === 0 ? 'CHAN' : 'LE') : null
    };
  }).filter(Boolean);
}

/* ============ DEMO ============ */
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
      phien: String(sid + i), d1, d2, d3, tong, tx,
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

/* ============ HTML UI với xúc xắc 3D ============ */
function buildUIHtml() {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0a0a0f">
<title>ZEUSS · Dự Đoán Tài Xỉu</title>
<style>
  :root{
    --bg-0:#08080c;--bg-1:#0f0f16;--bg-2:#17171f;--bg-3:#22222c;
    --gray-1:#e8e8ee;--gray-2:#b8b8c4;--gray-3:#8a8a96;--gray-4:#5a5a66;--gray-5:#3a3a44;
    --border:#2a2a34;--border-2:#3a3a48;
    --tai:#4ade80;--xiu:#f87171;--gold:#fbbf24;
  }
  *{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
  html,body{margin:0;padding:0;height:100%;background:var(--bg-0);color:var(--gray-1);font-family:'Be Vietnam Pro',system-ui,sans-serif;font-size:14px;overflow:hidden}
  body{display:flex;flex-direction:column}
  #gameWrap{flex:1 1 auto;position:relative;background:#000;min-height:0}
  #gameFrame{width:100%;height:100%;border:0;display:block}
  #gameLoading{position:absolute;inset:0;background:#0e0e14;display:flex;align-items:center;justify-content:center;z-index:2;transition:opacity .4s;color:var(--gray-3);font-weight:800}
  #gameLoading.hide{opacity:0;pointer-events:none}
  #predictPanel{flex:0 0 auto;background:linear-gradient(145deg,#1a1a22 0%,#0e0e14 100%);border-top:1px solid var(--border-2);padding:10px 12px 14px;box-shadow:0 -8px 30px rgba(0,0,0,.9)}
  .p-head{display:flex;justify-content:space-between;margin-bottom:8px;font-size:10px;font-weight:900;letter-spacing:1.5px;text-transform:uppercase;color:var(--gray-3)}
  .p-head .phien{font-family:monospace;color:var(--gold);font-size:12px}
  .p-main{display:grid;grid-template-columns:1fr auto;gap:10px}
  .p-box{border-radius:12px;background:linear-gradient(145deg,#22222c,#0a0a10);border:1px solid var(--border-2);padding:10px;text-align:center;transition:all .3s}
  .p-box.tai{border-color:var(--tai);box-shadow:0 0 20px rgba(74,222,128,.25)}
  .p-box.xiu{border-color:var(--xiu);box-shadow:0 0 20px rgba(248,113,113,.25)}
  .p-box .label{font-size:9px;color:var(--gray-3);text-transform:uppercase;margin-bottom:4px}
  .p-box .val{font-size:32px;font-weight:900;letter-spacing:2px;color:#fff;text-shadow:0 0 16px currentColor,0 2px 4px #000;line-height:1}
  .p-box.tai .val{color:var(--tai);text-shadow:0 0 20px rgba(74,222,128,.7),0 2px 4px #000}
  .p-box.xiu .val{color:var(--xiu);text-shadow:0 0 20px rgba(248,113,113,.7),0 2px 4px #000}
  .p-box .conf{font-size:11px;color:var(--gray-2);margin-top:4px}
  .p-box .conf b{color:#fff}

  .p-prev{border-radius:12px;background:#0a0a10;border:1px solid var(--border);padding:8px 10px;min-width:150px;text-align:center}
  .p-prev .lbl{font-size:9px;color:var(--gray-4);text-transform:uppercase;margin-bottom:5px}

  /* ===== DICE 3D ===== */
  .dice-row{display:flex;gap:8px;justify-content:center;margin-bottom:8px;perspective:600px}
  .dice3d{
    width:34px;height:34px;position:relative;
    transform-style:preserve-3d;
    transform:rotateX(-20deg) rotateY(25deg) rotateZ(-5deg);
    transition:transform .6s cubic-bezier(.34,1.56,.64,1);
    animation:floatDice 3s ease-in-out infinite;
  }
  .dice3d:nth-child(2){ animation-delay:.3s; }
  .dice3d:nth-child(3){ animation-delay:.6s; }
  @keyframes floatDice{
    0%,100%{ transform:rotateX(-20deg) rotateY(25deg) rotateZ(-5deg) translateY(0); }
    50%{ transform:rotateX(-20deg) rotateY(25deg) rotateZ(-5deg) translateY(-2px); }
  }
  .dice3d .face{
    position:absolute;width:34px;height:34px;
    background:linear-gradient(145deg,#ffffff 0%,#e0e0e8 50%,#b8b8c4 100%);
    border-radius:6px;
    box-shadow:inset 0 0 6px rgba(0,0,0,0.15);
    display:grid;grid-template-columns:repeat(3,1fr);grid-template-rows:repeat(3,1fr);
    padding:3px;gap:1px;
  }
  .dice3d .face.front{ transform:translateZ(17px); }
  .dice3d .face.back{ transform:rotateY(180deg) translateZ(17px); }
  .dice3d .face.right{ transform:rotateY(90deg) translateZ(17px); }
  .dice3d .face.left{ transform:rotateY(-90deg) translateZ(17px); }
  .dice3d .face.top{ transform:rotateX(90deg) translateZ(17px); }
  .dice3d .face.bottom{ transform:rotateX(-90deg) translateZ(17px); }

  .dice3d .pip{
    width:100%;height:100%;
    border-radius:50%;
    background:radial-gradient(circle at 30% 30%,#1a1a22 0%,#000 100%);
    box-shadow:inset 0 1px 2px rgba(0,0,0,0.8);
  }
  .dice3d .pip.off{ opacity:0; }

  /* Layout pip cho từng mặt */
  .face-1 .pip:nth-child(5){ opacity:1; }
  .face-1 .pip:not(:nth-child(5)){ opacity:0; }

  .face-2 .pip:nth-child(1),
  .face-2 .pip:nth-child(9){ opacity:1; }
  .face-2 .pip:not(:nth-child(1)):not(:nth-child(9)){ opacity:0; }

  .face-3 .pip:nth-child(1),
  .face-3 .pip:nth-child(5),
  .face-3 .pip:nth-child(9){ opacity:1; }
  .face-3 .pip:not(:nth-child(1)):not(:nth-child(5)):not(:nth-child(9)){ opacity:0; }

  .face-4 .pip:nth-child(1),
  .face-4 .pip:nth-child(3),
  .face-4 .pip:nth-child(7),
  .face-4 .pip:nth-child(9){ opacity:1; }
  .face-4 .pip:not(:nth-child(1)):not(:nth-child(3)):not(:nth-child(7)):not(:nth-child(9)){ opacity:0; }

  .face-5 .pip:nth-child(1),
  .face-5 .pip:nth-child(3),
  .face-5 .pip:nth-child(5),
  .face-5 .pip:nth-child(7),
  .face-5 .pip:nth-child(9){ opacity:1; }
  .face-5 .pip:not(:nth-child(1)):not(:nth-child(3)):not(:nth-child(5)):not(:nth-child(7)):not(:nth-child(9)){ opacity:0; }

  .face-6 .pip:nth-child(1),
  .face-6 .pip:nth-child(3),
  .face-6 .pip:nth-child(4),
  .face-6 .pip:nth-child(6),
  .face-6 .pip:nth-child(7),
  .face-6 .pip:nth-child(9){ opacity:1; }
  .face-6 .pip:not(:nth-child(1)):not(:nth-child(3)):not(:nth-child(4)):not(:nth-child(6)):not(:nth-child(7)):not(:nth-child(9)){ opacity:0; }

  /* Xoay xúc xắc để show mặt mong muốn */
  .dice3d.roll-1{ transform:rotateX(0) rotateY(0) rotateZ(0); }
  .dice3d.roll-2{ transform:rotateX(0) rotateY(-90deg) rotateZ(0); }
  .dice3d.roll-3{ transform:rotateX(0) rotateY(-180deg) rotateZ(0); }
  .dice3d.roll-4{ transform:rotateX(0) rotateY(90deg) rotateZ(0); }
  .dice3d.roll-5{ transform:rotateX(-90deg) rotateY(0) rotateZ(0); }
  .dice3d.roll-6{ transform:rotateX(90deg) rotateY(0) rotateZ(0); }

  .p-prev .sum{font-size:11px;color:var(--gray-2)}
  .p-prev .sum b{color:#fff}
  .tx-tai{color:var(--tai);font-weight:900}.tx-xiu{color:var(--xiu);font-weight:900}
  .p-status{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px}
  .s-card{background:#0a0a10;border:1px solid var(--border);border-radius:10px;padding:7px;text-align:center}
  .s-card .lbl{font-size:9px;color:var(--gray-4);text-transform:uppercase}
  .s-card .val{font-size:12px;font-weight:900;color:#fff}
  .val.ok{color:var(--tai)}.val.err{color:var(--xiu)}.val.warn{color:var(--gold)}
  .data-time{font-size:10px;color:var(--gray-4);text-align:center;margin-top:8px;font-family:monospace}
  .data-time.live{color:var(--tai)}.data-time.stale{color:var(--xiu)}
  .btn-game-fallback{display:block;margin-top:8px;text-align:center;background:#2a2a34;color:#fff;text-decoration:none;padding:8px;border-radius:8px;font-size:11px;font-weight:900;text-transform:uppercase}
  @media(min-width:900px){body{flex-direction:row}#gameWrap{flex:1;height:100vh}#predictPanel{flex:0 0 340px;border-top:0;border-left:1px solid var(--border-2);max-height:100vh;overflow-y:auto}.p-box .val{font-size:38px}.dice3d{width:42px;height:42px}.dice3d .face{width:42px;height:42px;transform:none}.dice3d .face.front{transform:translateZ(21px)}.dice3d .face.back{transform:rotateY(180deg) translateZ(21px)}.dice3d .face.right{transform:rotateY(90deg) translateZ(21px)}.dice3d .face.left{transform:rotateY(-90deg) translateZ(21px)}.dice3d .face.top{transform:rotateX(90deg) translateZ(21px)}.dice3d .face.bottom{transform:rotateX(-90deg) translateZ(21px)}}
</style>
</head>
<body>
<div id="gameWrap">
  <iframe id="gameFrame" src="https://play.lc79.cool" allow="autoplay;fullscreen;payment" allowfullscreen></iframe>
  <div id="gameLoading">Đang mở game...</div>
</div>
<div id="predictPanel">
  <div class="p-head">
    <span>🎯 Dự Đoán Phiên Tiếp Theo</span>
    <span class="phien" id="phienNext">#--</span>
  </div>
  <div class="p-main">
    <div class="p-box" id="predictBox">
      <div class="label">Dự đoán</div>
      <div class="val" id="predictVal">--</div>
      <div class="conf">Tin cậy: <b id="confVal">--%</b></div>
    </div>
    <div class="p-prev">
      <div class="lbl">Phiên trước <span id="prevPhien" style="font-family:monospace;color:var(--gold)">#--</span></div>
      <div class="dice-row" id="diceRow">
        <div class="dice3d" id="d1">
          <div class="face front"><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div></div>
          <div class="face back"><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div></div>
          <div class="face right"><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div></div>
          <div class="face left"><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div></div>
          <div class="face top"><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div></div>
          <div class="face bottom"><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div></div>
        </div>
        <div class="dice3d" id="d2">
          <div class="face front"><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div></div>
          <div class="face back"><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div></div>
          <div class="face right"><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div></div>
          <div class="face left"><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div></div>
          <div class="face top"><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div></div>
          <div class="face bottom"><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div></div>
        </div>
        <div class="dice3d" id="d3">
          <div class="face front"><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div></div>
          <div class="face back"><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div></div>
          <div class="face right"><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div></div>
          <div class="face left"><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div></div>
          <div class="face top"><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div></div>
          <div class="face bottom"><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div><div class="pip"></div></div>
        </div>
      </div>
      <div class="sum" id="prevSum">-- · --</div>
    </div>
  </div>
  <div class="p-status">
    <div class="s-card"><div class="lbl">Chờ kết quả</div><div class="val warn" id="statusVal">⏳ Chờ...</div></div>
    <div class="s-card"><div class="lbl">Kết quả</div><div class="val warn" id="resultVal">chưa có</div></div>
  </div>
  <div class="data-time" id="dataTime">Đang kết nối API...</div>
  <a class="btn-game-fallback" href="https://play.lc79.cool" target="_blank">🎮 Mở Game Nếu Khung Bị Chặn</a>
</div>
<script>
let lastSuccess = 0, failCount = 0, lastErr = '';
const $ = id => document.getElementById(id);

function updateTime(){
  const el = $('dataTime');
  if(!lastSuccess){ el.textContent='Đang kết nối API...'; el.className='data-time'; return; }
  const d = Date.now()-lastSuccess;
  if(d<8000){ el.textContent='🟢 Đã kết nối'; el.className='data-time live'; }
  else if(d<25000){ el.textContent='🟡 Chờ '+Math.round(d/1000)+'s'; el.className='data-time'; }
  else { el.textContent='🔴 Mất kết nối: '+lastErr; el.className='data-time stale'; }
}
setInterval(updateTime, 1000);
$('gameFrame').addEventListener('load',()=>setTimeout(()=>$('gameLoading').classList.add('hide'),300));
setTimeout(()=>$('gameLoading').classList.add('hide'),4000);

function setDiceFace(diceEl, val){
  const v = Math.max(1, Math.min(6, Number(val) || 1));
  // Đổi class để xoay xúc xắc
  diceEl.className = 'dice3d roll-' + v;
  // Gán pip classes cho 6 mặt
  const faces = diceEl.querySelectorAll('.face');
  faces.forEach((face, idx) => {
    // Mặt trước = 1, sau = 6, phải = 3, trái = 4, trên = 5, dưới = 2 (đối diện tổng = 7)
    const faceVal = [1, 6, 3, 4, 5, 2][idx];
    face.classList.remove('face-1','face-2','face-3','face-4','face-5','face-6');
    face.classList.add('face-' + faceVal);
  });
}

function apply(d){
  $('phienNext').textContent='#'+(d.phien_next||'--');
  $('predictVal').textContent=d.du_doan||'--';
  $('confVal').textContent=(d.tin_cay||0)+'%';
  const box=$('predictBox');
  box.classList.remove('tai','xiu');
  if(d.du_doan_tx==='T') box.classList.add('tai');
  else if(d.du_doan_tx==='X') box.classList.add('xiu');

  const p=d.phien_truoc||{};
  $('prevPhien').textContent='#'+(p.phien||'--');

  // Cập nhật xúc xắc 3D
  setDiceFace($('d1'), p.d1);
  setDiceFace($('d2'), p.d2);
  setDiceFace($('d3'), p.d3);

  const tx=p.tx||'';
  const lbl=tx==='T'?'TÀI':(tx==='X'?'XỈU':'--');
  const cls=tx==='T'?'tx-tai':(tx==='X'?'tx-xiu':'');
  $('prevSum').innerHTML=(p.tong||'--')+' · <span class="'+cls+'">'+lbl+'</span>';

  const cq=d.cho_ket_qua||{};
  $('statusVal').textContent=(cq.icon||'⏳')+' '+((cq.trang_thai||'⏳ Chờ...').replace(/^[✅❌⏳]\\s*/,''));
  $('statusVal').className='val '+(cq.icon==='✅'?'ok':(cq.icon==='❌'?'err':'warn'));
  const kq=cq.ket_qua||'';
  if(kq==='T'||kq==='X'){
    $('resultVal').textContent=kq==='T'?'TÀI':'XỈU';
    $('resultVal').className='val '+(kq===cq.du_doan_tx?'ok':'err');
  } else { $('resultVal').textContent='chưa có'; $('resultVal').className='val warn'; }

  lastSuccess=Date.now(); failCount=0; lastErr=''; updateTime();
}

async function fetchPredict(){
  const ctrl=new AbortController();
  const t=setTimeout(()=>ctrl.abort(),8000);
  try{
    const res=await fetch('/predict?_t='+Date.now(),{cache:'no-store',signal:ctrl.signal});
    clearTimeout(t);
    if(!res.ok) throw new Error('HTTP '+res.status);
    const data=await res.json();
    if(!data||!data.success) throw new Error((data&&data.error)||'API lỗi');
    apply(data);
  }catch(e){
    clearTimeout(t);
    failCount++;
    lastErr=e.name==='AbortError'?'Timeout':(e.message||'lỗi');
    updateTime();
  }
}
fetchPredict();
setInterval(fetchPredict, 4000);
document.addEventListener('visibilitychange',()=>{ if(document.visibilityState==='visible') fetchPredict(); });
</script>
</body>
</html>`;
}

/* ============ MAIN ============ */
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors() });
    }

    if (path === '/ui' || path === '/') {
      return new Response(buildUIHtml(), {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          ...cors()
        }
      });
    }

    await loadKv(env);

    const raw = await fetchUpstream(url.searchParams.get('force') === '1');
    let sessions = parseSessions(raw);

    if (sessions.length) {
      mergeSessions(sessions);
    } else if (mem.history.length < 30) {
      const demo = generateDemoRecords(200);
      mergeSessions(demo);
      mem.offlineMode = true;
    }

    settlePending();

    if (path === '/health') {
      return json({
        status: 'ok',
        offline_mode: mem.offlineMode,
        history: mem.history.length,
        doi_soat: mem.doiSoat.length,
        upstream_ok: !!raw && sessions.length > 0,
        error: mem.lastErr,
        algo: 'ensemble-v2'
      });
    }

    if (path === '/predict') {
      const latest = mem.history[0] || null;
      const records = mem.history.slice().reverse();
      const n = records.length;
      if (n < 30) {
        return json({ success: false, error: 'du lieu qua it (<30 phien)', n });
      }

      const { strategies, accs } = walkForward(records);
      const { weights, rates } = computeAdaptiveWeights(accs);

      const ens = new WeightedEnsemble(weights, strategies);
      for (const rec of records) ens.update(rec.tx);
      const pred = ens.predict();

      const nextPhien = latest ? String(Number(latest.phien) + 1) : '1';
      const du_doan = pred.side === TAI ? 'TÀI' : 'XỈU';
      const du_doan_tx = pred.side === TAI ? 'T' : 'X';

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

      const seqNewToOld = mem.history.map(x => txShort(x.tx)).join('');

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
        algo: 'ensemble-v2',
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
        n_backtest: Math.min(400, Math.max(0, n - 30)),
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
        lich_su_doi_soat: mem.doiSoat.slice(0, 20),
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
      return json(response);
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
      });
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
      });
    }

    if (request.method === 'POST' && path === '/admin/reset') {
      const adminKey = request.headers.get('X-Admin-Key') || '';
      const expected = (env && env.ADMIN_KEY) || 'zeuss-admin-change-me';
      if (adminKey !== expected) return json({ success: false, error: 'Unauthorized' }, 401);
      mem.history = []; mem.doiSoat = []; mem.pending = null;
      const kv = getKv(env);
      if (kv) {
        await Promise.all([
          kv.delete(HISTORY_KEY).catch(() => {}),
          kv.delete(DOI_SOAT_KEY).catch(() => {}),
          kv.delete(PENDING_KEY).catch(() => {})
        ]);
      }
      return json({ success: true, message: 'Đã reset toàn bộ' });
    }

    return json({ success: false, error: 'Not Found' }, 404);
  }
};
