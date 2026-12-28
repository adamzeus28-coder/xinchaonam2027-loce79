/**
 * ZEUSS TAIXIU ENSEMBLE v3 · Cloudflare Worker (MD5 + HŨ + Token Auth)
 * Owner: @cskhzeuss9
 *
 * Routes:
 *   /                     -> trang chủ thông báo & danh sách endpoint
 *   /predict/md5          -> API dự đoán bàn MD5 (cần token)
 *   /predict/hu           -> API dự đoán bàn HŨ  (cần token)
 *   /ui/md5               -> Giao diện UI bàn MD5 (xúc xắc 3D đỏ đồng bộ lịch sử)
 *   /ui/hu                -> Giao diện UI bàn HŨ  (xúc xắc 3D đỏ đồng bộ lịch sử)
 *   /history/md5          -> Lịch sử bàn MD5 (cần token)
 *   /history/hu           -> Lịch sử bàn HŨ  (cần token)
 *   /doisoat/md5          -> Đối soát bàn MD5 (cần token)
 *   /doisoat/hu           -> Đối soát bàn HŨ  (cần token)
 *   /health               -> Trạng thái cả 2 bàn (cần token)
 *   /token/zeuss/lc79     -> Trang Admin tạo / quản lý token truy cập API
 *
 * Token hỗ trợ:
 *   - ?token=TOKEN
 *   - /predict/md5/token=TOKEN  (hoặc /predict/hu/token=TOKEN)
 *   - Header: x-api-token hoặc Authorization: Bearer TOKEN
 *
 * Admin password mặc định: memayngonlam@123 (override qua env.ADMIN_PASSWORD hoặc env.ADMIN_KEY)
 * KV Binding: TX_KV (hoặc KEYS_KV / ZEUSS_KV)
 */

const TABLES = {
  md5: {
    id: 'md5',
    name: 'TÀI XỈU MD5',
    base: 'https://wtxmd52.tele68.com/v1/txmd5/sessions',
    at: '925d326ab77116c2a46aa6dcce315fc5',
    jwt: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJjb2RlIjowLCJtZXNzYWdlIjoiU3VjZXNzIiwibmlja05hbWUiOiJraW1kYXllIiwiYWNjZXNzVG9rZW4iOiI5MjVkMzI2YWI3NzExNmMyYTQ2YWE2ZGNjZTMxNWZjNSIsImlzTG9naW4iOnRydWUsIm1vbmV5IjowLCJpZCI6Ijg3NzQ1MTAiLCJ1c2VybmFtZSI6ImtpbW5ldHZjIiwiaWF0IjoxNzk4NDMyMzEwLCJleHAiOjE3OTg0NjExMTB9.xnhDFJUdCqDmzIHJZLjmghFylZA-EDtv9tZXaI05vhQ',
    historyKey: 'tx:md5_history_v3',
    doiSoatKey: 'tx:md5_doisoat_v3',
    pendingKey: 'tx:md5_pending_v3',
    gameUrl: 'https://play.lc79.cool',
  },
  hu: {
    id: 'hu',
    name: 'TÀI XỈU HŨ',
    base: 'https://wtx.tele68.com/v1/tx/sessions',
    at: '6487000255125a53a4053a09e0e6060a',
    jwt: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJjb2RlIjowLCJtZXNzYWdlIjoiU3VjY2VzcyIsIm5pY2tOYW1lIjoia2ltZGF5ZSIsImFjY2Vzc1Rva2VuIjoiNjQ4NzAwMDI1NTEyNWE1M2E0MDUzYTA5ZTBlNjA2MGEiLCJpc0xvZ2luIjp0cnVlLCJtb25leSI6MCwiaWQiOiI4Nzc0NTEwIiwidXNlcm5hbWUiOiJraW1uZXR2YyIsImlhdCI6MTc5ODQ1Nzk2OSwiZXhwIjoxNzk4NDg2NzY5fQ.k3TBE73vW96M9MgXtvSmiM3-txFtDCQeNb0GKn4c7YQ',
    historyKey: 'tx:hu_history_v3',
    doiSoatKey: 'tx:hu_doisoat_v3',
    pendingKey: 'tx:hu_pending_v3',
    gameUrl: 'https://play.lc79.cool',
  },
};

const HISTORY_MAX = 500;
const DOI_SOAT_MAX = 50;
const KV_TOKENS_KEY = 'tx:lc79_tokens_v3';
const TAI = 'TAI', XIU = 'XIU';

const memByTable = {
  md5: { history: [], doiSoat: [], pending: null, loaded: false, cache: { t: 0, data: null }, lastErr: null, offlineMode: false },
  hu:  { history: [], doiSoat: [], pending: null, loaded: false, cache: { t: 0, data: null }, lastErr: null, offlineMode: false },
};

const tokenState = {
  tokens: {},
  hydrated: false,
  dirty: false,
  lastFlushAt: 0,
};

/* ============ HELPERS ============ */
function cors() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Max-Age': '86400',
  };
}
function json(obj, status = 200) {
  return new Response(JSON.stringify(obj, null, 2), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...cors(),
    },
  });
}
function html(body, status = 200) {
  return new Response(body, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      ...cors(),
    },
  });
}
function getKv(env) {
  return (env && (env.TX_KV || env.KEYS_KV || env.ZEUSS_KV)) || null;
}
function getAdminPass(env) {
  return (env && (env.ADMIN_PASSWORD || env.ADMIN_KEY)) || 'memayngonlam@123';
}
function txShort(tx) { return tx === TAI ? 'T' : (tx === XIU ? 'X' : ''); }
function round4(n) { return Math.round(n * 10000) / 10000; }
function objRound(obj, digits) {
  const out = {}; const f = Math.pow(10, digits);
  for (const [k, v] of Object.entries(obj)) out[k] = Math.round(v * f) / f;
  return out;
}
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

/* ============ TOKEN STORE ============ */
async function hydrateTokens(env) {
  if (tokenState.hydrated) return;
  const kv = getKv(env);
  if (kv) {
    try {
      const saved = await kv.get(KV_TOKENS_KEY, { type: 'json' });
      if (saved && typeof saved === 'object') tokenState.tokens = saved;
    } catch (_) {}
  }
  tokenState.hydrated = true;
}
async function flushTokens(env, force = false) {
  const kv = getKv(env);
  if (!kv || (!force && !tokenState.dirty)) return;
  try {
    await kv.put(KV_TOKENS_KEY, JSON.stringify(tokenState.tokens));
    tokenState.dirty = false;
    tokenState.lastFlushAt = Date.now();
  } catch (_) {}
}
function genToken(prefix = 'ZEUSS_') {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const buf = new Uint8Array(20);
  crypto.getRandomValues(buf);
  let out = prefix;
  for (let i = 0; i < buf.length; i++) out += chars[buf[i] % chars.length];
  return out;
}
function parsePathAndToken(url, request) {
  let pathname = url.pathname.replace(/\/+$/, '') || '/';
  let token = '';
  const m = pathname.match(/^(.*)\/token=([^/]+)$/i);
  if (m) {
    pathname = m[1] || '/';
    token = decodeURIComponent(m[2]).trim();
  } else {
    token = (
      url.searchParams.get('token') ||
      request.headers.get('x-api-token') ||
      request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ||
      ''
    ).trim();
  }
  return { pathname, token };
}
async function verifyToken(token, env, ctx) {
  if (!token) {
    return { ok: false, status: 401, error: 'Thiếu token! Vui lòng truy cập kèm ?token=YOUR_TOKEN hoặc tạo tại /token/zeuss/lc79' };
  }
  await hydrateTokens(env);
  const rec = tokenState.tokens[token];
  if (!rec) return { ok: false, status: 403, error: 'Token không hợp lệ!' };
  if (rec.revoked) return { ok: false, status: 403, error: 'Token đã bị thu hồi!' };
  const now = Date.now();
  if (rec.expiresAt && now > rec.expiresAt) return { ok: false, status: 403, error: 'Token đã hết hạn!' };
  if (rec.limit > 0 && rec.used >= rec.limit) return { ok: false, status: 429, error: 'Token đã hết lượt truy cập!' };

  rec.used = (rec.used || 0) + 1;
  rec.lastUsedAt = now;
  tokenState.dirty = true;
  if ((rec.limit > 0 && rec.used >= rec.limit) || now - tokenState.lastFlushAt > 5000) {
    const p = flushTokens(env, true);
    if (ctx?.waitUntil) ctx.waitUntil(p);
  }
  return { ok: true, rec };
}

