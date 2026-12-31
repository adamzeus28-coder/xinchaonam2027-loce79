/**
 * ZEUSS TAIXIU ENSEMBLE v10 · Cloudflare Worker (ORACLE-ULTRA + HŨ + Token Auth)
 * - MD5: ORACLE-ULTRA 8-tier (freq/mark1/mark2/streak/gap + dynamic ensemble + meta-controller)
 * - HŨ : 16 strategies gốc (weighted ensemble)
 * Owner: @cskhzeuss9
 *
 * Routes:
 *   /ui/md5, /ui/hu, /ui/vinhvien   (cần token)
 *   /predict/md5, /predict/hu       (cần token)
 *   /history/md5, /history/hu       (cần token)
 *   /doisoat/md5, /doisoat/hu       (cần token)
 *   /health                          (cần token)
 *   /token/zeuss/lc79               (admin panel — không cần token)
 */

const TABLES = {
  md5: {
    id: 'md5', name: 'TÀI XỈU MD5',
    base: 'https://wtxmd52.tele68.com/v1/txmd5/sessions',
    at: '925d326ab77116c2a46aa6dcce315fc5',
    jwt: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJjb2RlIjowLCJtZXNzYWdlIjoiU3VjZXNzIiwibmlja05hbWUiOiJraW1kYXllIiwiYWNjZXNzVG9rZW4iOiI5MjVkMzI2YWI3NzExNmMyYTQ2YWE2ZGNjZTMxNWZjNSIsImlzTG9naW4iOnRydWUsIm1vbmV5IjowLCJpZCI6Ijg3NzQ1MTAiLCJ1c2VybmFtZSI6ImtpbW5ldHZjIiwiaWF0IjoxNzk4NDMyMzEwLCJleHAiOjE3OTg0NjExMTB9.xnhDFJUdCqDmzIHJZLjmghFylZA-EDtv9tZXaI05vhQ',
    historyKey: 'tx:md5_history_v10',
    doiSoatKey: 'tx:md5_doisoat_v10',
    pendingKey: 'tx:md5_pending_v10',
    gameUrl: 'https://play.lc79.cool',
  },
  hu: {
    id: 'hu', name: 'TÀI XỈU HŨ',
    base: 'https://wtx.tele68.com/v1/tx/sessions',
    at: '6487000255125a53a4053a09e0e6060a',
    jwt: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJjb2RlIjowLCJtZXNzYWdlIjoiU3VjY2VzcyIsIm5pY2tOYW1lIjoia2ltZGF5ZSIsImFjY2Vzc1Rva2VuIjoiNjQ4NzAwMDI1NTEyNWE1M2E0MDUzYTA5ZTBlNjA2MGEiLCJpc0xvZ2luIjp0cnVlLCJtb25leSI6MCwiaWQiOiI4Nzc0NTEwIiwidXNlcm5hbWUiOiJraW1uZXR2YyIsImlhdCI6MTc5ODQ1Nzk2OSwiZXhwIjoxNzk4NDg2NzY5fQ.k3TBE73vW96M9MgXtvSmiM3-txFtDCQeNb0GKn4c7YQ',
    historyKey: 'tx:hu_history_v10',
    doiSoatKey: 'tx:hu_doisoat_v10',
    pendingKey: 'tx:hu_pending_v10',
    gameUrl: 'https://play.lc79.cool',
  },
};

const HISTORY_MAX = 500;
const DOI_SOAT_MAX = 50;
const KV_TOKENS_KEY = 'tx:lc79_tokens_v8';
const TAI = 'TAI', XIU = 'XIU';

const memByTable = {
  md5: { history: [], doiSoat: [], pending: null, loaded: false, cache: { t: 0, data: null }, lastErr: null, offlineMode: false, lastLatencyMs: 0 },
  hu:  { history: [], doiSoat: [], pending: null, loaded: false, cache: { t: 0, data: null }, lastErr: null, offlineMode: false, lastLatencyMs: 0 },
};
const tokenState = { tokens: {}, hydrated: false, dirty: false, lastFlushAt: 0 };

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
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors() },
  });
}
function html(body, status = 200) {
  return new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...cors() } });
}
function getKv(env) { return (env && (env.TX_KV || env.KEYS_KV || env.ZEUSS_KV)) || null; }
function getAdminPass(env) { return (env && (env.ADMIN_PASSWORD || env.ADMIN_KEY)) || 'memayngonlam@123'; }
function txShort(tx) { return tx === TAI ? 'T' : (tx === XIU ? 'X' : ''); }
function round4(n) { return Math.round(n * 10000) / 10000; }
function objRound(obj, digits) {
  const out = {}; const f = Math.pow(10, digits);
  for (const [k, v] of Object.entries(obj)) out[k] = Math.round(v * f) / f;
  return out;
}
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

/* ============ TOKEN STORE (giữ nguyên) ============ */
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
    tokenState.dirty = false; tokenState.lastFlushAt = Date.now();
  } catch (_) {}
}
function genToken(prefix = 'ZEUSS_') {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789';
  const buf = new Uint8Array(20); crypto.getRandomValues(buf);
  let out = prefix;
  for (let i = 0; i < buf.length; i++) out += chars[buf[i] % chars.length];
  return out;
}
function parsePathAndToken(url, request) {
  let pathname = url.pathname.replace(/\/+$/, '') || '/';
  let token = '';
  const m = pathname.match(/^(.*)\/token=([^/]+)$/i);
  if (m) { pathname = m[1] || '/'; token = decodeURIComponent(m[2]).trim(); }
  else {
    token = (url.searchParams.get('token') || request.headers.get('x-api-token') || request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || '').trim();
  }
  return { pathname, token };
}
function isScopeAllowed(scope, pathname) {
  const sc = scope || 'full_api';
  if (sc === 'full_api') return true;
  if (sc === 'predict_hu') return pathname === '/predict/hu';
  if (sc === 'predict_md5') return pathname === '/predict/md5';
  if (sc === 'ui_md5') return pathname === '/ui/md5' || pathname === '/predict/md5';
  if (sc === 'ui_hu') return pathname === '/ui/hu' || pathname === '/predict/hu';
  if (sc === 'ui_vinhvien') return pathname === '/ui/vinhvien' || pathname === '/predict/md5' || pathname === '/predict/hu';
  if (sc === 'full_predict') return pathname === '/predict/md5' || pathname === '/predict/hu';
  if (sc === 'full_ui') return pathname === '/ui/md5' || pathname === '/ui/hu' || pathname === '/ui/vinhvien' || pathname === '/predict/md5' || pathname === '/predict/hu';
  return false;
}
async function hashDeviceId(raw) {
  const data = new TextEncoder().encode(raw);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 24);
}
async function getDeviceFingerprint(request, url) {
  const explicit = (request.headers.get('x-device-id') || url.searchParams.get('device_id') || '').trim();
  if (explicit) return 'dev:' + explicit.slice(0, 80);
  const ip = (request.headers.get('cf-connecting-ip') || '').trim();
  const ua = (request.headers.get('user-agent') || '').trim();
  return 'fp:' + await hashDeviceId((ip || 'noip') + '|' + (ua || 'noua'));
}
async function verifyToken(token, env, ctx, pathname = '', request = null, url = null) {
  if (!token) return { ok: false, status: 401, error: 'Thiếu token! Vui lòng truy cập kèm ?token=YOUR_TOKEN' };
  const kv = getKv(env);
  if (kv) {
    try {
      const saved = await kv.get(KV_TOKENS_KEY, { type: 'json' });
      if (saved && typeof saved === 'object') { tokenState.tokens = saved; tokenState.hydrated = true; }
    } catch (_) {}
  } else await hydrateTokens(env);
  const rec = tokenState.tokens[token];
  const now = Date.now();
  if (!rec) return { ok: false, status: 403, error: 'Token không hợp lệ!' };
  if (rec.revoked) return { ok: false, status: 403, error: 'Token đã bị thu hồi!' };
  if (rec.expiresAt && now > rec.expiresAt) return { ok: false, status: 403, error: 'Token đã hết hạn!' };
  if (!isScopeAllowed(rec.scope, pathname)) return { ok: false, status: 403, error: 'Token không có quyền truy cập ' + pathname + ' (scope: ' + (rec.scope || 'full_api') + ')!' };
  const maxDevices = Number(rec.maxDevices || 0);
  if (maxDevices > 0 && request && url) {
    if (!Array.isArray(rec.devices)) rec.devices = [];
    const devFp = await getDeviceFingerprint(request, url);
    if (!rec.devices.includes(devFp)) {
      if (rec.devices.length >= maxDevices) return { ok: false, status: 403, error: 'Token đã đạt giới hạn thiết bị (' + rec.devices.length + '/' + maxDevices + ')!' };
      rec.devices.push(devFp); rec.lastUsedAt = now; tokenState.dirty = true; await flushTokens(env, true);
    }
  }
  if (!pathname.startsWith('/ui/')) rec.used = (rec.used || 0) + 1;
  rec.lastUsedAt = now; tokenState.dirty = true;
  if (now - tokenState.lastFlushAt > 5000) {
    const p = flushTokens(env, true);
    if (ctx?.waitUntil) ctx.waitUntil(p);
  }
  return { ok: true, rec };
}

/* =====================================================================
   ORACLE-ULTRA — THUẬT TOÁN MD5 (8 TẦNG)
   ===================================================================== */
class OracleUltra {
  constructor() {
    // Tầng 1
    this.seq = [];
    this.trans1 = { T: { T: 0, X: 0 }, X: { T: 0, X: 0 } };
    this.trans2 = new Map();
    // Tầng 4
    this.models = ['freq', 'mark1', 'mark2', 'streak', 'gap'];
    this.emaErr = { freq: 0.5, mark1: 0.5, mark2: 0.5, streak: 0.5, gap: 0.5 };
    this.emaAlpha = 0.2;
    // Tầng 6
    this.regimeScore = 0;
    this.lossStreak = 0;
    this.pending = null;
    // Tầng 8
    this.winWindow = [];
    this.windowSize = 200;
    this.mode = 'WARMUP';
    this.lastDeepAnalyze = null;
  }

  /* ---- Tầng 0: nạp ---- */
  ingest(records) {
    this.seq = records.map(r => r.tx === TAI ? 'T' : 'X');
  }

