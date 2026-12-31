/**
 * ZEUSS TAIXIU v11 · Cloudflare Worker
 * - Cả 2 bàn HŨ & MD5: DualAI (CheatDetector → DualAI [UltraDicePattern + LC79Hu/LC79MD5] → SelfLearning) [10g2 disabled]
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
function clamp(v, lo, hi) { return Math.max(lo, Math.min(hi, v)); }

/* ============ TOKEN STORE (giữ nguyên) ============ */
async function hydrateTokens(env, force = false) {
  const kv = getKv(env);
  if (kv) {
    try {
      const saved = await kv.get(KV_TOKENS_KEY, { type: 'json' });
      if (saved && typeof saved === 'object') {
        tokenState.tokens = Object.assign({}, saved, tokenState.dirty ? tokenState.tokens : {});
      }
    } catch (_) {}
  }
  tokenState.hydrated = true;
}
async function flushTokens(env, force = false) {
  const kv = getKv(env);
  if (!kv || (!force && !tokenState.dirty)) return false;
  try {
    await kv.put(KV_TOKENS_KEY, JSON.stringify(tokenState.tokens));
    tokenState.dirty = false;
    tokenState.lastFlushAt = Date.now();
    return true;
  } catch (e) {
    console.error('flushTokens error:', e);
    return false;
  }
}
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
  const cleanToken = String(token || '').trim();
  const rec = tokenState.tokens[cleanToken] || tokenState.tokens[decodeURIComponent(cleanToken)] || null;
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
  if (now - tokenState.lastFlushAt > 5000) { const p = flushTokens(env, true); if (ctx?.waitUntil) ctx.waitUntil(p); }
  return { ok: true, rec };
}

/* =========================================================================
   THUẬT TOÁN BÀN HŨ (GIỮ NGUYÊN): CHEAT DETECTOR + DUAL AI (ULTRA + LC79Hu) + SELF LEARNING
   ========================================================================= */
class CheatDetector {
  constructor() { this.cheatProbability = 0; this.advice = 'normal'; }
  detectAnomaly(history) {
    if (!history || history.length < 10) { this.cheatProbability = 0; this.advice = 'normal'; return false; }
    const seq = history.map(r => r.tx === TAI ? 'T' : 'X');
    const n = seq.length;
    const tCount = seq.filter(c => c === 'T').length;
    const zFreq = Math.abs(tCount / n - 0.5) / Math.sqrt(0.25 / n);
    const last = seq[n - 1];
    let curStreak = 1;
    for (let i = n - 2; i >= 0 && seq[i] === last; i--) curStreak++;
    let maxStreak = 0, run = 1;
    for (let i = 1; i < n; i++) { if (seq[i] === seq[i - 1]) run++; else { if (run > maxStreak) maxStreak = run; run = 1; } }
    if (run > maxStreak) maxStreak = run;
    let altLen = 1;
    for (let i = n - 1; i >= 1; i--) { if (seq[i] !== seq[i - 1]) altLen++; else break; }
    const suddenFlip = curStreak <= 2 && maxStreak >= 6 && n >= 15;
    const recent4Pat = seq.slice(-4).join('');
    const patterns = new Map();
    for (let i = 0; i + 4 <= n; i++) { const p = seq.slice(i, i + 4).join(''); patterns.set(p, (patterns.get(p) || 0) + 1); }
    const patternOverRepeat = (patterns.get(recent4Pat) || 0) >= Math.max(6, n / 8);
    let prob = 0;
    if (zFreq >= 2.5) prob += 0.3;
    if (curStreak >= 6) prob += 0.25;
    if (maxStreak >= 8) prob += 0.15;
    if (altLen >= 8) prob += 0.2;
    if (patternOverRepeat) prob += 0.2;
    if (suddenFlip) prob += 0.15;
    this.cheatProbability = clamp(prob, 0, 1);
    if (this.cheatProbability >= 0.6) this.advice = 'reverse';
    else if (this.cheatProbability >= 0.4) this.advice = 'reduce_confidence';
    else if (this.cheatProbability >= 0.25) this.advice = 'caution';
    else this.advice = 'normal';
    return this.cheatProbability >= 0.4;
  }
  getCheatAdvice() { return this.advice; }
}
class UltraDicePattern {
  getPrediction(history) {
    if (!history || history.length < 10) return null;
    const seq = history.map(r => r.tx === TAI ? 'T' : 'X');
    const n = seq.length;
    const freqT = seq.filter(c => c === 'T').length / n;
    const last = seq[n - 1];
    let curStreak = 1;
    for (let i = n - 2; i >= 0 && seq[i] === last; i--) curStreak++;
    const trans1 = { T: { T: 0, X: 0 }, X: { T: 0, X: 0 } };
    for (let i = 1; i < n; i++) trans1[seq[i - 1]][seq[i]]++;
    const pT_T = (trans1.T.T + 1) / (trans1.T.T + trans1.T.X + 2);
    const pT_X = (trans1.X.T + 1) / (trans1.X.T + trans1.X.X + 2);
    const trans2 = new Map();
    for (let i = 2; i < n; i++) {
      const k = seq[i - 2] + seq[i - 1];
      if (!trans2.has(k)) trans2.set(k, { T: 0, X: 0 });
      trans2.get(k)[seq[i]]++;
    }
    const last2 = n >= 2 ? seq[n - 2] + seq[n - 1] : '';
    const c2 = trans2.get(last2) || { T: 0, X: 0 };
    const pT_last2 = (c2.T + 1) / (c2.T + c2.X + 2);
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
    const pMark1 = last === 'T' ? pT_T : 1 - pT_X;
    const pT = 0.35 * freqT + 0.30 * pMark1 + 0.20 * pT_last2 + 0.15 * (last === 'T' ? (1 - pRunCont) : pRunCont);
    return { prediction: pT >= 0.5 ? 'tài' : 'xỉu', confidence: clamp(Math.round(Math.abs(pT - 0.5) * 200 + 55), 55, 95), usedAlgo: 'ultra_dice_pattern' };
  }
}
class LC79Hu {
  getPrediction(history) {
    if (!history || history.length < 10) return null;
    const seq = history.map(r => r.tx === TAI ? 'T' : 'X');
    const n = seq.length;
    const last = seq[n - 1];
    let curStreak = 1;
    for (let i = n - 2; i >= 0 && seq[i] === last; i--) curStreak++;
    let tClusters = 0, xClusters = 0;
    for (let i = 1; i < n; i++) { if (seq[i] === seq[i - 1]) { if (seq[i] === 'T') tClusters++; else xClusters++; } }
    const clusterBias = (tClusters - xClusters) / Math.max(1, tClusters + xClusters);
    const bursts = [];
    let i = 0;
    while (i < n) { const s = seq[i]; let j = i; while (j < n && seq[j] === s) j++; if (j - i >= 3) bursts.push({ side: s, endIdx: j - 1 }); i = j; }
    const sinceLastBurst = bursts.length ? (n - 1 - bursts[bursts.length - 1].endIdx) : n;
    let scoreT = 0, scoreX = 0;
    if (curStreak >= 4) { if (last === 'T') scoreT += 25; else scoreX += 25; }
    else if (curStreak <= 2) { if (last === 'T') scoreX += 15; else scoreT += 15; }
    if (Math.abs(clusterBias) > 0.15) { if (clusterBias > 0) scoreT += Math.round(clusterBias * 40); else scoreX += Math.round(-clusterBias * 40); }
    if (bursts.length && sinceLastBurst <= 3) { if (bursts[bursts.length - 1].side === 'T') scoreT += 10; else scoreX += 10; }
    const totalScore = scoreT + scoreX;
    if (totalScore === 0) return { prediction: last === 'T' ? 'xỉu' : 'tài', confidence: 60, usedAlgo: 'lc79_hu_fallback' };
    const pT = scoreT / totalScore;
    return { prediction: pT >= 0.5 ? 'tài' : 'xỉu', confidence: clamp(Math.round(Math.abs(pT - 0.5) * 150 + 55), 55, 92), usedAlgo: 'lc79_hu' };
  }
}
class DualAIHu {
  constructor() { this.ultra = new UltraDicePattern(); this.lc79 = new LC79Hu(); this.weights = { ultra: 0.6, lc79: 0.4 }; }
  getPrediction(history) {
    const u = this.ultra.getPrediction(history), l = this.lc79.getPrediction(history);
    if (u && l) {
      if (u.prediction === l.prediction) return { prediction: u.prediction, confidence: Math.min(98, Math.round((u.confidence + l.confidence) / 1.8)), usedAlgo: 'hybrid-agree' };
      return u.confidence * this.weights.ultra > l.confidence * this.weights.lc79
        ? { prediction: u.prediction, confidence: u.confidence, usedAlgo: 'hybrid-ultra' }
        : { prediction: l.prediction, confidence: l.confidence, usedAlgo: 'hybrid-lc79' };
    }
    const r = u || l;
    if (r) return r;
    return { prediction: history[history.length - 1]?.tx === 'T' ? 'xỉu' : 'tài', confidence: 70, usedAlgo: 'fallback' };
  }
}
class SelfLearning {
  constructor() { this.reverseMode = false; this.lastPrediction = null; this.lastAlgorithm = null; this.winStreak = 0; this.lossStreak = 0; this.totalWins = 0; this.totalLosses = 0; }
  applyReverse(prediction) { return this.reverseMode ? (prediction === 'tài' ? 'xỉu' : 'tài') : prediction; }
  getConfidenceAdjustment(baseConfidence) {
    let adj = baseConfidence;
    if (this.winStreak >= 3) adj += 3;
    else if (this.lossStreak >= 3) adj -= 5;
    else if (this.lossStreak >= 2) adj -= 2;
    if (this.lossStreak >= 4) { this.reverseMode = !this.reverseMode; this.lossStreak = 0; }
    return clamp(Math.round(adj), 50, 98);
  }
  recordResult(prediction, actualTx) {
    const win = (prediction === 'tài' ? 'T' : 'X') === txShort(actualTx);
    if (win) { this.winStreak++; this.lossStreak = 0; this.totalWins++; }
    else { this.lossStreak++; this.winStreak = 0; this.totalLosses++; }
    return win;
  }
}
class HuPredictor {
  constructor() { this.cheatDetector = new CheatDetector(); this.dualAI = new DualAIHu(); this.selfLearning = new SelfLearning(); }
  getPrediction(history) {
    if (!history || history.length < 10) return null;
    this.cheatDetector.detectAnomaly(history);
    const cheatAdvice = this.cheatDetector.getCheatAdvice();
    const prediction = this.dualAI.getPrediction(history);
    if (cheatAdvice === 'reverse') { prediction.prediction = prediction.prediction === 'tài' ? 'xỉu' : 'tài'; prediction.confidence = Math.min(98, prediction.confidence + 5); }
    else if (cheatAdvice === 'caution') prediction.confidence = Math.max(70, prediction.confidence - 3);
    else if (cheatAdvice === 'reduce_confidence') prediction.confidence = Math.max(65, prediction.confidence - 5);
    const finalPrediction = this.selfLearning.applyReverse(prediction.prediction);
    this.selfLearning.lastPrediction = finalPrediction;
    this.selfLearning.lastAlgorithm = prediction.usedAlgo;
    const finalConfidence = this.selfLearning.getConfidenceAdjustment(prediction.confidence);
    return { prediction: finalPrediction, confidence: finalConfidence, usedAlgo: prediction.usedAlgo, reverseMode: this.selfLearning.reverseMode, cheatDetected: cheatAdvice !== 'normal', cheatProbability: this.cheatDetector.cheatProbability };
  }
}