/* ============ 16 STRATEGIES (TỔNG HỢP ĐA CẦU TOÀN DIỆN v3) ============ */
class Strategy {
  constructor(name) { this.name = name; }
  update(side, rec) {}
  predict() { return { side: TAI, prob: 0.5, weight: 1 }; }
}

// 1-3. Bayesian Markov order 1, 2, 3
class BayesianMarkov extends Strategy {
  constructor(order, prior = 1) {
    super('bayes_markov' + order);
    this.order = order; this.prior = prior; this.hist = []; this.table = new Map();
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
    if (this.hist.length < this.order) return { side: TAI, prob: 0.5, weight: 0.6 };
    const c = this.table.get(this.hist.join('|')) || { T: 0, X: 0 };
    const total = c.T + c.X;
    const pTai = (c.T + this.prior) / (total + 2 * this.prior);
    const w = total >= 4 ? 1.2 : 0.7;
    return pTai >= 0.5 ? { side: TAI, prob: pTai, weight: w } : { side: XIU, prob: 1 - pTai, weight: w };
  }
}

// 4. Streak Follow (theo bệt)
class StreakFollow extends Strategy {
  constructor() { super('streak_follow'); this.last = null; this.run = 0; }
  update(side) { if (side === this.last) this.run++; else { this.last = side; this.run = 1; } }
  predict() {
    if (!this.last) return { side: TAI, prob: 0.5, weight: 0.5 };
    if (this.run >= 4) return { side: this.last, prob: clamp(0.5 + this.run * 0.04, 0.5, 0.76), weight: 1.5 };
    if (this.run === 3) return { side: this.last, prob: 0.58, weight: 1.2 };
    return { side: this.last, prob: 0.52, weight: 0.8 };
  }
}

// 5. Streak Break (gãy bệt)
class StreakBreak extends Strategy {
  constructor() { super('streak_break'); this.last = null; this.run = 0; }
  update(side) { if (side === this.last) this.run++; else { this.last = side; this.run = 1; } }
  predict() {
    if (!this.last) return { side: TAI, prob: 0.5, weight: 0.5 };
    const opp = this.last === TAI ? XIU : TAI;
    if (this.run >= 5) return { side: opp, prob: 0.62, weight: 1.45 };
    if (this.run >= 3) return { side: opp, prob: 0.55, weight: 1.1 };
    return { side: opp, prob: 0.51, weight: 0.65 };
  }
}

// 6. EMA (chuyển động trung bình mũ)
class EmaStrategy extends Strategy {
  constructor(alpha = 0.28) { super('ema'); this.alpha = alpha; this.ema = 0; }
  update(side) { this.ema = this.alpha * (side === TAI ? 1 : -1) + (1 - this.alpha) * this.ema; }
  predict() {
    if (Math.abs(this.ema) < 0.05) return { side: TAI, prob: 0.5, weight: 0.7 };
    return { side: this.ema > 0 ? TAI : XIU, prob: clamp(0.5 + Math.abs(this.ema) * 0.4, 0.5, 0.82), weight: 1.0 };
  }
}

// 7. Pattern Depth 4
class PatternStrategy extends Strategy {
  constructor(depth = 4) { super('pattern' + depth); this.depth = depth; this.hist = []; this.table = new Map(); }
  update(side) {
    this.hist.push(side === TAI ? 'T' : 'X');
    if (this.hist.length > this.depth + 1) this.hist.shift();
    if (this.hist.length === this.depth + 1) {
      const key = this.hist.slice(0, this.depth).join('|');
      if (!this.table.has(key)) this.table.set(key, { T: 0, X: 0 });
      const c = this.table.get(key);
      if (this.hist[this.depth] === 'T') c.T++; else c.X++;
    }
  }
  predict() {
    if (this.hist.length < this.depth) return { side: TAI, prob: 0.5, weight: 0.6 };
    const key = this.hist.slice(-this.depth).join('|');
    const c = this.table.get(key) || { T: 0, X: 0 };
    const total = c.T + c.X;
    if (total < 2) return { side: TAI, prob: 0.5, weight: 0.6 };
    const pTai = (c.T + 0.5) / (total + 1);
    return pTai >= 0.5 ? { side: TAI, prob: pTai, weight: 1.25 } : { side: XIU, prob: 1 - pTai, weight: 1.25 };
  }
}

// 8. Global Frequency
class FrequencyStrategy extends Strategy {
  constructor() { super('freq'); this.cnt = { T: 0, X: 0 }; }
  update(side) { this.cnt[side === TAI ? 'T' : 'X']++; }
  predict() {
    const total = this.cnt.T + this.cnt.X;
    if (total < 20) return { side: TAI, prob: 0.5, weight: 0.6 };
    const p = this.cnt.T / total;
    return p >= 0.5 ? { side: TAI, prob: p, weight: 0.9 } : { side: XIU, prob: 1 - p, weight: 0.9 };
  }
}

// 9. Gap Rhythm (nhịp khoảng cách đổi cầu)
class GapRhythmStrategy extends Strategy {
  constructor() { super('gap_rhythm'); this.seq = []; this.gaps = []; this.lastChange = 0; }
  update(side) {
    const s = side === TAI ? 'T' : 'X';
    if (this.seq.length > 0 && s !== this.seq[this.seq.length - 1]) {
      this.gaps.push(this.seq.length - this.lastChange);
      this.lastChange = this.seq.length;
      if (this.gaps.length > 24) this.gaps.shift();
    }
    this.seq.push(s);
    if (this.seq.length > 220) { this.seq.shift(); this.lastChange--; }
  }
  predict() {
    if (this.gaps.length < 3) return { side: TAI, prob: 0.5, weight: 0.7 };
    const avgGap = this.gaps.reduce((a, b) => a + b, 0) / this.gaps.length;
    const curGap = this.seq.length - this.lastChange;
    const last = this.seq[this.seq.length - 1];
    if (curGap >= avgGap - 1 && curGap <= avgGap + 1) {
      return { side: last === 'T' ? XIU : TAI, prob: 0.59, weight: 1.3 };
    }
    if (curGap < avgGap - 1) {
      return { side: last === 'T' ? TAI : XIU, prob: 0.55, weight: 1.0 };
    }
    return { side: last === 'T' ? XIU : TAI, prob: 0.54, weight: 0.85 };
  }
}