  /* ---- Tầng 1: đo lường ---- */
  measure() {
    const n = this.seq.length;
    if (n < 2) return null;

    const countT = this.seq.filter(c => c === 'T').length;
    const freqT = countT / n;
    const pT = freqT, pX = 1 - freqT;
    let H = 0;
    if (pT > 0 && pT < 1) H = -(pT * Math.log2(pT) + pX * Math.log2(pX));

    const last = this.seq[n - 1];
    let curStreak = 1;
    for (let i = n - 2; i >= 0 && this.seq[i] === last; i--) curStreak++;

    let maxStreak = 0, cur = 1;
    for (let i = 1; i < n; i++) {
      if (this.seq[i] === this.seq[i - 1]) cur++;
      else { if (cur > maxStreak) maxStreak = cur; cur = 1; }
    }
    if (cur > maxStreak) maxStreak = cur;

    // Run distribution per side
    const runDistBySide = { T: {}, X: {} };
    let i = 0;
    while (i < n) {
      const s = this.seq[i];
      let j = i;
      while (j < n && this.seq[j] === s) j++;
      const len = j - i;
      runDistBySide[s][len] = (runDistBySide[s][len] || 0) + 1;
      i = j;
    }

    // Gap distribution per side
    const gapDistBySide = { T: {}, X: {} };
    let lastPos = { T: -1, X: -1 };
    for (let k = 0; k < n; k++) {
      const s = this.seq[k];
      if (lastPos[s] >= 0) {
        const gap = k - lastPos[s];
        gapDistBySide[s][gap] = (gapDistBySide[s][gap] || 0) + 1;
      }
      lastPos[s] = k;
    }

    // Gap current
    const gapCurrent = { T: n, X: n };
    for (let k = n - 1; k >= 0; k--) {
      if (this.seq[k] === 'T' && gapCurrent.T === n) gapCurrent.T = n - 1 - k;
      if (this.seq[k] === 'X' && gapCurrent.X === n) gapCurrent.X = n - 1 - k;
      if (gapCurrent.T !== n && gapCurrent.X !== n) break;
    }

    // P1 transitions
    this.trans1 = { T: { T: 0, X: 0 }, X: { T: 0, X: 0 } };
    for (let k = 1; k < n; k++) this.trans1[this.seq[k - 1]][this.seq[k]]++;
    const P1 = (a, b) => {
      const total = this.trans1[a].T + this.trans1[a].X;
      return (this.trans1[a][b] + 1) / (total + 2);
    };

    // P2 transitions
    this.trans2 = new Map();
    for (let k = 2; k < n; k++) {
      const key = this.seq[k - 2] + this.seq[k - 1];
      if (!this.trans2.has(key)) this.trans2.set(key, { T: 0, X: 0 });
      this.trans2.get(key)[this.seq[k]]++;
    }
    const P2 = (ab, c) => {
      const counts = this.trans2.get(ab) || { T: 0, X: 0 };
      const total = counts.T + counts.X;
      return (counts[c] + 1) / (total + 2);
    };

    return { n, freqT, H, curStreak, maxStreak, last, gapCurrent, P1, P2, runDistBySide, gapDistBySide };
  }

  _normalCDF(x) {
    const sign = x < 0 ? -1 : 1;
    const ax = Math.abs(x);
    const t = 1 / (1 + 0.3275911 * ax);
    const y = 1 - (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t) * Math.exp(-ax * ax);
    return 0.5 * (1 + sign * y);
  }

  /* ---- Tầng 2: phát hiện thiên lệch ---- */
  detectBias(m) {
    const { n, freqT } = m;
    const se = Math.sqrt(0.25 / n);
    const z = (freqT - 0.5) / se;

    const pT_T = m.P1('T', 'T');
    const pT_X = m.P1('X', 'T');
    const totalTT = this.trans1.T.T + this.trans1.T.X;
    const totalXT = this.trans1.X.T + this.trans1.X.X;
    const pooled = (totalTT + totalXT) > 0 ? (this.trans1.T.T + this.trans1.X.T) / (totalTT + totalXT) : 0.5;
    const sePool = (totalTT > 0 && totalXT > 0) ? Math.sqrt(pooled * (1 - pooled) * (1 / totalTT + 1 / totalXT)) : 0.1;
    const zMarkov = sePool > 0 ? (pT_T - pT_X) / sePool : 0;
    const pMarkov = 2 * (1 - this._normalCDF(Math.abs(zMarkov)));
    const pFreq = 2 * (1 - this._normalCDF(Math.abs(z)));
    const structured = (Math.abs(z) >= 1.96) || (pMarkov < 0.05);
    return { z: round4(z), pFreq: round4(pFreq), zMarkov: round4(zMarkov), pMarkov: round4(pMarkov), structured };
  }

  /* ---- Tầng 3: 5 mô hình ---- */
  predictModels(m) {
    const { n, freqT, curStreak, last, runDistBySide, gapDistBySide, gapCurrent, P1, P2 } = m;

    // 1. freq
    const p_freq = freqT;

    // 2. mark1
    const p_mark1 = P1(last, 'T');

    // 3. mark2
    const last2 = n >= 2 ? this.seq[n - 2] + this.seq[n - 1] : null;
    const p_mark2 = last2 ? P2(last2, 'T') : 0.5;

    // 4. streak
    const dist = runDistBySide[last];
    let atLeastL = 0, atLeastLPlus1 = 0;
    for (const [lenStr, cnt] of Object.entries(dist)) {
      const len = Number(lenStr);
      if (len >= curStreak) atLeastL += cnt;
      if (len >= curStreak + 1) atLeastLPlus1 += cnt;
    }
    const pRunContinue = atLeastL > 0 ? atLeastLPlus1 / atLeastL : 0.5;
    const p_streak = last === 'T' ? (1 - pRunContinue) : pRunContinue;

    // 5. gap
    const other = last === 'T' ? 'X' : 'T';
    const otherGapDist = gapDistBySide[other];
    const totalGaps = Object.values(otherGapDist).reduce((a, b) => a + b, 0);
    const curOtherGap = gapCurrent[other];
    let atLeastGap = 0;
    for (const [gapStr, cnt] of Object.entries(otherGapDist)) {
      if (Number(gapStr) >= curOtherGap) atLeastGap += cnt;
    }
    const pGapAtLeast = totalGaps > 0 ? atLeastGap / totalGaps : 0.5;
    const p_gap = other === 'T' ? (1 - pGapAtLeast) : pGapAtLeast;

    return {
      freq: { pTai: p_freq, pXiu: 1 - p_freq },
      mark1: { pTai: p_mark1, pXiu: 1 - p_mark1 },
      mark2: { pTai: p_mark2, pXiu: 1 - p_mark2 },
      streak: { pTai: p_streak, pXiu: 1 - p_streak },
      gap: { pTai: p_gap, pXiu: 1 - p_gap },
    };
  }

  /* ---- Tầng 4: dynamic ensemble ---- */
  ensemble(models) {
    const weights = {};
    let sum = 0;
    for (const name of this.models) {
      const w = 1 / (this.emaErr[name] + 0.05);
      weights[name] = w; sum += w;
    }
    for (const name of this.models) weights[name] /= sum;
    let pT = 0;
    for (const name of this.models) pT += weights[name] * models[name].pTai;
    return { pT, weights };
  }

  /* ---- Tầng 5: verdict ---- */
  verdict(pT, models) {
    const pX = 1 - pT;
    const pick = pT >= pX ? 'T' : 'X';
    const pTaiVals = this.models.map(m => models[m].pTai);
    const agree = 1 - (Math.max(...pTaiVals) - Math.min(...pTaiVals));
    const conf = Math.abs(pT - 0.5) * 2 * (0.5 + 0.5 * agree);
    let level, levelIcon;
    if (conf < 0.10) { level = 'KHONG_CHAC'; levelIcon = '🔴'; }
    else if (conf < 0.25) { level = 'YEU'; levelIcon = '🟠'; }
    else if (conf < 0.50) { level = 'TRUNG_BINH'; levelIcon = '🟡'; }
    else { level = 'MANH'; levelIcon = '🟢'; }
    return { pick, conf: round4(conf), agree: round4(agree), level, levelIcon };
  }

  /* ---- Tầng 6: self-correct sau mỗi phiên ---- */
  learnActual(actualTx) {
    if (!this.pending) return null;
    const pred = this.pending;
    const win = pred.pick === actualTx;

    for (const name of this.models) {
      const modelPred = pred.models && pred.models[name] ? pred.models[name].pTai : 0.5;
      const actualVal = actualTx === 'T' ? 1 : 0;
      const err = Math.abs(modelPred - actualVal);
      this.emaErr[name] = this.emaAlpha * err + (1 - this.emaAlpha) * this.emaErr[name];
    }

    this.winWindow.push(win ? 1 : 0);
    if (this.winWindow.length > this.windowSize) this.winWindow.shift();

    if (win) {
      this.lossStreak = 0;
      this.regimeScore = Math.max(0, this.regimeScore - 0.02);
    } else {
      this.lossStreak++;
      if (this.lossStreak >= 3) this.regimeScore += 0.2;
    }

    if (this.regimeScore > 0.5) {
      this.emaErr.mark1 = Math.min(1, this.emaErr.mark1 + 0.05);
      this.emaErr.mark2 = Math.min(1, this.emaErr.mark2 + 0.05);
    }

    let deepAnalyze = null;
    if (!win) deepAnalyze = this.deepAnalyze(actualTx, pred);
    this.pending = null;
    return { win, lossStreak: this.lossStreak, regimeScore: round4(this.regimeScore), deepAnalyze };
  }

  /* ---- Tầng 7: deep analyze khi thua ---- */
  deepAnalyze(actualTx, pred) {
    const m = this.measure();
    const bias = this.detectBias(m);
    const wrWindow = this.winWindow.length >= 10 ? this.winWindow.reduce((a, b) => a + b, 0) / this.winWindow.length : 0;
    const report = {
      loss: true, n: m.n, H: round4(m.H), freq_T: round4(m.freqT),
      bias, current_streak: m.curStreak,
      model_recent_err: objRound(this.emaErr, 4),
      regime_score: round4(this.regimeScore),
      winrate_window: round4(wrWindow),
    };
    let action;
    if (!bias.structured && m.H > 0.95) action = 'DỮ LIỆU NGẪU NHIÊN — ưu tiên abstain';
    else if (this.regimeScore > 0.5) action = 'NGHI REGIME SHIFT — reset Markov';
    else if (this.lossStreak >= 3) action = 'THUA LIÊN TIẾP — chế độ THẬN TRỌNG';
    else action = 'Tiếp tục bình thường';
    return { report, action };
  }