/* =========================================================================
   DUAL AI TỔNG HỢP (từ lc79(2bàn).txt) DÙNG CHUNG CHO CẢ 2 BÀN HŨ & MD5
   (Giữ nguyên toàn bộ code cũ phía trên & phía dưới, không xoá)
   ========================================================================= */
class LC79MD5 {
  getPrediction(history) {
    if (!history || history.length < 10) return null;
    const seq = history.map(r => r.tx === TAI ? 'T' : 'X');
    const n = seq.length;
    const last = seq[n - 1];
    let curStreak = 1;
    for (let i = n - 2; i >= 0 && seq[i] === last; i--) curStreak++;
    // Đếm xen kẽ gần đây
    let altLen = 1;
    for (let i = n - 1; i >= 1; i--) { if (seq[i] !== seq[i - 1]) altLen++; else break; }
    // Trọng số MD5: ưu tiên bắt cầu bệt/đảo và xu hướng 10 phiên gần nhất
    const recent10 = seq.slice(-10);
    const t10 = recent10.filter(c => c === 'T').length;
    let scoreT = 0, scoreX = 0;
    if (altLen >= 4) {
      if (last === 'T') scoreX += 25; else scoreT += 25;
    } else if (curStreak >= 4) {
      if (last === 'T') scoreT += 22; else scoreX += 22;
    } else if (curStreak === 1) {
      if (last === 'T') scoreX += 12; else scoreT += 12;
    }
    if (t10 >= 7) scoreX += 18;
    else if (t10 <= 3) scoreT += 18;
    else if (t10 >= 6) scoreT += 8;
    else if (t10 <= 4) scoreX += 8;
    const totalScore = scoreT + scoreX;
    if (totalScore === 0) return { prediction: last === 'T' ? 'xỉu' : 'tài', confidence: 62, usedAlgo: 'lc79_md5_fallback' };
    const pT = scoreT / totalScore;
    return { prediction: pT >= 0.5 ? 'tài' : 'xỉu', confidence: clamp(Math.round(Math.abs(pT - 0.5) * 150 + 55), 55, 92), usedAlgo: 'lc79_md5' };
  }
}