// 10. Entropy (độ ngẫu nhiên / đảo cầu)
class EntropyStrategy extends Strategy {
  constructor() { super('entropy'); this.seq = []; }
  update(side) { this.seq.push(side === TAI ? 'T' : 'X'); if (this.seq.length > 32) this.seq.shift(); }
  predict() {
    if (this.seq.length < 10) return { side: TAI, prob: 0.5, weight: 0.7 };
    let changes = 0;
    for (let i = 1; i < this.seq.length; i++) if (this.seq[i] !== this.seq[i - 1]) changes++;
    const rate = changes / (this.seq.length - 1);
    const last = this.seq[this.seq.length - 1];
    if (rate < 0.36) return { side: last === 'T' ? TAI : XIU, prob: 0.60, weight: 1.25 };
    if (rate > 0.64) return { side: last === 'T' ? XIU : TAI, prob: 0.60, weight: 1.25 };
    return { side: TAI, prob: 0.5, weight: 0.7 };
  }
}

// 11. Drift Trend (xu hướng 20 phiên)
class DriftStrategy extends Strategy {
  constructor(window = 20) { super('drift' + window); this.window = window; this.seq = []; }
  update(side) { this.seq.push(side === TAI ? 'T' : 'X'); if (this.seq.length > this.window * 2) this.seq.shift(); }
  predict() {
    if (this.seq.length < this.window) return { side: TAI, prob: 0.5, weight: 0.7 };
    const recent = this.seq.slice(-this.window);
    const ratio = recent.filter(c => c === 'T').length / recent.length;
    if (ratio > 0.55) return { side: TAI, prob: clamp(0.5 + (ratio - 0.5) * 1.4, 0.5, 0.75), weight: 1.05 };
    if (ratio < 0.45) return { side: XIU, prob: clamp(0.5 + (0.5 - ratio) * 1.4, 0.5, 0.75), weight: 1.05 };
    return { side: TAI, prob: 0.5, weight: 0.7 };
  }
}

// 12. Anti-Streak (bẻ cầu sâu >=5)
class AntiStreakStrategy extends Strategy {
  constructor() { super('anti_streak'); this.last = null; this.run = 0; }
  update(side) { if (side === this.last) this.run++; else { this.last = side; this.run = 1; } }
  predict() {
    if (!this.last) return { side: TAI, prob: 0.5, weight: 0.5 };
    const opp = this.last === TAI ? XIU : TAI;
    if (this.run >= 6) return { side: opp, prob: 0.64, weight: 1.5 };
    if (this.run >= 5) return { side: opp, prob: 0.57, weight: 1.15 };
    return { side: TAI, prob: 0.5, weight: 0.45 };
  }
}

// 13. Bridge 1-1 / 1-2-1 Alternating Detector (Cầu đảo)
class AltBridgeStrategy extends Strategy {
  constructor() { super('bridge_1_1'); this.seq = []; }
  update(side) { this.seq.push(side === TAI ? 'T' : 'X'); if (this.seq.length > 20) this.seq.shift(); }
  predict() {
    const n = this.seq.length;
    if (n < 4) return { side: TAI, prob: 0.5, weight: 0.5 };
    let alt = 0;
    for (let i = n - 1; i > 0; i--) { if (this.seq[i] !== this.seq[i - 1]) alt++; else break; }
    const last = this.seq[n - 1];
    if (alt >= 3) {
      return { side: last === 'T' ? XIU : TAI, prob: clamp(0.56 + alt * 0.03, 0.56, 0.74), weight: 1.45 };
    }
    return { side: TAI, prob: 0.5, weight: 0.5 };
  }
}

// 14. Bridge 2-2 Detector (Cầu đôi T-T-X-X)
class PairBridgeStrategy extends Strategy {
  constructor() { super('bridge_2_2'); this.seq = []; }
  update(side) { this.seq.push(side === TAI ? 'T' : 'X'); if (this.seq.length > 20) this.seq.shift(); }
  predict() {
    const n = this.seq.length;
    if (n < 5) return { side: TAI, prob: 0.5, weight: 0.5 };
    const tail = this.seq.slice(-4).join('');
    if (tail === 'TTXX') return { side: TAI, prob: 0.63, weight: 1.35 };
    if (tail === 'XXTT') return { side: XIU, prob: 0.63, weight: 1.35 };
    const tail3 = this.seq.slice(-3).join('');
    if (tail3 === 'TTX') return { side: XIU, prob: 0.59, weight: 1.15 };
    if (tail3 === 'XXT') return { side: TAI, prob: 0.59, weight: 1.15 };
    return { side: TAI, prob: 0.5, weight: 0.5 };
  }
}

// 15. Dice Sum Momentum (động lượng tổng điểm 3 xúc xắc)
class DiceSumMomentum extends Strategy {
  constructor() { super('dice_momentum'); this.tongs = []; }
  update(side, rec) {
    if (rec && rec.tong != null) {
      this.tongs.push(Number(rec.tong));
      if (this.tongs.length > 20) this.tongs.shift();
    }
  }
  predict() {
    if (this.tongs.length < 6) return { side: TAI, prob: 0.5, weight: 0.6 };
    const recent = this.tongs.slice(-6);
    const avg = recent.reduce((a, b) => a + b, 0) / recent.length;
    // Trung bình chuẩn = 10.5. Hồi quy nhẹ khi quá lệch hoặc theo đà khi vừa phải
    const diff = avg - 10.5;
    if (diff > 1.8) return { side: XIU, prob: clamp(0.5 + diff * 0.04, 0.52, 0.68), weight: 1.15 };
    if (diff < -1.8) return { side: TAI, prob: clamp(0.5 + (-diff) * 0.04, 0.52, 0.68), weight: 1.15 };
    if (diff > 0.5) return { side: TAI, prob: 0.54, weight: 0.85 };
    if (diff < -0.5) return { side: XIU, prob: 0.54, weight: 0.85 };
    return { side: TAI, prob: 0.5, weight: 0.6 };
  }
}

// 16. Mean Reversion (hồi quy về trung bình dài hạn)
class MeanReversionStrategy extends Strategy {
  constructor() { super('mean_reversion'); this.seq = []; }
  update(side) { this.seq.push(side === TAI ? 'T' : 'X'); if (this.seq.length > 50) this.seq.shift(); }
  predict() {
    if (this.seq.length < 25) return { side: TAI, prob: 0.5, weight: 0.6 };
    const tRatio = this.seq.filter(x => x === 'T').length / this.seq.length;
    if (tRatio >= 0.60) return { side: XIU, prob: clamp(0.5 + (tRatio - 0.5) * 0.9, 0.54, 0.70), weight: 1.2 };
    if (tRatio <= 0.40) return { side: TAI, prob: clamp(0.5 + (0.5 - tRatio) * 0.9, 0.54, 0.70), weight: 1.2 };
    return { side: TAI, prob: 0.5, weight: 0.6 };
  }
}

function buildStrategies() {
  return [
    new BayesianMarkov(1), new BayesianMarkov(2), new BayesianMarkov(3),
    new StreakFollow(), new StreakBreak(),
    new EmaStrategy(0.28),
    new PatternStrategy(4),
    new FrequencyStrategy(),
    new GapRhythmStrategy(),
    new EntropyStrategy(),
    new DriftStrategy(20),
    new AntiStreakStrategy(),
    new AltBridgeStrategy(),
    new PairBridgeStrategy(),
    new DiceSumMomentum(),
    new MeanReversionStrategy(),
  ];
}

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
        recentBuf[s.name].push(isHit ? 1 : 0);
        if (recentBuf[s.name].length > window) recentBuf[s.name].shift();
        accs[s.name].recentTotal = recentBuf[s.name].length;
        accs[s.name].recentCorrect = recentBuf[s.name].reduce((a, b) => a + b, 0);
      }
      tested++;
      if (tested >= maxTest) break;
    }
    for (const s of strategies) s.update(rec.tx, rec);
  }
  return { strategies, accs };
}