  /* ---- Tầng 8: meta-controller ---- */
  metaController(m, verdict) {
    const n = m.n;
    const wr = this.winWindow.length >= 10 ? this.winWindow.reduce((a, b) => a + b, 0) / this.winWindow.length : 0;
    let mode, stake, allowed;
    if (n < 10) { mode = 'WARMUP'; stake = 1.0; allowed = true; }
    else if (wr >= 0.65) { mode = 'NORMAL'; stake = 1.0; allowed = true; }
    else if (wr >= 0.55) { mode = 'CAUTIOUS'; stake = 0.5; allowed = verdict.level === 'TRUNG_BINH' || verdict.level === 'MANH'; }
    else {
      mode = 'DEFENSIVE'; stake = 0.0;
      const bias = this.detectBias(m);
      allowed = verdict.level === 'MANH' && bias.structured;
    }
    this.mode = mode;
    return { mode, stake, wr: round4(wr), allowed };
  }

  /* ---- Run toàn bộ 8 tầng ---- */
  analyze(records) {
    if (!records || records.length < 10) return { ok: false, error: 'cần tối thiểu 10 phiên', n: records ? records.length : 0 };
    this.ingest(records);
    const m = this.measure();
    if (!m) return { ok: false, error: 'không đủ dữ liệu đo lường' };
    const bias = this.detectBias(m);
    const models = this.predictModels(m);
    const { pT, weights } = this.ensemble(models);
    const v = this.verdict(pT, models);
    const meta = this.metaController(m, v);

    this.pending = { pick: v.pick, pT, models, conf: v.conf, phien: null };

    return {
      ok: true, n: m.n,
      measure: {
        freq_T: round4(m.freqT), H: round4(m.H),
        cur_streak: m.curStreak, max_streak: m.maxStreak,
        gap_current: m.gapCurrent,
        P1: {
          TT: round4(m.P1('T', 'T')), TX: round4(m.P1('T', 'X')),
          XT: round4(m.P1('X', 'T')), XX: round4(m.P1('X', 'X')),
        },
      },
      bias,
      models: objRound({
        freq: models.freq.pTai, mark1: models.mark1.pTai,
        mark2: models.mark2.pTai, streak: models.streak.pTai, gap: models.gap.pTai,
      }, 4),
      ensemble: { pT: round4(pT), pX: round4(1 - pT), weights: objRound(weights, 4), emaErr: objRound(this.emaErr, 4) },
      verdict: v,
      meta: { mode: meta.mode, stake: meta.stake, winrate_window: meta.wr, allowed: meta.allowed },
      selfCorrect: { regimeScore: round4(this.regimeScore), lossStreak: this.lossStreak },
      lastDeepAnalyze: this.lastDeepAnalyze,
    };
  }
}

/* Store ORACLE-ULTRA instances per table */
const oracleStore = { md5: null };
function getOracle(tableId) {
  if (tableId !== 'md5') return null;
  if (!oracleStore.md5) oracleStore.md5 = new OracleUltra();
  return oracleStore.md5;
}

/* =====================================================================
   HŨ — 16 STRATEGIES GỐC (giữ nguyên)
   ===================================================================== */
class Strategy {
  constructor(name) { this.name = name; }
  update(side, rec) {}
  predict() { return { side: TAI, prob: 0.5, weight: 1 }; }
}
class BayesianMarkov extends Strategy {
  constructor(order, prior = 1) { super('bayes_markov' + order); this.order = order; this.prior = prior; this.hist = []; this.table = new Map(); }
  update(side) {
    if (this.hist.length === this.order) {
      const k = this.hist.join('|');
      if (!this.table.has(k)) this.table.set(k, { T: 0, X: 0 });
      const c = this.table.get(k);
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
    return pTai >= 0.5 ? { side: TAI, prob: pTai, weight: total >= 4 ? 1.2 : 0.7 } : { side: XIU, prob: 1 - pTai, weight: total >= 4 ? 1.2 : 0.7 };
  }
}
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
class EmaStrategy extends Strategy {
  constructor(alpha = 0.28) { super('ema'); this.alpha = alpha; this.ema = 0; }
  update(side) { this.ema = this.alpha * (side === TAI ? 1 : -1) + (1 - this.alpha) * this.ema; }
  predict() {
    if (Math.abs(this.ema) < 0.05) return { side: TAI, prob: 0.5, weight: 0.7 };
    return { side: this.ema > 0 ? TAI : XIU, prob: clamp(0.5 + Math.abs(this.ema) * 0.4, 0.5, 0.82), weight: 1.0 };
  }
}
class PatternStrategy extends Strategy {
  constructor(depth = 4) { super('pattern' + depth); this.depth = depth; this.hist = []; this.table = new Map(); }
  update(side) {
    this.hist.push(side === TAI ? 'T' : 'X');
    if (this.hist.length > this.depth + 1) this.hist.shift();
    if (this.hist.length === this.depth + 1) {
      const k = this.hist.slice(0, this.depth).join('|');
      if (!this.table.has(k)) this.table.set(k, { T: 0, X: 0 });
      const c = this.table.get(k);
      if (this.hist[this.depth] === 'T') c.T++; else c.X++;
    }
  }
  predict() {
    if (this.hist.length < this.depth) return { side: TAI, prob: 0.5, weight: 0.6 };
    const c = this.table.get(this.hist.slice(-this.depth).join('|')) || { T: 0, X: 0 };
    const total = c.T + c.X;
    if (total < 2) return { side: TAI, prob: 0.5, weight: 0.6 };
    const pTai = (c.T + 0.5) / (total + 1);
    return pTai >= 0.5 ? { side: TAI, prob: pTai, weight: 1.25 } : { side: XIU, prob: 1 - pTai, weight: 1.25 };
  }
}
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
    if (curGap >= avgGap - 1 && curGap <= avgGap + 1) return { side: last === 'T' ? XIU : TAI, prob: 0.59, weight: 1.3 };
    if (curGap < avgGap - 1) return { side: last === 'T' ? TAI : XIU, prob: 0.55, weight: 1.0 };
    return { side: last === 'T' ? XIU : TAI, prob: 0.54, weight: 0.85 };
  }
}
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
class AltBridgeStrategy extends Strategy {
  constructor() { super('bridge_1_1'); this.seq = []; }
  update(side) { this.seq.push(side === TAI ? 'T' : 'X'); if (this.seq.length > 20) this.seq.shift(); }
  predict() {
    const n = this.seq.length;
    if (n < 4) return { side: TAI, prob: 0.5, weight: 0.5 };
    let alt = 0;
    for (let i = n - 1; i > 0; i--) { if (this.seq[i] !== this.seq[i - 1]) alt++; else break; }
    const last = this.seq[n - 1];
    if (alt >= 3) return { side: last === 'T' ? XIU : TAI, prob: clamp(0.56 + alt * 0.03, 0.56, 0.74), weight: 1.45 };
    return { side: TAI, prob: 0.5, weight: 0.5 };
  }
}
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
class DiceSumMomentum extends Strategy {
  constructor() { super('dice_momentum'); this.tongs = []; }
  update(side, rec) { if (rec && rec.tong != null) { this.tongs.push(Number(rec.tong)); if (this.tongs.length > 20) this.tongs.shift(); } }
  predict() {
    if (this.tongs.length < 6) return { side: TAI, prob: 0.5, weight: 0.6 };
    const recent = this.tongs.slice(-6);
    const diff = recent.reduce((a, b) => a + b, 0) / recent.length - 10.5;
    if (diff > 1.8) return { side: XIU, prob: clamp(0.5 + diff * 0.04, 0.52, 0.68), weight: 1.15 };
    if (diff < -1.8) return { side: TAI, prob: clamp(0.5 + (-diff) * 0.04, 0.52, 0.68), weight: 1.15 };
    if (diff > 0.5) return { side: TAI, prob: 0.54, weight: 0.85 };
    if (diff < -0.5) return { side: XIU, prob: 0.54, weight: 0.85 };
    return { side: TAI, prob: 0.5, weight: 0.6 };
  }
}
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
function buildStrategiesForHu() {
  return [
    new BayesianMarkov(1), new BayesianMarkov(2), new BayesianMarkov(3),
    new StreakFollow(), new StreakBreak(), new EmaStrategy(0.28),
    new PatternStrategy(4), new FrequencyStrategy(), new GapRhythmStrategy(),
    new EntropyStrategy(), new DriftStrategy(20), new AntiStreakStrategy(),
    new AltBridgeStrategy(), new PairBridgeStrategy(), new DiceSumMomentum(),
    new MeanReversionStrategy(),
  ];
}

