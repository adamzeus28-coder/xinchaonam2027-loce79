/**
 * ZEUSS TAIXIU v11 · Cloudflare Worker
 * - Cả 2 bàn MD5 + HŨ dùng chung: CheatDetector → DualAI → SelfLearning
 * - DualAI = UltraDicePattern (0.6) + LC79Hu/LC79MD5 (0.4)
 * - Owner: @cskhzeuss9
 */

const TABLES = {
  md5: {
    id: 'md5', name: 'TÀI XỈU MD5',
    base: 'https://wtxmd52.tele68.com/v1/txmd5/sessions',
    at: '925d326ab77116c2a46aa6dcce315fc5',
    jwt: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJjb2RlIjowLCJtZXNzYWdlIjoiU3VjZXNzIiwibmlja05hbWUiOiJraW1kYXllIiwiYWNjZXNzVG9rZW4iOiI5MjVkMzI2YWI3NzExNmMyYTQ2YWE2ZGNjZTMxNWZjNSIsImlzTG9naW4iOnRydWUsIm1vbmV5IjowLCJpZCI6Ijg3NzQ1MTAiLCJ1c2VybmFtZSI6ImtpbW5ldHZjIiwiaWF0IjoxNzk4NDMyMzEwLCJleHAiOjE3OTg0NjExMTB9.xnhDFJUdCqDmzIHJZLjmghFylZA-EDtv9tZXaI05vhQ',
    historyKey: 'tx:md5_history_v11', doiSoatKey: 'tx:md5_doisoat_v11', pendingKey: 'tx:md5_pending_v11',
    gameUrl: 'https://play.lc79.cool',
  },
  hu: {
    id: 'hu', name: 'TÀI XỈU HŨ',
    base: 'https://wtx.tele68.com/v1/tx/sessions',
    at: '6487000255125a53a4053a09e0e6060a',
    jwt: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJjb2RlIjowLCJtZXNzYWdlIjoiU3VjY2VzcyIsIm5pY2tOYW1lIjoia2ltZGF5ZSIsImFjY2Vzc1Rva2VuIjoiNjQ4NzAwMDI1NTEyNWE1M2E0MDUzYTA5ZTBlNjA2MGEiLCJpc0xvZ2luIjp0cnVlLCJtb25leSI6MCwiaWQiOiI4Nzc0NTEwIiwidXNlcm5hbWUiOiJraW1uZXR2YyIsImlhdCI6MTc5ODQ1Nzk2OSwiZXhwIjoxNzk4NDg2NzY5fQ.k3TBE73vW96M9MgXtvSmiM3-txFtDCQeNb0GKn4c7YQ',
    historyKey: 'tx:hu_history_v11', doiSoatKey: 'tx:hu_doisoat_v11', pendingKey: 'tx:hu_pending_v11',
    gameUrl: 'https://play.lc79.cool',
  },
};

const HISTORY_MAX = 500, DOI_SOAT_MAX = 50, KV_TOKENS_KEY = 'tx:lc79_tokens_v8';
const TAI = 'TAI', XIU = 'XIU';

const memByTable = {
  md5: { history: [], doiSoat: [], pending: null, loaded: false, cache: { t: 0, data: null }, lastErr: null, offlineMode: false, lastLatencyMs: 0 },
  hu:  { history: [], doiSoat: [], pending: null, loaded: false, cache: { t: 0, data: null }, lastErr: null, offlineMode: false, lastLatencyMs: 0 },
};
const tokenState = { tokens: {}, hydrated: false, dirty: false, lastFlushAt: 0 };