function computeAdaptiveWeights(accs, temp = 0.055) {
  const rates = {};
  for (const [name, v] of Object.entries(accs)) {
    const longRate = v.total ? v.correct / v.total : 0.5;
    const recentRate = v.recentTotal >= 10 ? v.recentCorrect / v.recentTotal : longRate;
    rates[name] = 0.65 * recentRate + 0.35 * longRate;
  }
  const mx = Math.max(...Object.values(rates));
  const exps = {};
  for (const [n, r] of Object.entries(rates)) exps[n] = Math.exp((r - mx) / temp);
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
  update(side, rec) { for (const s of this.strategies) s.update(side, rec); }
  predict() {
    let totalWeight = 0, pTai = 0;
    const details = [];
    for (const [name, w] of Object.entries(this.weights)) {
      const s = this.smap[name];
      if (!s) continue;
      const p = s.predict();
      const probTai = p.side === TAI ? p.prob : 1 - p.prob;
      const eff = w * (p.weight || 1);
      pTai += eff * probTai;
      totalWeight += eff;
      details.push({ name, side: p.side, prob: p.prob, probTai, weight: w, eff });
    }
    if (!totalWeight) return { side: TAI, conf: 0.5, details };
    const normalized = pTai / totalWeight;
    const side = normalized >= 0.5 ? TAI : XIU;
    const rawConf = normalized >= 0.5 ? normalized : 1 - normalized;
    const calibrated = 0.5 + (rawConf - 0.5) * 0.88;
    const conf = clamp(calibrated, 0.5, 0.89);
    return { side, conf, details };
  }
}