/* ============ HŨ ENSEMBLE ============ */
function computeRegimeHu(records) {
  const tail = records.slice(-30).map(r => r.tx);
  if (tail.length < 8) return { label: 'UNKNOWN', max_run: 0, change_rate: 0.5, volatility: 0, regime_change_flag: false };
  let changes = 0, run = 1, maxRun = 1;
  for (let i = 1; i < tail.length; i++) {
    if (tail[i] !== tail[i - 1]) { changes++; run = 1; }
    else { run++; if (run > maxRun) maxRun = run; }
  }
  const changeRate = tail.length > 1 ? changes / (tail.length - 1) : 0.5;
  let label;
  if (maxRun >= 6) label = 'HU_STORM';
  else if (maxRun >= 4) label = 'HU_BURST';
  else if (changeRate >= 0.70) label = 'HU_DAO_NHANH';
  else label = 'HU_CAN_BANG';
  return { label, max_run: maxRun, change_rate: round4(changeRate), volatility: round4(2 * Math.abs(changeRate - 0.5)), regime_change_flag: false };
}
function walkForwardHu(records, burn = 30, maxTest = 400) {
  const strategies = buildStrategiesForHu();
  const accs = {};
  strategies.forEach(s => accs[s.name] = { correct: 0, total: 0, recentCorrect: 0, recentTotal: 0 });
  const recentBuf = {};
  strategies.forEach(s => recentBuf[s.name] = []);
  let tested = 0;
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    if (i >= burn) {
      for (const s of strategies) {
        const hit = s.predict().side === rec.tx;
        accs[s.name].total++;
        if (hit) accs[s.name].correct++;
        recentBuf[s.name].push(hit ? 1 : 0);
        if (recentBuf[s.name].length > 30) recentBuf[s.name].shift();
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
  const rates = {}; const drifts = {};
  for (const [name, v] of Object.entries(accs)) {
    const longRate = v.total ? v.correct / v.total : 0.5;
    const recentRate = v.recentTotal >= 10 ? v.recentCorrect / v.recentTotal : longRate;
    rates[name] = 0.65 * recentRate + 0.35 * longRate;
    drifts[name] = round4(recentRate - longRate);
  }
  const mx = Math.max(...Object.values(rates));
  const exps = {};
  for (const [n, r] of Object.entries(rates)) exps[n] = Math.exp((r - mx) / temp);
  const z = Object.values(exps).reduce((a, b) => a + b, 0);
  const weights = {};
  for (const [n, e] of Object.entries(exps)) weights[n] = e / z;
  return { weights, rates, drifts };
}
class WeightedEnsembleHu {
  constructor(weights, strategies) {
    this.weights = weights;
    this.strategies = strategies || buildStrategiesForHu();
    this.smap = {}; for (const s of this.strategies) this.smap[s.name] = s;
  }
  update(side, rec) { for (const s of this.strategies) s.update(side, rec); }
  predict(regime = null) {
    let totalWeight = 0, pTai = 0, taiVotes = 0, xiuVotes = 0;
    for (const [name, w] of Object.entries(this.weights)) {
      const s = this.smap[name]; if (!s) continue;
      const p = s.predict();
      if (p.side === TAI) taiVotes++; else xiuVotes++;
      const eff = w * (p.weight || 1);
      pTai += eff * (p.side === TAI ? p.prob : 1 - p.prob);
      totalWeight += eff;
    }
    if (!totalWeight) return { side: TAI, conf: 0.5, consensus: 0.5, taiVotes, xiuVotes };
    const normalized = pTai / totalWeight;
    const side = normalized >= 0.5 ? TAI : XIU;
    const rawConf = normalized >= 0.5 ? normalized : 1 - normalized;
    const consensus = Math.max(taiVotes, xiuVotes) / Math.max(1, taiVotes + xiuVotes);
    let conf = 0.5 + (rawConf - 0.5) * 0.88 + (consensus - 0.5) * 0.08;
    if (regime) {
      if (regime.label === 'HU_STORM') conf += 0.03;
      else if (regime.label === 'HU_BURST') conf += 0.02;
      if (regime.volatility > 0.4) conf -= 0.03;
    }
    conf = clamp(conf, 0.5, 0.91);
    return { side, conf: round4(conf), consensus: round4(consensus), taiVotes, xiuVotes };
  }
}

/* ============ UPSTREAM / PARSE / KV ============ */
async function fetchUpstream(tbl, force = false) {
  const mem = memByTable[tbl.id];
  const now = Date.now();
  if (!force && mem.cache.data && now - mem.cache.t < 2500) return mem.cache.data;
  const t0 = Date.now();
  try {
    const res = await fetch(`${tbl.base}?cp=R&cl=R&pf=web&at=${tbl.at}`, {
      headers: {
        'Accept': 'application/json', 'Content-Type': 'application/json',
        'Authorization': `Bearer ${tbl.jwt}`, 'User-Agent': 'Mozilla/5.0',
        'Referer': 'https://tele68.com/', 'Origin': 'https://tele68.com',
      },
    });
    mem.lastLatencyMs = Date.now() - t0;
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    mem.cache = { t: now, data }; mem.lastErr = null; mem.offlineMode = false;
    return data;
  } catch (e) {
    mem.lastLatencyMs = Date.now() - t0;
    mem.lastErr = String(e.message || e); mem.offlineMode = true;
    return mem.cache.data;
  }
}
function parseSessions(raw) {
  if (!raw) return [];
  const arr = Array.isArray(raw.list) ? raw.list : Array.isArray(raw.data) ? raw.data : Array.isArray(raw) ? raw : [];
  return arr.map(r => {
    if (!r || typeof r !== 'object') return null;
    const phien = r.id ?? r.phien ?? r.session ?? null;
    let d1 = null, d2 = null, d3 = null;
    if (Array.isArray(r.dices) && r.dices.length >= 3) { d1 = Number(r.dices[0]); d2 = Number(r.dices[1]); d3 = Number(r.dices[2]); }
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
    return { phien: String(phien), d1, d2, d3, tong, tx, chan_le: tong != null ? (tong % 2 === 0 ? 'CHAN' : 'LE') : null };
  }).filter(Boolean);
}
function generateDemoRecords(n = 120) {
  const out = []; let sid = 999000000; let last = Math.random() < 0.5 ? TAI : XIU;
  for (let i = 0; i < n; i++) {
    const side = Math.random() < 0.58 ? last : (last === TAI ? XIU : TAI); last = side;
    let d1, d2, d3, tong, tx;
    do { d1 = 1 + Math.floor(Math.random() * 6); d2 = 1 + Math.floor(Math.random() * 6); d3 = 1 + Math.floor(Math.random() * 6); tong = d1 + d2 + d3; tx = tong >= 11 ? TAI : XIU; } while (tx !== side);
    out.push({ phien: String(sid + i), d1, d2, d3, tong, tx, chan_le: tong % 2 === 0 ? 'CHAN' : 'LE' });
  }
  return out;
}
async function loadKvTable(tbl, env) {
  const mem = memByTable[tbl.id]; if (mem.loaded) return; mem.loaded = true;
  const kv = getKv(env); if (!kv) return;
  try {
    const [hist, doiSoat, pending] = await Promise.all([kv.get(tbl.historyKey, { type: 'json' }), kv.get(tbl.doiSoatKey, { type: 'json' }), kv.get(tbl.pendingKey, { type: 'json' })]);
    if (Array.isArray(hist)) mem.history = hist.slice(0, HISTORY_MAX);
    if (Array.isArray(doiSoat)) mem.doiSoat = doiSoat.slice(0, DOI_SOAT_MAX);
    if (pending) mem.pending = pending;
  } catch (_) {}
}
async function saveKvTable(tbl, env, ctx) {
  const mem = memByTable[tbl.id]; const kv = getKv(env); if (!kv) return;
  const jobs = [
    kv.put(tbl.historyKey, JSON.stringify(mem.history.slice(0, HISTORY_MAX)), { expirationTtl: 7 * 86400 }).catch(() => {}),
    kv.put(tbl.doiSoatKey, JSON.stringify(mem.doiSoat.slice(0, DOI_SOAT_MAX)), { expirationTtl: 7 * 86400 }).catch(() => {}),
    kv.put(tbl.pendingKey, JSON.stringify(mem.pending || null), { expirationTtl: 7 * 86400 }).catch(() => {}),
  ];
  if (ctx?.waitUntil) ctx.waitUntil(Promise.all(jobs)); else await Promise.all(jobs);
}
function mergeSessions(tbl, sessions) {
  const mem = memByTable[tbl.id]; if (!sessions.length) return;
  const map = new Map(mem.history.map(h => [String(h.phien), h]));
  for (const s of sessions) map.set(String(s.phien), Object.assign({}, map.get(String(s.phien)) || {}, s));
  mem.history = Array.from(map.values()).sort((a, b) => Number(b.phien) - Number(a.phien)).slice(0, HISTORY_MAX);
}
function settlePending(tbl) {
  const mem = memByTable[tbl.id]; if (!mem.pending) return;
  const latest = mem.history[0]; if (!latest || String(latest.phien) !== String(mem.pending.phien)) return;
  const actualTx = txShort(latest.tx); const isCorrect = actualTx === mem.pending.du_doan_tx;
  const record = {
    phien: String(mem.pending.phien), du_doan: mem.pending.du_doan, du_doan_tx: mem.pending.du_doan_tx,
    tin_cay: mem.pending.tin_cay, ket_qua_tx: actualTx, ket_qua: latest.tx === TAI ? 'TÀI' : 'XỈU',
    dung: isCorrect, icon: isCorrect ? '✅' : '❌', trang_thai: isCorrect ? '✅ ĐÚNG' : '❌ SAI', ts: Date.now(),
  };
  const idx = mem.doiSoat.findIndex(x => String(x.phien) === String(mem.pending.phien));
  if (idx >= 0) mem.doiSoat[idx] = record; else mem.doiSoat.unshift(record);
  mem.doiSoat.sort((a, b) => Number(b.phien) - Number(a.phien));
  mem.doiSoat = mem.doiSoat.slice(0, DOI_SOAT_MAX);
  mem.pending.ket_qua_tx = actualTx; mem.pending.icon = record.icon; mem.pending.trang_thai = record.trang_thai;
}

/* ============ UI HTML (giữ nguyên) ============ */
function diceFacesHtml() {
  const pips = '<div class="pip"></div>'.repeat(9);
  return `<div class="face front face-1">${pips}</div><div class="face right face-2">${pips}</div><div class="face back face-3">${pips}</div><div class="face left face-4">${pips}</div><div class="face top face-5">${pips}</div><div class="face bottom face-6">${pips}</div>`;
}
function buildUIHtml(tbl, showTabs = false) {
  const tabsHtml = showTabs ? `<div class="nav-tabs"><button type="button" id="tabMd5" onclick="switchTable('md5')" class="${tbl.id === 'md5' ? 'active' : ''}">⚔️ MD5</button><button type="button" id="tabHu" onclick="switchTable('hu')" class="${tbl.id === 'hu' ? 'active' : ''}">💎 HŨ</button></div>` : '';
  return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>ZEUSS · ${tbl.name}</title>
<style>
  :root{--bg-0:#07050a;--border:rgba(255,215,120,.24);--gray-1:#f4f4f8;--gray-2:#c8c8d4;--gray-3:#9494a4;--gray-4:#646474;--tai:#4ade80;--xiu:#ff5f5f;--gold:#fbbf24;--mc:'Press Start 2P','VT323','Courier New',monospace}
  *{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
  html,body{margin:0;padding:0;height:100%;background:var(--bg-0);color:var(--gray-1);font-family:var(--mc);font-size:10px;overflow:hidden}
  body{display:flex;flex-direction:column}
  #gameWrap{flex:1 1 auto;position:relative;background:#000;min-height:0}
  #gameFrame{width:100%;height:100%;border:0;display:block}
  #gameLoading{position:absolute;inset:0;background:#0b0712;display:flex;align-items:center;justify-content:center;z-index:2;transition:opacity .4s;color:var(--gold);font-size:9px}
  #gameLoading.hide{opacity:0;pointer-events:none}
  #snowCanvas{position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:50;opacity:.85}
  #predictPanel{position:relative;flex:0 0 auto;z-index:10;background:linear-gradient(155deg,rgba(46,10,18,.95) 0%,rgba(14,8,18,.98) 55%,rgba(28,8,14,.96) 100%);border-top:2px solid rgba(251,191,36,.45);padding:7px 9px 9px;box-shadow:0 -6px 26px rgba(239,68,68,.28),inset 0 1px 0 rgba(255,255,255,.18);backdrop-filter:blur(10px)}
  .nav-tabs{display:flex;gap:5px;margin-bottom:6px}
  .nav-tabs button{flex:1;padding:5px 6px;border-radius:6px;font-family:var(--mc);font-size:8.5px;cursor:pointer;border:1px solid rgba(255,255,255,.16);color:var(--gray-2);background:linear-gradient(180deg,rgba(255,255,255,.08),rgba(0,0,0,.35));text-shadow:0 1px 0 #000}
  .nav-tabs button.active{background:linear-gradient(180deg,#ef4444 0%,#991b1b 100%);border-color:var(--gold);color:#fff;box-shadow:0 0 12px rgba(239,68,68,.55)}
  .p-head{display:flex;justify-content:space-between;align-items:center;margin-bottom:5px;font-size:8px;color:var(--gold);text-shadow:0 2px 0 #000}
  .p-head .phien{color:#fde68a;font-size:9px}
  .p-main{display:grid;grid-template-columns:1fr auto;gap:7px;align-items:stretch}
  .p-box{border-radius:9px;background:linear-gradient(145deg,rgba(255,255,255,.09) 0%,rgba(12,6,16,.9) 50%,rgba(28,8,14,.92) 100%);border:1px solid var(--border);padding:7px 6px;text-align:center;box-shadow:inset 0 1px 0 rgba(255,255,255,.18),0 4px 12px rgba(0,0,0,.45)}
  .p-box.tai{border-color:var(--tai);box-shadow:0 0 16px rgba(74,222,128,.35)}
  .p-box.xiu{border-color:var(--xiu);box-shadow:0 0 16px rgba(255,95,95,.35)}
  .p-box .label{font-size:7px;color:var(--gray-3);margin-bottom:4px;text-shadow:0 1px 0 #000}
  .p-box .val{font-size:20px;color:#fff;line-height:1.1;text-shadow:0 2px 0 #000}
  .p-box.tai .val{color:var(--tai);text-shadow:0 0 12px rgba(74,222,128,.75),0 2px 0 #000}
  .p-box.xiu .val{color:var(--xiu);text-shadow:0 0 12px rgba(255,95,95,.75),0 2px 0 #000}
  .p-box .conf{font-size:7.5px;color:var(--gray-2);margin-top:4px;text-shadow:0 1px 0 #000}
  .p-prev{border-radius:9px;background:linear-gradient(145deg,rgba(255,255,255,.06),rgba(10,6,14,.92));border:1px solid var(--border);padding:6px 8px;min-width:130px;text-align:center}
  .p-prev .lbl{font-size:7px;color:var(--gray-3);margin-bottom:5px}
  .dice-row{display:flex;gap:8px;justify-content:center;margin-bottom:5px;perspective:420px}
  .dice3d{width:28px;height:28px;position:relative;transform-style:preserve-3d;transition:transform .5s cubic-bezier(.22,1,.36,1)}
  .dice3d .face{position:absolute;width:28px;height:28px;background:linear-gradient(145deg,#ff4d4d 0%,#c81e1e 55%,#7f1d1d 100%);border:1px solid rgba(255,220,220,.45);border-radius:5px;box-shadow:inset 0 0 5px rgba(0,0,0,.35),0 2px 5px rgba(0,0,0,.55);display:grid;grid-template-columns:repeat(3,1fr);grid-template-rows:repeat(3,1fr);padding:3px;gap:1.5px}
  .dice3d .face.front{transform:translateZ(14px)}.dice3d .face.back{transform:rotateY(180deg) translateZ(14px)}.dice3d .face.right{transform:rotateY(90deg) translateZ(14px)}.dice3d .face.left{transform:rotateY(-90deg) translateZ(14px)}.dice3d .face.top{transform:rotateX(90deg) translateZ(14px)}.dice3d .face.bottom{transform:rotateX(-90deg) translateZ(14px)}
  .dice3d .pip{width:100%;height:100%;border-radius:50%;background:radial-gradient(circle at 35% 35%,#fff 0%,#e5e7eb 75%,#9ca3af 100%);opacity:0}
  .face-1 .pip:nth-child(5){opacity:1}
  .face-2 .pip:nth-child(1),.face-2 .pip:nth-child(9){opacity:1}
  .face-3 .pip:nth-child(1),.face-3 .pip:nth-child(5),.face-3 .pip:nth-child(9){opacity:1}
  .face-4 .pip:nth-child(1),.face-4 .pip:nth-child(3),.face-4 .pip:nth-child(7),.face-4 .pip:nth-child(9){opacity:1}
  .face-5 .pip:nth-child(1),.face-5 .pip:nth-child(3),.face-5 .pip:nth-child(5),.face-5 .pip:nth-child(7),.face-5 .pip:nth-child(9){opacity:1}
  .face-6 .pip:nth-child(1),.face-6 .pip:nth-child(3),.face-6 .pip:nth-child(4),.face-6 .pip:nth-child(6),.face-6 .pip:nth-child(7),.face-6 .pip:nth-child(9){opacity:1}
  .dice3d.show-1{transform:rotateX(-10deg) rotateY(10deg)}.dice3d.show-2{transform:rotateX(-10deg) rotateY(-80deg)}.dice3d.show-3{transform:rotateX(-10deg) rotateY(-170deg)}.dice3d.show-4{transform:rotateX(-10deg) rotateY(100deg)}.dice3d.show-5{transform:rotateX(-100deg) rotateY(10deg)}.dice3d.show-6{transform:rotateX(80deg) rotateY(10deg)}
  .p-prev .sum{font-size:7.5px;color:var(--gray-2)}
  .tx-tai{color:var(--tai)}.tx-xiu{color:var(--xiu)}
  .p-status{display:grid;grid-template-columns:1fr 1fr;gap:5px;margin-top:6px}
  .s-card{background:rgba(10,6,14,.85);border:1px solid rgba(255,255,255,.12);border-radius:7px;padding:5px 4px;text-align:center}
  .s-card .lbl{font-size:6.5px;color:var(--gray-4);margin-bottom:2px}.s-card .val{font-size:8px;color:#fff}
  .val.ok{color:var(--tai)}.val.err{color:var(--xiu)}.val.warn{color:var(--gold)}
  .data-time{font-size:7px;color:var(--gray-3);text-align:center;margin-top:5px}.data-time.live{color:var(--tai)}.data-time.stale{color:var(--xiu)}
  .btn-game-fallback{display:block;margin-top:6px;text-align:center;background:linear-gradient(180deg,rgba(255,255,255,.12),rgba(0,0,0,.35));border:1px solid rgba(255,255,255,.16);color:#fff;text-decoration:none;padding:5px;border-radius:6px;font-size:7.5px}
  @media(min-width:900px){body{flex-direction:row}#gameWrap{flex:1;height:100vh}#predictPanel{flex:0 0 290px;border-top:0;border-left:2px solid rgba(251,191,36,.4);max-height:100vh;overflow-y:auto}}
</style>
</head>
<body>
<canvas id="snowCanvas"></canvas>
<div id="gameWrap">
  <iframe id="gameFrame" src="${tbl.gameUrl}" allow="autoplay;fullscreen;payment" allowfullscreen></iframe>
  <div id="gameLoading">LOADING GAME...</div>
</div>
<div id="predictPanel">
  ${tabsHtml}
  <div class="p-head"><span id="tableTitle">🎯 ${tbl.name}</span><span class="phien" id="phienNext">#--</span></div>
  <div class="p-main">
    <div class="p-box" id="predictBox"><div class="label">DU DOAN</div><div class="val" id="predictVal">--</div><div class="conf">TC: <b id="confVal">--%</b></div></div>
    <div class="p-prev">
      <div class="lbl">TRUOC <span id="prevPhien" style="color:var(--gold)">#--</span></div>
      <div class="dice-row"><div class="dice3d" id="d1">${diceFacesHtml()}</div><div class="dice3d" id="d2">${diceFacesHtml()}</div><div class="dice3d" id="d3">${diceFacesHtml()}</div></div>
      <div class="sum" id="prevSum">-- · --</div>
    </div>
  </div>
  <div class="p-status">
    <div class="s-card"><div class="lbl">TRANG THAI</div><div class="val warn" id="statusVal">⏳ CHO...</div></div>
    <div class="s-card"><div class="lbl">KET QUA</div><div class="val warn" id="resultVal">--</div></div>
  </div>
  <div class="data-time" id="dataTime">CONNECTING...</div>
  <a class="btn-game-fallback" href="${tbl.gameUrl}" target="_blank">MO GAME TRUC TIEP</a>
</div>
<script>
const TABLE_NAMES = { md5: '🎯 TÀI XỈU MD5', hu: '🎯 TÀI XỈU HŨ' };
let CURRENT_TABLE = '${tbl.id}';
const params = new URLSearchParams(location.search);
let token = params.get('token') || localStorage.getItem('zeuss_api_token') || '';
if (params.get('token')) { localStorage.setItem('zeuss_api_token', token); document.cookie = 'zeuss_api_token=' + encodeURIComponent(token) + ';path=/;max-age=2592000;SameSite=Lax'; }
if (!token) { const m = document.cookie.match(/(?:^|;\\s*)zeuss_api_token=([^;]+)/); if (m) token = decodeURIComponent(m[1]); }
let lastSuccess = 0, lastErr = '', reqSeq = 0;
const $ = id => document.getElementById(id);
window.switchTable = function(id){
  if (id === CURRENT_TABLE) return;
  CURRENT_TABLE = id;
  if ($('tabMd5')) $('tabMd5').classList.toggle('active', id === 'md5');
  if ($('tabHu'))  $('tabHu').classList.toggle('active', id === 'hu');
  $('tableTitle').textContent = TABLE_NAMES[id] || id.toUpperCase();
  $('predictVal').textContent = '...'; $('confVal').textContent = '--%'; $('predictBox').classList.remove('tai','xiu');
  lastSuccess = 0; updateTime(); fetchPredict();
};
function updateTime(){
  const el = $('dataTime');
  if(!lastSuccess){ el.textContent = lastErr ? ('🔴 ' + lastErr) : 'CONNECTING ' + CURRENT_TABLE.toUpperCase() + '...'; el.className = lastErr ? 'data-time stale' : 'data-time'; return; }
  const d = Date.now()-lastSuccess;
  if(d<8000){ el.textContent='🟢 LIVE (' + CURRENT_TABLE.toUpperCase() + ')'; el.className='data-time live'; }
  else if(d<25000){ el.textContent='🟡 WAIT '+Math.round(d/1000)+'S'; el.className='data-time'; }
  else { el.textContent='🔴 ERR: '+lastErr; el.className='data-time stale'; }
}
setInterval(updateTime, 1000);
$('gameFrame').addEventListener('load',()=>setTimeout(()=>$('gameLoading').classList.add('hide'),300));
setTimeout(()=>$('gameLoading').classList.add('hide'),4000);
function setDiceFace(el, v){ el.className = 'dice3d show-' + Math.max(1, Math.min(6, Number(v) || 1)); }
function apply(d){
  $('phienNext').textContent='#'+(d.phien_next||'--'); $('predictVal').textContent=d.du_doan||'--'; $('confVal').textContent=(d.tin_cay||0)+'%';
  const box=$('predictBox'); box.classList.remove('tai','xiu');
  if(d.du_doan_tx==='T') box.classList.add('tai'); else if(d.du_doan_tx==='X') box.classList.add('xiu');
  const p=d.phien_truoc||{}; $('prevPhien').textContent='#'+(p.phien||'--');
  setDiceFace($('d1'), p.d1); setDiceFace($('d2'), p.d2); setDiceFace($('d3'), p.d3);
  const tx=p.tx||''; const lbl=tx==='T'?'TÀI':(tx==='X'?'XỈU':'--'); const cls=tx==='T'?'tx-tai':(tx==='X'?'tx-xiu':'');
  $('prevSum').innerHTML=(p.d1||'-')+'-'+(p.d2||'-')+'-'+(p.d3||'-')+' · '+(p.tong||'--')+' <span class="'+cls+'">'+lbl+'</span>';
  const cq=d.cho_ket_qua||{};
  $('statusVal').textContent=(cq.icon||'⏳')+' '+((cq.trang_thai||'CHO...').replace(/^[✅❌⏳]\\s*/,''));
  $('statusVal').className='val '+(cq.icon==='✅'?'ok':(cq.icon==='❌'?'err':'warn'));
  const kq=cq.ket_qua||'';
  if(kq==='T'||kq==='X'){ $('resultVal').textContent=kq==='T'?'TÀI':'XỈU'; $('resultVal').className='val '+(kq===cq.du_doan_tx?'ok':'err'); }
  else { $('resultVal').textContent='--'; $('resultVal').className='val warn'; }
  lastSuccess=Date.now(); lastErr=''; updateTime();
}
async function fetchPredict(){
  if (!token) { lastErr = 'THIEU ?token='; updateTime(); return; }
  const mySeq = ++reqSeq, targetTable = CURRENT_TABLE, ctrl = new AbortController(), t = setTimeout(()=>ctrl.abort(),8000);
  try{
    const res = await fetch('/predict/' + targetTable + '?token=' + encodeURIComponent(token) + '&_t=' + Date.now(),{cache:'no-store',signal:ctrl.signal});
    clearTimeout(t); const data = await res.json();
    if (mySeq !== reqSeq || targetTable !== CURRENT_TABLE) return;
    if(!res.ok || !data || !data.success) throw new Error((data&&data.error)||('HTTP '+res.status));
    apply(data);
  }catch(e){ clearTimeout(t); if (mySeq !== reqSeq) return; lastErr=e.name==='AbortError'?'TIMEOUT':(e.message||'ERR'); updateTime(); }
}
fetchPredict(); setInterval(fetchPredict, 4000);
document.addEventListener('visibilitychange',()=>{ if(document.visibilityState==='visible') fetchPredict(); });
(function initSnow(){
  const canvas = document.getElementById('snowCanvas'), ctx = canvas.getContext('2d');
  let W=0, H=0; function resize(){ W=canvas.width=innerWidth; H=canvas.height=innerHeight; }
  addEventListener('resize', resize); resize();
  const flakes = Array.from({length:48},()=>({x:Math.random()*W,y:Math.random()*H,r:1+Math.random()*2.4,vy:.4+Math.random()*1.1,vx:-.35+Math.random()*.7,a:.35+Math.random()*.55,w:Math.random()*Math.PI*2}));
  (function tick(){
    ctx.clearRect(0,0,W,H);
    for(const f of flakes){ f.w+=.015; f.y+=f.vy; f.x+=f.vx+Math.sin(f.w)*.35; if(f.y>H+6){f.y=-6;f.x=Math.random()*W;} if(f.x>W+6)f.x=-6; if(f.x<-6)f.x=W+6;
      ctx.beginPath(); ctx.arc(f.x,f.y,f.r,0,Math.PI*2); ctx.fillStyle='rgba(255,255,255,'+f.a+')'; ctx.fill(); }
    requestAnimationFrame(tick);
  })();
})();
</script>
</body>
</html>`;
}

/* ============ ADMIN PANEL (giữ nguyên) ============ */
function adminHtml() {
  return `<!DOCTYPE html>
<html lang="vi">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>ZEUSS LC79 · Admin Gate</title>
<style>
  :root{--mc:'Press Start 2P','VT323','Courier New',monospace;--gold:#fbbf24;--red:#ef4444}
  *{box-sizing:border-box;font-family:var(--mc)}
  body{margin:0;padding:20px;min-height:100vh;background:radial-gradient(circle at 20% 0%,#450a18 0%,#140819 52%,#06040a 100%);color:#f8fafc;overflow-x:hidden}
  #snowCanvas{position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:0;opacity:.75}
  .wrap{position:relative;z-index:2;max-width:940px;margin:0 auto}
  .card{background:linear-gradient(155deg,rgba(255,255,255,.11) 0%,rgba(22,10,28,.9) 45%,rgba(36,8,16,.92) 100%);border:2px solid rgba(251,191,36,.42);border-radius:14px;padding:18px;margin-bottom:16px;box-shadow:0 12px 34px rgba(0,0,0,.55),inset 0 1px 0 rgba(255,255,255,.22);backdrop-filter:blur(10px)}
  h1{margin:0 0 10px;font-size:14px;color:var(--gold);text-shadow:0 0 14px rgba(251,191,36,.45),0 3px 0 #450a0a;letter-spacing:.8px}
  p.sub{margin:0 0 14px;color:#cbd5e1;font-size:8.5px;line-height:1.8;text-shadow:0 1px 0 #000}
  label{display:block;font-size:8px;color:#fde68a;margin:10px 0 5px;text-shadow:0 1px 0 #000}
  input,select{width:100%;padding:10px 11px;border-radius:8px;border:1px solid rgba(251,191,36,.35);background:rgba(8,5,14,.88);color:#fff;font-size:9.5px;box-shadow:inset 0 2px 6px rgba(0,0,0,.6)}
  .grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:10px}
  button{margin-top:12px;padding:10px 14px;border:1px solid rgba(255,255,255,.28);border-radius:8px;background:linear-gradient(180deg,#ff4d4d 0%,#991b1b 100%);color:#fff;cursor:pointer;font-size:8.5px;text-shadow:0 2px 0 #000;box-shadow:0 4px 14px rgba(239,68,68,.38),inset 0 1px 0 rgba(255,255,255,.35)}
  button:hover{filter:brightness(1.08)}
  button.sec{background:linear-gradient(180deg,#334155 0%,#0f172a 100%);margin-left:6px}
  button.danger{background:linear-gradient(180deg,#dc2626 0%,#7f1d1d 100%);padding:6px 8px;font-size:7.5px;margin:0}
  button.copy{background:linear-gradient(180deg,#2563eb 0%,#1e3a8a 100%);padding:6px 8px;font-size:7.5px;margin:0 4px 0 0}
  .out{margin-top:12px;padding:12px;border-radius:8px;background:rgba(6,4,12,.92);border:1px solid rgba(74,222,128,.45);font-size:8px;line-height:1.9;word-break:break-all;display:none}
  table{width:100%;border-collapse:collapse;font-size:7.5px;margin-top:8px}
  th,td{padding:8px 6px;border-bottom:1px solid rgba(255,255,255,.12);text-align:left}
  th{color:var(--gold)}
  .badge{padding:3px 7px;border-radius:999px;font-size:7px}
  .ok{background:#065f46;color:#6ee7b7}.exp{background:#7f1d1d;color:#fca5a5}
  code{color:#fde68a;text-shadow:0 1px 0 #000}
  #adminPanel{display:none}
  .err{color:#ff5f5f;font-size:8.5px;margin-top:8px;text-shadow:0 1px 0 #000}
</style>
</head>
<body>
<canvas id="snowCanvas"></canvas>
<div class="wrap">
  <div class="card" id="gateCard">
    <h1>🔐 ZEUSS LC79 · XÁC MINH ADMIN</h1>
    <p class="sub">Nhập mật khẩu Admin để mở khóa giao diện tạo và quản lý token.</p>
    <label>Mật khẩu Admin</label>
    <input id="pass" type="password" placeholder="Nhập ADMIN_PASSWORD" onkeydown="if(event.key==='Enter')unlockAdmin()">
    <button onclick="unlockAdmin()">MỞ KHÓA</button>
    <div class="err" id="gateErr"></div>
  </div>

  <div id="adminPanel">
    <div class="card">
      <h1>⚔️ ZEUSS LC79 · TOKEN FORGE</h1>
      <p class="sub">Đã mở khóa. Chọn quyền (Scope) phù hợp cho từng khách.</p>
      <div class="grid">
        <div><label>Ghi chú / Khách</label><input id="note" type="text" placeholder="vd: khach_vip"></div>
        <div><label>Quyền (Scope)</label>
          <select id="scope">
            <option value="full_api" selected>1. FULL QUYỀN API</option>
            <option value="predict_hu">2. CHỈ /predict/hu</option>
            <option value="predict_md5">3. CHỈ /predict/md5</option>
            <option value="ui_md5">4A. CHỈ /ui/md5</option>
            <option value="ui_hu">4B. CHỈ /ui/hu</option>
            <option value="ui_vinhvien">5. CHỈ /ui/vinhvien</option>
            <option value="full_predict">6. FULL QUYỀN PREDICT</option>
            <option value="full_ui">7. FULL QUYỀN UI</option>
          </select>
        </div>
        <div><label>Giới hạn lượt (0 = ∞)</label><input id="limit" type="number" min="0" value="1000"></div>
        <div><label>Giới hạn thiết bị (0 = ∞)</label><input id="maxDevices" type="number" min="0" value="1"></div>
        <div><label>Hết hạn (0 = ∞)</label><input id="expVal" type="number" min="0" value="24"></div>
        <div><label>Đơn vị</label>
          <select id="expUnit">
            <option value="60000">Phút</option>
            <option value="3600000" selected>Giờ</option>
            <option value="86400000">Ngày</option>
          </select>
        </div>
      </div>
      <label>Token tùy chỉnh (để trống = random)</label>
      <input id="customToken" type="text" placeholder="ZEUSS_...">
      <button onclick="createToken()">+ TẠO TOKEN</button>
      <button class="sec" onclick="loadTokens()">TẢI LẠI</button>
      <button class="sec" onclick="lockAdmin()">KHÓA LẠI</button>
      <div id="out" class="out"></div>
    </div>
    <div class="card">
      <h1>📜 DANH SÁCH TOKEN</h1>
      <div id="listWrap"></div>
    </div>
  </div>
</div>
<script>
const origin = location.origin;
let ADMIN_PASS = '';

async function unlockAdmin(){
  const p = document.getElementById('pass').value.trim();
  const errEl = document.getElementById('gateErr');
  errEl.textContent = '';
  if (!p) { errEl.textContent = 'Vui lòng nhập mật khẩu!'; return; }
  const res = await fetch('/token/zeuss/lc79/list', { headers: { 'x-admin-password': p } });
  const data = await res.json();
  if (!res.ok || !data.ok) { errEl.textContent = data.error || 'Sai mật khẩu!'; return; }
  ADMIN_PASS = p;
  document.getElementById('gateCard').style.display = 'none';
  document.getElementById('adminPanel').style.display = 'block';
  renderTokens(data.tokens || {});
}
function lockAdmin(){
  ADMIN_PASS = '';
  document.getElementById('pass').value = '';
  document.getElementById('adminPanel').style.display = 'none';
  document.getElementById('gateCard').style.display = 'block';
}
async function createToken(){
  const note = document.getElementById('note').value.trim();
  const scope = document.getElementById('scope').value;
  const limit = Number(document.getElementById('limit').value || 0);
  const maxDevices = Number(document.getElementById('maxDevices').value || 0);
  const expVal = Number(document.getElementById('expVal').value || 0);
  const expUnit = Number(document.getElementById('expUnit').value || 3600000);
  const customToken = document.getElementById('customToken').value.trim();
  const res = await fetch('/token/zeuss/lc79/create', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-admin-password': ADMIN_PASS },
    body: JSON.stringify({ note, scope, limit, maxDevices, ttlMs: expVal > 0 ? expVal * expUnit : 0, customToken })
  });
  const data = await res.json();
  const out = document.getElementById('out'); out.style.display = 'block';
  if (!data.ok) { out.innerHTML = '<span style="color:#ff5f5f">LỖI: ' + (data.error || 'unknown') + '</span>'; return; }
  const t = encodeURIComponent(data.token);
  out.innerHTML =
    '<div>TOKEN: <code>' + data.token + '</code> · SCOPE: <code>' + scope + '</code></div>' +
    '<div>UI VINHVIEN: <code>' + origin + '/ui/vinhvien?token=' + t + '</code></div>' +
    '<div>UI MD5: <code>' + origin + '/ui/md5?token=' + t + '</code></div>' +
    '<div>UI HŨ: <code>' + origin + '/ui/hu?token=' + t + '</code></div>' +
    '<div>API MD5: <code>' + origin + '/predict/md5?token=' + t + '</code></div>' +
    '<div>API HŨ: <code>' + origin + '/predict/hu?token=' + t + '</code></div>';
  loadTokens();
}
async function loadTokens(){
  const res = await fetch('/token/zeuss/lc79/list', { headers: { 'x-admin-password': ADMIN_PASS } });
  const data = await res.json();
  if (data.ok) renderTokens(data.tokens || {});
}
function renderTokens(tokens){
  const wrap = document.getElementById('listWrap');
  const entries = Object.entries(tokens);
  if (!entries.length) { wrap.innerHTML = '<p class="sub">Chưa có token.</p>'; return; }
  let h = '<table><tr><th>TOKEN</th><th>SCOPE</th><th>LƯỢT</th><th>DEV</th><th>TRẠNG THÁI</th><th></th></tr>';
  const now = Date.now();
  for (const [k, r] of entries) {
    const bad = r.revoked || (r.expiresAt && now > r.expiresAt) || (r.limit > 0 && r.used >= r.limit);
    const st = r.revoked ? 'REVOKED' : (r.expiresAt && now > r.expiresAt) ? 'EXPIRED' : (r.limit > 0 && r.used >= r.limit) ? 'LIMIT' : 'ACTIVE';
    const devTxt = r.maxDevices ? ((r.devices||[]).length + '/' + r.maxDevices) : '∞';
    h += '<tr><td><code>' + k + '</code></td><td>' + (r.scope||'full_api') + '</td><td>' + (r.used||0) + '/' + (r.limit||'∞') + '</td><td>' + devTxt + '</td>' +
         '<td><span class="badge ' + (bad?'exp':'ok') + '">' + st + '</span></td>' +
         '<td><button class="copy" onclick="navigator.clipboard.writeText(\\'' + k + '\\')">COPY</button>' +
         '<button class="danger" onclick="delToken(\\'' + k + '\\')">XÓA</button></td></tr>';
  }
  wrap.innerHTML = h + '</table>';
}
async function delToken(token){
  await fetch('/token/zeuss/lc79/delete?token=' + encodeURIComponent(token), { method: 'DELETE', headers: { 'x-admin-password': ADMIN_PASS } });
  loadTokens();
}
(function initSnow(){
  const canvas = document.getElementById('snowCanvas'), ctx = canvas.getContext('2d');
  let W=0, H=0; function resize(){ W=canvas.width=innerWidth; H=canvas.height=innerHeight; }
  addEventListener('resize', resize); resize();
  const flakes = Array.from({length:44},()=>({x:Math.random()*W,y:Math.random()*H,r:1+Math.random()*2.2,vy:.35+Math.random()*1,vx:-.3+Math.random()*.6,a:.3+Math.random()*.5,w:Math.random()*Math.PI*2}));
  (function tick(){
    ctx.clearRect(0,0,W,H);
    for(const f of flakes){ f.w+=.015; f.y+=f.vy; f.x+=f.vx+Math.sin(f.w)*.3; if(f.y>H+6){f.y=-6;f.x=Math.random()*W;} if(f.x>W+6)f.x=-6; if(f.x<-6)f.x=W+6;
      ctx.beginPath(); ctx.arc(f.x,f.y,f.r,0,Math.PI*2); ctx.fillStyle='rgba(255,255,255,'+f.a+')'; ctx.fill(); }
    requestAnimationFrame(tick);
  })();
})();
</script>
</body>
</html>`;
}

/* ============ PREDICT HANDLER — MD5 dùng ORACLE, HŨ dùng ensemble cũ ============ */
async function handlePredict(tbl, env, ctx, force) {
  await loadKvTable(tbl, env);
  const mem = memByTable[tbl.id];
  const raw = await fetchUpstream(tbl, force);
  const sessions = parseSessions(raw);
  if (sessions.length) mergeSessions(tbl, sessions);
  else if (mem.history.length < 30) { mergeSessions(tbl, generateDemoRecords(120)); mem.offlineMode = true; }
  settlePending(tbl);

  const latest = mem.history[0] || null;
  const recordsSorted = mem.history.slice().reverse(); // cũ → mới
  const n = recordsSorted.length;
  if (n < 30) return json({ success: false, error: 'du lieu qua it (<30 phien)', table: tbl.id, n }, 503);

  /* ===== MD5 → ORACLE-ULTRA ===== */
  if (tbl.id === 'md5') {
    const oracle = getOracle('md5');
    // Đồng bộ pending cho oracle từ mem.pending
    if (mem.pending && !oracle.pending) {
      oracle.pending = { pick: mem.pending.du_doan_tx, pT: 0.5, models: {}, conf: (mem.pending.tin_cay || 50) / 100, phien: mem.pending.phien };
    }
    // Nếu mem.pending đã settle (có kết quả phiên mới) → learn cho oracle
    if (oracle.pending && oracle.pending.phien && latest && String(latest.phien) === String(oracle.pending.phien)) {
      const res = oracle.learnActual(txShort(latest.tx));
      if (res && res.deepAnalyze) oracle.lastDeepAnalyze = res.deepAnalyze;
    }

    const result = oracle.analyze(recordsSorted);
    if (!result.ok) return json({ success: false, error: result.error, table: 'md5' }, 503);

    const v = result.verdict;
    const nextPhien = latest ? String(Number(latest.phien) + 1) : '1';
    const du_doan = v.pick === 'T' ? 'TÀI' : 'XỈU';
    const du_doan_tx = v.pick;
    const confPct = Math.round(v.conf * 100);

    // Tạo pending mới cho phiên tiếp
    if (!mem.pending || String(mem.pending.phien) !== nextPhien) {
      mem.pending = {
        phien: nextPhien, du_doan, du_doan_tx,
        tin_cay: confPct,
        trang_thai: '⏳ CHỜ KẾT QUẢ', icon: '⏳', ket_qua_tx: null,
      };
    }
    // Đồng bộ pending cho oracle
    oracle.pending = { pick: v.pick, pT: result.ensemble.pT, models: result.models, conf: v.conf, phien: nextPhien };

    await saveKvTable(tbl, env, ctx);
    return json({
      success: true,
      table: 'md5', table_name: tbl.name,
      algo: 'oracle-ultra-8tier',
      offline_mode: mem.offlineMode,
      latency_ms: mem.lastLatencyMs,
      phien_next: nextPhien,
      phien_truoc: latest ? {
        phien: latest.phien, d1: latest.d1, d2: latest.d2, d3: latest.d3,
        tong: latest.tong, tx: txShort(latest.tx), chan_le: latest.chan_le
      } : null,
      lichsu_: mem.history.map(x => txShort(x.tx)).join(''),
      du_doan, du_doan_tx, tin_cay: confPct,
      n_input: n,
      oracle: result,
      cho_ket_qua: { icon: mem.pending.icon, trang_thai: mem.pending.trang_thai, phien: mem.pending.phien, du_doan: mem.pending.du_doan, ket_qua: mem.pending.ket_qua_tx },
      lich_su_doi_soat: mem.doiSoat.slice(0, 20),
      tong_ket_doi_soat: {
        tong: mem.doiSoat.length,
        dung: mem.doiSoat.filter(x => x.dung).length,
        sai: mem.doiSoat.filter(x => !x.dung).length,
        ty_le: mem.doiSoat.length ? Math.round((mem.doiSoat.filter(x => x.dung).length / mem.doiSoat.length) * 100) : 0,
      },
      consensus: { ratio: v.agree, risk_level: v.level, confidence_calibrated: v.conf },
    });
  }

  /* ===== HŨ → ENSEMBLE 16 STRATEGIES (giữ nguyên) ===== */
  const regime = computeRegimeHu(recordsSorted);
  const { strategies, accs } = walkForwardHu(recordsSorted);
  const { weights, rates, drifts } = computeAdaptiveWeights(accs);
  const ens = new WeightedEnsembleHu(weights, strategies);
  for (const rec of recordsSorted) ens.update(rec.tx, rec);
  const pred = ens.predict(regime);

  const nextPhien = latest ? String(Number(latest.phien) + 1) : '1';
  const du_doan = pred.side === TAI ? 'TÀI' : 'XỈU';
  const du_doan_tx = pred.side === TAI ? 'T' : 'X';
  const confPct = Math.round(pred.conf * 100);
  const riskLevel = confPct >= 75 ? 'VERY_LOW' : (confPct >= 65 ? 'LOW' : (confPct >= 55 ? 'MEDIUM' : 'HIGH'));

  if (!mem.pending || String(mem.pending.phien) !== nextPhien) {
    mem.pending = { phien: nextPhien, du_doan, du_doan_tx, tin_cay: confPct, trang_thai: '⏳ CHỜ KẾT QUẢ', icon: '⏳', ket_qua_tx: null };
  }

  await saveKvTable(tbl, env, ctx);
  return json({
    success: true,
    table: tbl.id, table_name: tbl.name,
    algo: 'ensemble-v9-hu-16strat',
    strategy_count: strategies.length,
    offline_mode: mem.offlineMode,
    latency_ms: mem.lastLatencyMs,
    regime,
    consensus: { ratio: round4(pred.consensus), tai_votes: pred.taiVotes, xiu_votes: pred.xiuVotes, risk_level: riskLevel },
    phien_next: nextPhien,
    phien_truoc: latest ? { phien: latest.phien, d1: latest.d1, d2: latest.d2, d3: latest.d3, tong: latest.tong, tx: txShort(latest.tx), chan_le: latest.chan_le } : null,
    lichsu_: mem.history.map(x => txShort(x.tx)).join(''),
    du_doan, du_doan_tx, tin_cay: confPct,
    n_input: n, n_backtest: Math.min(400, Math.max(0, n - 30)),
    weights: objRound(weights, 4),
    strategy_accuracy: objRound(rates, 4),
    strategy_drifts: objRound(drifts, 4),
    top_strategies: Object.entries(weights).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([name, w]) => ({
      name, weight: round4(w), acc: round4(rates[name] || 0), drift: round4(drifts[name] || 0),
    })),
    cho_ket_qua: { icon: mem.pending.icon, trang_thai: mem.pending.trang_thai, phien: mem.pending.phien, du_doan: mem.pending.du_doan, ket_qua: mem.pending.ket_qua_tx },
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

    if (pathname === '/token/zeuss/lc79') return html(adminHtml());
    if (pathname.startsWith('/token/zeuss/lc79/')) {
      const adminPass = getAdminPass(env);
      const given = (request.headers.get('x-admin-password') || url.searchParams.get('admin_pass') || '').trim();
      if (!given || given !== adminPass) return json({ ok: false, error: 'Sai mật khẩu admin!' }, 401);
      await hydrateTokens(env);

      if (pathname === '/token/zeuss/lc79/list' && request.method === 'GET') {
        return json({ ok: true, kv_bound: !!getKv(env), tokens: tokenState.tokens });
      }
      if (pathname === '/token/zeuss/lc79/create' && request.method === 'POST') {
        let body = {}; try { body = await request.json(); } catch (_) {}
        const newToken = (body.customToken || '').trim() || genToken('ZEUSS_');
        const now = Date.now();
        const validScopes = ['full_api','predict_hu','predict_md5','ui_md5','ui_hu','ui_vinhvien','full_predict','full_ui'];
        const scope = validScopes.includes(body.scope) ? body.scope : 'full_api';
        const maxDevices = Math.max(0, Number(body.maxDevices || 0));
        const rec = {
          note: String(body.note || '').slice(0, 80), scope, maxDevices, devices: [],
          limit: Math.max(0, Number(body.limit || 0)), used: 0, createdAt: now,
          expiresAt: Number(body.ttlMs || 0) > 0 ? now + Number(body.ttlMs) : 0,
          lastUsedAt: 0, revoked: false,
        };
        tokenState.tokens[newToken] = rec; tokenState.dirty = true;
        await flushTokens(env, true);
        return json({ ok: true, token: newToken, record: rec });
      }
      if (pathname === '/token/zeuss/lc79/delete' && request.method === 'DELETE') {
        const t = (url.searchParams.get('token') || '').trim();
        if (t && tokenState.tokens[t]) {
          delete tokenState.tokens[t]; tokenState.dirty = true;
          await flushTokens(env, true);
          return json({ ok: true, deleted: t });
        }
        return json({ ok: false, error: 'Không tìm thấy token' }, 404);
      }
      return json({ ok: false, error: 'Not Found' }, 404);
    }

    const auth = await verifyToken(token, env, ctx, pathname, request, url);
    if (!auth.ok) return json({ success: false, ok: false, error: auth.error }, auth.status);

    if (pathname === '/') {
      return json({ ok: true, owner: '@cskhzeuss9', services: ['md5', 'hu'], message: 'Vui lòng xác minh token để truy cập!' });
    }
    if (pathname === '/ui/md5') return html(buildUIHtml(TABLES.md5, false));
    if (pathname === '/ui/hu')  return html(buildUIHtml(TABLES.hu, false));
    if (pathname === '/ui/vinhvien') return html(buildUIHtml(TABLES.md5, true));

    const force = url.searchParams.get('force') === '1';
    if (pathname === '/predict/md5') return handlePredict(TABLES.md5, env, ctx, force);
    if (pathname === '/predict/hu')  return handlePredict(TABLES.hu, env, ctx, force);

    if (pathname === '/history/md5' || pathname === '/history/hu') {
      const tbl = pathname.endsWith('/md5') ? TABLES.md5 : TABLES.hu;
      await loadKvTable(tbl, env);
      const raw = await fetchUpstream(tbl, force);
      mergeSessions(tbl, parseSessions(raw));
      const mem = memByTable[tbl.id];
      return json({ success: true, table: tbl.id, total: mem.history.length, history: mem.history.slice(0, 50).map(x => ({ phien: x.phien, d1: x.d1, d2: x.d2, d3: x.d3, tong: x.tong, tx: txShort(x.tx), chan_le: x.chan_le })) });
    }

    if (pathname === '/doisoat/md5' || pathname === '/doisoat/hu') {
      const tbl = pathname.endsWith('/md5') ? TABLES.md5 : TABLES.hu;
      await loadKvTable(tbl, env);
      const mem = memByTable[tbl.id];
      return json({
        success: true, table: tbl.id, total: mem.doiSoat.length,
        tong_ket: { dung: mem.doiSoat.filter(x => x.dung).length, sai: mem.doiSoat.filter(x => !x.dung).length, ty_le: mem.doiSoat.length ? Math.round((mem.doiSoat.filter(x => x.dung).length / mem.doiSoat.length) * 100) : 0 },
        list: mem.doiSoat,
      });
    }

    if (pathname === '/health') {
      return json({
        status: 'ok', algo: 'oracle-ultra+hu-ensemble',
        md5: {
          history: memByTable.md5.history.length,
          offline_mode: memByTable.md5.offlineMode,
          latency_ms: memByTable.md5.lastLatencyMs,
          err: memByTable.md5.lastErr,
          algo: 'oracle-ultra-8tier',
          oracle_mode: oracleStore.md5 ? oracleStore.md5.mode : 'NOT_INIT',
          oracle_regime_score: oracleStore.md5 ? round4(oracleStore.md5.regimeScore) : 0,
          oracle_loss_streak: oracleStore.md5 ? oracleStore.md5.lossStreak : 0,
        },
        hu: {
          history: memByTable.hu.history.length,
          offline_mode: memByTable.hu.offlineMode,
          latency_ms: memByTable.hu.lastLatencyMs,
          err: memByTable.hu.lastErr,
          strategies: 16,
          algo: 'ensemble-v9-hu-16strat',
        },
      });
    }

    return json({ success: false, error: 'Not Found' }, 404);
  },
};