/* ============ HELPERS ============ */
function cors() {
  return { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS', 'Access-Control-Allow-Headers': '*', 'Access-Control-Max-Age': '86400' };
}
function json(obj, status = 200) {
  return new Response(JSON.stringify(obj, null, 2), { status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...cors() } });
}
function html(body, status = 200) {
  return new Response(body, { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', ...cors() } });
}
function getKv(env) { return (env && (env.TX_KV || env.KEYS_KV || env.ZEUSS_KV)) || null; }
function getAdminPass(env) { return (env && (env.ADMIN_PASSWORD || env.ADMIN_KEY)) || 'memayngonlam@123'; }
function txShort(tx) { return tx === TAI ? 'T' : (tx === XIU ? 'X' : ''); }
function round4(n) { return Math.round(n * 10000) / 10000; }
function objRound(obj, digits) { const out = {}; const f = Math.pow(10, digits); for (const [k, v] of Object.entries(obj)) out[k] = Math.round(v * f) / f; return out; }
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

/* ============ TOKEN STORE (giữ nguyên) ============ */
async function hydrateTokens(env) { if (tokenState.hydrated) return; const kv = getKv(env); if (kv) { try { const saved = await kv.get(KV_TOKENS_KEY, { type: 'json' }); if (saved && typeof saved === 'object') tokenState.tokens = saved; } catch (_) {} } tokenState.hydrated = true; }
async function flushTokens(env, force = false) { const kv = getKv(env); if (!kv || (!force && !tokenState.dirty)) return; try { await kv.put(KV_TOKENS_KEY, JSON.stringify(tokenState.tokens)); tokenState.dirty = false; tokenState.lastFlushAt = Date.now(); } catch (_) {} }
function genToken(prefix = 'ZEUSS_') { const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'; const buf = new Uint8Array(20); crypto.getRandomValues(buf); let out = prefix; for (let i = 0; i < buf.length; i++) out += chars[buf[i] % chars.length]; return out; }
function parsePathAndToken(url, request) {
  let pathname = url.pathname.replace(/\/+$/, '') || '/'; let token = '';
  const m = pathname.match(/^(.*)\/token=([^/]+)$/i);
  if (m) { pathname = m[1] || '/'; token = decodeURIComponent(m[2]).trim(); }
  else { token = (url.searchParams.get('token') || request.headers.get('x-api-token') || request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || '').trim(); }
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
async function hashDeviceId(raw) { const data = new TextEncoder().encode(raw); const digest = await crypto.subtle.digest('SHA-256', data); return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, '0')).join('').slice(0, 24); }
async function getDeviceFingerprint(request, url) {
  const explicit = (request.headers.get('x-device-id') || url.searchParams.get('device_id') || '').trim();
  if (explicit) return 'dev:' + explicit.slice(0, 80);
  const ip = (request.headers.get('cf-connecting-ip') || '').trim(); const ua = (request.headers.get('user-agent') || '').trim();
  return 'fp:' + await hashDeviceId((ip || 'noip') + '|' + (ua || 'noua'));
}
async function verifyToken(token, env, ctx, pathname = '', request = null, url = null) {
  if (!token) return { ok: false, status: 401, error: 'Thiếu token! Vui lòng truy cập kèm ?token=YOUR_TOKEN' };
  const kv = getKv(env);
  if (kv) { try { const saved = await kv.get(KV_TOKENS_KEY, { type: 'json' }); if (saved && typeof saved === 'object') { tokenState.tokens = saved; tokenState.hydrated = true; } } catch (_) {} }
  else await hydrateTokens(env);
  const rec = tokenState.tokens[token]; const now = Date.now();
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
  if (now - tokenState.lastFlushAt > 5000) { const p = flushTokens(env, true); if (ctx?.waitUntil) ctx.waitUntil(p); }
  return { ok: true, rec };
}

/* =========================================================================
   THUẬT TOÁN MỚI: CHEAT DETECTOR + ULTRA DICE PATTERN + LC79 + DUAL AI + SELF LEARNING
   ========================================================================= */

/* ============ 1. CHEAT DETECTOR ============ */
class CheatDetector {
  constructor() {
    this.cheatProbability = 0;
    this.advice = 'normal';
  }

  /**
   * Phát hiện "cầu bịp" bằng cách phân tích:
   * - Tần suất bất thường (z-score)
   * - Độ dài streak bất thường
   * - Mẫu lặp đáng ngờ (2-2, 1-1 kéo dài)
   * - Đảo chiều đột ngột
   */
  detectAnomaly(history) {
    if (!history || history.length < 10) {
      this.cheatProbability = 0;
      this.advice = 'normal';
      return false;
    }
    const seq = history.map(r => r.tx === TAI ? 'T' : 'X');
    const n = seq.length;

    // 1. Z-score frequency
    const tCount = seq.filter(c => c === 'T').length;
    const freqT = tCount / n;
    const zFreq = Math.abs(freqT - 0.5) / Math.sqrt(0.25 / n);

    // 2. Streak bất thường: streak hiện tại >= 6 hoặc max >= 8
    const last = seq[n - 1];
    let curStreak = 1;
    for (let i = n - 2; i >= 0 && seq[i] === last; i--) curStreak++;

    let maxStreak = 0, run = 1;
    for (let i = 1; i < n; i++) {
      if (seq[i] === seq[i - 1]) run++;
      else { if (run > maxStreak) maxStreak = run; run = 1; }
    }
    if (run > maxStreak) maxStreak = run;

    // 3. Alternation kéo dài (1-1 quá lâu)
    let altLen = 1;
    for (let i = n - 1; i >= 1; i--) { if (seq[i] !== seq[i - 1]) altLen++; else break; }

    // 4. Đảo chiều đột ngột sau streak dài
    const suddenFlip = curStreak <= 2 && maxStreak >= 6 && n >= 15;

    // 5. Độ ổn định của mẫu 4 phiên gần nhất
    const recent4 = seq.slice(-4);
    const patterns = new Map();
    for (let i = 0; i + 4 <= n; i++) {
      const p = seq.slice(i, i + 4).join('');
      patterns.set(p, (patterns.get(p) || 0) + 1);
    }
    const recent4Pat = recent4.join('');
    const recent4Freq = patterns.get(recent4Pat) || 0;
    const patternOverRepeat = recent4Freq >= Math.max(6, n / 8);

    // Tính cheat probability
    let prob = 0;
    if (zFreq >= 2.5) prob += 0.3;
    if (curStreak >= 6) prob += 0.25;
    if (maxStreak >= 8) prob += 0.15;
    if (altLen >= 8) prob += 0.2;
    if (patternOverRepeat) prob += 0.2;
    if (suddenFlip) prob += 0.15;
    this.cheatProbability = clamp(prob, 0, 1);

    // Quyết định advice
    if (this.cheatProbability >= 0.6) {
      this.advice = 'reverse';            // Cầu bịp nặng → đảo dự đoán
    } else if (this.cheatProbability >= 0.4) {
      this.advice = 'reduce_confidence';  // Giảm confidence -5
    } else if (this.cheatProbability >= 0.25) {
      this.advice = 'caution';            // Giảm confidence -3
    } else {
      this.advice = 'normal';
    }
    return this.cheatProbability >= 0.4;
  }

  getCheatAdvice() {
    return this.advice;
  }
}

/* ============ 2. ULTRA DICE PATTERN (thuật toán lõi) ============ */
class UltraDicePattern {
  constructor() {
    this.name = 'ultra_dice_pattern';
  }

  getPrediction(history) {
    if (!history || history.length < 10) return null;
    const seq = history.map(r => r.tx === TAI ? 'T' : 'X');
    const n = seq.length;

    // Đo lường
    const freqT = seq.filter(c => c === 'T').length / n;
    const last = seq[n - 1];

    // Streak hiện tại
    let curStreak = 1;
    for (let i = n - 2; i >= 0 && seq[i] === last; i--) curStreak++;

    // Markov order 1 (Laplace smoothing)
    const trans1 = { T: { T: 0, X: 0 }, X: { T: 0, X: 0 } };
    for (let i = 1; i < n; i++) trans1[seq[i - 1]][seq[i]]++;
    const pT_T = (trans1.T.T + 1) / (trans1.T.T + trans1.T.X + 2);
    const pT_X = (trans1.X.T + 1) / (trans1.X.T + trans1.X.X + 2);

    // Markov order 2 (Laplace)
    const trans2 = new Map();
    for (let i = 2; i < n; i++) {
      const k = seq[i - 2] + seq[i - 1];
      if (!trans2.has(k)) trans2.set(k, { T: 0, X: 0 });
      trans2.get(k)[seq[i]]++;
    }
    const last2 = n >= 2 ? seq[n - 2] + seq[n - 1] : '';
    const c2 = trans2.get(last2) || { T: 0, X: 0 };
    const pT_last2 = (c2.T + 1) / (c2.T + c2.X + 2);

    // Streak continuation
    const runDist = { T: {}, X: {} };
    let i = 0;
    while (i < n) {
      const s = seq[i]; let j = i;
      while (j < n && seq[j] === s) j++;
      const len = j - i;
      runDist[s][len] = (runDist[s][len] || 0) + 1;
      i = j;
    }
    const curDist = runDist[last];
    let atLeastL = 0, atLeastL1 = 0;
    for (const [ls, cnt] of Object.entries(curDist)) {
      const len = Number(ls);
      if (len >= curStreak) atLeastL += cnt;
      if (len >= curStreak + 1) atLeastL1 += cnt;
    }
    const pRunCont = atLeastL > 0 ? atLeastL1 / atLeastL : 0.5;

    // Tổng hợp 3 tín hiệu
    const pMark1 = last === 'T' ? pT_T : 1 - pT_X;
    const pMark2 = pT_last2;
    const pStreak = last === 'T' ? (1 - pRunCont) : pRunCont;

    // Weight
    const pT = 0.35 * freqT + 0.30 * pMark1 + 0.20 * pMark2 + 0.15 * pStreak;

    const prediction = pT >= 0.5 ? 'tài' : 'xỉu';
    const confidence = clamp(Math.round(Math.abs(pT - 0.5) * 200 + 55), 55, 95);

    return {
      prediction,
      confidence,
      usedAlgo: 'ultra_dice_pattern',
      pT: round4(pT),
    };
  }
}

/* ============ 3A. LC79 — HŨ ============ */
class LC79Hu {
  constructor() {
    this.name = 'lc79_hu';
  }

  getPrediction(history) {
    if (!history || history.length < 10) return null;
    const seq = history.map(r => r.tx === TAI ? 'T' : 'X');
    const n = seq.length;

    // Hũ đặc thù: bệt dài (>=4) → theo bệt, bệt ngắn → đảo
    const last = seq[n - 1];
    let curStreak = 1;
    for (let i = n - 2; i >= 0 && seq[i] === last; i--) curStreak++;

    // Cluster density: đếm cụm (2+ cùng phía)
    let tClusters = 0, xClusters = 0;
    for (let i = 1; i < n; i++) {
      if (seq[i] === seq[i - 1]) { if (seq[i] === 'T') tClusters++; else xClusters++; }
    }
    const clusterBias = (tClusters - xClusters) / Math.max(1, tClusters + xClusters);

    // Jackpot cycle: khoảng cách giữa các burst (streak >= 3)
    const bursts = [];
    let i = 0;
    while (i < n) {
      const s = seq[i]; let j = i;
      while (j < n && seq[j] === s) j++;
      if (j - i >= 3) bursts.push({ side: s, endIdx: j - 1, len: j - i });
      i = j;
    }
    const sinceLastBurst = bursts.length ? (n - 1 - bursts[bursts.length - 1].endIdx) : n;

    // Scoring
    let scoreT = 0, scoreX = 0;

    // Bệt dài → continue
    if (curStreak >= 4) {
      if (last === 'T') scoreT += 25; else scoreX += 25;
    }
    // Bệt ngắn → đảo
    else if (curStreak <= 2) {
      if (last === 'T') scoreX += 15; else scoreT += 15;
    }
    // Cluster bias
    if (Math.abs(clusterBias) > 0.15) {
      if (clusterBias > 0) scoreT += Math.round(clusterBias * 40);
      else scoreX += Math.round(-clusterBias * 40);
    }
    // Burst gần → theo hướng burst
    if (bursts.length && sinceLastBurst <= 3) {
      if (bursts[bursts.length - 1].side === 'T') scoreT += 10;
      else scoreX += 10;
    }

    const totalScore = scoreT + scoreX;
    if (totalScore === 0) {
      // Fallback: theo last
      const pred = last === 'T' ? 'xỉu' : 'tài';
      return { prediction: pred, confidence: 60, usedAlgo: 'lc79_hu_fallback' };
    }

    const pT = scoreT / totalScore;
    const prediction = pT >= 0.5 ? 'tài' : 'xỉu';
    const confidence = clamp(Math.round(Math.abs(pT - 0.5) * 150 + 55), 55, 92);

    return {
      prediction,
      confidence,
      usedAlgo: 'lc79_hu',
      pT: round4(pT),
    };
  }
}

/* ============ 3B. LC79 — MD5 ============ */
class LC79MD5 {
  constructor() {
    this.name = 'lc79_md5';
  }

  getPrediction(history) {
    if (!history || history.length < 10) return null;
    const seq = history.map(r => r.tx === TAI ? 'T' : 'X');
    const n = seq.length;

    // MD5 đặc thù: pattern matching + dice triple bias
    let scoreT = 0, scoreX = 0;

    // 1. Pattern 3 ký tự cuối
    if (n >= 4) {
      const pat = seq.slice(-3).join('');
      let nextT = 0, nextX = 0;
      for (let i = 0; i + 3 < n; i++) {
        if (seq.slice(i, i + 3).join('') === pat) {
          if (seq[i + 3] === 'T') nextT++;
          else nextX++;
        }
      }
      if (nextT + nextX >= 3) {
        const bias = (nextT - nextX) / (nextT + nextX);
        if (bias > 0.15) scoreT += Math.round(bias * 30);
        else if (bias < -0.15) scoreX += Math.round(-bias * 30);
      }
    }

    // 2. Pattern 4 ký tự cuối
    if (n >= 5) {
      const pat = seq.slice(-4).join('');
      let nextT = 0, nextX = 0;
      for (let i = 0; i + 4 < n; i++) {
        if (seq.slice(i, i + 4).join('') === pat) {
          if (seq[i + 4] === 'T') nextT++;
          else nextX++;
        }
      }
      if (nextT + nextX >= 3) {
        const bias = (nextT - nextX) / (nextT + nextX);
        if (bias > 0.15) scoreT += Math.round(bias * 25);
        else if (bias < -0.15) scoreX += Math.round(-bias * 25);
      }
    }

    // 3. Dice triple bias (chỉ dùng nếu có dữ liệu d1/d2/d3)
    let evenScore = 0, highScore = 0, triplesUsed = 0;
    for (let i = Math.max(0, history.length - 10); i < history.length; i++) {
      const h = history[i];
      if (h.d1 != null && h.d2 != null && h.d3 != null) {
        const sum = Number(h.d1) + Number(h.d2) + Number(h.d3);
        if (sum % 2 === 0) evenScore++; else evenScore--;
        if (sum >= 12) highScore++; else if (sum <= 9) highScore--;
        triplesUsed++;
      }
    }
    if (triplesUsed >= 5) {
      const evenRatio = evenScore / triplesUsed;
      const highRatio = highScore / triplesUsed;
      if (Math.abs(evenRatio) > 0.2) {
        if (evenRatio > 0) scoreT += Math.round(evenRatio * 15);
        else scoreX += Math.round(-evenRatio * 15);
      }
      if (Math.abs(highRatio) > 0.2) {
        if (highRatio > 0) scoreT += Math.round(highRatio * 15);
        else scoreX += Math.round(-highRatio * 15);
      }
    }

    // 4. Frequency fallback
    const freqT = seq.filter(c => c === 'T').length / n;
    if (Math.abs(freqT - 0.5) > 0.1) {
      if (freqT > 0.5) scoreT += Math.round((freqT - 0.5) * 20);
      else scoreX += Math.round((0.5 - freqT) * 20);
    }

    const totalScore = scoreT + scoreX;
    if (totalScore === 0) {
      const last = seq[n - 1];
      const pred = last === 'T' ? 'xỉu' : 'tài';
      return { prediction: pred, confidence: 58, usedAlgo: 'lc79_md5_fallback' };
    }

    const pT = scoreT / totalScore;
    const prediction = pT >= 0.5 ? 'tài' : 'xỉu';
    const confidence = clamp(Math.round(Math.abs(pT - 0.5) * 160 + 55), 55, 93);

    return {
      prediction,
      confidence,
      usedAlgo: 'lc79_md5',
      pT: round4(pT),
    };
  }
}

/* ============ 4. DUAL AI ============ */
class DualAI {
  constructor(gameType) {
    this.gameType = gameType;
    this.ultra = new UltraDicePattern();
    this.lc79 = gameType === 'hu' ? new LC79Hu() : new LC79MD5();
    this.weights = { ultra: 0.6, lc79: 0.4 };
  }

  updateWeights(ultraScore, lc79Score) {
    const total = ultraScore + lc79Score;
    if (total > 0) {
      this.weights = { ultra: ultraScore / total, lc79: lc79Score / total };
    }
  }

  getPrediction(history) {
    const ultraResult = this.ultra.getPrediction(history);
    const lc79Result = this.lc79.getPrediction(history);

    let finalPred = null, finalConf = 0, usedAlgo = '';

    if (ultraResult && !lc79Result) {
      finalPred = ultraResult.prediction;
      finalConf = ultraResult.confidence;
      usedAlgo = 'ultra';
    } else if (!ultraResult && lc79Result) {
      finalPred = lc79Result.prediction;
      finalConf = lc79Result.confidence;
      usedAlgo = 'lc79';
    } else if (ultraResult && lc79Result) {
      const uw = this.weights.ultra, lw = this.weights.lc79;
      if (ultraResult.prediction === lc79Result.prediction) {
        finalPred = ultraResult.prediction;
        finalConf = Math.min(98, Math.round((ultraResult.confidence + lc79Result.confidence) / 1.8));
        usedAlgo = 'hybrid-agree';
      } else {
        const us = ultraResult.confidence * uw;
        const ls = lc79Result.confidence * lw;
        if (us > ls) {
          finalPred = ultraResult.prediction;
          finalConf = ultraResult.confidence;
          usedAlgo = 'hybrid-ultra';
        } else {
          finalPred = lc79Result.prediction;
          finalConf = lc79Result.confidence;
          usedAlgo = 'hybrid-lc79';
        }
      }
    } else {
      const lastTx = history[history.length - 1]?.tx;
      finalPred = lastTx === 'T' ? 'xỉu' : 'tài';
      finalConf = 70;
      usedAlgo = 'fallback';
    }
    return { prediction: finalPred, confidence: Math.round(finalConf), usedAlgo };
  }
}

/* ============ 5. SELF LEARNING ============ */
class SelfLearning {
  constructor() {
    this.reverseMode = false;
    this.lastPrediction = null;
    this.lastAlgorithm = null;
    this.winStreak = 0;
    this.lossStreak = 0;
    this.totalWins = 0;
    this.totalLosses = 0;
    this.confidenceAdjustments = { boost: 0, penalty: 0 };
  }

  applyReverse(prediction) {
    if (!this.reverseMode) return prediction;
    return prediction === 'tài' ? 'xỉu' : 'tài';
  }

  getConfidenceAdjustment(baseConfidence) {
    // Nếu đang thắng streak → boost nhẹ
    let adj = baseConfidence;
    if (this.winStreak >= 3) adj += 3;
    else if (this.lossStreak >= 3) adj -= 5;
    else if (this.lossStreak >= 2) adj -= 2;

    // Auto-toggle reverse nếu thua nhiều
    if (this.lossStreak >= 4) {
      this.reverseMode = !this.reverseMode;
      this.lossStreak = 0;
    }

    return clamp(Math.round(adj), 50, 98);
  }

  recordResult(prediction, actualTx) {
    const predTx = prediction === 'tài' ? 'T' : 'X';
    const actualShort = txShort(actualTx);
    const win = predTx === actualShort;
    if (win) {
      this.winStreak++; this.lossStreak = 0; this.totalWins++;
    } else {
      this.lossStreak++; this.winStreak = 0; this.totalLosses++;
    }
    return win;
  }
}

/* ============ 6. PREDICTOR (wrapper — flow chính) ============ */
class Predictor {
  constructor(gameType) {
    this.gameType = gameType;
    this.cheatDetector = new CheatDetector();
    this.dualAI = new DualAI(gameType);
    this.selfLearning = new SelfLearning();
  }

  getPrediction(history) {
    if (!history || history.length < 10) return null;

    const isCheating = this.cheatDetector.detectAnomaly(history);
    const cheatAdvice = this.cheatDetector.getCheatAdvice();

    let prediction = this.dualAI.getPrediction(history);

    // Áp dụng cheat advice
    if (cheatAdvice === 'reverse') {
      const originalPred = prediction.prediction;
      prediction.prediction = originalPred === 'tài' ? 'xỉu' : 'tài';
      prediction.confidence = Math.min(98, prediction.confidence + 5);
    } else if (cheatAdvice === 'caution') {
      prediction.confidence = Math.max(70, prediction.confidence - 3);
    } else if (cheatAdvice === 'reduce_confidence') {
      prediction.confidence = Math.max(65, prediction.confidence - 5);
    }

    // Self learning apply reverse
    const finalPrediction = this.selfLearning.applyReverse(prediction.prediction);
    this.selfLearning.lastPrediction = finalPrediction;
    this.selfLearning.lastAlgorithm = prediction.usedAlgo;

    let finalConfidence = this.selfLearning.getConfidenceAdjustment(prediction.confidence);

    return {
      prediction: finalPrediction,
      confidence: finalConfidence,
      usedAlgo: prediction.usedAlgo,
      reverseMode: this.selfLearning.reverseMode,
      cheatDetected: cheatAdvice !== 'normal',
      cheatProbability: this.cheatDetector.cheatProbability,
    };
  }
}

/* Predictor store per table (giữ state self-learning qua các request) */
const predictorStore = { md5: null, hu: null };
function getPredictor(tableId) {
  if (!predictorStore[tableId]) predictorStore[tableId] = new Predictor(tableId);
  return predictorStore[tableId];
}

/* ============ UPSTREAM / PARSE / KV (giữ nguyên) ============ */
async function fetchUpstream(tbl, force = false) {
  const mem = memByTable[tbl.id]; const now = Date.now();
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

  // Cập nhật SelfLearning cho predictor tương ứng
  const predictor = getPredictor(tbl.id);
  if (predictor) {
    predictor.selfLearning.recordResult(mem.pending.du_doan, latest.tx);
  }
}

/* ============ UI / ADMIN (giữ nguyên từ v10) ============ */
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
function adminHtml() {
  return `<!DOCTYPE html>
<html lang="vi"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>ZEUSS LC79 · Admin Gate</title>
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
</style></head>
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
function lockAdmin(){ ADMIN_PASS = ''; document.getElementById('pass').value = ''; document.getElementById('adminPanel').style.display = 'none'; document.getElementById('gateCard').style.display = 'block'; }
async function createToken(){
  const note = document.getElementById('note').value.trim();
  const scope = document.getElementById('scope').value;
  const limit = Number(document.getElementById('limit').value || 0);
  const maxDevices = Number(document.getElementById('maxDevices').value || 0);
  const expVal = Number(document.getElementById('expVal').value || 0);
  const expUnit = Number(document.getElementById('expUnit').value || 3600000);
  const customToken = document.getElementById('customToken').value.trim();
  const res = await fetch('/token/zeuss/lc79/create', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-admin-password': ADMIN_PASS }, body: JSON.stringify({ note, scope, limit, maxDevices, ttlMs: expVal > 0 ? expVal * expUnit : 0, customToken }) });
  const data = await res.json();
  const out = document.getElementById('out'); out.style.display = 'block';
  if (!data.ok) { out.innerHTML = '<span style="color:#ff5f5f">LỖI: ' + (data.error || 'unknown') + '</span>'; return; }
  const t = encodeURIComponent(data.token);
  out.innerHTML = '<div>TOKEN: <code>' + data.token + '</code> · SCOPE: <code>' + scope + '</code></div>' +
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
</body></html>`;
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
  const recordsSorted = mem.history.slice().reverse(); // cũ → mới
  const n = recordsSorted.length;
  if (n < 10) return json({ success: false, error: 'du lieu qua it (<10 phien)', table: tbl.id, n }, 503);

  // Gọi Predictor
  const predictor = getPredictor(tbl.id);
  const pred = predictor.getPrediction(recordsSorted);
  if (!pred) return json({ success: false, error: 'khong the du doan', table: tbl.id }, 503);

  // Chuẩn hoá
  const pickTx = pred.prediction === 'tài' ? 'T' : 'X';
  const du_doan = pred.prediction === 'tài' ? 'TÀI' : 'XỈU';
  const du_doan_tx = pickTx;
  const confPct = pred.confidence;
  const nextPhien = latest ? String(Number(latest.phien) + 1) : '1';

  if (!mem.pending || String(mem.pending.phien) !== nextPhien) {
    mem.pending = {
      phien: nextPhien, du_doan, du_doan_tx,
      tin_cay: confPct,
      trang_thai: '⏳ CHỜ KẾT QUẢ', icon: '⏳', ket_qua_tx: null,
    };
  }

  await saveKvTable(tbl, env, ctx);
  return json({
    success: true,
    table: tbl.id, table_name: tbl.name,
    algo: 'dual-ai-v11-' + tbl.id,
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
    // Chi tiết thuật toán
    algorithm: {
      prediction: pred.prediction,
      confidence: pred.confidence,
      used_algo: pred.usedAlgo,
      reverse_mode: pred.reverseMode,
      cheat_detected: pred.cheatDetected,
      cheat_probability: round4(pred.cheatProbability),
    },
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
        status: 'ok', algo: 'dual-ai-v11',
        md5: {
          history: memByTable.md5.history.length,
          offline_mode: memByTable.md5.offlineMode,
          latency_ms: memByTable.md5.lastLatencyMs,
          err: memByTable.md5.lastErr,
          algo: 'dual-ai-v11-md5',
          reverse_mode: predictorStore.md5 ? predictorStore.md5.selfLearning.reverseMode : false,
          win_streak: predictorStore.md5 ? predictorStore.md5.selfLearning.winStreak : 0,
          loss_streak: predictorStore.md5 ? predictorStore.md5.selfLearning.lossStreak : 0,
        },
        hu: {
          history: memByTable.hu.history.length,
          offline_mode: memByTable.hu.offlineMode,
          latency_ms: memByTable.hu.lastLatencyMs,
          err: memByTable.hu.lastErr,
          algo: 'dual-ai-v11-hu',
          reverse_mode: predictorStore.hu ? predictorStore.hu.selfLearning.reverseMode : false,
          win_streak: predictorStore.hu ? predictorStore.hu.selfLearning.winStreak : 0,
          loss_streak: predictorStore.hu ? predictorStore.hu.selfLearning.lossStreak : 0,
        },
      });
    }

    return json({ success: false, error: 'Not Found' }, 404);
  },
};