/* ============ UPSTREAM / PARSE / KV ============ */
async function fetchUpstream(tbl, force = false) {
  const mem = memByTable[tbl.id];
  const now = Date.now();
  if (!force && mem.cache.data && now - mem.cache.t < 2500) return mem.cache.data;
  const url = `${tbl.base}?cp=R&cl=R&pf=web&at=${tbl.at}`;
  try {
    const res = await fetch(url, {
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${tbl.jwt}`,
        'User-Agent': 'Mozilla/5.0',
        'Referer': 'https://tele68.com/',
        'Origin': 'https://tele68.com',
      },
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

function parseSessions(raw) {
  if (!raw) return [];
  const arr = Array.isArray(raw.list) ? raw.list
    : Array.isArray(raw.data) ? raw.data
    : Array.isArray(raw) ? raw : [];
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
      chan_le: tong != null ? (tong % 2 === 0 ? 'CHAN' : 'LE') : null,
    };
  }).filter(Boolean);
}

function generateDemoRecords(n = 120) {
  const out = [];
  let sid = 999000000;
  let last = Math.random() < 0.5 ? TAI : XIU;
  for (let i = 0; i < n; i++) {
    const side = Math.random() < 0.58 ? last : (last === TAI ? XIU : TAI);
    last = side;
    let d1, d2, d3, tong, tx;
    do {
      d1 = 1 + Math.floor(Math.random() * 6);
      d2 = 1 + Math.floor(Math.random() * 6);
      d3 = 1 + Math.floor(Math.random() * 6);
      tong = d1 + d2 + d3;
      tx = tong >= 11 ? TAI : XIU;
    } while (tx !== side);
    out.push({ phien: String(sid + i), d1, d2, d3, tong, tx, chan_le: tong % 2 === 0 ? 'CHAN' : 'LE' });
  }
  return out;
}

async function loadKvTable(tbl, env) {
  const mem = memByTable[tbl.id];
  if (mem.loaded) return;
  mem.loaded = true;
  const kv = getKv(env);
  if (!kv) return;
  try {
    const [hist, doiSoat, pending] = await Promise.all([
      kv.get(tbl.historyKey, { type: 'json' }),
      kv.get(tbl.doiSoatKey, { type: 'json' }),
      kv.get(tbl.pendingKey, { type: 'json' }),
    ]);
    if (Array.isArray(hist)) mem.history = hist.slice(0, HISTORY_MAX);
    if (Array.isArray(doiSoat)) mem.doiSoat = doiSoat.slice(0, DOI_SOAT_MAX);
    if (pending) mem.pending = pending;
  } catch (_) {}
}
async function saveKvTable(tbl, env, ctx) {
  const mem = memByTable[tbl.id];
  const kv = getKv(env);
  if (!kv) return;
  const jobs = [
    kv.put(tbl.historyKey, JSON.stringify(mem.history.slice(0, HISTORY_MAX)), { expirationTtl: 7 * 86400 }).catch(() => {}),
    kv.put(tbl.doiSoatKey, JSON.stringify(mem.doiSoat.slice(0, DOI_SOAT_MAX)), { expirationTtl: 7 * 86400 }).catch(() => {}),
    kv.put(tbl.pendingKey, JSON.stringify(mem.pending || null), { expirationTtl: 7 * 86400 }).catch(() => {}),
  ];
  if (ctx?.waitUntil) ctx.waitUntil(Promise.all(jobs));
  else await Promise.all(jobs);
}
function mergeSessions(tbl, sessions) {
  const mem = memByTable[tbl.id];
  if (!sessions.length) return;
  const map = new Map(mem.history.map(h => [String(h.phien), h]));
  for (const s of sessions) map.set(String(s.phien), Object.assign({}, map.get(String(s.phien)) || {}, s));
  mem.history = Array.from(map.values()).sort((a, b) => Number(b.phien) - Number(a.phien)).slice(0, HISTORY_MAX);
}
function settlePending(tbl) {
  const mem = memByTable[tbl.id];
  if (!mem.pending) return;
  const latest = mem.history[0];
  if (!latest || String(latest.phien) !== String(mem.pending.phien)) return;
  const actualTx = txShort(latest.tx);
  const isCorrect = actualTx === mem.pending.du_doan_tx;
  const icon = isCorrect ? '✅' : '❌';
  const trangThai = isCorrect ? '✅ ĐÚNG' : '❌ SAI';
  const record = {
    phien: String(mem.pending.phien),
    du_doan: mem.pending.du_doan,
    du_doan_tx: mem.pending.du_doan_tx,
    tin_cay: mem.pending.tin_cay,
    ket_qua_tx: actualTx,
    ket_qua: latest.tx === TAI ? 'TÀI' : 'XỈU',
    dung: isCorrect, icon, trang_thai: trangThai, ts: Date.now(),
  };
  const idx = mem.doiSoat.findIndex(x => String(x.phien) === String(mem.pending.phien));
  if (idx >= 0) mem.doiSoat[idx] = record;
  else mem.doiSoat.unshift(record);
  mem.doiSoat.sort((a, b) => Number(b.phien) - Number(a.phien));
  mem.doiSoat = mem.doiSoat.slice(0, DOI_SOAT_MAX);
  mem.pending.ket_qua_tx = actualTx;
  mem.pending.icon = icon;
  mem.pending.trang_thai = trangThai;
}

/* ============ UI XÚC XẮC 3D ĐỎ (KHỚP 100% LỊCH SỬ) ============ */
function buildUIHtml(tbl) {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="#0a0a0f">
<title>ZEUSS · ${tbl.name}</title>
<style>
  :root{
    --bg-0:#08080c;--bg-1:#0f0f16;--border:#2a2a34;--border-2:#3a3a48;
    --gray-1:#e8e8ee;--gray-2:#b8b8c4;--gray-3:#8a8a96;--gray-4:#5a5a66;
    --tai:#4ade80;--xiu:#f87171;--gold:#fbbf24;
  }
  *{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
  html,body{margin:0;padding:0;height:100%;background:var(--bg-0);color:var(--gray-1);font-family:system-ui,-apple-system,'Segoe UI',Roboto,sans-serif;font-size:14px;overflow:hidden}
  body{display:flex;flex-direction:column}
  #gameWrap{flex:1 1 auto;position:relative;background:#000;min-height:0}
  #gameFrame{width:100%;height:100%;border:0;display:block}
  #gameLoading{position:absolute;inset:0;background:#0e0e14;display:flex;align-items:center;justify-content:center;z-index:2;transition:opacity .4s;color:var(--gray-3);font-weight:800}
  #gameLoading.hide{opacity:0;pointer-events:none}
  #predictPanel{flex:0 0 auto;background:linear-gradient(145deg,#1a1a22 0%,#0e0e14 100%);border-top:1px solid var(--border-2);padding:10px 12px 14px;box-shadow:0 -8px 30px rgba(0,0,0,.9)}
  .nav-tabs{display:flex;gap:6px;margin-bottom:8px}
  .nav-tabs a{flex:1;text-align:center;text-decoration:none;padding:6px 8px;border-radius:8px;font-size:11px;font-weight:800;border:1px solid var(--border-2);color:var(--gray-2);background:#12121a}
  .nav-tabs a.active{background:#dc2626;border-color:#ef4444;color:#fff}
  .p-head{display:flex;justify-content:space-between;margin-bottom:8px;font-size:10px;font-weight:900;letter-spacing:1.2px;text-transform:uppercase;color:var(--gray-3)}
  .p-head .phien{font-family:monospace;color:var(--gold);font-size:12px}
  .p-main{display:grid;grid-template-columns:1fr auto;gap:10px}
  .p-box{border-radius:12px;background:linear-gradient(145deg,#22222c,#0a0a10);border:1px solid var(--border-2);padding:10px;text-align:center;transition:all .3s}
  .p-box.tai{border-color:var(--tai);box-shadow:0 0 20px rgba(74,222,128,.25)}
  .p-box.xiu{border-color:var(--xiu);box-shadow:0 0 20px rgba(248,113,113,.25)}
  .p-box .label{font-size:9px;color:var(--gray-3);text-transform:uppercase;margin-bottom:4px}
  .p-box .val{font-size:32px;font-weight:900;letter-spacing:2px;color:#fff;line-height:1}
  .p-box.tai .val{color:var(--tai);text-shadow:0 0 18px rgba(74,222,128,.65)}
  .p-box.xiu .val{color:var(--xiu);text-shadow:0 0 18px rgba(248,113,113,.65)}
  .p-box .conf{font-size:11px;color:var(--gray-2);margin-top:4px}
  .p-prev{border-radius:12px;background:#0a0a10;border:1px solid var(--border);padding:8px 10px;min-width:154px;text-align:center}
  .p-prev .lbl{font-size:9px;color:var(--gray-4);text-transform:uppercase;margin-bottom:6px}

  /* ===== XÚC XẮC 3D MÀU ĐỎ (MẶT TRƯỚC KHỚP CHUẨN GIÁ TRỊ LỊCH SỬ) ===== */
  .dice-row{display:flex;gap:10px;justify-content:center;margin-bottom:8px;perspective:500px}
  .dice3d{
    width:36px;height:36px;position:relative;
    transform-style:preserve-3d;
    transition:transform .55s cubic-bezier(.22,1,.36,1);
    transform:rotateX(-12deg) rotateY(14deg);
  }
  .dice3d .face{
    position:absolute;width:36px;height:36px;
    background:linear-gradient(145deg,#ef4444 0%,#b91c1c 55%,#7f1d1d 100%);
    border:1px solid rgba(255,200,200,.35);
    border-radius:7px;
    box-shadow:inset 0 0 7px rgba(0,0,0,.35),0 2px 6px rgba(0,0,0,.5);
    display:grid;grid-template-columns:repeat(3,1fr);grid-template-rows:repeat(3,1fr);
    padding:4px;gap:2px;
  }
  .dice3d .face.front {transform:translateZ(18px)}
  .dice3d .face.back  {transform:rotateY(180deg) translateZ(18px)}
  .dice3d .face.right {transform:rotateY(90deg) translateZ(18px)}
  .dice3d .face.left  {transform:rotateY(-90deg) translateZ(18px)}
  .dice3d .face.top   {transform:rotateX(90deg) translateZ(18px)}
  .dice3d .face.bottom{transform:rotateX(-90deg) translateZ(18px)}
  .dice3d .pip{
    width:100%;height:100%;border-radius:50%;
    background:radial-gradient(circle at 35% 35%,#ffffff 0%,#e5e7eb 75%,#9ca3af 100%);
    box-shadow:inset 0 -1px 1px rgba(0,0,0,.35),0 1px 2px rgba(0,0,0,.45);
    opacity:0;
  }
  /* Chuẩn bố cục chấm 1..6 */
  .face-1 .pip:nth-child(5){opacity:1}
  .face-2 .pip:nth-child(1),.face-2 .pip:nth-child(9){opacity:1}
  .face-3 .pip:nth-child(1),.face-3 .pip:nth-child(5),.face-3 .pip:nth-child(9){opacity:1}
  .face-4 .pip:nth-child(1),.face-4 .pip:nth-child(3),.face-4 .pip:nth-child(7),.face-4 .pip:nth-child(9){opacity:1}
  .face-5 .pip:nth-child(1),.face-5 .pip:nth-child(3),.face-5 .pip:nth-child(5),.face-5 .pip:nth-child(7),.face-5 .pip:nth-child(9){opacity:1}
  .face-6 .pip:nth-child(1),.face-6 .pip:nth-child(3),.face-6 .pip:nth-child(4),.face-6 .pip:nth-child(6),.face-6 .pip:nth-child(7),.face-6 .pip:nth-child(9){opacity:1}

  /* Góc xoay khớp chính xác mặt: front=1, right=2, back=3, left=4, top=5, bottom=6 */
  .dice3d.show-1{transform:rotateX(-10deg) rotateY(10deg)}
  .dice3d.show-2{transform:rotateX(-10deg) rotateY(-80deg)}
  .dice3d.show-3{transform:rotateX(-10deg) rotateY(-170deg)}
  .dice3d.show-4{transform:rotateX(-10deg) rotateY(100deg)}
  .dice3d.show-5{transform:rotateX(-100deg) rotateY(10deg)}
  .dice3d.show-6{transform:rotateX(80deg) rotateY(10deg)}

  .p-prev .sum{font-size:11px;color:var(--gray-2)}
  .tx-tai{color:var(--tai);font-weight:900}.tx-xiu{color:var(--xiu);font-weight:900}
  .p-status{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px}
  .s-card{background:#0a0a10;border:1px solid var(--border);border-radius:10px;padding:7px;text-align:center}
  .s-card .lbl{font-size:9px;color:var(--gray-4);text-transform:uppercase}
  .s-card .val{font-size:12px;font-weight:900;color:#fff}
  .val.ok{color:var(--tai)}.val.err{color:var(--xiu)}.val.warn{color:var(--gold)}
  .data-time{font-size:10px;color:var(--gray-4);text-align:center;margin-top:8px;font-family:monospace}
  .data-time.live{color:var(--tai)}.data-time.stale{color:var(--xiu)}
  .btn-game-fallback{display:block;margin-top:8px;text-align:center;background:#2a2a34;color:#fff;text-decoration:none;padding:8px;border-radius:8px;font-size:11px;font-weight:900;text-transform:uppercase}
  @media(min-width:900px){
    body{flex-direction:row}
    #gameWrap{flex:1;height:100vh}
    #predictPanel{flex:0 0 360px;border-top:0;border-left:1px solid var(--border-2);max-height:100vh;overflow-y:auto}
  }
</style>
</head>
<body>
<div id="gameWrap">
  <iframe id="gameFrame" src="${tbl.gameUrl}" allow="autoplay;fullscreen;payment" allowfullscreen></iframe>
  <div id="gameLoading">Đang mở game...</div>
</div>
<div id="predictPanel">
  <div class="nav-tabs">
    <a id="tabMd5" href="/ui/md5" class="${tbl.id === 'md5' ? 'active' : ''}">BÀN MD5</a>
    <a id="tabHu" href="/ui/hu" class="${tbl.id === 'hu' ? 'active' : ''}">BÀN HŨ</a>
  </div>
  <div class="p-head">
    <span>🎯 ${tbl.name}</span>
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
      <div class="dice-row">
        <div class="dice3d" id="d1">${diceFacesHtml()}</div>
        <div class="dice3d" id="d2">${diceFacesHtml()}</div>
        <div class="dice3d" id="d3">${diceFacesHtml()}</div>
      </div>
      <div class="sum" id="prevSum">-- · --</div>
    </div>
  </div>
  <div class="p-status">
    <div class="s-card"><div class="lbl">Chờ kết quả</div><div class="val warn" id="statusVal">⏳ Chờ...</div></div>
    <div class="s-card"><div class="lbl">Kết quả</div><div class="val warn" id="resultVal">chưa có</div></div>
  </div>
  <div class="data-time" id="dataTime">Đang kết nối API...</div>
  <a class="btn-game-fallback" href="${tbl.gameUrl}" target="_blank">🎮 Mở Game Nếu Khung Bị Chặn</a>
</div>
<script>
const TABLE_ID = '${tbl.id}';
const params = new URLSearchParams(location.search);
let token = params.get('token') || localStorage.getItem('zeuss_api_token') || '';
if (params.get('token')) localStorage.setItem('zeuss_api_token', token);
if (token) {
  document.getElementById('tabMd5').href = '/ui/md5?token=' + encodeURIComponent(token);
  document.getElementById('tabHu').href = '/ui/hu?token=' + encodeURIComponent(token);
}

let lastSuccess = 0, lastErr = '';
const $ = id => document.getElementById(id);

function updateTime(){
  const el = $('dataTime');
  if(!lastSuccess){ el.textContent = lastErr ? ('🔴 ' + lastErr) : 'Đang kết nối API...'; el.className = lastErr ? 'data-time stale' : 'data-time'; return; }
  const d = Date.now()-lastSuccess;
  if(d<8000){ el.textContent='🟢 Đã kết nối (' + TABLE_ID.toUpperCase() + ')'; el.className='data-time live'; }
  else if(d<25000){ el.textContent='🟡 Chờ '+Math.round(d/1000)+'s'; el.className='data-time'; }
  else { el.textContent='🔴 Mất kết nối: '+lastErr; el.className='data-time stale'; }
}
setInterval(updateTime, 1000);
$('gameFrame').addEventListener('load',()=>setTimeout(()=>$('gameLoading').classList.add('hide'),300));
setTimeout(()=>$('gameLoading').classList.add('hide'),4000);

function setDiceFace(diceEl, val){
  const v = Math.max(1, Math.min(6, Number(val) || 1));
  // Khớp chính xác góc xoay với 6 mặt: front=1, right=2, back=3, left=4, top=5, bottom=6
  diceEl.className = 'dice3d show-' + v;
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
  setDiceFace($('d1'), p.d1);
  setDiceFace($('d2'), p.d2);
  setDiceFace($('d3'), p.d3);

  const tx=p.tx||'';
  const lbl=tx==='T'?'TÀI':(tx==='X'?'XỈU':'--');
  const cls=tx==='T'?'tx-tai':(tx==='X'?'tx-xiu':'');
  $('prevSum').innerHTML=(p.d1||'-')+'-'+(p.d2||'-')+'-'+(p.d3||'-')+' · <b>'+(p.tong||'--')+'</b> <span class="'+cls+'">'+lbl+'</span>';

  const cq=d.cho_ket_qua||{};
  $('statusVal').textContent=(cq.icon||'⏳')+' '+((cq.trang_thai||'⏳ Chờ...').replace(/^[✅❌⏳]\\s*/,''));
  $('statusVal').className='val '+(cq.icon==='✅'?'ok':(cq.icon==='❌'?'err':'warn'));
  const kq=cq.ket_qua||'';
  if(kq==='T'||kq==='X'){
    $('resultVal').textContent=kq==='T'?'TÀI':'XỈU';
    $('resultVal').className='val '+(kq===cq.du_doan_tx?'ok':'err');
  } else { $('resultVal').textContent='chưa có'; $('resultVal').className='val warn'; }

  lastSuccess=Date.now(); lastErr=''; updateTime();
}

async function fetchPredict(){
  if (!token) {
    lastErr = 'Thiếu ?token=TOKEN';
    updateTime();
    return;
  }
  const ctrl=new AbortController();
  const t=setTimeout(()=>ctrl.abort(),8000);
  try{
    const res=await fetch('/predict/' + TABLE_ID + '?token=' + encodeURIComponent(token) + '&_t=' + Date.now(),{cache:'no-store',signal:ctrl.signal});
    clearTimeout(t);
    const data=await res.json();
    if(!res.ok || !data || !data.success) throw new Error((data&&data.error)||('HTTP '+res.status));
    apply(data);
  }catch(e){
    clearTimeout(t);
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

function diceFacesHtml() {
  const pips = '<div class="pip"></div>'.repeat(9);
  return `
    <div class="face front face-1">${pips}</div>
    <div class="face right face-2">${pips}</div>
    <div class="face back face-3">${pips}</div>
    <div class="face left face-4">${pips}</div>
    <div class="face top face-5">${pips}</div>
    <div class="face bottom face-6">${pips}</div>
  `;
}

/* ============ ADMIN PANEL (/token/zeuss/lc79) ============ */
function adminHtml() {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Admin - Tạo Token API LC79 (MD5 + HŨ)</title>
<style>
  *{box-sizing:border-box;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif}
  body{margin:0;padding:24px;background:#0f172a;color:#e2e8f0}
  .wrap{max-width:900px;margin:0 auto}
  .card{background:#1e293b;border:1px solid #334155;border-radius:12px;padding:20px;margin-bottom:18px}
  h1{margin:0 0 6px;font-size:20px;color:#f87171}
  p.sub{margin:0 0 16px;color:#94a3b8;font-size:13px}
  label{display:block;font-size:13px;color:#cbd5e1;margin:10px 0 4px}
  input,select{width:100%;padding:10px 12px;border-radius:8px;border:1px solid #475569;background:#0f172a;color:#f8fafc;font-size:14px}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px}
  button{margin-top:14px;padding:10px 16px;border:0;border-radius:8px;background:#dc2626;color:#fff;font-weight:600;cursor:pointer;font-size:14px}
  button:hover{background:#b91c1c}
  button.sec{background:#334155;margin-left:8px}
  button.danger{background:#dc2626;padding:6px 10px;font-size:12px;margin:0}
  button.copy{background:#334155;padding:6px 10px;font-size:12px;margin:0 6px 0 0}
  .out{margin-top:14px;padding:12px;border-radius:8px;background:#0f172a;border:1px solid #334155;font-size:13px;word-break:break-all;display:none}
  table{width:100%;border-collapse:collapse;font-size:13px;margin-top:10px}
  th,td{padding:8px;border-bottom:1px solid #334155;text-align:left}
  th{color:#94a3b8;font-weight:600}
  .badge{padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600}
  .ok{background:#065f46;color:#6ee7b7}.exp{background:#7f1d1d;color:#fca5a5}
  code{color:#fde68a}
</style>
</head>
<body>
<div class="wrap">
  <div class="card">
    <h1>Admin Tạo Token - ZEUSS LC79 (MD5 + HŨ)</h1>
    <p class="sub">API: <code>/predict/md5?token=TOKEN</code> · <code>/predict/hu?token=TOKEN</code> · UI: <code>/ui/md5?token=TOKEN</code> · <code>/ui/hu?token=TOKEN</code></p>
    <label>Mật khẩu Admin</label>
    <input id="pass" type="password" placeholder="Nhập ADMIN_PASSWORD">
    <div class="grid">
      <div><label>Ghi chú / Khách</label><input id="note" type="text" placeholder="vd: khach_A"></div>
      <div><label>Giới hạn lượt (0 = vô hạn)</label><input id="limit" type="number" min="0" value="500"></div>
      <div><label>Hết hạn (0 = vĩnh viễn)</label><input id="expVal" type="number" min="0" value="24"></div>
      <div><label>Đơn vị</label>
        <select id="expUnit">
          <option value="60000">Phút</option>
          <option value="3600000" selected>Giờ</option>
          <option value="86400000">Ngày</option>
        </select>
      </div>
    </div>
    <label>Token tùy chỉnh (để trống = tự random)</label>
    <input id="customToken" type="text" placeholder="Để trống để hệ thống tự tạo">
    <button onclick="createToken()">+ Tạo Token</button>
    <button class="sec" onclick="loadTokens()">Tải danh sách</button>
    <div id="out" class="out"></div>
  </div>
  <div class="card">
    <h1 style="font-size:16px">Danh sách Token</h1>
    <div id="listWrap"><p class="sub">Nhập mật khẩu Admin và bấm "Tải danh sách".</p></div>
  </div>
</div>
<script>
const origin = location.origin;
async function createToken(){
  const pass = document.getElementById('pass').value.trim();
  const note = document.getElementById('note').value.trim();
  const limit = Number(document.getElementById('limit').value || 0);
  const expVal = Number(document.getElementById('expVal').value || 0);
  const expUnit = Number(document.getElementById('expUnit').value || 3600000);
  const customToken = document.getElementById('customToken').value.trim();
  const ttlMs = expVal > 0 ? expVal * expUnit : 0;

  const res = await fetch('/token/zeuss/lc79/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin-password': pass },
    body: JSON.stringify({ note, limit, ttlMs, customToken })
  });
  const data = await res.json();
  const out = document.getElementById('out');
  out.style.display = 'block';
  if (!data.ok) { out.innerHTML = '<span style="color:#f87171">Lỗi: ' + (data.error || 'unknown') + '</span>'; return; }
  const t = encodeURIComponent(data.token);
  out.innerHTML =
    '<div><b>Token:</b> <code>' + data.token + '</code></div>' +
    '<div><b>MD5 Predict:</b> <code>' + origin + '/predict/md5?token=' + t + '</code></div>' +
    '<div><b>HŨ Predict:</b> <code>' + origin + '/predict/hu?token=' + t + '</code></div>' +
    '<div><b>MD5 UI:</b> <code>' + origin + '/ui/md5?token=' + t + '</code></div>' +
    '<div><b>HŨ UI:</b> <code>' + origin + '/ui/hu?token=' + t + '</code></div>';
  loadTokens();
}
async function loadTokens(){
  const pass = document.getElementById('pass').value.trim();
  const res = await fetch('/token/zeuss/lc79/list', { headers: { 'x-admin-password': pass } });
  const data = await res.json();
  const wrap = document.getElementById('listWrap');
  if (!data.ok) { wrap.innerHTML = '<p style="color:#f87171">Lỗi: ' + (data.error || 'unknown') + '</p>'; return; }
  const entries = Object.entries(data.tokens || {});
  if (!entries.length) { wrap.innerHTML = '<p class="sub">Chưa có token nào.</p>'; return; }
  let h = '<table><tr><th>Token</th><th>Ghi chú</th><th>Lượt</th><th>Hết hạn</th><th>Trạng thái</th><th></th></tr>';
  const now = Date.now();
  for (const [k, r] of entries) {
    const bad = r.revoked || (r.expiresAt && now > r.expiresAt) || (r.limit > 0 && r.used >= r.limit);
    const st = r.revoked ? 'Thu hồi' : (r.expiresAt && now > r.expiresAt) ? 'Hết hạn' : (r.limit > 0 && r.used >= r.limit) ? 'Hết lượt' : 'Hoạt động';
    h += '<tr><td><code>' + k + '</code></td><td>' + (r.note||'-') + '</td><td>' + (r.used||0) + ' / ' + (r.limit||'∞') + '</td>' +
         '<td>' + (r.expiresAt ? new Date(r.expiresAt).toLocaleString('vi-VN') : 'Vĩnh viễn') + '</td>' +
         '<td><span class="badge ' + (bad?'exp':'ok') + '">' + st + '</span></td>' +
         '<td><button class="copy" onclick="navigator.clipboard.writeText(\\'' + k + '\\')">Copy</button>' +
         '<button class="danger" onclick="delToken(\\'' + k + '\\')">Xóa</button></td></tr>';
  }
  wrap.innerHTML = h + '</table>';
}
async function delToken(token){
  const pass = document.getElementById('pass').value.trim();
  await fetch('/token/zeuss/lc79/delete?token=' + encodeURIComponent(token), {
    method: 'DELETE',
    headers: { 'x-admin-password': pass }
  });
  loadTokens();
}
</script>
</body>
</html>`;
}

/* ============ PREDICT HANDLER ============ */
async function handlePredict(tbl, env, ctx, force) {
  await loadKvTable(tbl, env);
  const mem = memByTable[tbl.id];
  const raw = await fetchUpstream(tbl, force);
  const sessions = parseSessions(raw);
  if (sessions.length) mergeSessions(tbl, sessions);
  else if (mem.history.length < 30) { mergeSessions(tbl, generateDemoRecords(120)); mem.offlineMode = true; }
  settlePending(tbl);

  const latest = mem.history[0] || null;
  const records = mem.history.slice().reverse();
  const n = records.length;
  if (n < 30) return json({ success: false, error: 'du lieu qua it (<30 phien)', table: tbl.id, n }, 503);

  const { strategies, accs } = walkForward(records);
  const { weights, rates } = computeAdaptiveWeights(accs);
  const ens = new WeightedEnsemble(weights, strategies);
  for (const rec of records) ens.update(rec.tx, rec);
  const pred = ens.predict();

  const nextPhien = latest ? String(Number(latest.phien) + 1) : '1';
  const du_doan = pred.side === TAI ? 'TÀI' : 'XỈU';
  const du_doan_tx = pred.side === TAI ? 'T' : 'X';

  if (!mem.pending || String(mem.pending.phien) !== nextPhien) {
    mem.pending = {
      phien: nextPhien, du_doan, du_doan_tx,
      tin_cay: Math.round(pred.conf * 100),
      trang_thai: '⏳ CHỜ KẾT QUẢ', icon: '⏳', ket_qua_tx: null,
    };
  }

  const perStrategy = ens.strategies.map(s => {
    const p = s.predict();
    return { name: s.name, side: p.side, conf: round4(p.prob), weight: round4(weights[s.name] || 0), acc: round4(rates[s.name] || 0) };
  });

  await saveKvTable(tbl, env, ctx);
  return json({
    success: true,
    table: tbl.id,
    table_name: tbl.name,
    algo: 'ensemble-v3-16strat',
    offline_mode: mem.offlineMode,
    phien_next: nextPhien,
    phien_truoc: latest ? {
      phien: latest.phien, d1: latest.d1, d2: latest.d2, d3: latest.d3,
      tong: latest.tong, tx: txShort(latest.tx), chan_le: latest.chan_le,
    } : null,
    lichsu_: mem.history.map(x => txShort(x.tx)).join(''),
    du_doan, du_doan_tx,
    tin_cay: Math.round(pred.conf * 100),
    n_input: n,
    n_backtest: Math.min(400, Math.max(0, n - 30)),
    weights: objRound(weights, 4),
    strategy_accuracy: objRound(rates, 4),
    per_strategy: perStrategy,
    cho_ket_qua: {
      icon: mem.pending.icon, trang_thai: mem.pending.trang_thai,
      phien: mem.pending.phien, du_doan: mem.pending.du_doan, ket_qua: mem.pending.ket_qua_tx,
    },
    lich_su_doi_soat: mem.doiSoat.slice(0, 20),
    tong_ket_doi_soat: {
      tong: mem.doiSoat.length,
      dung: mem.doiSoat.filter(x => x.dung).length,
      sai: mem.doiSoat.filter(x => !x.dung).length,
      ty_le: mem.doiSoat.length ? Math.round((mem.doiSoat.filter(x => x.dung).length / mem.doiSoat.length) * 100) : 0,
    },
  });
}

/* ============ MAIN ROUTER ============ */
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors() });

    const { pathname, token } = parsePathAndToken(url, request);

    // Trang chủ
    if (pathname === '/') {
      return json({
        ok: true,
        owner: '@cskhzeuss9',
        algo: 'ensemble-v3-16strat',
        services: ['md5', 'hu'],
        routes: {
          predict_md5: '/predict/md5?token=TOKEN',
          predict_hu: '/predict/hu?token=TOKEN',
          ui_md5: '/ui/md5?token=TOKEN',
          ui_hu: '/ui/hu?token=TOKEN',
          history_md5: '/history/md5?token=TOKEN',
          history_hu: '/history/hu?token=TOKEN',
          token_admin: '/token/zeuss/lc79',
        },
        message: 'Vui lòng xác minh token để truy cập!',
      });
    }

    // Admin panel tạo token: /token/zeuss/lc79
    if (pathname === '/token/zeuss/lc79') {
      return html(adminHtml());
    }
    if (pathname.startsWith('/token/zeuss/lc79/')) {
      const adminPass = getAdminPass(env);
      const given = (request.headers.get('x-admin-password') || url.searchParams.get('admin_pass') || '').trim();
      if (!given || given !== adminPass) return json({ ok: false, error: 'Sai mật khẩu admin!' }, 401);
      await hydrateTokens(env);

      if (pathname === '/token/zeuss/lc79/list' && request.method === 'GET') {
        return json({ ok: true, kv_bound: !!getKv(env), tokens: tokenState.tokens });
      }
      if (pathname === '/token/zeuss/lc79/create' && request.method === 'POST') {
        let body = {};
        try { body = await request.json(); } catch (_) {}
        const newToken = (body.customToken || '').trim() || genToken('ZEUSS_');
        const now = Date.now();
        const rec = {
          note: String(body.note || '').slice(0, 80),
          limit: Math.max(0, Number(body.limit || 0)),
          used: 0,
          createdAt: now,
          expiresAt: Number(body.ttlMs || 0) > 0 ? now + Number(body.ttlMs) : 0,
          lastUsedAt: 0,
          revoked: false,
        };
        tokenState.tokens[newToken] = rec;
        tokenState.dirty = true;
        await flushTokens(env, true);
        return json({ ok: true, token: newToken, record: rec });
      }
      if (pathname === '/token/zeuss/lc79/delete' && request.method === 'DELETE') {
        const t = (url.searchParams.get('token') || '').trim();
        if (t && tokenState.tokens[t]) {
          delete tokenState.tokens[t];
          tokenState.dirty = true;
          await flushTokens(env, true);
          return json({ ok: true, deleted: t });
        }
        return json({ ok: false, error: 'Không tìm thấy token' }, 404);
      }
      return json({ ok: false, error: 'Not Found' }, 404);
    }

    // UI (xúc xắc 3D màu đỏ đồng bộ lịch sử)
    if (pathname === '/ui/md5') return html(buildUIHtml(TABLES.md5));
    if (pathname === '/ui/hu')  return html(buildUIHtml(TABLES.hu));

    // Các route API đều yêu cầu token
    const force = url.searchParams.get('force') === '1';
    const protectedCheck = ['/predict/md5', '/predict/hu', '/history/md5', '/history/hu', '/doisoat/md5', '/doisoat/hu', '/health'];
    if (protectedCheck.includes(pathname)) {
      const auth = await verifyToken(token, env, ctx);
      if (!auth.ok) return json({ success: false, ok: false, error: auth.error }, auth.status);
    }

    if (pathname === '/predict/md5') return handlePredict(TABLES.md5, env, ctx, force);
    if (pathname === '/predict/hu')  return handlePredict(TABLES.hu, env, ctx, force);

    if (pathname === '/history/md5' || pathname === '/history/hu') {
      const tbl = pathname.endsWith('/md5') ? TABLES.md5 : TABLES.hu;
      await loadKvTable(tbl, env);
      const raw = await fetchUpstream(tbl, force);
      mergeSessions(tbl, parseSessions(raw));
      const mem = memByTable[tbl.id];
      return json({
        success: true, table: tbl.id, total: mem.history.length,
        history: mem.history.slice(0, 50).map(x => ({
          phien: x.phien, d1: x.d1, d2: x.d2, d3: x.d3, tong: x.tong,
          tx: txShort(x.tx), chan_le: x.chan_le,
        })),
      });
    }

    if (pathname === '/doisoat/md5' || pathname === '/doisoat/hu') {
      const tbl = pathname.endsWith('/md5') ? TABLES.md5 : TABLES.hu;
      await loadKvTable(tbl, env);
      const mem = memByTable[tbl.id];
      return json({
        success: true, table: tbl.id, total: mem.doiSoat.length,
        tong_ket: {
          dung: mem.doiSoat.filter(x => x.dung).length,
          sai: mem.doiSoat.filter(x => !x.dung).length,
          ty_le: mem.doiSoat.length ? Math.round((mem.doiSoat.filter(x => x.dung).length / mem.doiSoat.length) * 100) : 0,
        },
        list: mem.doiSoat,
      });
    }

    if (pathname === '/health') {
      return json({
        status: 'ok', algo: 'ensemble-v3-16strat',
        md5: { history: memByTable.md5.history.length, offline_mode: memByTable.md5.offlineMode, err: memByTable.md5.lastErr },
        hu:  { history: memByTable.hu.history.length,  offline_mode: memByTable.hu.offlineMode,  err: memByTable.hu.lastErr },
      });
    }

    return json({ success: false, error: 'Not Found' }, 404);
  },
};