class DualAI {
  constructor(gameType) {
    this.gameType = gameType;
    this.ultra = new UltraDicePattern();
    if (gameType === 'hu') {
      this.lc79 = new LC79Hu();
    } else {
      this.lc79 = new LC79MD5();
    }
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
    let finalPred = null;
    let finalConf = 0;
    let usedAlgo = '';
    if (ultraResult && !lc79Result) {
      finalPred = ultraResult.prediction;
      finalConf = ultraResult.confidence;
      usedAlgo = 'ultra';
    } else if (!ultraResult && lc79Result) {
      finalPred = lc79Result.prediction;
      finalConf = lc79Result.confidence;
      usedAlgo = 'lc79';
    } else if (ultraResult && lc79Result) {
      const ultraWeight = this.weights.ultra;
      const lc79Weight = this.weights.lc79;
      if (ultraResult.prediction === lc79Result.prediction) {
        finalPred = ultraResult.prediction;
        finalConf = Math.min(98, Math.round((ultraResult.confidence + lc79Result.confidence) / 1.8));
        usedAlgo = 'hybrid-agree';
      } else {
        const ultraScore = ultraResult.confidence * ultraWeight;
        const lc79Score = lc79Result.confidence * lc79Weight;
        if (ultraScore > lc79Score) {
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

class Lc79Predictor {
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
    if (cheatAdvice === 'reverse') {
      const originalPred = prediction.prediction;
      prediction.prediction = originalPred === 'tài' ? 'xỉu' : 'tài';
      prediction.confidence = Math.min(98, prediction.confidence + 5);
      console.log(`🛡️ [${this.gameType.toUpperCase()}] PHÁT HIỆN CẦU BỊP! Đảo ngược: ${originalPred} → ${prediction.prediction}`);
    } else if (cheatAdvice === 'caution') {
      prediction.confidence = Math.max(70, prediction.confidence - 3);
    } else if (cheatAdvice === 'reduce_confidence') {
      prediction.confidence = Math.max(65, prediction.confidence - 5);
    }
    const finalPrediction = this.selfLearning.applyReverse(prediction.prediction);
    this.selfLearning.lastPrediction = finalPrediction;
    this.selfLearning.lastAlgorithm = prediction.usedAlgo;
    let finalConfidence = this.selfLearning.getConfidenceAdjustment(prediction.confidence);
    console.log(`🎯 [${this.gameType.toUpperCase()}] Dự đoán: ${finalPrediction} (${finalConfidence}%) | Algo: ${prediction.usedAlgo} | Reverse: ${this.selfLearning.reverseMode}`);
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

/* [DISABLED 10g2 - Giữ nguyên code cũ, không xoá]
/* =========================================================================
   THUẬT TOÁN BÀN MD5: tt minh 10g2 (JS port đầy đủ, giữ nguyên tên DB & algo)
   ========================================================================= *\/
const MAX_CONFIDENCE_MD5 = 90;
const REPLAY_N_MD5 = 50;

function makeCounterMap() {
  const m = new Map();
  return {
    get(k) {
      if (!m.has(k)) m.set(k, { 'Tài': 0, 'Xỉu': 0 });
      return m.get(k);
    },
    has(k) { return m.has(k); },
    clear() { m.clear(); },
  };
}

const HASH_DEEP_DB = { 13: makeCounterMap(), 10: makeCounterMap(), 7: makeCounterMap(), 5: makeCounterMap() };
const MD5_BIT_DB = Array.from({ length: 128 }, () => ({ 'Tài': 0, 'Xỉu': 0 }));
const MD5_NGRAM_DB = { 2: makeCounterMap(), 3: makeCounterMap(), 4: makeCounterMap() };
const MD5_HAMMING_DB = makeCounterMap();
const MD5_DELTA_DB = { 1: makeCounterMap(), 2: makeCounterMap(), 3: makeCounterMap() };
const MD5_HEX_DIGIT_DB = Array.from({ length: 32 }, () => Array.from({ length: 16 }, () => ({ 'Tài': 0, 'Xỉu': 0 })));
const MD5_SUM_MOD_DB = {
  mod3: Array.from({ length: 3 }, () => ({ 'Tài': 0, 'Xỉu': 0 })),
  mod5: Array.from({ length: 5 }, () => ({ 'Tài': 0, 'Xỉu': 0 })),
  mod7: Array.from({ length: 7 }, () => ({ 'Tài': 0, 'Xỉu': 0 })),
};

// Pure JS MD5 (đồng bộ, chạy trên Cloudflare Workers không cần Node crypto)
function md5Hex(inputStr) {
  function rotl(x, n) { return (x << n) | (x >>> (32 - n)); }
  const bytes = new TextEncoder().encode(inputStr);
  const origLen = bytes.length;
  const bitLen = origLen * 8;
  const withOneLen = origLen + 1;
  const padLen = (withOneLen % 64 <= 56) ? (56 - withOneLen % 64) : (120 - withOneLen % 64);
  const buf = new Uint8Array(origLen + 1 + padLen + 8);
  buf.set(bytes);
  buf[origLen] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(buf.length - 8, bitLen >>> 0, true);
  view.setUint32(buf.length - 4, Math.floor(bitLen / 0x100000000) >>> 0, true);

  const K = [
    0xd76aa478,0xe8c7b756,0x242070db,0xc1bdceee,0xf57c0faf,0x4787c62a,0xa8304613,0xfd469501,
    0x698098d8,0x8b44f7af,0xffff5bb1,0x895cd7be,0x6b901122,0xfd987193,0xa679438e,0x49b40821,
    0xf61e2562,0xc040b340,0x265e5a51,0xe9b6c7aa,0xd62f105d,0x02441453,0xd8a1e681,0xe7d3fbc8,
    0x21e1cde6,0xc33707d6,0xf4d50d87,0x455a14ed,0xa9e3e905,0xfcefa3f8,0x676f02d9,0x8d2a4c8a,
    0xfffa3942,0x8771f681,0x6d9d6122,0xfde5380c,0xa4beea44,0x4bdecfa9,0xf6bb4b60,0xbebfbc70,
    0x289b7ec6,0xeaa127fa,0xd4ef3085,0x04881d05,0xd9d4d039,0xe6db99e5,0x1fa27cf8,0xc4ac5665,
    0xf4292244,0x432aff97,0xab9423a7,0xfc93a039,0x655b59c3,0x8f0ccc92,0xffeff47d,0x85845dd1,
    0x6fa87e4f,0xfe2ce6e0,0xa3014314,0x4e0811a1,0xf7537e82,0xbd3af235,0x2ad7d2bb,0xeb86d391,
  ];
  const S = [
    7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22,
    5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20,
    4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23,
    6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21,
  ];
  let a0 = 0x67452301, b0 = 0xefcdab89, c0 = 0x98badcfe, d0 = 0x10325476;
  for (let i = 0; i < buf.length; i += 64) {
    const M = new Uint32Array(16);
    for (let j = 0; j < 16; j++) M[j] = view.getUint32(i + j * 4, true);
    let A = a0, B = b0, C = c0, D = d0;
    for (let k = 0; k < 64; k++) {
      let F, g;
      if (k < 16) { F = (B & C) | (~B & D); g = k; }
      else if (k < 32) { F = (D & B) | (~D & C); g = (5 * k + 1) % 16; }
      else if (k < 48) { F = B ^ C ^ D; g = (3 * k + 5) % 16; }
      else { F = C ^ (B | ~D); g = (7 * k) % 16; }
      const temp = D;
      D = C; C = B;
      B = (B + rotl((A + F + K[k] + M[g]) >>> 0, S[k])) >>> 0;
      A = temp;
    }
    a0 = (a0 + A) >>> 0; b0 = (b0 + B) >>> 0; c0 = (c0 + C) >>> 0; d0 = (d0 + D) >>> 0;
  }
  const out = new Uint8Array(16);
  const ov = new DataView(out.buffer);
  ov.setUint32(0, a0, true); ov.setUint32(4, b0, true); ov.setUint32(8, c0, true); ov.setUint32(12, d0, true);
  return Array.from(out, b => b.toString(16).padStart(2, '0')).join('');
}

function oppTX(v) { return v === 'Tài' ? 'Xỉu' : 'Tài'; }
function countStreakTX(results) {
  if (!results.length) return 0;
  const r0 = results[0]; let c = 1;
  for (let i = 1; i < results.length; i++) { if (results[i] === r0) c++; else break; }
  return c;
}
function countAlternationsTX(results, maxLen = 15) {
  let c = 0;
  for (let i = 0; i < Math.min(results.length - 1, maxLen); i++) {
    if (results[i] !== results[i + 1]) c++; else break;
  }
  return c;
}
function regimeTX(results) {
  if (results.length < 5) return 'balanced';
  const alt = countAlternationsTX(results, 12);
  const streak = countStreakTX(results);
  if (alt >= 4 && alt > streak) return 'alternation';
  if (streak >= 3) return 'streak';
  return 'balanced';
}
function encodeTX(results, length) {
  if (!results || results.length < length) return null;
  let s = '';
  for (let i = 0; i < length; i++) s += results[i] === 'Tài' ? 'T' : 'X';
  return s;
}
function hashDeepMD5(txString, depthLevel = 2) {
  if (!txString) return null;
  let h = md5Hex(`leminh_deep_${depthLevel}|${txString}`);
  for (let k = 0; k < depthLevel - 1; k++) h = md5Hex(`${h}|salt_${depthLevel}`);
  return h;
}
function hashToBits(hex) {
  if (!hex) return [];
  const bits = [];
  for (let i = 0; i < hex.length; i++) {
    const v = parseInt(hex[i], 16);
    for (const sh of [3, 2, 1, 0]) bits.push((v >> sh) & 1);
  }
  return bits;
}
function hammingDist(h1, h2) {
  if (!h1 || !h2 || h1.length !== h2.length) return 0;
  const b1 = hashToBits(h1), b2 = hashToBits(h2);
  let d = 0;
  for (let i = 0; i < b1.length; i++) if (b1[i] !== b2[i]) d++;
  return d;
}
function hashSumMod(hex) {
  if (!hex) return [0, 0, 0];
  let total = 0;
  for (let i = 0; i < hex.length; i++) total += parseInt(hex[i], 16);
  return [total % 3, total % 5, total % 7];
}
function hexDelta(h1, h2) {
  if (!h1 || !h2 || h1.length !== h2.length) return null;
  let out = '';
  for (let i = 0; i < h1.length; i++) out += (parseInt(h1[i], 16) ^ parseInt(h2[i], 16)).toString(16);
  return out;
}
function zScoreLaplace(cnt) {
  const total = cnt['Tài'] + cnt['Xỉu'];
  if (total === 0) return { total: 0, pTai: 0.5, z: 0 };
  const pTai = (cnt['Tài'] + 1) / (total + 2);
  const z = (pTai - 0.5) / Math.sqrt(0.25 / (total + 2));
  return { total, pTai, z };
}

function resetAllDatabasesMD5() {
  for (const d of [5, 7, 10, 13]) HASH_DEEP_DB[d].clear();
  for (let b = 0; b < 128; b++) { MD5_BIT_DB[b]['Tài'] = 0; MD5_BIT_DB[b]['Xỉu'] = 0; }
  for (const ng of [2, 3, 4]) MD5_NGRAM_DB[ng].clear();
  MD5_HAMMING_DB.clear();
  for (const off of [1, 2, 3]) MD5_DELTA_DB[off].clear();
  for (let pos = 0; pos < 32; pos++) for (let val = 0; val < 16; val++) { MD5_HEX_DIGIT_DB[pos][val]['Tài'] = 0; MD5_HEX_DIGIT_DB[pos][val]['Xỉu'] = 0; }
  for (const modName of ['mod3', 'mod5', 'mod7']) for (const bucket of MD5_SUM_MOD_DB[modName]) { bucket['Tài'] = 0; bucket['Xỉu'] = 0; }
}

function learnHashDeepFromHistory(valid) {
  resetAllDatabasesMD5();
  const n = valid.length;
  if (n < 15) return;
  for (const depth of [5, 7, 10, 13]) {
    if (n <= depth) continue;
    const db = HASH_DEEP_DB[depth];
    for (let i = depth; i < n; i++) {
      const history = valid.slice(i - depth, i).map(v => v.result).reverse();
      const tx = encodeTX(history, depth);
      const h = hashDeepMD5(tx, 2);
      if (h) db.get(h)[valid[i].result]++;
    }
  }
  if (n < 20) return;
  const hashList = [];
  for (let i = 13; i < n; i++) {
    const history = valid.slice(i - 13, i).map(v => v.result).reverse();
    const tx = encodeTX(history, 13);
    const h = hashDeepMD5(tx, 2);
    if (h) hashList.push([h, valid[i].result]);
  }
  for (const [h, res] of hashList) {
    const bits = hashToBits(h);
    for (let bitIdx = 0; bitIdx < 128; bitIdx++) if (bits[bitIdx] === 1) MD5_BIT_DB[bitIdx][res]++;
    for (const ngSize of [2, 3, 4]) for (let start = 0; start <= h.length - ngSize; start++) MD5_NGRAM_DB[ngSize].get(h.slice(start, start + ngSize))[res]++;
    for (let pos = 0; pos < Math.min(32, h.length); pos++) MD5_HEX_DIGIT_DB[pos][parseInt(h[pos], 16)][res]++;
    const [m3, m5, m7] = hashSumMod(h);
    MD5_SUM_MOD_DB.mod3[m3][res]++; MD5_SUM_MOD_DB.mod5[m5][res]++; MD5_SUM_MOD_DB.mod7[m7][res]++;
  }
  for (let i = 0; i < hashList.length - 1; i++) {
    const hd = hammingDist(hashList[i][0], hashList[i + 1][0]);
    MD5_HAMMING_DB.get(Math.floor(hd / 8))[hashList[i + 1][1]]++;
  }
  for (let i = 0; i < hashList.length; i++) {
    for (const offset of [1, 2, 3]) {
      if (i + offset < hashList.length) {
        const delta = hexDelta(hashList[i][0], hashList[i + offset][0]);
        if (delta) MD5_DELTA_DB[offset].get(delta)[hashList[i][1]]++;
      }
    }
  }
}

function algoHashDeepLookup(results) {
  const score = { 'Tài': 0, 'Xỉu': 0 };
  let totalSamples = 0;
  for (const [depth, wf] of [[13, 1.0], [10, 0.8], [7, 0.6], [5, 0.4]]) {
    const h = hashDeepMD5(encodeTX(results, depth), 2);
    const db = HASH_DEEP_DB[depth];
    if (!h || !db.has(h)) continue;
    const cnt = db.get(h);
    const { total, pTai, z } = zScoreLaplace(cnt);
    if (total < 2) continue;
    score[pTai > 0.5 ? 'Tài' : 'Xỉu'] += Math.min(24, 10 + Math.abs(z) * 4) * wf;
    totalSamples += total;
  }
  if (totalSamples < 3 || score['Tài'] === score['Xỉu']) return null;
  const pred = score['Tài'] > score['Xỉu'] ? 'Tài' : 'Xỉu';
  const zTotal = (Math.max(score['Tài'], score['Xỉu']) / (score['Tài'] + score['Xỉu']) - 0.5) * 4;
  if (Math.abs(zTotal) < 1.2) return null;
  return [pred, Math.min(25, 10 + Math.abs(zTotal) * 5), `hash_deep_multi_${totalSamples}`];
}
function algoMd5BitAnalysis(results) {
  if (results.length < 13) return null;
  const bits = hashToBits(hashDeepMD5(encodeTX(results, 13), 2));
  if (bits.length < 128) return null;
  let st = 0, sx = 0, active = 0;
  for (let b = 0; b < 128; b++) {
    if (bits[b] !== 1) continue;
    const { total, pTai, z } = zScoreLaplace(MD5_BIT_DB[b]);
    if (total < 5 || Math.abs(z) < 0.8) continue;
    const w = Math.abs(z) * 2;
    if (pTai > 0.5) st += w; else sx += w;
    active++;
  }
  if (active < 5 || st === sx) return null;
  const ratio = Math.max(st, sx) / (st + sx);
  if (ratio < 0.58) return null;
  return [st > sx ? 'Tài' : 'Xỉu', Math.min(22, 10 + (ratio - 0.5) * 40), `md5_bit_${active}`];
}
function algoMd5Ngram(results) {
  if (results.length < 13) return null;
  const h = hashDeepMD5(encodeTX(results, 13), 2);
  if (!h) return null;
  let st = 0, sx = 0, grams = 0;
  for (const [ng, wf] of [[2, 0.5], [3, 1.0], [4, 1.5]]) {
    const db = MD5_NGRAM_DB[ng];
    for (let i = 0; i <= h.length - ng; i++) {
      const g = h.slice(i, i + ng);
      if (!db.has(g)) continue;
      const { total, pTai, z } = zScoreLaplace(db.get(g));
      if (total < 3 || Math.abs(z) < 1.0) continue;
      const w = Math.abs(z) * 2 * wf;
      if (pTai > 0.5) st += w; else sx += w;
      grams++;
    }
  }
  if (grams < 8 || st === sx) return null;
  const ratio = Math.max(st, sx) / (st + sx);
  if (ratio < 0.58) return null;
  return [st > sx ? 'Tài' : 'Xỉu', Math.min(20, 10 + (ratio - 0.5) * 35), `md5_ngram_${grams}`];
}
function algoMd5Hamming(results) {
  if (results.length < 15) return null;
  const hNow = hashDeepMD5(encodeTX(results, 13), 2);
  const hPrev = hashDeepMD5(encodeTX(results.slice(1), 13), 2);
  if (!hNow || !hPrev) return null;
  const hd = hammingDist(hNow, hPrev);
  const binKey = Math.floor(hd / 8);
  if (!MD5_HAMMING_DB.has(binKey)) return null;
  const { total, pTai, z } = zScoreLaplace(MD5_HAMMING_DB.get(binKey));
  if (total < 4 || Math.abs(z) < 1.2) return null;
  return [pTai > 0.5 ? 'Tài' : 'Xỉu', Math.min(18, 10 + Math.abs(z) * 3), `md5_hamming_${hd}`];
}
function algoMd5DeltaChain(results) {
  const n = results.length;
  if (n < 15) return null;
  const hNow = hashDeepMD5(encodeTX(results, 13), 2);
  if (!hNow) return null;
  let st = 0, sx = 0, hits = 0;
  for (const offset of [1, 2, 3]) {
    if (n <= 13 + offset - 1) continue;
    const delta = hexDelta(hNow, hashDeepMD5(encodeTX(results.slice(offset), 13), 2));
    if (!delta || !MD5_DELTA_DB[offset].has(delta)) continue;
    const { total, pTai, z } = zScoreLaplace(MD5_DELTA_DB[offset].get(delta));
    if (total < 2 || Math.abs(z) < 1.0) continue;
    const w = Math.abs(z) * 2 * (1 / offset);
    if (pTai > 0.5) st += w; else sx += w;
    hits++;
  }
  if (hits < 1 || st === sx) return null;
  const ratio = Math.max(st, sx) / (st + sx);
  if (ratio < 0.58) return null;
  return [st > sx ? 'Tài' : 'Xỉu', Math.min(20, 10 + (ratio - 0.5) * 30), `md5_delta_${hits}`];
}
function algoMd5HexDigit(results) {
  if (results.length < 13) return null;
  const h = hashDeepMD5(encodeTX(results, 13), 2);
  if (!h) return null;
  let st = 0, sx = 0, active = 0;
  for (let pos = 0; pos < Math.min(32, h.length); pos++) {
    const { total, pTai, z } = zScoreLaplace(MD5_HEX_DIGIT_DB[pos][parseInt(h[pos], 16)]);
    if (total < 5 || Math.abs(z) < 1.0) continue;
    const w = Math.abs(z) * 2;
    if (pTai > 0.5) st += w; else sx += w;
    active++;
  }
  if (active < 5 || st === sx) return null;
  const ratio = Math.max(st, sx) / (st + sx);
  if (ratio < 0.58) return null;
  return [st > sx ? 'Tài' : 'Xỉu', Math.min(20, 10 + (ratio - 0.5) * 35), `md5_hex_digit_${active}`];
}
function algoMd5SumMod(results) {
  if (results.length < 13) return null;
  const h = hashDeepMD5(encodeTX(results, 13), 2);
  if (!h) return null;
  const [m3, m5, m7] = hashSumMod(h);
  let st = 0, sx = 0, hits = 0;
  for (const [modName, key, wf] of [['mod3', m3, 0.7], ['mod5', m5, 1.0], ['mod7', m7, 1.3]]) {
    const { total, pTai, z } = zScoreLaplace(MD5_SUM_MOD_DB[modName][key]);
    if (total < 5 || Math.abs(z) < 1.0) continue;
    const w = Math.abs(z) * 2 * wf;
    if (pTai > 0.5) st += w; else sx += w;
    hits++;
  }
  if (hits < 1 || st === sx) return null;
  const ratio = Math.max(st, sx) / (st + sx);
  if (ratio < 0.58) return null;
  return [st > sx ? 'Tài' : 'Xỉu', Math.min(18, 10 + (ratio - 0.5) * 30), `md5_sum_mod_${hits}`];
}
function algo5pAlternation(results) {
  const n = results.length;
  if (n < 10) return null;
  const last5 = results.slice(0, 5);
  let alt = 0;
  for (let i = 0; i < 4; i++) if (last5[i] !== last5[i + 1]) alt++;
  const key5 = last5.join(',');
  let tNext = 0, xNext = 0;
  for (let i = 0; i < Math.min(n - 5, 50); i++) {
    if (results.slice(i, i + 5).join(',') === key5) { if (results[i + 5] === 'Tài') tNext++; else xNext++; }
  }
  const tot = tNext + xNext;
  const pTai = (tNext + 1) / (tot + 2);
  if (alt === 4) {
    if (tot >= 3 && pTai >= 0.62) return ['Tài', Math.min(24, 13 + (pTai - 0.5) * 25), '5p_alt_data_T'];
    if (tot >= 3 && pTai <= 0.38) return ['Xỉu', Math.min(24, 13 + (0.5 - pTai) * 25), '5p_alt_data_X'];
    return [oppTX(last5[0]), 18, '5p_alt_continue'];
  }
  if (alt === 3) {
    if (tot >= 3 && pTai >= 0.62) return ['Tài', Math.min(22, 12 + (pTai - 0.5) * 22), '5p_alt_reverse_data_T'];
    if (tot >= 3 && pTai <= 0.38) return ['Xỉu', Math.min(22, 12 + (0.5 - pTai) * 22), '5p_alt_reverse_data_X'];
    return [oppTX(last5[0]), 15, '5p_alt_reverse'];
  }
  return null;
}
function algoTrendBreak(results) {
  const n = results.length;
  if (n < 20) return null;
  const b = results.slice(0, 20).reverse().map(r => r === 'Tài' ? 1 : 0);
  const xMean = 9.5, yMean = b.reduce((a, c) => a + c, 0) / 20;
  let num = 0, den = 0;
  for (let i = 0; i < 20; i++) { num += (i - xMean) * (b[i] - yMean); den += (i - xMean) ** 2; }
  const slope = den ? num / den : 0;
  const last3Sum = b[17] + b[18] + b[19];
  if (slope > 0.04 && last3Sum <= 1) return ['Tài', Math.min(20, 12 + Math.abs(slope) * 30), 'trend_bounce_T'];
  if (slope < -0.04 && last3Sum >= 2) return ['Xỉu', Math.min(20, 12 + Math.abs(slope) * 30), 'trend_bounce_X'];
  if (Math.abs(slope) > 0.08) {
    const lastDir = last3Sum >= 2 ? 'Tài' : 'Xỉu';
    if ((slope > 0 && lastDir === 'Tài') || (slope < 0 && lastDir === 'Xỉu')) return [lastDir, Math.min(18, 12 + Math.abs(slope) * 25), 'trend_continue'];
  }
  return null;
}
function algoBreakRhythm(results) {
  if (results.length < 12) return null;
  const last8 = results.slice(0, 8);
  let alt = 0;
  for (let i = 0; i < 7; i++) if (last8[i] !== last8[i + 1]) alt++;
  if (alt >= 5 && alt <= 6) return [oppTX(last8[0]), 16, 'break_rhythm_alt'];
  if (alt <= 2) return [last8[0], 14, 'break_rhythm_streak'];
  return null;
}
function dataMarkov2(results) {
  const n = results.length;
  if (n < 20) return null;
  const counts = { 'Tài': 1, 'Xỉu': 1 };
  for (let i = 0; i < Math.min(n - 2, 60); i++) {
    if (results[i + 2] === results[1] && results[i + 1] === results[0]) counts[results[i]]++;
  }
  const total = counts['Tài'] + counts['Xỉu'];
  if (total < 6) return null;
  const z = (counts['Tài'] / total - 0.5) / Math.sqrt(0.25 / total);
  if (Math.abs(z) < 1.2) return null;
  return [counts['Tài'] / total > 0.5 ? 'Tài' : 'Xỉu', Math.min(20, 9 + Math.abs(z) * 3), 'markov2_data'];
}
function dataPattern3(results) {
  const n = results.length;
  if (n < 25) return null;
  const key = results.slice(0, 3).join(',');
  let tNext = 0, xNext = 0;
  for (let i = 0; i < Math.min(n - 3, 60); i++) {
    if (results.slice(i, i + 3).join(',') === key) { if (results[i + 3] === 'Tài') tNext++; else xNext++; }
  }
  const tot = tNext + xNext;
  if (tot < 4) return null;
  const p = (tNext + 1) / (tot + 2);
  if (p >= 0.68) return ['Tài', Math.min(18, 10 + (p - 0.5) * 20), 'pattern3_data'];
  if (p <= 0.32) return ['Xỉu', Math.min(18, 10 + (0.5 - p) * 20), 'pattern3_data'];
  return null;
}
function dataAlternation(results) {
  if (results.length < 4) return null;
  const alt = countAlternationsTX(results);
  if (alt >= 8) return [oppTX(results[0]), 28, 'alt_8plus'];
  if (alt >= 6) return [oppTX(results[0]), 24, 'alt_6_7'];
  if (alt >= 4) return [oppTX(results[0]), 17, 'alt_4_5'];
  if (alt >= 3) return [oppTX(results[0]), 11, 'alt_3'];
  return null;
}
function dataStreakBreak(results) {
  const n = results.length;
  if (n < 25) return null;
  const streak = countStreakTX(results);
  if (streak < 3) return null;
  const current = results[0];
  let breaks = 0, totals = 0, i = 0;
  while (i < n - 1) {
    let j = i, cnt = 1;
    while (j + 1 < n && results[j] === results[j + 1]) { cnt++; j++; }
    if (cnt >= streak && results[i] === current) { totals++; if (j + 1 < n && results[j + 1] !== current) breaks++; }
    i = j + 1;
  }
  if (totals < 4) return null;
  const pBreak = (breaks + 1) / (totals + 2);
  if (pBreak >= 0.65) return [oppTX(current), Math.min(18, 10 + (pBreak - 0.5) * 20), 'streak_break_data'];
  if (pBreak <= 0.35) return [current, Math.min(15, 10 + (0.5 - pBreak) * 15), 'streak_continue_data'];
  return null;
}
function dataBayesRatio(results) {
  const n = results.length;
  if (n < 15) return null;
  const win = results.slice(0, Math.min(30, n));
  const tai = win.filter(x => x === 'Tài').length;
  const alpha = 10 + tai, beta = 10 + (win.length - tai);
  const pTai = alpha / (alpha + beta);
  const std = Math.sqrt((alpha * beta) / ((alpha + beta) ** 2 * (alpha + beta + 1)));
  const z = std ? Math.abs((pTai - 0.5) / std) : 0;
  if (z < 1.5) return null;
  return [pTai > 0.5 ? 'Tài' : 'Xỉu', Math.min(16, 9 + z * 2), 'bayes_data'];
}
function dataTilt(results) {
  const n = results.length;
  if (n < 12) return null;
  for (const [w, hi, lo, wgt] of [[8, 7, 1, 15], [12, 10, 2, 13]]) {
    if (n < w) continue;
    const tc = results.slice(0, w).filter(x => x === 'Tài').length;
    if (tc >= hi) return ['Xỉu', wgt, `tilt_tai_${w}`];
    if (tc <= lo) return ['Tài', wgt, `tilt_xiu_${w}`];
  }
  return null;
}

function analyzeFullBridge(results) {
  if (results.length < 3) return [];
  const fns = [
    algoMd5BitAnalysis, algoMd5Ngram, algoMd5Hamming, algoMd5DeltaChain,
    algoMd5HexDigit, algoMd5SumMod, algoHashDeepLookup, algo5pAlternation,
    algoTrendBreak, algoBreakRhythm, dataMarkov2, dataPattern3,
    dataAlternation, dataStreakBreak, dataBayesRatio, dataTilt,
  ];
  const signals = [];
  for (const fn of fns) {
    try { const s = fn(results); if (s) signals.push(s); } catch (_) {}
  }
  return signals;
}

function fullBridgePredictAdaptive(results) {
  const n = results.length;
  if (n === 0) return ['Tài', 50, []];
  if (n === 1) return [oppTX(results[0]), 52, []];
  if (n === 2) return [results[0] === results[1] ? oppTX(results[0]) : results[1], results[0] === results[1] ? 55 : 52, []];

  const stats = new Map();
  const replayCount = Math.min(REPLAY_N_MD5, n - 3);
  for (let j = 0; j < replayCount; j++) {
    const history = results.slice(j + 1), actual = results[j];
    const decay = Math.exp(-j / Math.max(replayCount / 2.0, 1.0));
    for (const [predSig, , name] of analyzeFullBridge(history)) {
      if (!stats.has(name)) stats.set(name, { wins: 0, total: 0 });
      const st = stats.get(name);
      st.total += decay;
      if (predSig === actual) st.wins += decay;
    }
  }
  const signals = analyzeFullBridge(results);
  if (!signals.length) return [results[0], 52, []];
  const regime = regimeTX(results);
  let st = 0, sx = 0;
  const detail = [];
  for (const [predSig, weight, name] of signals) {
    const s = stats.get(name) || { wins: 0, total: 0 };
    const acc = s.total >= 3 ? (s.wins + 1.0) / (s.total + 2.0) : 0.5;
    let mult = 0.4 + Math.max(0, Math.min(1.9, (acc - 0.3) * 3.0));
    if (regime === 'streak' && name.includes('break')) mult *= 1.10;
    else if (regime === 'alternation' && (name.includes('alt') || name.includes('5p'))) mult *= 1.15;
    if (name.includes('trend_') || name.includes('rhythm_')) mult *= 1.12;
    if (name.includes('md5_')) mult *= 1.08;
    const adj = weight * mult;
    if (predSig === 'Tài') st += adj; else sx += adj;
    detail.push({ name, pred: predSig, base_weight: weight, accuracy: Math.round(acc * 1000) / 1000, adjusted_weight: Math.round(adj * 100) / 100 });
  }
  const total = st + sx;
  if (total === 0) return [results[0], 50, detail];
  let pred, ratio;
  if (st > sx) { pred = 'Tài'; ratio = st / total; }
  else if (sx > st) { pred = 'Xỉu'; ratio = sx / total; }
  else return [oppTX(results[0]), 50, detail];
  let conf = 50 + (ratio - 0.5) * 100;
  const cap = Math.min(1, total / 50);
  conf = conf * cap + 50 * (1 - cap);
  if (ratio >= 0.72) conf += 5;
  if (signals.length < 3) conf -= 5;
  return [pred, Math.round(clamp(conf, 50, MAX_CONFIDENCE_MD5)), detail];
}

function applyRecoveryMD5(basePred, conf, lossStreak, results) {
  if (lossStreak < 1) return [basePred, conf, false, null];
  const regime = results ? regimeTX(results) : 'balanced';
  if (lossStreak === 1) return [basePred, Math.max(50, conf - (regime === 'alternation' ? 3 : 5)), false, regime === 'alternation' ? 'hold_alt' : 'soft_hold'];
  if (lossStreak === 2) {
    const tr = results ? algoTrendBreak(results) : null;
    const rh = results ? algoBreakRhythm(results) : null;
    if (regime === 'alternation') return [basePred, Math.max(55, conf - 3), false, 'hold_alt_2'];
    if (regime === 'streak') return [oppTX(basePred), Math.min(MAX_CONFIDENCE_MD5, Math.max(conf, 75)), true, 'flip_streak_2'];
    if (tr && tr[0] === oppTX(basePred)) return [oppTX(basePred), Math.min(MAX_CONFIDENCE_MD5, Math.max(conf, 74)), true, 'flip_trend_2'];
    if (rh && rh[0] === oppTX(basePred)) return [oppTX(basePred), Math.min(MAX_CONFIDENCE_MD5, Math.max(conf, 73)), true, 'flip_rhythm_2'];
    return [oppTX(basePred), Math.min(MAX_CONFIDENCE_MD5, Math.max(conf, 72)), true, 'flip_2'];
  }
  if (lossStreak === 3) {
    if (regime === 'alternation') return results && results.length >= 3 ? [results[0], Math.min(MAX_CONFIDENCE_MD5, Math.max(conf, 72)), false, 'follow_3'] : [basePred, Math.max(55, conf - 5), false, 'hold_alt_3'];
    return [oppTX(basePred), Math.min(MAX_CONFIDENCE_MD5, conf + 12), true, 'flip_3_strong'];
  }
  if (lossStreak >= 5) return [oppTX(basePred), Math.min(MAX_CONFIDENCE_MD5, conf + 15), true, 'flip_5plus'];
  return [oppTX(basePred), Math.min(MAX_CONFIDENCE_MD5, conf + 13), true, 'flip_4'];
}

class Md5MinhPredictor {
  constructor() { this.selfLearning = new SelfLearning(); }
  getPrediction(recordsSorted, doiSoat) {
    if (!recordsSorted || recordsSorted.length < 10) return null;
    const valid = recordsSorted.map(r => ({ phien: r.phien, result: r.tx === TAI ? 'Tài' : 'Xỉu', dice: [r.d1, r.d2, r.d3] }));
    learnHashDeepFromHistory(valid);
    const resultsNewestFirst = recordsSorted.slice().reverse().map(r => r.tx === TAI ? 'Tài' : 'Xỉu');
    const [basePred, baseConf, detail] = fullBridgePredictAdaptive(resultsNewestFirst);

    let lossStreak = 0;
    for (const item of (doiSoat || [])) {
      if (!item.dung) lossStreak++;
      else break;
    }
    const [recPred, recConf, flipped, recoveryReason] = applyRecoveryMD5(basePred, baseConf, lossStreak, resultsNewestFirst);
    const finalPredTx = this.selfLearning.applyReverse(recPred === 'Tài' ? 'tài' : 'xỉu');
    const finalConf = this.selfLearning.getConfidenceAdjustment(recConf);

    return {
      prediction: finalPredTx,
      confidence: finalConf,
      usedAlgo: recoveryReason ? `tt_minh_10g2:${recoveryReason}` : 'tt_minh_10g2',
      reverseMode: this.selfLearning.reverseMode,
      cheatDetected: flipped,
      cheatProbability: lossStreak / 10,
      signalsCount: detail.length,
    };
  }
}


*/

const predictorStore = { md5: null, hu: null };
function getPredictor(tableId) {
  if (!predictorStore[tableId]) {
    predictorStore[tableId] = new Lc79Predictor(tableId);
  }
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

  const predictor = getPredictor(tbl.id);
  if (predictor && predictor.selfLearning) {
    predictor.selfLearning.recordResult(mem.pending.du_doan_tx === 'T' ? 'tài' : 'xỉu', latest.tx);
  }
}

/* ============ UI / ADMIN (giữ nguyên) ============ */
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
const PIP_UI_MD5 = '<!DOCTYPE html>\n<html lang="vi">\n<head>\n  <meta charset="UTF-8" />\n  <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n  <title>ZeussS · INFERNO PIP V5</title>\n  <style>\n    * { box-sizing: border-box; margin: 0; padding: 0; }\n    html, body {\n      width: 100%;\n      height: 100%;\n      overflow: hidden;\n      background: #0b060a;\n      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;\n    }\n\n    #game-frame {\n      width: 100vw;\n      height: 100vh;\n      border: none;\n      display: block;\n    }\n\n    /* Nút "=" cố định ở góc màn hình */\n    #menu-toggle {\n      position: fixed;\n      top: 10px;\n      left: 10px;\n      z-index: 10000;\n      width: 28px;\n      height: 28px;\n      border-radius: 6px;\n      border: 1px solid rgba(255, 255, 255, 0.25);\n      background: rgba(16, 10, 14, 0.92);\n      color: #f8fafc;\n      font-size: 14px;\n      font-weight: 900;\n      cursor: pointer;\n      display: flex;\n      align-items: center;\n      justify-content: center;\n      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.6);\n    }\n    #menu-toggle:hover { filter: brightness(1.2); }\n\n    /* Menu thả ra khi ấn "=" */\n    #quick-menu {\n      display: none;\n      position: fixed;\n      top: 44px;\n      left: 10px;\n      z-index: 10000;\n      flex-direction: column;\n      gap: 4px;\n      width: 138px;\n      padding: 6px;\n      border-radius: 8px;\n      background: rgba(15, 9, 13, 0.96);\n      border: 1px solid rgba(255, 255, 255, 0.18);\n      box-shadow: 0 10px 24px rgba(0, 0, 0, 0.7);\n    }\n    #quick-menu.open { display: flex; }\n    #quick-menu button {\n      border: 1px solid rgba(255, 255, 255, 0.16);\n      background: rgba(255, 255, 255, 0.08);\n      color: #f8fafc;\n      border-radius: 6px;\n      padding: 5px 7px;\n      font-size: 10px;\n      font-weight: 800;\n      text-align: left;\n      cursor: pointer;\n      font-family: inherit;\n    }\n    #quick-menu button:hover { background: rgba(255, 255, 255, 0.18); }\n\n    /* UI INFERNO PIP V5 thu nhỏ gọn, kéo thả toàn bộ khung */\n    #pip-ui {\n      --accent: #ff2d55;\n      --accent-soft: rgba(255, 45, 85, 0.24);\n      --border: rgba(255, 90, 120, 0.6);\n      --glow: 0 0 12px rgba(255, 45, 85, 0.55);\n\n      position: fixed;\n      top: 48px;\n      right: 14px;\n      z-index: 9999;\n      width: 158px;\n      padding: 5px 7px 6px;\n      border-radius: 8px;\n      background: linear-gradient(180deg, rgba(24, 10, 16, 0.96), rgba(11, 6, 10, 0.97));\n      border: 1px solid var(--border);\n      box-shadow: 0 10px 24px rgba(0, 0, 0, 0.75), var(--glow);\n      color: var(--accent);\n      user-select: none;\n      -webkit-user-select: none;\n      touch-action: none;\n      cursor: grab;\n      transform-origin: center center;\n    }\n    #pip-ui:active { cursor: grabbing; }\n\n    /* Khi dự đoán XỈU -> TOÀN BỘ chữ, viền, thanh tỉ lệ chuyển XANH LÁ */\n    #pip-ui.is-xiu {\n      --accent: #22c55e;\n      --accent-soft: rgba(34, 197, 94, 0.24);\n      --border: rgba(34, 197, 94, 0.65);\n      --glow: 0 0 12px rgba(34, 197, 94, 0.55);\n      background: linear-gradient(180deg, rgba(8, 22, 15, 0.96), rgba(6, 13, 10, 0.97));\n    }\n\n    #pip-ui.hidden { display: none; }\n\n    .pip-top-tag {\n      font-size: 7.5px;\n      font-weight: 800;\n      letter-spacing: 0.8px;\n      text-align: right;\n      color: var(--accent);\n      opacity: 0.9;\n      margin-bottom: 2px;\n      pointer-events: none;\n    }\n\n    .pip-bar-line {\n      height: 2px;\n      border-radius: 999px;\n      background: linear-gradient(90deg, #3b82f6, var(--accent));\n      margin-bottom: 5px;\n      pointer-events: none;\n    }\n\n    .pip-header {\n      display: flex;\n      align-items: center;\n      justify-content: space-between;\n      gap: 4px;\n      margin-bottom: 4px;\n      pointer-events: none;\n    }\n\n    .pip-mode {\n      font-size: 8.5px;\n      font-weight: 900;\n      color: #60a5fa;\n      letter-spacing: 0.5px;\n    }\n    #pip-ui.is-xiu .pip-mode { color: var(--accent); }\n\n    .pip-session {\n      font-size: 8.5px;\n      font-weight: 800;\n      padding: 1px 4px;\n      border-radius: 4px;\n      background: rgba(255, 255, 255, 0.06);\n      border: 1px solid var(--border);\n      color: var(--accent);\n    }\n\n    .pip-pick {\n      text-align: center;\n      font-size: 24px;\n      font-weight: 900;\n      letter-spacing: 2px;\n      line-height: 1.1;\n      padding: 6px 0 7px;\n      color: var(--accent);\n      text-shadow: 0 0 14px var(--accent-soft), 0 0 6px var(--accent);\n      pointer-events: none;\n    }\n\n    .pip-rate-head {\n      display: flex;\n      justify-content: space-between;\n      align-items: center;\n      font-size: 8px;\n      font-weight: 800;\n      letter-spacing: 0.3px;\n      color: var(--accent);\n      margin-bottom: 3px;\n      pointer-events: none;\n    }\n\n    .pip-track {\n      width: 100%;\n      height: 4.5px;\n      border-radius: 999px;\n      background: rgba(255, 255, 255, 0.09);\n      overflow: hidden;\n      margin-bottom: 4px;\n      pointer-events: none;\n    }\n    .pip-fill {\n      height: 100%;\n      width: 50%;\n      background: var(--accent);\n      box-shadow: 0 0 8px var(--accent);\n      transition: width 0.3s ease;\n    }\n\n    .pip-status {\n      font-size: 7.5px;\n      font-weight: 800;\n      letter-spacing: 0.4px;\n      color: var(--accent);\n      opacity: 0.9;\n      white-space: nowrap;\n      overflow: hidden;\n      text-overflow: ellipsis;\n      pointer-events: none;\n    }\n  </style>\n</head>\n<body>\n  <iframe id="game-frame" src="https://play.lc79.cool" allow="autoplay; fullscreen"></iframe>\n\n  <button id="menu-toggle" title="Menu UI">=</button>\n  <div id="quick-menu">\n    <button id="act-rotate">↻ Xoay UI (0°/90°/180°/270°)</button>\n    <button id="act-hide">👁 Ẩn / Hiện UI</button>\n    <button id="act-reset">↺ Reset vị trí UI</button>\n  </div>\n\n  <div id="pip-ui" aria-label="INFERNO PIP V5">\n    <div class="pip-top-tag">INFERNO PIP V5</div>\n    <div class="pip-bar-line"></div>\n    <div class="pip-header">\n      <span class="pip-mode">MD5</span>\n      <span class="pip-session" id="pip-session">#---</span>\n    </div>\n    <div class="pip-pick" id="pip-pick">---</div>\n    <div class="pip-rate-head">\n      <span>TỈ LỆ THẮNG</span>\n      <span id="pip-rate">--%</span>\n    </div>\n    <div class="pip-track">\n      <div class="pip-fill" id="pip-fill"></div>\n    </div>\n    <div class="pip-status" id="pip-status">STATUS: CONNECTING</div>\n  </div>\n\n  <script>\n    (() => {\n      const API_URL = "https://xinchaonam2027-loce79.adamzeus28.workers.dev/predict/md5?token=ZEUSS_679c4YDXSgyCXmYgspgz";\n\n      const menuToggle = document.getElementById("menu-toggle");\n      const quickMenu = document.getElementById("quick-menu");\n      const pipUi = document.getElementById("pip-ui");\n\n      const elSession = document.getElementById("pip-session");\n      const elPick = document.getElementById("pip-pick");\n      const elRate = document.getElementById("pip-rate");\n      const elFill = document.getElementById("pip-fill");\n      const elStatus = document.getElementById("pip-status");\n\n      let rotDeg = 0;\n      let isHidden = false;\n\n      function applyTransform() {\n        pipUi.style.transform = `rotate(${rotDeg}deg)`;\n      }\n\n      menuToggle.addEventListener("click", (e) => {\n        e.stopPropagation();\n        quickMenu.classList.toggle("open");\n      });\n      document.addEventListener("click", (e) => {\n        if (!quickMenu.contains(e.target) && e.target !== menuToggle) {\n          quickMenu.classList.remove("open");\n        }\n      });\n\n      document.getElementById("act-rotate").addEventListener("click", () => {\n        rotDeg = (rotDeg + 90) % 360;\n        applyTransform();\n      });\n\n      document.getElementById("act-hide").addEventListener("click", (e) => {\n        isHidden = !isHidden;\n        pipUi.classList.toggle("hidden", isHidden);\n        e.target.textContent = isHidden ? "👁 Hiện UI" : "👁 Ẩn / Hiện UI";\n      });\n\n      document.getElementById("act-reset").addEventListener("click", () => {\n        rotDeg = 0;\n        pipUi.style.left = "auto";\n        pipUi.style.top = "48px";\n        pipUi.style.right = "14px";\n        applyTransform();\n      });\n\n      let dragging = false, dx = 0, dy = 0, activePointerId = null;\n\n      function startDrag(clientX, clientY) {\n        dragging = true;\n        const r = pipUi.getBoundingClientRect();\n        dx = clientX - r.left;\n        dy = clientY - r.top;\n        pipUi.style.left = `${r.left}px`;\n        pipUi.style.top = `${r.top}px`;\n        pipUi.style.right = "auto";\n      }\n\n      function moveDrag(clientX, clientY) {\n        if (!dragging) return;\n        const r = pipUi.getBoundingClientRect();\n        const maxX = window.innerWidth - r.width - 6;\n        const maxY = window.innerHeight - r.height - 6;\n        const nextLeft = Math.min(Math.max(6, clientX - dx), Math.max(6, maxX));\n        const nextTop = Math.min(Math.max(6, clientY - dy), Math.max(6, maxY));\n        pipUi.style.left = `${nextLeft}px`;\n        pipUi.style.top = `${nextTop}px`;\n      }\n\n      function endDrag() {\n        dragging = false;\n        activePointerId = null;\n      }\n\n      if (window.PointerEvent) {\n        pipUi.addEventListener("pointerdown", (e) => {\n          if (e.button !== undefined && e.button !== 0 && e.pointerType === "mouse") return;\n          activePointerId = e.pointerId;\n          try { pipUi.setPointerCapture(e.pointerId); } catch (_) {}\n          startDrag(e.clientX, e.clientY);\n          e.preventDefault();\n        });\n        pipUi.addEventListener("pointermove", (e) => {\n          if (!dragging || e.pointerId !== activePointerId) return;\n          moveDrag(e.clientX, e.clientY);\n        });\n        pipUi.addEventListener("pointerup", endDrag);\n        pipUi.addEventListener("pointercancel", endDrag);\n      } else {\n        pipUi.addEventListener("mousedown", (e) => {\n          if (e.button !== 0) return;\n          startDrag(e.clientX, e.clientY);\n          e.preventDefault();\n        });\n        window.addEventListener("mousemove", (e) => moveDrag(e.clientX, e.clientY));\n        window.addEventListener("mouseup", endDrag);\n        pipUi.addEventListener("touchstart", (e) => {\n          const t = e.touches[0];\n          if (t) startDrag(t.clientX, t.clientY);\n        }, { passive: false });\n        window.addEventListener("touchmove", (e) => {\n          if (!dragging) return;\n          const t = e.touches[0];\n          if (t) {\n            e.preventDefault();\n            moveDrag(t.clientX, t.clientY);\n          }\n        }, { passive: false });\n        window.addEventListener("touchend", endDrag);\n      }\n\n      function pickVal(obj, keys, depth = 0) {\n        if (!obj || typeof obj !== "object" || depth > 4) return undefined;\n        for (const k of keys) {\n          if (obj[k] !== undefined && obj[k] !== null && obj[k] !== "") return obj[k];\n        }\n        for (const v of Object.values(obj)) {\n          if (v && typeof v === "object") {\n            const found = pickVal(v, keys, depth + 1);\n            if (found !== undefined) return found;\n          }\n        }\n        return undefined;\n      }\n\n      function nextSession(raw) {\n        if (raw === undefined || raw === null || raw === "---") return "---";\n        const s = String(raw).trim();\n        if (/^\\d+$/.test(s)) return (BigInt(s) + 1n).toString();\n        const m = s.match(/^(.*?)(\\d+)$/);\n        return m ? m[1] + (BigInt(m[2]) + 1n).toString() : s;\n      }\n\n      function parseApi(rawText) {\n        let data;\n        try { data = JSON.parse(rawText); } catch (_) {\n          const ms = rawText.match(/(?:phiên|session|round|issue)[#:\\s-]*([A-Za-z0-9_-]+)/i);\n          const mp = rawText.match(/\\b(tài|tai|xỉu|xiu)\\b/i);\n          const mc = rawText.match(/(\\d{1,3}(?:\\.\\d+)?)\\s*%/);\n          return {\n            phien: nextSession(ms ? ms[1] : "---"),\n            pick: mp ? (/tài|tai/i.test(mp[1]) ? "TÀI" : "XỈU") : "---",\n            rate: mc ? parseFloat(mc[1]) : null,\n          };\n        }\n\n        const nextS = pickVal(data, ["next_phien", "next_session", "next_round", "phien_tiep", "phien_sau"]);\n        const baseS = pickVal(data, ["phien", "session", "round", "issue", "id", "turn", "game_id"]);\n        const phien = nextS !== undefined ? String(nextS) : nextSession(baseS ?? "---");\n\n        const rawPick = String(pickVal(data, [\n          "du_doan", "dudoan", "prediction", "pick", "ket_qua", "ketqua", "result", "cmd", "chot"\n        ]) ?? "").toUpperCase();\n\n        let pick = "---";\n        if (rawPick.includes("TÀI") || rawPick.includes("TAI") || rawPick === "T") pick = "TÀI";\n        else if (rawPick.includes("XỈU") || rawPick.includes("XIU") || rawPick === "X") pick = "XỈU";\n        else if (rawPick) pick = rawPick;\n\n        let rate = pickVal(data, ["tin_cay", "tincay", "confidence", "accuracy", "rate", "percent", "ty_le"]);\n        if (typeof rate === "number" && rate > 0 && rate <= 1) rate = rate * 100;\n        const numRate = rate !== undefined ? parseFloat(String(rate).replace(/%$/, "")) : null;\n\n        return { phien, pick, rate: Number.isFinite(numRate) ? numRate : null };\n      }\n\n      let busy = false;\n      async function poll() {\n        if (busy) return;\n        busy = true;\n        try {\n          const sep = API_URL.includes("?") ? "&" : "?";\n          const res = await fetch(`${API_URL}${sep}_t=${Date.now()}`, { cache: "no-store", mode: "cors" });\n          if (!res.ok) throw new Error(`HTTP ${res.status}`);\n          const { phien, pick, rate } = parseApi(await res.text());\n\n          elSession.textContent = `#${phien}`;\n          elPick.textContent = pick;\n          pipUi.classList.toggle("is-xiu", pick === "XỈU");\n\n          if (rate !== null) {\n            const clamped = Math.max(0, Math.min(100, rate));\n            elRate.textContent = `${clamped.toFixed(1)}%`;\n            elFill.style.width = `${clamped}%`;\n          } else {\n            elRate.textContent = "--%";\n            elFill.style.width = "0%";\n          }\n          elStatus.textContent = "STATUS: ACTIVE";\n        } catch (err) {\n          elStatus.textContent = `STATUS: ${err.message.toUpperCase()}`;\n        } finally {\n          busy = false;\n        }\n      }\n\n      poll();\n      setInterval(poll, 4000);\n    })();\n  </script>\n</body>\n</html>';
const PIP_UI_HU = '<!DOCTYPE html>\n<html lang="vi">\n<head>\n  <meta charset="UTF-8" />\n  <meta name="viewport" content="width=device-width, initial-scale=1.0" />\n  <title>ZeussS · INFERNO PIP V5</title>\n  <style>\n    * { box-sizing: border-box; margin: 0; padding: 0; }\n    html, body {\n      width: 100%;\n      height: 100%;\n      overflow: hidden;\n      background: #0b060a;\n      font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;\n    }\n\n    #game-frame {\n      width: 100vw;\n      height: 100vh;\n      border: none;\n      display: block;\n    }\n\n    /* Nút "=" cố định ở góc màn hình */\n    #menu-toggle {\n      position: fixed;\n      top: 10px;\n      left: 10px;\n      z-index: 10000;\n      width: 28px;\n      height: 28px;\n      border-radius: 6px;\n      border: 1px solid rgba(255, 255, 255, 0.25);\n      background: rgba(16, 10, 14, 0.92);\n      color: #f8fafc;\n      font-size: 14px;\n      font-weight: 900;\n      cursor: pointer;\n      display: flex;\n      align-items: center;\n      justify-content: center;\n      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.6);\n    }\n    #menu-toggle:hover { filter: brightness(1.2); }\n\n    /* Menu thả ra khi ấn "=" */\n    #quick-menu {\n      display: none;\n      position: fixed;\n      top: 44px;\n      left: 10px;\n      z-index: 10000;\n      flex-direction: column;\n      gap: 4px;\n      width: 138px;\n      padding: 6px;\n      border-radius: 8px;\n      background: rgba(15, 9, 13, 0.96);\n      border: 1px solid rgba(255, 255, 255, 0.18);\n      box-shadow: 0 10px 24px rgba(0, 0, 0, 0.7);\n    }\n    #quick-menu.open { display: flex; }\n    #quick-menu button {\n      border: 1px solid rgba(255, 255, 255, 0.16);\n      background: rgba(255, 255, 255, 0.08);\n      color: #f8fafc;\n      border-radius: 6px;\n      padding: 5px 7px;\n      font-size: 10px;\n      font-weight: 800;\n      text-align: left;\n      cursor: pointer;\n      font-family: inherit;\n    }\n    #quick-menu button:hover { background: rgba(255, 255, 255, 0.18); }\n\n    /* UI INFERNO PIP V5 thu nhỏ gọn, kéo thả toàn bộ khung */\n    #pip-ui {\n      --accent: #ff2d55;\n      --accent-soft: rgba(255, 45, 85, 0.24);\n      --border: rgba(255, 90, 120, 0.6);\n      --glow: 0 0 12px rgba(255, 45, 85, 0.55);\n\n      position: fixed;\n      top: 48px;\n      right: 14px;\n      z-index: 9999;\n      width: 158px;\n      padding: 5px 7px 6px;\n      border-radius: 8px;\n      background: linear-gradient(180deg, rgba(24, 10, 16, 0.96), rgba(11, 6, 10, 0.97));\n      border: 1px solid var(--border);\n      box-shadow: 0 10px 24px rgba(0, 0, 0, 0.75), var(--glow);\n      color: var(--accent);\n      user-select: none;\n      -webkit-user-select: none;\n      touch-action: none;\n      cursor: grab;\n      transform-origin: center center;\n    }\n    #pip-ui:active { cursor: grabbing; }\n\n    /* Khi dự đoán XỈU -> TOÀN BỘ chữ, viền, thanh tỉ lệ chuyển XANH LÁ */\n    #pip-ui.is-xiu {\n      --accent: #22c55e;\n      --accent-soft: rgba(34, 197, 94, 0.24);\n      --border: rgba(34, 197, 94, 0.65);\n      --glow: 0 0 12px rgba(34, 197, 94, 0.55);\n      background: linear-gradient(180deg, rgba(8, 22, 15, 0.96), rgba(6, 13, 10, 0.97));\n    }\n\n    #pip-ui.hidden { display: none; }\n\n    .pip-top-tag {\n      font-size: 7.5px;\n      font-weight: 800;\n      letter-spacing: 0.8px;\n      text-align: right;\n      color: var(--accent);\n      opacity: 0.9;\n      margin-bottom: 2px;\n      pointer-events: none;\n    }\n\n    .pip-bar-line {\n      height: 2px;\n      border-radius: 999px;\n      background: linear-gradient(90deg, #3b82f6, var(--accent));\n      margin-bottom: 5px;\n      pointer-events: none;\n    }\n\n    .pip-header {\n      display: flex;\n      align-items: center;\n      justify-content: space-between;\n      gap: 4px;\n      margin-bottom: 4px;\n      pointer-events: none;\n    }\n\n    .pip-mode {\n      font-size: 8.5px;\n      font-weight: 900;\n      color: #60a5fa;\n      letter-spacing: 0.5px;\n    }\n    #pip-ui.is-xiu .pip-mode { color: var(--accent); }\n\n    .pip-session {\n      font-size: 8.5px;\n      font-weight: 800;\n      padding: 1px 4px;\n      border-radius: 4px;\n      background: rgba(255, 255, 255, 0.06);\n      border: 1px solid var(--border);\n      color: var(--accent);\n    }\n\n    .pip-pick {\n      text-align: center;\n      font-size: 24px;\n      font-weight: 900;\n      letter-spacing: 2px;\n      line-height: 1.1;\n      padding: 6px 0 7px;\n      color: var(--accent);\n      text-shadow: 0 0 14px var(--accent-soft), 0 0 6px var(--accent);\n      pointer-events: none;\n    }\n\n    .pip-rate-head {\n      display: flex;\n      justify-content: space-between;\n      align-items: center;\n      font-size: 8px;\n      font-weight: 800;\n      letter-spacing: 0.3px;\n      color: var(--accent);\n      margin-bottom: 3px;\n      pointer-events: none;\n    }\n\n    .pip-track {\n      width: 100%;\n      height: 4.5px;\n      border-radius: 999px;\n      background: rgba(255, 255, 255, 0.09);\n      overflow: hidden;\n      margin-bottom: 4px;\n      pointer-events: none;\n    }\n    .pip-fill {\n      height: 100%;\n      width: 50%;\n      background: var(--accent);\n      box-shadow: 0 0 8px var(--accent);\n      transition: width 0.3s ease;\n    }\n\n    .pip-status {\n      font-size: 7.5px;\n      font-weight: 800;\n      letter-spacing: 0.4px;\n      color: var(--accent);\n      opacity: 0.9;\n      white-space: nowrap;\n      overflow: hidden;\n      text-overflow: ellipsis;\n      pointer-events: none;\n    }\n  </style>\n</head>\n<body>\n  <iframe id="game-frame" src="https://play.lc79.cool" allow="autoplay; fullscreen"></iframe>\n\n  <button id="menu-toggle" title="Menu UI">=</button>\n  <div id="quick-menu">\n    <button id="act-rotate">↻ Xoay UI (0°/90°/180°/270°)</button>\n    <button id="act-hide">👁 Ẩn / Hiện UI</button>\n    <button id="act-reset">↺ Reset vị trí UI</button>\n  </div>\n\n  <div id="pip-ui" aria-label="INFERNO PIP V5">\n    <div class="pip-top-tag">INFERNO PIP V5</div>\n    <div class="pip-bar-line"></div>\n    <div class="pip-header">\n      <span class="pip-mode">HU</span>\n      <span class="pip-session" id="pip-session">#---</span>\n    </div>\n    <div class="pip-pick" id="pip-pick">---</div>\n    <div class="pip-rate-head">\n      <span>TỈ LỆ THẮNG</span>\n      <span id="pip-rate">--%</span>\n    </div>\n    <div class="pip-track">\n      <div class="pip-fill" id="pip-fill"></div>\n    </div>\n    <div class="pip-status" id="pip-status">STATUS: CONNECTING</div>\n  </div>\n\n  <script>\n    (() => {\n      const API_URL = "https://xinchaonam2027-loce79.adamzeus28.workers.dev/predict/hu?token=ZEUSS_J7kKLqf5KuM8vUTb9uEh";\n\n      const menuToggle = document.getElementById("menu-toggle");\n      const quickMenu = document.getElementById("quick-menu");\n      const pipUi = document.getElementById("pip-ui");\n\n      const elSession = document.getElementById("pip-session");\n      const elPick = document.getElementById("pip-pick");\n      const elRate = document.getElementById("pip-rate");\n      const elFill = document.getElementById("pip-fill");\n      const elStatus = document.getElementById("pip-status");\n\n      let rotDeg = 0;\n      let isHidden = false;\n\n      function applyTransform() {\n        pipUi.style.transform = `rotate(${rotDeg}deg)`;\n      }\n\n      menuToggle.addEventListener("click", (e) => {\n        e.stopPropagation();\n        quickMenu.classList.toggle("open");\n      });\n      document.addEventListener("click", (e) => {\n        if (!quickMenu.contains(e.target) && e.target !== menuToggle) {\n          quickMenu.classList.remove("open");\n        }\n      });\n\n      document.getElementById("act-rotate").addEventListener("click", () => {\n        rotDeg = (rotDeg + 90) % 360;\n        applyTransform();\n      });\n\n      document.getElementById("act-hide").addEventListener("click", (e) => {\n        isHidden = !isHidden;\n        pipUi.classList.toggle("hidden", isHidden);\n        e.target.textContent = isHidden ? "👁 Hiện UI" : "👁 Ẩn / Hiện UI";\n      });\n\n      document.getElementById("act-reset").addEventListener("click", () => {\n        rotDeg = 0;\n        pipUi.style.left = "auto";\n        pipUi.style.top = "48px";\n        pipUi.style.right = "14px";\n        applyTransform();\n      });\n\n      let dragging = false, dx = 0, dy = 0, activePointerId = null;\n\n      function startDrag(clientX, clientY) {\n        dragging = true;\n        const r = pipUi.getBoundingClientRect();\n        dx = clientX - r.left;\n        dy = clientY - r.top;\n        pipUi.style.left = `${r.left}px`;\n        pipUi.style.top = `${r.top}px`;\n        pipUi.style.right = "auto";\n      }\n\n      function moveDrag(clientX, clientY) {\n        if (!dragging) return;\n        const r = pipUi.getBoundingClientRect();\n        const maxX = window.innerWidth - r.width - 6;\n        const maxY = window.innerHeight - r.height - 6;\n        const nextLeft = Math.min(Math.max(6, clientX - dx), Math.max(6, maxX));\n        const nextTop = Math.min(Math.max(6, clientY - dy), Math.max(6, maxY));\n        pipUi.style.left = `${nextLeft}px`;\n        pipUi.style.top = `${nextTop}px`;\n      }\n\n      function endDrag() {\n        dragging = false;\n        activePointerId = null;\n      }\n\n      if (window.PointerEvent) {\n        pipUi.addEventListener("pointerdown", (e) => {\n          if (e.button !== undefined && e.button !== 0 && e.pointerType === "mouse") return;\n          activePointerId = e.pointerId;\n          try { pipUi.setPointerCapture(e.pointerId); } catch (_) {}\n          startDrag(e.clientX, e.clientY);\n          e.preventDefault();\n        });\n        pipUi.addEventListener("pointermove", (e) => {\n          if (!dragging || e.pointerId !== activePointerId) return;\n          moveDrag(e.clientX, e.clientY);\n        });\n        pipUi.addEventListener("pointerup", endDrag);\n        pipUi.addEventListener("pointercancel", endDrag);\n      } else {\n        pipUi.addEventListener("mousedown", (e) => {\n          if (e.button !== 0) return;\n          startDrag(e.clientX, e.clientY);\n          e.preventDefault();\n        });\n        window.addEventListener("mousemove", (e) => moveDrag(e.clientX, e.clientY));\n        window.addEventListener("mouseup", endDrag);\n        pipUi.addEventListener("touchstart", (e) => {\n          const t = e.touches[0];\n          if (t) startDrag(t.clientX, t.clientY);\n        }, { passive: false });\n        window.addEventListener("touchmove", (e) => {\n          if (!dragging) return;\n          const t = e.touches[0];\n          if (t) {\n            e.preventDefault();\n            moveDrag(t.clientX, t.clientY);\n          }\n        }, { passive: false });\n        window.addEventListener("touchend", endDrag);\n      }\n\n      function pickVal(obj, keys, depth = 0) {\n        if (!obj || typeof obj !== "object" || depth > 4) return undefined;\n        for (const k of keys) {\n          if (obj[k] !== undefined && obj[k] !== null && obj[k] !== "") return obj[k];\n        }\n        for (const v of Object.values(obj)) {\n          if (v && typeof v === "object") {\n            const found = pickVal(v, keys, depth + 1);\n            if (found !== undefined) return found;\n          }\n        }\n        return undefined;\n      }\n\n      function nextSession(raw) {\n        if (raw === undefined || raw === null || raw === "---") return "---";\n        const s = String(raw).trim();\n        if (/^\\d+$/.test(s)) return (BigInt(s) + 1n).toString();\n        const m = s.match(/^(.*?)(\\d+)$/);\n        return m ? m[1] + (BigInt(m[2]) + 1n).toString() : s;\n      }\n\n      function parseApi(rawText) {\n        let data;\n        try { data = JSON.parse(rawText); } catch (_) {\n          const ms = rawText.match(/(?:phiên|session|round|issue)[#:\\s-]*([A-Za-z0-9_-]+)/i);\n          const mp = rawText.match(/\\b(tài|tai|xỉu|xiu)\\b/i);\n          const mc = rawText.match(/(\\d{1,3}(?:\\.\\d+)?)\\s*%/);\n          return {\n            phien: nextSession(ms ? ms[1] : "---"),\n            pick: mp ? (/tài|tai/i.test(mp[1]) ? "TÀI" : "XỈU") : "---",\n            rate: mc ? parseFloat(mc[1]) : null,\n          };\n        }\n\n        const nextS = pickVal(data, ["next_phien", "next_session", "next_round", "phien_tiep", "phien_sau"]);\n        const baseS = pickVal(data, ["phien", "session", "round", "issue", "id", "turn", "game_id"]);\n        const phien = nextS !== undefined ? String(nextS) : nextSession(baseS ?? "---");\n\n        const rawPick = String(pickVal(data, [\n          "du_doan", "dudoan", "prediction", "pick", "ket_qua", "ketqua", "result", "cmd", "chot"\n        ]) ?? "").toUpperCase();\n\n        let pick = "---";\n        if (rawPick.includes("TÀI") || rawPick.includes("TAI") || rawPick === "T") pick = "TÀI";\n        else if (rawPick.includes("XỈU") || rawPick.includes("XIU") || rawPick === "X") pick = "XỈU";\n        else if (rawPick) pick = rawPick;\n\n        let rate = pickVal(data, ["tin_cay", "tincay", "confidence", "accuracy", "rate", "percent", "ty_le"]);\n        if (typeof rate === "number" && rate > 0 && rate <= 1) rate = rate * 100;\n        const numRate = rate !== undefined ? parseFloat(String(rate).replace(/%$/, "")) : null;\n\n        return { phien, pick, rate: Number.isFinite(numRate) ? numRate : null };\n      }\n\n      let busy = false;\n      async function poll() {\n        if (busy) return;\n        busy = true;\n        try {\n          const sep = API_URL.includes("?") ? "&" : "?";\n          const res = await fetch(`${API_URL}${sep}_t=${Date.now()}`, { cache: "no-store", mode: "cors" });\n          if (!res.ok) throw new Error(`HTTP ${res.status}`);\n          const { phien, pick, rate } = parseApi(await res.text());\n\n          elSession.textContent = `#${phien}`;\n          elPick.textContent = pick;\n          pipUi.classList.toggle("is-xiu", pick === "XỈU");\n\n          if (rate !== null) {\n            const clamped = Math.max(0, Math.min(100, rate));\n            elRate.textContent = `${clamped.toFixed(1)}%`;\n            elFill.style.width = `${clamped}%`;\n          } else {\n            elRate.textContent = "--%";\n            elFill.style.width = "0%";\n          }\n          elStatus.textContent = "STATUS: ACTIVE";\n        } catch (err) {\n          elStatus.textContent = `STATUS: ${err.message.toUpperCase()}`;\n        } finally {\n          busy = false;\n        }\n      }\n\n      poll();\n      setInterval(poll, 4000);\n    })();\n  </script>\n</body>\n</html>';
function buildPipUIHtml(mode) { return mode === 'hu' ? PIP_UI_HU : PIP_UI_MD5; }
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
  if (!data.kv_bound) { out.innerHTML = '<div style="color:#fbbf24;margin-bottom:6px">⚠️ CẢNH BÁO: Chưa bind KV (TX_KV / KEYS_KV / ZEUSS_KV)! Token sẽ mất khi Worker đổi instance.</div>'; } else { out.innerHTML = ''; }
  const t = encodeURIComponent(data.token);
  out.innerHTML += '<div>TOKEN: <code>' + data.token + '</code> · SCOPE: <code>' + scope + '</code></div>' +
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
  const recordsSorted = mem.history.slice().reverse();
  const n = recordsSorted.length;
  if (n < 10) return json({ success: false, error: 'du lieu qua it (<10 phien)', table: tbl.id, n }, 503);

  const predictor = getPredictor(tbl.id);
  const pred = predictor.getPrediction(recordsSorted);
  if (!pred) return json({ success: false, error: 'khong the du doan', table: tbl.id }, 503);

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
    algo: tbl.id === 'md5' ? 'dual-ai-lc79-md5' : 'dual-ai-lc79-hu',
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
        const newToken = String(body.customToken || '').trim() || genToken('ZEUSS_');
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
        const kvSaved = await flushTokens(env, true);
        return json({ ok: true, token: newToken, kv_bound: !!getKv(env), kv_saved: kvSaved, record: rec });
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
    if (pathname === '/ui/md5') return html(buildPipUIHtml('md5'));
    if (pathname === '/ui/hu')  return html(buildPipUIHtml('hu'));
    if (pathname === '/ui/vinhvien') return html(buildPipUIHtml('md5'));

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
        status: 'ok', algo: 'dual-ai-lc79-both',
        md5: {
          history: memByTable.md5.history.length,
          offline_mode: memByTable.md5.offlineMode,
          latency_ms: memByTable.md5.lastLatencyMs,
          err: memByTable.md5.lastErr,
          algo: 'dual-ai-lc79-md5',
          reverse_mode: predictorStore.md5 ? predictorStore.md5.selfLearning.reverseMode : false,
          win_streak: predictorStore.md5 ? predictorStore.md5.selfLearning.winStreak : 0,
          loss_streak: predictorStore.md5 ? predictorStore.md5.selfLearning.lossStreak : 0,
        },
        hu: {
          history: memByTable.hu.history.length,
          offline_mode: memByTable.hu.offlineMode,
          latency_ms: memByTable.hu.lastLatencyMs,
          err: memByTable.hu.lastErr,
          algo: 'dual-ai-lc79-hu',
          reverse_mode: predictorStore.hu ? predictorStore.hu.selfLearning.reverseMode : false,
          win_streak: predictorStore.hu ? predictorStore.hu.selfLearning.winStreak : 0,
          loss_streak: predictorStore.hu ? predictorStore.hu.selfLearning.lossStreak : 0,
        },
      });
    }

    return json({ success: false, error: 'Not Found' }, 404);
  },
};
