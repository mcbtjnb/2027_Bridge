import http from 'node:http';
import { isIP } from 'node:net';
import { constants as FS_CONSTANTS, realpathSync } from 'node:fs';
import { open, realpath, stat } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  createConfiguredStore,
  PAPER_COLORS,
  PAPER_PATTERNS,
  isObject,
  hasOwn,
  normalizeName,
  isValidGroupName,
  sha256,
  isValidPassword,
  passwordStrengthError,
  hashPassword,
  verifyPassword,
  dummyVerifyPassword,
  normalizeInviteCode,
  isValidInviteCode,
  formatInviteCode,
  generateInviteCode,
  UNIVERSAL_INVITE_DURATIONS_MS,
  MAX_UNIVERSAL_INVITES,
  GROUP_ACTIVE_CARD_MAX,
  USER_CARD_DAILY_LIMIT,
  GROUP_CARD_DAILY_LIMIT,
} from './server/store.js';
import { createTotpPending, createTotpRecord, consumeTotpCode, validTotpCodeFormat } from './server/totp.js';
import { appendAudit, invalidateChallenges, consumeCardQuota } from './server/stateOps.js';
import {
  smsFeatureStatus, makeHttpHelpers, isValidPhone, normalizePhone, maskPhone,
  hashPhone, hashIp, decryptPhone, samePhoneHash,
  checkSmsSendRate, suffixCheckLocked, consumeSmsGuard, isValidSmsCode, isValidPhoneSuffix, checkPhoneSuffix,
  recordPhoneChange, SMS_RESEND_INTERVAL_SECONDS, SMS_VALID_MINUTES, SMS_CHECK_MAX_ATTEMPTS,
  dailySmsLimit, dailyNonResetLimit, smsDayStart, ipRateKey,
} from './server/sms.js';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const MAX_BODY_BYTES = 16 * 1024;
const MAINTENANCE_MODE = process.env.MAINTENANCE_MODE !== 'false';
const MAX_CARDS = 200;
const USER_CARD_RATE_LIMIT = 5;
const GROUP_CARD_RATE_LIMIT = 30;
const API_FAILURE_RATE_LIMIT = 30;
export const KNOWN_API_ROUTES = new Set([
  '/api/health', '/api/auth-config', '/api/sms/send', '/api/password/reset', '/api/register', '/api/session',
  '/api/profile', '/api/profile/password', '/api/profile/phone', '/api/profile/invite', '/api/admin/groups',
  '/api/admin/group', '/api/admin/archive', '/api/admin/audit', '/api/admin/members', '/api/admin/users/password',
  '/api/admin/users/phone', '/api/admin/users', '/api/admin/invites', '/api/admin/universal-invites', '/api/admin/cards', '/api/profile/group',
  '/api/profile/groups', '/api/profile/totp', '/api/cards', '/api/events',
]);
const MAX_USERS = 1000;
const MAX_INVITATIONS = 5000;
const MAX_SESSIONS_PER_USER = 5;
const MAX_SESSIONS = 2000;
const MAX_SSE_PER_TOKEN = 2;
const MAX_SSE_PER_USER = 5;
const MAX_SSE_PER_IP = 20;
const MAX_SSE = 200;
const MAX_SSE_WRITABLE_BYTES = 512 * 1024;
const MAX_CONNECTIONS_PER_IP = 50;
const MAX_CONNECTIONS = 500;
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const INVITE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const IDEMPOTENCY_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PERSISTENCE_FAILURE_TTL_MS = 60 * 1000;
const SCRYPT_CONCURRENCY = 2;
const SCRYPT_QUEUE_LIMIT = 32;
const ALLOWED_ORIGINS = new Set((process.env.ALLOWED_ORIGINS || '').split(',')
  .map((value) => value.trim()).filter(Boolean).map((value) => new URL(value).origin));

const MIME_TYPES = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.json', 'application/json; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.webp', 'image/webp'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
  ['.gif', 'image/gif'],
  ['.ico', 'image/x-icon'],
  ['.woff', 'font/woff'],
  ['.woff2', 'font/woff2'],
  ['.ttf', 'font/ttf'],
  ['.otf', 'font/otf'],
  ['.wasm', 'application/wasm'],
  ['.txt', 'text/plain; charset=utf-8'],
]);

const CAPTCHA_CSP = {
  script: "script-src 'self' https://o.alicdn.com https://g.alicdn.com https://x.alicdn.com",
  img: "img-src 'self' data: blob: https://o.alicdn.com https://g.alicdn.com https://static-captcha.aliyuncs.com",
  font: "font-src 'self' https://o.alicdn.com https://g.alicdn.com",
  connect: "connect-src 'self' https://*.captcha-open.aliyuncs.com https://*.captcha-open-b.aliyuncs.com https://cloudauth-device.aliyuncs.com https://cn-shanghai.device.saf.aliyuncs.com https://cloudauth-device-dualstack.cn-shanghai.aliyuncs.com",
};

const SECURITY_HEADERS = {
  'Content-Security-Policy': `default-src 'self'; base-uri 'self'; object-src 'none'; frame-ancestors 'none'; form-action 'self'; ${CAPTCHA_CSP.script}; style-src 'self' 'unsafe-inline'; ${CAPTCHA_CSP.img}; ${CAPTCHA_CSP.font}; ${CAPTCHA_CSP.connect}; worker-src 'self' blob:`,
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
};

class HttpError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

class RateLimiter {
  constructor() {
    this.buckets = new Map();
    this.operations = 0;
  }

  bucket(key) {
    let bucket = this.buckets.get(key);
    if (!bucket) {
      bucket = { hits: [], failureHits: [], failures: 0, blockedUntil: 0, touchedAt: Date.now() };
      this.buckets.set(key, bucket);
    }
    bucket.touchedAt = Date.now();
    return bucket;
  }

  prune() {
    this.operations += 1;
    if (this.operations % 1000 !== 0 && this.buckets.size <= 10000) return;
    const cutoff = Date.now() - 60 * 60 * 1000;
    for (const [key, bucket] of this.buckets) {
      if (bucket.touchedAt < cutoff && bucket.blockedUntil < Date.now()) this.buckets.delete(key);
    }
    while (this.buckets.size > 10000) this.buckets.delete(this.buckets.keys().next().value);
  }

  consume(key, limit, windowMs) {
    this.prune();
    const now = Date.now();
    const bucket = this.bucket(key);
    if (bucket.blockedUntil > now) throw rateLimited(bucket.blockedUntil - now);
    const hits = bucket.hits.filter((time) => time > now - windowMs);
    if (hits.length >= limit) {
      const retryMs = Math.max(250, hits[0] + windowMs - now);
      bucket.blockedUntil = now + Math.min(retryMs, 2000);
      throw rateLimited(retryMs);
    }
    hits.push(now);
    bucket.hits = hits;
  }

  checkFailures(key, limit, windowMs) {
    this.prune();
    const bucket = this.bucket(key);
    const now = Date.now();
    bucket.failureHits = bucket.failureHits.filter((time) => time > now - windowMs);
    if (bucket.failureHits.length >= limit) throw rateLimited(bucket.failureHits[0] + windowMs - now);
  }

  recordFailure(key, windowMs) {
    const bucket = this.bucket(key);
    const now = Date.now();
    bucket.failureHits = bucket.failureHits.filter((time) => time > now - windowMs);
    bucket.failureHits.push(now);
  }

  failure(key) {
    const bucket = this.bucket(key);
    bucket.failures += 1;
    if (bucket.failures >= 3) {
      const delay = Math.min(30000, 1000 * 2 ** (bucket.failures - 3));
      bucket.blockedUntil = Math.max(bucket.blockedUntil, Date.now() + delay);
    }
  }

  success(key) {
    const bucket = this.buckets.get(key);
    if (!bucket) return;
    bucket.failures = 0;
    bucket.blockedUntil = 0;
    bucket.touchedAt = Date.now();
  }
}

function rateLimited(delayMs = 1000) {
  return new HttpError(429, 'RATE_LIMITED', '请求过于频繁，请稍后重试', {
    'Retry-After': String(Math.max(1, Math.ceil(delayMs / 1000))),
  });
}

function badInput(message = '请求内容格式不正确') {
  return new HttpError(400, 'INVALID_INPUT', message);
}

function methodNotAllowed(methods) {
  return new HttpError(405, 'METHOD_NOT_ALLOWED', '请求方法不支持', { Allow: methods.join(', ') });
}

function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (process.env.TRUST_PROXY === '1' && typeof forwarded === 'string') {
    const hops = forwarded.split(',').map((part) => part.trim()).filter((part) => isIP(part));
    if (hops.length) return hops[hops.length - 1];
  }
  return req.socket.remoteAddress || 'unknown';
}

function userAgentOf(req) {
  const raw = String(req.headers['user-agent'] || '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return raw ? raw.slice(0, 200) : undefined;
}

function securityLog(event, result, req, userId, extra) {
  console.log(JSON.stringify({
    time: new Date().toISOString(),
    event,
    result,
    userId: userId || req.auditUserId || undefined,
    ip: clientIp(req),
    ...(userAgentOf(req) ? { userAgent: userAgentOf(req) } : {}),
    ...(extra || {}),
  }));
}

function hasLoneSurrogate(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) return true;
  }
  return false;
}

function assertWellFormedStrings(value) {
  if (typeof value === 'string') {
    if (hasLoneSurrogate(value)) throw badInput('文本包含无效的 Unicode 字符');
  } else if (Array.isArray(value)) {
    for (const item of value) assertWellFormedStrings(item);
  } else if (isObject(value)) {
    for (const item of Object.values(value)) assertWellFormedStrings(item);
  }
}

function validateDisplayName(value) {
  if (!isObject(value) || typeof value.displayName !== 'string') throw badInput('用户名格式不正确');
  if (/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/.test(value.displayName) ||
      hasLoneSurrogate(value.displayName)) {
    throw badInput('用户名不能包含控制字符、双向控制字符或零宽字符');
  }
  const displayName = value.displayName.trim();
  if (displayName.length < 1 || displayName.length > 20) throw badInput('用户名长度须为 1–20 字');
  return displayName;
}

function validateSessionInput(value) {
  if (isObject(value) && typeof value.preAuthToken === 'string' && /^[A-Za-z0-9_-]{43}$/.test(value.preAuthToken) &&
      (value.code === undefined || validTotpCodeFormat(value.code)) &&
      (value.groupId === undefined || (typeof value.groupId === 'string' && value.groupId.length >= 1 && value.groupId.length <= 64)) &&
      (value.code !== undefined || value.groupId !== undefined)) {
    return {
      preAuthToken: value.preAuthToken,
      ...(value.code !== undefined ? { code: value.code } : {}),
      ...(value.groupId !== undefined ? { groupId: value.groupId } : {}),
    };
  }
  const displayName = validateDisplayName(value);
  if (!isValidPassword(value.password)) throw badInput('密码长度须为 6–64 字');
  return { displayName, password: value.password };
}

function validateNewPassword(value) {
  const strengthError = passwordStrengthError(value.password);
  if (strengthError) throw new HttpError(400, 'WEAK_PASSWORD', strengthError);
  if (typeof value.confirmPassword !== 'string' || value.password !== value.confirmPassword) {
    throw new HttpError(400, 'PASSWORD_MISMATCH', '两次输入的密码不一致');
  }
}

function validateId(value, label, maxLength = 64) {
  if (typeof value !== 'string' || !value || value.length > maxLength) throw badInput(`${label}格式不正确`);
  return value;
}

function requireRemainingAdmin(state, user) {
  if (user.role === 'admin' && state.users.filter((item) => item.role === 'admin').length <= 1) {
    throw new HttpError(409, 'LAST_ADMIN_REQUIRED', '不能移除最后一个管理员');
  }
}

function validateRegistrationInput(value) {
  const displayName = validateDisplayName(value);
  validateNewPassword(value);
  const inviteCode = normalizeInviteCode(value.inviteCode);
  if (!isValidInviteCode(inviteCode)) throw badInput('邀请码格式不正确');
  if (!isValidPhone(value.phone)) throw badInput('请输入正确的 11 位大陆手机号');
  if (!isValidSmsCode(value.smsCode)) throw badInput('请输入 6 位数字短信验证码');
  if (typeof value.challengeId !== 'string' || !value.challengeId || value.challengeId.length > 64) {
    throw badInput('请重新获取短信验证码');
  }
  return { displayName, password: value.password, inviteCode, phone: normalizePhone(value.phone), smsCode: value.smsCode.trim(), challengeId: value.challengeId };
}

function validatePaper(value) {
  if (!isObject(value)) throw badInput('卡纸格式不正确');
  const colorName = PAPER_COLORS.get(value.color);
  const patternName = PAPER_PATTERNS.get(value.pattern);
  if (!colorName || !patternName) throw badInput('卡纸颜色或花纹不受支持');
  return { color: value.color, colorName, pattern: value.pattern, patternName };
}

const isValidClientId = (value) => typeof value === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(value);
function extractClientId(value) {
  if (!isObject(value) || !hasOwn(value, 'clientId')) return undefined;
  if (!isValidClientId(value.clientId)) throw badInput('clientId 须为 8–80 位 ASCII 字母、数字、连字符或下划线');
  return value.clientId;
}

function validateCardDraft(value) {
  if (!isObject(value)) throw badInput('贺卡格式不正确');
  const fields = {};
  for (const [key, max, label] of [
    ['recipient', 20, '收件人'],
    ['subject', 40, '主题'],
    ['body', 600, '正文'],
  ]) {
    if (typeof value[key] !== 'string') throw badInput(`${label}格式不正确`);
    const text = value[key].trim();
    if (text.length < 1 || text.length > max) throw badInput(`${label}长度须为 1–${max} 字`);
    fields[key] = text;
  }
  if (typeof value.anonymous !== 'boolean') throw badInput('匿名选项必须是布尔值');
  const expectedGroupId = validateId(value.expectedGroupId, 'expectedGroupId');
  const clientId = extractClientId(value);
  return {
    ...fields,
    anonymous: value.anonymous,
    expectedGroupId,
    paper: validatePaper(value.paper),
    ...(clientId !== undefined ? { clientId } : {}),
  };
}

function publicCard(card, state, includeAuthorUser = false) {
  const result = {
    id: card.id,
    createdAt: card.createdAt,
    recipient: card.recipient,
    subject: card.subject,
    body: card.body,
    anonymous: card.anonymous,
    ...(!card.anonymous && card.authorName ? { authorName: card.authorName } : {}),
    paper: { ...card.paper },
  };
  const author = card.authorAccount || state?.users.find((user) => user.id === card.userId);
  if (includeAuthorUser && author) result.authorUser = { id: author.id, name: author.name };
  return result;
}

function groupCards(state, groupId) {
  return state.cards.filter((card) => card.groupId === groupId && !card.deletedAt)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, MAX_CARDS)
    .map((card) => publicCard(card, state));
}

function parseBearer(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

function credentialVersion(user) {
  const kdf = user.kdf || {};
  return JSON.stringify([
    user.salt, user.keyHash,
    kdf.algorithm ?? null, kdf.version ?? null, kdf.N ?? null, kdf.r ?? null, kdf.p ?? null, kdf.maxmem ?? null,
  ]);
}

function membershipIds(user) {
  return Array.isArray(user.memberships) ? user.memberships : [user.groupId];
}

function hasGroupAccess(user, groupId) {
  return membershipIds(user).includes(groupId);
}

function activeGroup(state, groupId) {
  const group = state.groups.find((item) => item.id === groupId);
  return group && !group.deletedAt ? group : null;
}

function availableGroups(state, user) {
  return membershipIds(user).map((id) => activeGroup(state, id))
    .filter(Boolean).map((group) => ({ id: group.id, name: group.name }));
}

function requireAdmin(user) {
  if (user.role !== 'admin') throw new HttpError(403, 'ADMIN_REQUIRED', '需要管理员权限');
}

function currentIdentity(state, tokenHash) {
  const session = state.sessions.find((item) => item.tokenHash === tokenHash);
  if (!session || session.mfaPending || session.expiresAt <= Date.now()) return null;
  const user = state.users.find((item) => item.id === session.userId);
  const group = activeGroup(state, session.groupId);
  if (!user || !group || !hasGroupAccess(user, group.id)) return null;
  return { session, user, group };
}

async function authenticate(req, store) {
  const token = parseBearer(req);
  if (!token) throw new HttpError(401, 'UNAUTHORIZED', '缺少有效的登录凭证，请重新登录');
  const tokenHash = sha256(token);
  const identity = currentIdentity(store.state, tokenHash);
  if (!identity) throw new HttpError(401, 'UNAUTHORIZED', '登录凭证无效或已过期，请重新登录');
  req.auditUserId = identity.user.id;
  return { tokenHash, ...identity, credentialVersion: credentialVersion(identity.user) };
}

function assertDraftAuth(draft, auth) {
  const identity = currentIdentity(draft, auth.tokenHash);
  if (!identity || identity.user.id !== auth.user.id || identity.group.id !== auth.group.id ||
      credentialVersion(identity.user) !== auth.credentialVersion) {
    throw new HttpError(401, 'UNAUTHORIZED', '登录状态无效或凭据已更新，请重新登录');
  }
  return identity;
}

function assertConnected(context) {
  if (context.signal.aborted || context.req.aborted || context.res.destroyed) {
    throw new HttpError(408, 'REQUEST_CANCELLED', '请求已取消');
  }
}

function createRequestContext(req, res) {
  const controller = new AbortController();
  const abort = () => {
    if (!res.writableEnded) controller.abort();
  };
  req.once('aborted', abort);
  res.once('close', abort);
  return { req, res, signal: controller.signal, controller };
}

function checkJsonContentType(req) {
  const value = req.headers['content-type'];
  if (typeof value !== 'string') throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', '请求必须使用 application/json; charset=utf-8');
  const [type, ...parameters] = value.split(';').map((part) => part.trim());
  if (type.toLowerCase() !== 'application/json') {
    throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', '请求必须使用 application/json');
  }
  for (const parameter of parameters) {
    const match = /^charset\s*=\s*"?([^";]+)"?$/i.exec(parameter);
    if (match && !/^utf-?8$/i.test(match[1])) {
      throw new HttpError(415, 'UNSUPPORTED_MEDIA_TYPE', 'JSON 字符集必须是 UTF-8');
    }
  }
}

function checkRequestOrigin(req) {
  const origin = req.headers.origin;
  const allowedCrossOrigin = typeof origin === 'string' && ALLOWED_ORIGINS.has(origin);
  const fetchSite = req.headers['sec-fetch-site'];
  if (typeof fetchSite === 'string' && !['same-origin', 'none'].includes(fetchSite.toLowerCase()) && !allowedCrossOrigin) {
    throw new HttpError(403, 'CROSS_ORIGIN_DENIED', '拒绝跨站请求');
  }
  if (origin === undefined) return;
  if (typeof origin !== 'string') throw new HttpError(403, 'CROSS_ORIGIN_DENIED', '请求来源无效');
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    throw new HttpError(403, 'CROSS_ORIGIN_DENIED', '请求来源无效');
  }
  const forwarded = process.env.TRUST_PROXY === '1'
    ? String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim()
    : '';
  const protocol = forwarded ? `${forwarded}:` : req.socket.encrypted ? 'https:' : 'http:';
  const sameOrigin = parsed.host === req.headers.host && parsed.protocol === protocol && parsed.origin === origin.replace(/\/$/, '');
  if (!sameOrigin && !(allowedCrossOrigin && parsed.origin === origin)) {
    throw new HttpError(403, 'CROSS_ORIGIN_DENIED', '请求来源与目标不一致');
  }
}

function readJson(req, context) {
  checkJsonContentType(req);
  return new Promise((resolve, reject) => {
    const contentLength = Number(req.headers['content-length']);
    if (Number.isFinite(contentLength) && contentLength > MAX_BODY_BYTES) {
      req.resume();
      reject(new HttpError(413, 'PAYLOAD_TOO_LARGE', '请求体不能超过 16KB'));
      return;
    }

    let size = 0;
    let settled = false;
    const chunks = [];
    const cleanup = () => {
      req.removeListener('data', onData);
      req.removeListener('end', onEnd);
      req.removeListener('error', onError);
      req.removeListener('aborted', onAborted);
    };
    const fail = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const onData = (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        req.resume();
        fail(new HttpError(413, 'PAYLOAD_TOO_LARGE', '请求体不能超过 16KB'));
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        assertConnected(context);
        const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
        const value = JSON.parse(text);
        assertWellFormedStrings(value);
        resolve(value);
      } catch (error) {
        reject(error instanceof HttpError ? error : new HttpError(400, 'INVALID_JSON', '请求体不是有效的 UTF-8 JSON'));
      }
    };
    const onError = () => fail(badInput('请求读取失败'));
    const onAborted = () => fail(badInput('请求已中断'));

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('error', onError);
    req.on('aborted', onAborted);
  });
}

function applySecurityHeaders(res) {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) res.setHeader(name, value);
}

function applyCorsHeaders(req, res) {
  const origin = req.headers.origin;
  res.setHeader('Vary', 'Origin');
  if (typeof origin === 'string' && ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
  }
}

function sendJson(res, status, payload, headers = {}) {
  if (res.writableEnded || res.destroyed) return;
  if (res.headersSent) {
    res.destroy();
    return;
  }
  const body = JSON.stringify(payload);
  applySecurityHeaders(res);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(body);
}

function sendText(req, res, status, message, headers = {}) {
  if (res.writableEnded || res.destroyed) return;
  if (res.headersSent) {
    res.destroy();
    return;
  }
  applySecurityHeaders(res);
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': Buffer.byteLength(message),
    'Cache-Control': 'no-cache',
    ...headers,
  });
  res.end(req.method === 'HEAD' ? undefined : message);
}

function inviteExpiresAt(user) {
  return user.inviteExpiresAt ?? (user.inviteCreatedAt ? user.inviteCreatedAt + INVITE_TTL_MS : Number.MAX_SAFE_INTEGER);
}

function inviteDetails(user, groupId) {
  if (user.groupId === groupId) {
    return { code: user.inviteCode, createdAt: user.inviteCreatedAt, expiresAt: inviteExpiresAt(user) };
  }
  return (user.groupInvites || []).find((invite) => invite.groupId === groupId) || null;
}

function ensureGroupInvite(user, users, invitations, groupId, now = Date.now(), universalInvites = []) {
  if (groupId === user.groupId) return inviteDetails(user, groupId);
  let invite = inviteDetails(user, groupId);
  if (!invite) {
    user.groupInvites = user.groupInvites || [];
    invite = { groupId, code: generateInviteCode(users, invitations, universalInvites), createdAt: now, expiresAt: now + INVITE_TTL_MS };
    user.groupInvites.push(invite);
  }
  return invite;
}

function activeInviteUser(state, code) {
  const now = Date.now();
  for (const user of state.users) {
    if (activeGroup(state, user.groupId) && user.inviteCode === code && inviteExpiresAt(user) > now) {
      return { user, groupId: user.groupId };
    }
    const invite = (user.groupInvites || []).find((item) => item.code === code && item.expiresAt > now && activeGroup(state, item.groupId));
    if (invite) return { user, groupId: invite.groupId };
  }
  return null;
}

function activeRegistrationInvite(state, code) {
  const personal = activeInviteUser(state, code);
  if (personal) return personal;
  const now = Date.now();
  const universalInvite = (state.universalInvites || []).find((invite) =>
    invite.code === code && !invite.revokedAt && invite.expiresAt > now && activeGroup(state, invite.groupId));
  return universalInvite ? { universalInvite, groupId: universalInvite.groupId } : null;
}

function invalidInvite() {
  return new HttpError(403, 'INVALID_INVITE', '邀请码无效、已过期或已被撤销');
}

function rotateInvite(user, users, invitations, now = Date.now(), groupId = user.groupId, universalInvites = []) {
  if (groupId === user.groupId) {
    user.inviteCode = generateInviteCode(users, invitations, universalInvites);
    user.inviteCreatedAt = now;
    user.inviteExpiresAt = now + INVITE_TTL_MS;
    return;
  }
  const invite = ensureGroupInvite(user, users, invitations, groupId, now, universalInvites);
  invite.code = generateInviteCode(users, invitations, universalInvites);
  invite.createdAt = now;
  invite.expiresAt = now + INVITE_TTL_MS;
}

function migrateDefaultGroup(user, groupId, users, invitations, now = Date.now(), universalInvites = []) {
  const previousGroupId = user.groupId;
  if (previousGroupId === groupId) return;
  const invite = (user.groupInvites || []).find((item) => item.groupId === groupId);
  user.groupInvites = (user.groupInvites || []).filter((item) => item.groupId !== previousGroupId && item.groupId !== groupId);
  user.groupId = groupId;
  user.inviteCode = invite?.code || generateInviteCode(users, invitations, universalInvites);
  user.inviteCreatedAt = invite?.createdAt || now;
  user.inviteExpiresAt = invite?.expiresAt || now + INVITE_TTL_MS;
}

function detachUserCards(draft, user, groupId) {
  for (const card of draft.cards) {
    if (card.userId !== user.id || (groupId !== undefined && card.groupId !== groupId)) continue;
    if (!card.authorAccount) card.authorAccount = { id: user.id, name: user.name };
    delete card.userId;
    delete card.clientId;
  }
  draft.idempotency = draft.idempotency.filter((record) =>
    record.userId !== user.id || (groupId !== undefined && record.groupId !== groupId));
}

function adminGroupSummary(state, group) {
  return {
    id: group.id,
    name: group.name,
    createdAt: group.createdAt,
    memberCount: state.users.filter((user) => hasGroupAccess(user, group.id)).length,
    cardCount: state.cards.filter((card) => card.groupId === group.id && !card.deletedAt).length,
    archivedCardCount: state.cards.filter((card) => card.groupId === group.id && card.deletedAt).length,
    ...(group.deletedAt ? {
      deletedAt: group.deletedAt,
      deletedByAccount: { ...group.deletedByAccount },
    } : {}),
  };
}

function adminCard(card, state) {
  const result = publicCard(card, state, true);
  return {
    ...result,
    authorUser: result.authorUser || null,
    ...(card.deletedAt ? { deletedAt: card.deletedAt, deletedByAccount: { ...card.deletedByAccount } } : {}),
    ...(card.createdSessionHash ? { createdSessionHash: card.createdSessionHash } : {}),
    ...(card.createdIp ? { createdIp: card.createdIp } : {}),
  };
}

function adminUniversalInvite(invite) {
  return {
    id: invite.id,
    groupId: invite.groupId,
    code: formatInviteCode(invite.code),
    createdAt: invite.createdAt,
    expiresAt: invite.expiresAt,
    createdBy: invite.createdBy,
    usedCount: invite.usedCount,
    lastUsedAt: invite.lastUsedAt ?? null,
    revokedAt: invite.revokedAt ?? null,
  };
}

function sessionPayload(state, userId, groupId) {
  const user = state.users.find((item) => item.id === userId);
  const group = activeGroup(state, groupId);
  const invite = inviteDetails(user, groupId);
  return {
    user: { id: user.id, name: user.name },
    group: { id: group.id, name: group.name },
    inviteCode: invite ? formatInviteCode(invite.code) : '',
    inviteExpiresAt: invite?.expiresAt ?? null,
    totpEnabled: Boolean(user.totp),
    phoneMasked: user.phoneMasked || null,
    isAdmin: user.role === 'admin',
    groups: availableGroups(state, user),
    cards: groupCards(state, groupId),
  };
}

function capSessions(draft, preferredTokenHash) {
  const now = Date.now();
  draft.sessions = draft.sessions.filter((session) => session.expiresAt > now);
  const byUser = new Map();
  for (const session of draft.sessions) {
    const sessions = byUser.get(session.userId) || [];
    sessions.push(session);
    byUser.set(session.userId, sessions);
  }
  const remove = new Set();
  const preferredFirst = (a, b) => a.tokenHash === preferredTokenHash ? -1 : b.tokenHash === preferredTokenHash ? 1 : 0;
  for (const sessions of byUser.values()) {
    sessions.sort((a, b) => b.createdAt - a.createdAt || preferredFirst(a, b));
    for (const session of sessions.slice(MAX_SESSIONS_PER_USER)) remove.add(session.tokenHash);
  }
  const global = [...draft.sessions].sort((a, b) => b.createdAt - a.createdAt || preferredFirst(a, b));
  for (const session of global.slice(MAX_SESSIONS)) remove.add(session.tokenHash);
  if (remove.size) draft.sessions = draft.sessions.filter((session) => !remove.has(session.tokenHash));
}

function createSession(draft, user, groupId = user.groupId) {
  if (!hasGroupAccess(user, groupId) || !activeGroup(draft, groupId)) {
    throw new HttpError(403, 'GROUP_ACCESS_DENIED', '你尚未加入该分组');
  }
  const token = randomBytes(32).toString('base64url');
  const tokenHash = sha256(token);
  const now = Date.now();
  draft.sessions.push({
    tokenHash,
    userId: user.id,
    groupId,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  });
  capSessions(draft, tokenHash);
  return { token, userId: user.id, groupId };
}

function createMfaChallenge(draft, user, groupId = user.groupId) {
  if (!hasGroupAccess(user, groupId) || !activeGroup(draft, groupId)) {
    throw new HttpError(403, 'GROUP_ACCESS_DENIED', '你尚未加入该分组');
  }
  const token = randomBytes(32).toString('base64url');
  const tokenHash = sha256(token);
  const now = Date.now();
  draft.sessions = draft.sessions.filter((session) => !session.mfaPending || (session.userId !== user.id && session.expiresAt > now));
  const excess = draft.sessions.filter((session) => session.mfaPending).length - 99;
  if (excess > 0) {
    const remove = new Set(draft.sessions.filter((session) => session.mfaPending)
      .sort((a, b) => a.createdAt - b.createdAt).slice(0, excess).map((session) => session.tokenHash));
    draft.sessions = draft.sessions.filter((session) => !remove.has(session.tokenHash));
  }
  draft.sessions.push({
    tokenHash,
    userId: user.id,
    groupId,
    createdAt: now,
    expiresAt: now + 5 * 60 * 1000,
    mfaPending: true,
    attempts: 0,
  });
  return token;
}

function capInvitations(draft) {
  if (draft.invitations.length <= MAX_INVITATIONS) return;
  const keep = new Set([...draft.invitations]
    .sort((a, b) => b.usedAt - a.usedAt)
    .slice(0, MAX_INVITATIONS)
    .map((item) => item.id));
  draft.invitations = draft.invitations.filter((item) => keep.has(item.id));
}

function isInside(parent, candidate) {
  return candidate === parent || candidate.startsWith(parent + path.sep);
}

async function openStaticFile(filePath, rootRealPath) {
  let handle;
  try {
    const resolved = await realpath(filePath);
    if (!isInside(rootRealPath, resolved)) return null;
    handle = await open(resolved, FS_CONSTANTS.O_RDONLY | FS_CONSTANTS.O_NOFOLLOW);
    const info = await handle.stat();
    if (!info.isFile()) {
      await handle.close();
      return null;
    }
    return { filePath: resolved, handle, info };
  } catch {
    if (handle) await handle.close().catch(() => {});
    return null;
  }
}

async function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw methodNotAllowed(['GET', 'HEAD']);
  const deadline = setTimeout(() => res.destroy(), 30_000);
  try {
    if (pathname.includes('\\') || pathname.split('/').includes('..')) {
      throw new HttpError(403, 'FORBIDDEN', '禁止访问该路径');
    }

    let rootRealPath;
    try {
      rootRealPath = await realpath(DIST_DIR);
    } catch {
      throw new HttpError(503, 'BUILD_MISSING', '未找到生产静态文件，请先在 bridge 目录运行 npm run build');
    }
    const relative = pathname.replace(/^\/+/, '');
    const candidate = path.resolve(DIST_DIR, relative);
    if (!isInside(DIST_DIR, candidate)) throw new HttpError(403, 'FORBIDDEN', '禁止访问该路径');

    const indexFile = await openStaticFile(path.join(DIST_DIR, 'index.html'), rootRealPath);
    if (!indexFile) throw new HttpError(503, 'BUILD_MISSING', '未找到生产静态文件，请先在 bridge 目录运行 npm run build');
    let selected = await openStaticFile(candidate, rootRealPath);
    if (!selected) {
      const acceptsHtml = String(req.headers.accept || '').includes('text/html');
      const isPageRoute = pathname === '/' || (!pathname.startsWith('/assets/') && (acceptsHtml || !path.extname(pathname)));
      if (!isPageRoute) {
        await indexFile.handle.close();
        throw new HttpError(404, 'NOT_FOUND', '请求的静态资源不存在');
      }
      selected = indexFile;
    } else {
      await indexFile.handle.close();
    }

    const { filePath, handle, info } = selected;
    if (res.destroyed) {
      await handle.close();
      return;
    }
    const isIndex = filePath === path.join(rootRealPath, 'index.html');
    try {
      applySecurityHeaders(res);
      res.writeHead(200, {
        'Content-Type': MIME_TYPES.get(path.extname(filePath).toLowerCase()) || 'application/octet-stream',
        'Content-Length': info.size,
        'Cache-Control': isIndex ? 'no-cache, no-store, must-revalidate' : 'public, max-age=3600',
        ETag: `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`,
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      await new Promise((resolve, reject) => {
        const stream = handle.createReadStream({ autoClose: false });
        let settled = false;
        const cleanup = () => {
          res.off('close', onClose);
          res.off('finish', onFinish);
          res.off('error', onError);
          stream.off('error', onError);
        };
        const done = (error) => {
          if (settled) return;
          settled = true;
          cleanup();
          if (error) reject(error);
          else resolve();
        };
        const onFinish = () => done();
        const onClose = () => {
          stream.destroy();
          done();
        };
        const onError = (error) => {
          stream.destroy();
          done(error);
        };
        res.on('close', onClose);
        res.on('finish', onFinish);
        res.on('error', onError);
        stream.on('error', onError);
        stream.pipe(res);
      });
    } finally {
      await handle.close().catch(() => {});
    }
  } finally {
    clearTimeout(deadline);
  }
}

function parsePort(value) {
  const port = Number(value);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error(`无效端口：${value}`);
  return port;
}

function parseArgs(argv) {
  let apiOnly = false;
  let port = process.env.PORT ?? 4173;
  let host = process.env.HOST || '127.0.0.1';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--api-only') apiOnly = true;
    else if (arg === '--port') port = argv[++i];
    else if (arg.startsWith('--port=')) port = arg.slice('--port='.length);
    else if (arg === '--host') host = argv[++i];
    else if (arg.startsWith('--host=')) host = arg.slice('--host='.length);
  }
  if (typeof host !== 'string' || !host.trim()) throw new Error('无效监听地址');
  return { apiOnly, port: parsePort(port), host: host.trim() };
}

export async function createApp({ apiOnly = false, dataDir } = {}) {
  const store = createConfiguredStore({ dataDir });
  await store.init();

  const smsAuth = makeHttpHelpers(HttpError);
  const SMS_CODE_MESSAGES = {
    register: ['SMS_CODE_INVALID', '短信验证码错误或已过期'],
    bind: ['SMS_CODE_INVALID', '短信验证码错误或已过期'],
    bind_old: ['SMS_CODE_INVALID', '原手机号验证码错误或已过期'],
    reset: ['RESET_VERIFY_FAILED', '重置验证未通过，请核对用户名、手机号后四位与验证码后重试，或联系管理员找回'],
  };
  const challengeError = (purpose) => {
    const [code, message] = SMS_CODE_MESSAGES[purpose];
    return new HttpError(403, code, message);
  };
  const challengeMatches = (ch, { purpose, phoneHash, userId, sessionHash, targetUserId }, now = Date.now()) =>
    Boolean(ch && ch.purpose === purpose && !ch.consumed && ch.expiresAt > now &&
      samePhoneHash(ch.phoneHash, phoneHash) &&
      (userId === undefined || ch.userId === userId) &&
      (sessionHash === undefined || ch.sessionHash === sessionHash) &&
      (targetUserId === undefined || ch.userId === targetUserId));

  const verifySmsChallenge = async (context, req, { challengeId, purpose, phone, code, userId, sessionHash, targetUserId }) => {
    if (typeof challengeId !== 'string' || !challengeId || challengeId.length > 64) throw challengeError(purpose);
    const phoneHash = hashPhone(phone);
    const scope = { purpose, phoneHash, userId, sessionHash, targetUserId };
    const reservation = await mutate(context, (draft) => {
      if (!Array.isArray(draft.smsChallenges)) draft.smsChallenges = [];
      const ch = draft.smsChallenges.find((item) => item.id === challengeId);
      const now = Date.now();
      if (ch && !ch.verified && ch.attempts >= SMS_CHECK_MAX_ATTEMPTS) {
        ch.consumed = true;
        if (!ch.consumedAt) ch.consumedAt = now;
        return { locked: true };
      }
      if (!challengeMatches(ch, scope, now)) return { invalid: true };
      if (ch.verified) return { verified: true };
      ch.attempts += 1;
      if (!Array.isArray(draft.smsLog)) draft.smsLog = [];
      draft.smsLog.push({
        id: randomUUID(), t: now, type: 'attempt', kind: 'code', purpose,
        challengeId: ch.id, phoneHash, ipHash: hashIp(clientIp(req)),
        ...(ch.userId ? { userId: ch.userId } : {}),
      });
      return { reserved: true };
    });
    if (reservation.invalid) throw challengeError(purpose);
    if (reservation.locked) throw new HttpError(429, 'SMS_CHECK_LOCKED', '验证码错误次数过多，请重新获取验证码');
    if (!reservation.verified) {
      assertConnected(context);
      const passed = await smsAuth.checkSmsCode(phone, code, purpose, challengeId);
      assertConnected(context);
      if (!passed) throw challengeError(purpose);
      const marked = await mutate(context, (draft) => {
        const ch = (draft.smsChallenges || []).find((item) => item.id === challengeId);
        if (!challengeMatches(ch, scope) || ch.verified) return false;
        ch.verified = true;
        return true;
      });
      if (!marked) throw challengeError(purpose);
    }
    return challengeId;
  };

  const consumeVerifiedChallenge = (draft, { challengeId, purpose, phoneHash, userId, sessionHash, targetUserId }) => {
    const ch = (draft.smsChallenges || []).find((item) => item.id === challengeId);
    if (!challengeMatches(ch, { purpose, phoneHash, userId, sessionHash, targetUserId }) || ch.verified !== true) return null;
    ch.consumed = true;
    ch.consumedAt = Date.now();
    return ch;
  };

  const authLimiter = new RateLimiter();
  const writeLimiter = new RateLimiter();
  const apiFailureLimiter = new RateLimiter();
  const staticLimiter = new RateLimiter();
  const sseGroups = new Map();
  const sseClients = new Set();
  const activeRequests = new Set();
  const connections = new Set();
  const connectionsByIp = new Map();
  let closing = false;
  let closePromise;
  let lastPersistenceFailure = 0;
  let activeScrypt = 0;
  const scryptQueue = [];

  const ipKey = (req, scope) => `${scope}:ip:${ipRateKey(clientIp(req))}`;
  const nameKey = (req, name, scope) => `${scope}:name:${ipRateKey(clientIp(req))}:${normalizeName(name)}`;
  const tokenKey = (tokenHash, scope) => `${scope}:token:${tokenHash}`;
  const consumeIp = (req, scope, limit = 30) => authLimiter.consume(ipKey(req, scope), limit, 60_000);
  const consumeWrite = (req, tokenHash, scope, limit = 20) => {
    writeLimiter.consume(tokenKey(tokenHash, scope), limit, 60_000);
    writeLimiter.consume(ipKey(req, scope), limit * 4, 60_000);
  };
  const clearAuthFailures = (req) => {
    for (const key of req.authRateKeys || []) (req.authFailureLimiter || authLimiter).success(key);
  };

  const pumpScrypt = () => {
    if (activeScrypt >= SCRYPT_CONCURRENCY) return;
    const next = scryptQueue.shift();
    if (next) next();
  };
  const acquireScrypt = async (context) => {
    assertConnected(context);
    while (activeScrypt >= SCRYPT_CONCURRENCY) {
      if (scryptQueue.length >= SCRYPT_QUEUE_LIMIT) throw rateLimited(1000);
      await new Promise((resolve, reject) => {
        const ready = () => {
          context.signal.removeEventListener('abort', aborted);
          resolve();
        };
        const aborted = () => {
          const index = scryptQueue.indexOf(ready);
          if (index >= 0) scryptQueue.splice(index, 1);
          reject(new HttpError(408, 'REQUEST_CANCELLED', '请求已取消'));
        };
        scryptQueue.push(ready);
        context.signal.addEventListener('abort', aborted, { once: true });
      });
    }
    activeScrypt += 1;
  };
  const scrypt = async (context, operation) => {
    await acquireScrypt(context);
    try {
      assertConnected(context);
      return await operation();
    } finally {
      activeScrypt -= 1;
      pumpScrypt();
    }
  };

  const validClientSession = (client) => {
    const identity = currentIdentity(store.state, client.tokenHash);
    return identity && identity.user.id === client.userId && identity.group.id === client.groupId && credentialVersion(identity.user) === client.credentialVersion;
  };
  const closeSse = (client, destroy = false) => {
    client.cleanup?.();
    if (destroy) client.res.destroy();
    else if (!client.res.writableEnded) client.res.end();
  };
  const reconcileSse = () => {
    for (const client of [...sseClients]) {
      if (!validClientSession(client)) closeSse(client);
    }
  };
  const writeSse = (client, chunk) => {
    if (client.res.writableEnded || client.res.destroyed || client.res.writableLength > MAX_SSE_WRITABLE_BYTES ||
        !validClientSession(client)) {
      closeSse(client, true);
      return false;
    }
    try {
      client.res.write(chunk);
      if (client.res.writableLength > MAX_SSE_WRITABLE_BYTES) {
        closeSse(client, true);
        return false;
      }
      return true;
    } catch {
      closeSse(client, true);
      return false;
    }
  };
  const addSseClient = (client) => {
    let clients = sseGroups.get(client.groupId);
    if (!clients) {
      clients = new Set();
      sseGroups.set(client.groupId, clients);
    }
    clients.add(client);
    sseClients.add(client);
    let active = true;
    client.cleanup = () => {
      if (!active) return;
      active = false;
      clients.delete(client);
      sseClients.delete(client);
      if (clients.size === 0 && sseGroups.get(client.groupId) === clients) sseGroups.delete(client.groupId);
    };
  };
  const broadcastCard = (groupId, card) => {
    const clients = sseGroups.get(groupId);
    if (!clients) return;
    for (const client of [...clients]) {
      const identity = currentIdentity(store.state, client.tokenHash);
      const publicData = publicCard(card, store.state);
      if (writeSse(client, `event: card\ndata: ${JSON.stringify({ card: publicData })}\n\n`)) {
        client.snapshot = JSON.stringify(groupCards(store.state, groupId));
      }
    }
  };

  const broadcastCardDeletion = (groupId, cardId) => {
    const clients = sseGroups.get(groupId);
    if (!clients) return;
    for (const client of [...clients]) {
      const identity = currentIdentity(store.state, client.tokenHash);
      if (writeSse(client, `event: cardDeleted\ndata: ${JSON.stringify({ cardId })}\n\n`)) {
        client.snapshot = JSON.stringify(groupCards(store.state, groupId));
      }
    }
  };

  let syncingSse = false;
  const syncSseSnapshots = async () => {
    if (closing || syncingSse || sseClients.size === 0 || typeof store.refresh !== 'function') return;
    syncingSse = true;
    try {
      await store.refresh();
      reconcileSse();
      for (const client of [...sseClients]) {
        const identity = currentIdentity(store.state, client.tokenHash);
        const cards = groupCards(store.state, client.groupId);
        const snapshot = JSON.stringify(cards);
        if (snapshot !== client.snapshot && writeSse(client,
          `event: cards\ndata: ${JSON.stringify({ groupId: client.groupId, cards })}\n\n`)) {
          client.snapshot = snapshot;
        }
      }
    } catch (error) {
      lastPersistenceFailure = Date.now();
      console.error(`[server] 同步跨实例数据失败：${error.message}`);
    } finally {
      syncingSse = false;
    }
  };

  const mutate = async (context, operation) => {
    assertConnected(context);
    try {
      const result = await store.mutate((draft) => {
        assertConnected(context);
        return operation(draft);
      }, { signal: context.signal });
      assertConnected(context);
      lastPersistenceFailure = 0;
      reconcileSse();
      return result;
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (['STORE_BUSY', 'STORE_QUEUE_FULL'].includes(error?.code)) {
        throw new HttpError(503, error.code, '存储暂时繁忙，请稍后重试', { 'Retry-After': '1' });
      }
      if (context.signal.aborted || error?.name === 'AbortError') {
        throw new HttpError(408, 'REQUEST_CANCELLED', '请求已取消');
      }
      lastPersistenceFailure = Date.now();
      throw error;
    }
  };

  const staticReady = async () => {
    if (apiOnly) return true;
    const file = await openStaticFile(path.join(DIST_DIR, 'index.html'), await realpath(DIST_DIR));
    if (!file) return false;
    await file.handle.close();
    return true;
  };
  const readiness = async () => {
    let staticAvailable = false;
    try {
      staticAvailable = await staticReady();
    } catch {
      staticAvailable = false;
    }
    const persistent = Date.now() - lastPersistenceFailure >= PERSISTENCE_FAILURE_TTL_MS;
    return {
      ready: !closing && staticAvailable && persistent,
      static: staticAvailable,
      persistence: persistent,
    };
  };

  const server = http.createServer(async (req, res) => {
    const context = createRequestContext(req, res);
    activeRequests.add(context);
    applySecurityHeaders(res);
    const rawPath = String(req.url || '/').split('?')[0];
    const isApi = rawPath === '/api' || rawPath.startsWith('/api/') || apiOnly;
    try {
      let pathname;
      try {
        pathname = decodeURIComponent(rawPath);
      } catch {
        throw badInput('请求路径编码无效');
      }
      const decodedIsApi = pathname === '/api' || pathname.startsWith('/api/');
      if (decodedIsApi && !isApi) throw new HttpError(404, 'NOT_FOUND', '接口不存在');
      if (isApi && pathname !== rawPath) throw new HttpError(404, 'NOT_FOUND', '接口不存在');

      if (isApi) {
        req.apiFailureKey = ipKey(req, 'api_failure');
        apiFailureLimiter.checkFailures(req.apiFailureKey, API_FAILURE_RATE_LIMIT, 60_000);
        applyCorsHeaders(req, res);
        checkRequestOrigin(req);
        if (req.method === 'OPTIONS') {
          res.writeHead(204, {
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
            'Access-Control-Allow-Headers': 'Authorization, Content-Type',
            'Access-Control-Max-Age': '600',
          });
          res.end();
          return;
        }
        if (MAINTENANCE_MODE) {
          if (pathname === '/api/health') {
            sendJson(res, 503, { ok: false, maintenance: true });
          } else {
            sendJson(res, 503, {
              error: { code: 'MAINTENANCE', message: '正在对网站安全做维护' },
            }, { 'Retry-After': '3600' });
          }
          return;
        }
        if (pathname === '/api/health') {
          if (req.method !== 'GET') throw methodNotAllowed(['GET']);
          consumeIp(req, 'health', 120);
          const health = await readiness();
          sendJson(res, health.ready ? 200 : 503, { ok: health.ready, ...health });
          return;
        }
        if (pathname === '/api/auth-config') {
          if (req.method !== 'GET') throw methodNotAllowed(['GET']);
          consumeIp(req, 'auth_config', 30);
          sendJson(res, 200, smsFeatureStatus());
          return;
        }
        consumeIp(req, 'api_general', 120);
        if (!KNOWN_API_ROUTES.has(pathname)) throw new HttpError(404, 'NOT_FOUND', '接口不存在');
        await store.refresh?.();
        let adminAuth = null;
        if (pathname === '/api/admin' || pathname.startsWith('/api/admin/')) {
          consumeIp(req, 'admin', 60);
          adminAuth = await authenticate(req, store);
          requireAdmin(adminAuth.user);
        }
        switch (pathname) {
          case '/api/sms/send': {
            req.auditEvent = 'sms_send';
            if (req.method !== 'POST') throw methodNotAllowed(['POST']);
            consumeIp(req, 'sms_send', 10);
            const input = await readJson(req, context);
            if (!isObject(input)) throw badInput();
            const purpose = input.purpose;
            if (!['register', 'reset', 'bind', 'bind_old'].includes(purpose)) throw badInput('短信用途不支持');
            let auth = null;
            if (purpose === 'bind' || purpose === 'bind_old') {
              auth = await authenticate(req, store);
              consumeWrite(req, auth.tokenHash, `sms_${purpose}`, 10);
            } else if (purpose === 'reset') {
              req.authRateKeys = [ipKey(req, 'sms_send')];
            }
            if ((purpose === 'register' || purpose === 'bind') && !isValidPhone(input.phone)) {
              throw badInput('请输入正确的 11 位大陆手机号');
            }
            if (purpose === 'reset') {
              if (typeof input.displayName !== 'string' || !input.displayName.trim() || input.displayName.trim().length > 20) {
                throw badInput('请输入用户名');
              }
              if (!isValidPhoneSuffix(input.phoneSuffix)) throw badInput('请填写手机号后四位（4 位数字）');
            }
            const inviteCode = purpose === 'register' ? normalizeInviteCode(input.inviteCode) : '';
            if (purpose === 'register' && (!isValidInviteCode(inviteCode) || !activeRegistrationInvite(store.state, inviteCode))) {
              throw invalidInvite();
            }
            await smsAuth.verifyCaptchaTicket(input.captchaVerifyParam);
            assertConnected(context);
            const ip = clientIp(req);
            const ipHash = hashIp(ip);
            const normalizedName = purpose === 'reset' ? normalizeName(input.displayName) : '';
            const nameHash = purpose === 'reset' ? sha256(normalizedName) : undefined;
            const reserved = await mutate(context, (draft) => {
              const failHttp = (status, code, message, retryAfter) => ({
                fail: new HttpError(status, code, message, retryAfter ? { 'Retry-After': String(retryAfter) } : {}),
              });
              let phone;
              let targetUser = null;
              if (purpose === 'reset') {
                const guard = consumeSmsGuard(draft, { ipHash });
                if (guard) return failHttp(guard.status, guard.code, guard.message, guard.retryAfter);
                if (suffixCheckLocked(draft, nameHash, ipHash)) {
                  return failHttp(429, 'SMS_CHECK_LOCKED', '操作尝试次数过多，请 15 分钟后再试或联系管理员');
                }
                targetUser = draft.users.find((item) => item.normalizedName === normalizedName && item.phoneHash && item.phoneEnc) || null;
                const candidatePhone = targetUser ? decryptPhone(targetUser.phoneEnc) : '13000000000';
                if (!targetUser || !checkPhoneSuffix(candidatePhone, input.phoneSuffix)) {
                  draft.smsLog.push({
                    id: randomUUID(), t: Date.now(), type: 'attempt', kind: 'suffix',
                    nameHash, ipHash, ...(targetUser ? { phoneHash: targetUser.phoneHash } : {}),
                  });
                  return failHttp(403, 'RESET_SEND_UNAVAILABLE', '无法向该账号发送验证码，请核对用户名与手机号后四位，或联系管理员 QQ 3550558896 找回');
                }
                const rateError = checkSmsSendRate(draft, { phoneHash: targetUser.phoneHash, ipHash, purpose: 'reset' });
                if (rateError) return failHttp(rateError.status, rateError.code, rateError.message);
                phone = candidatePhone;
              } else if (purpose === 'bind_old') {
                const { user } = assertDraftAuth(draft, auth);
                if (!user.phoneEnc || !user.phoneHash) throw badInput('当前账号尚未绑定手机号');
                targetUser = user;
                phone = decryptPhone(user.phoneEnc);
              } else {
                if (purpose === 'bind') targetUser = assertDraftAuth(draft, auth).user;
                phone = normalizePhone(input.phone);
              }
              const invite = purpose === 'register' ? activeRegistrationInvite(draft, inviteCode) : null;
              if (purpose === 'register' && !invite) {
                return failHttp(403, 'INVALID_INVITE', '邀请码无效、已过期或已被撤销');
              }
              const phoneHash = hashPhone(phone);
              if ((purpose === 'bind' || purpose === 'register') &&
                  draft.users.some((item) => item.phoneHash && samePhoneHash(item.phoneHash, phoneHash))) {
                return failHttp(409, 'PHONE_ALREADY_BOUND', purpose === 'bind' ? '该手机号已绑定当前账号或其他账号' : '该手机号已绑定其他账号');
              }
              const challengeUserId = purpose === 'register' ? undefined : targetUser.id;
              const inviterId = invite?.user?.id;
              if (purpose !== 'reset') {
                const rateError = checkSmsSendRate(draft, { phoneHash, ipHash, purpose, userId: challengeUserId, inviterId });
                if (rateError) return failHttp(rateError.status, rateError.code, rateError.message);
              }
              const now = Date.now();
              const challengeId = randomUUID();
              const logId = randomUUID();
              const challengeSessionHash = auth && purpose !== 'reset' ? auth.tokenHash : undefined;
              if (!Array.isArray(draft.smsChallenges)) draft.smsChallenges = [];
              const supersededIds = draft.smsChallenges
                .filter((item) => !item.consumed && item.purpose === purpose && samePhoneHash(item.phoneHash, phoneHash))
                .map((item) => item.id);
              invalidateChallenges(draft, (item) => item.purpose === purpose && samePhoneHash(item.phoneHash, phoneHash));
              draft.smsChallenges.push({
                id: challengeId, purpose, phoneHash,
                ...(challengeUserId ? { userId: challengeUserId } : {}),
                ...(challengeSessionHash ? { sessionHash: challengeSessionHash } : {}),
                ipHash, createdAt: now, expiresAt: now + SMS_VALID_MINUTES * 60 * 1000,
                attempts: 0, consumed: false, verified: false,
              });
              if (!Array.isArray(draft.smsLog)) draft.smsLog = [];
              draft.smsLog.push({
                id: logId, t: now, type: 'send', purpose, phoneHash, ipHash, challengeId,
                ...(challengeUserId ? { userId: challengeUserId } : {}),
                ...(inviterId ? { inviterId } : {}),
                ...(challengeSessionHash ? { sessionHash: challengeSessionHash } : {}),
              });
              const dayStart = smsDayStart(now);
              const todaySends = draft.smsLog.filter((item) => item.type === 'send' && item.t >= dayStart);
              return {
                challengeId, logId, phone, maskedPhone: maskPhone(phone), userId: challengeUserId, purpose,
                supersededIds,
                dailyCount: todaySends.length,
                nonResetCount: purpose === 'reset' ? 0 : todaySends.filter((item) => item.purpose !== 'reset').length,
              };
            });
            if (reserved.fail) throw reserved.fail;
            let sent;
            try {
              sent = await smsAuth.sendSmsCode(reserved.phone, purpose, reserved.challengeId);
            } catch (error) {
              await mutate(context, (draft) => {
                draft.smsLog = (draft.smsLog || []).filter((item) => item.id !== reserved.logId);
                draft.smsChallenges = (draft.smsChallenges || []).filter((item) => item.id !== reserved.challengeId);
                const nowMs = Date.now();
                for (const ch of draft.smsChallenges) {
                  if (reserved.supersededIds.includes(ch.id) && ch.expiresAt > nowMs) {
                    ch.consumed = false;
                    delete ch.consumedAt;
                  }
                }
                return null;
              }).catch((rollbackError) => console.error(`[sms] 预占回滚失败：${rollbackError.message}`));
              throw error;
            }
            securityLog('sms_send', 'success', req, reserved.userId, {
              purpose, challengeId: reserved.challengeId, ...(sent.messageId ? { providerMessageId: sent.messageId } : {}),
            });
            if (reserved.dailyCount === Math.ceil(dailySmsLimit() * 0.8)) {
              securityLog('sms_budget', 'daily_limit_80_percent', req, reserved.userId, { dailyCount: reserved.dailyCount, dailyLimit: dailySmsLimit() });
            }
            if (reserved.nonResetCount === Math.ceil(dailyNonResetLimit() * 0.8)) {
              securityLog('sms_budget', 'non_reset_pool_80_percent', req, reserved.userId, { nonResetCount: reserved.nonResetCount, poolLimit: dailyNonResetLimit() });
            }
            if (sent.messageId) {
              try {
                await mutate(context, (draft) => {
                  const log = (draft.smsLog || []).find((item) => item.id === reserved.logId);
                  const ch = (draft.smsChallenges || []).find((item) => item.id === reserved.challengeId);
                  if (log) log.providerMessageId = sent.messageId;
                  if (ch) ch.providerMessageId = sent.messageId;
                  return null;
                });
              } catch (bookkeepingError) {
                console.error(`[sms] 消息 ID 记账失败：${bookkeepingError.message}`);
              }
            }
            sendJson(res, 200, {
              sent: true,
              interval: SMS_RESEND_INTERVAL_SECONDS,
              validMinutes: SMS_VALID_MINUTES,
              challengeId: reserved.challengeId,
              ...(purpose === 'reset' ? {} : { maskedPhone: reserved.maskedPhone }),
            });
            return;
          }

          case '/api/password/reset': {
            req.auditEvent = 'password_reset_sms';
            if (req.method !== 'POST') throw methodNotAllowed(['POST']);
            consumeIp(req, 'sms_reset', 10);
            const input = await readJson(req, context);
            const displayName = validateDisplayName(input);
            validateNewPassword(input);
            if (!isValidSmsCode(input.smsCode)) throw badInput('请输入 6 位数字短信验证码');
            if (typeof input.challengeId !== 'string' || !input.challengeId || input.challengeId.length > 64) {
              throw badInput('请重新获取短信验证码');
            }
            const normalizedName = normalizeName(displayName);
            const ipHash = hashIp(clientIp(req));
            const scopedKey = nameKey(req, displayName, 'sms_reset');
            authLimiter.consume(scopedKey, 10, 60_000);
            req.authRateKeys = [ipKey(req, 'sms_reset'), scopedKey];
            const guardError = await mutate(context, (draft) => consumeSmsGuard(draft, { ipHash }));
            if (guardError) {
              throw new HttpError(guardError.status, guardError.code, guardError.message, { 'Retry-After': String(guardError.retryAfter) });
            }
            const target = store.state.users.find((item) => item.normalizedName === normalizedName && item.phoneHash && item.phoneEnc);
            if (!target) throw challengeError('reset');
            await verifySmsChallenge(context, req, {
              challengeId: input.challengeId, purpose: 'reset', phone: decryptPhone(target.phoneEnc),
              code: input.smsCode.trim(), targetUserId: target.id,
            });
            const credentials = await scrypt(context, () => hashPassword(input.password));
            assertConnected(context);
            await mutate(context, (draft) => {
              const draftUser = draft.users.find((item) => item.id === target.id && item.normalizedName === normalizedName);
              const consumed = draftUser?.phoneHash && consumeVerifiedChallenge(draft, {
                challengeId: input.challengeId, purpose: 'reset', phoneHash: draftUser.phoneHash, targetUserId: draftUser.id,
              });
              if (!consumed) throw challengeError('reset');
              draftUser.salt = credentials.salt;
              draftUser.keyHash = credentials.keyHash;
              if (credentials.kdf) draftUser.kdf = credentials.kdf;
              delete draftUser.totpPending;
              rotateInvite(draftUser, draft.users, draft.invitations, Date.now(), draftUser.groupId, draft.universalInvites);
              draft.sessions = draft.sessions.filter((session) => session.userId !== draftUser.id);
              invalidateChallenges(draft, (item) => item.userId === draftUser.id ||
                (item.purpose === 'reset' && samePhoneHash(item.phoneHash, draftUser.phoneHash)));
              appendAudit(draft, 'password_reset_sms', draftUser, {
                group: activeGroup(draft, draftUser.groupId),
                target: draftUser,
                ip: clientIp(req),
                challengeId: input.challengeId,
                ...(consumed.providerMessageId ? { providerMessageId: consumed.providerMessageId } : {}),
              });
              return null;
            });
            for (const client of [...sseClients]) {
              if (client.userId === target.id) closeSse(client);
            }
            clearAuthFailures(req);
            securityLog('password_reset_sms', 'success', req, target.id, { challengeId: input.challengeId });
            sendJson(res, 200, { ok: true });
            return;
          }

          case '/api/register': {
            req.auditEvent = 'register';
            if (req.method !== 'POST') throw methodNotAllowed(['POST']);
            consumeIp(req, 'register', 10);
            const input = validateRegistrationInput(await readJson(req, context));
            const normalizedName = normalizeName(input.displayName);
            const scopedKey = nameKey(req, input.displayName, 'register');
            authLimiter.consume(scopedKey, 5, 60_000);
            req.authRateKeys = [ipKey(req, 'register'), scopedKey];
            const phoneHash = hashPhone(input.phone);
            if (store.state.users.length >= MAX_USERS || !activeRegistrationInvite(store.state, input.inviteCode) ||
                store.state.users.some((user) => user.normalizedName === normalizedName)) {
              const inviteInvalid = !activeRegistrationInvite(store.state, input.inviteCode);
              throw inviteInvalid
                ? invalidInvite()
                : store.state.users.length >= MAX_USERS
                  ? new HttpError(503, 'USER_QUOTA_EXCEEDED', '用户数量已达到上限')
                  : new HttpError(409, 'NAME_TAKEN', '用户名已存在，请更换用户名');
            }
            if (store.state.users.some((user) => user.phoneHash && samePhoneHash(user.phoneHash, phoneHash))) {
              throw new HttpError(409, 'PHONE_ALREADY_BOUND', '该手机号已绑定其他账号');
            }
            await verifySmsChallenge(context, req, {
              challengeId: input.challengeId, purpose: 'register', phone: input.phone, code: input.smsCode,
            });
            const credentials = await scrypt(context, () => hashPassword(input.password));
            assertConnected(context);
            const result = await mutate(context, (draft) => {
              if (draft.users.length >= MAX_USERS) throw new HttpError(503, 'USER_QUOTA_EXCEEDED', '用户数量已达到上限');
              const invite = activeRegistrationInvite(draft, input.inviteCode);
              if (!invite) throw invalidInvite();
              if (draft.users.some((user) => user.normalizedName === normalizedName)) {
                throw new HttpError(409, 'NAME_TAKEN', '用户名已存在，请更换用户名');
              }
              if (draft.users.some((user) => user.phoneHash && samePhoneHash(user.phoneHash, phoneHash))) {
                throw new HttpError(409, 'PHONE_ALREADY_BOUND', '该手机号已绑定其他账号');
              }
              const consumed = consumeVerifiedChallenge(draft, { challengeId: input.challengeId, purpose: 'register', phoneHash });
              if (!consumed) throw new HttpError(403, 'SMS_CODE_INVALID', '短信验证码错误或已过期');
              const group = activeGroup(draft, invite.groupId);
              if (!group) throw invalidInvite();
              const now = Date.now();
              const user = {
                id: randomUUID(),
                groupId: group.id,
                memberships: [group.id],
                name: input.displayName,
                normalizedName,
                salt: credentials.salt,
                keyHash: credentials.keyHash,
                ...(credentials.kdf ? { kdf: credentials.kdf } : {}),
                inviteCreatedAt: now,
                inviteExpiresAt: now + INVITE_TTL_MS,
                createdAt: now,
              };
              recordPhoneChange(user, {
                phone: input.phone, action: 'bind', actorUserId: user.id, ip: clientIp(req),
                challengeId: input.challengeId,
                ...(consumed.providerMessageId ? { providerMessageId: consumed.providerMessageId } : {}),
              });
              if (invite.universalInvite) {
                invite.universalInvite.usedCount += 1;
                invite.universalInvite.lastUsedAt = now;
              } else {
                const inviter = invite.user;
                draft.invitations.push({
                  id: randomUUID(),
                  codeHash: sha256(input.inviteCode),
                  inviterId: inviter.id,
                  inviterName: inviter.name,
                  inviteeId: user.id,
                  inviteeName: user.name,
                  groupId: group.id,
                  usedAt: now,
                });
                rotateInvite(inviter, draft.users, draft.invitations, now, invite.groupId, draft.universalInvites);
              }
              user.inviteCode = generateInviteCode([...draft.users, user], draft.invitations, draft.universalInvites);
              draft.users.push(user);
              capInvitations(draft);
              return { user: { id: user.id, name: user.name }, group: { id: group.id, name: group.name } };
            });
            clearAuthFailures(req);
            securityLog('register', 'success', req, result.user.id);
            sendJson(res, 201, result);
            return;
          }

          case '/api/session': {
            req.auditEvent = req.method === 'POST' ? 'login' : 'session';
            if (!['POST', 'GET', 'DELETE'].includes(req.method)) {
              throw methodNotAllowed(['POST', 'GET', 'DELETE']);
            }
            if (req.method === 'POST') {
              consumeIp(req, 'login', 30);
              const input = validateSessionInput(await readJson(req, context));
              if (input.preAuthToken) {
                const tokenHash = sha256(input.preAuthToken);
                const scopedKey = tokenKey(tokenHash, 'mfa');
                authLimiter.consume(scopedKey, 8, 60_000);
                req.authRateKeys = [ipKey(req, 'login'), scopedKey];
                const outcome = await mutate(context, (draft) => {
                  const challenge = draft.sessions.find((session) => session.mfaPending && session.tokenHash === tokenHash);
                  if (!challenge || challenge.expiresAt <= Date.now()) {
                    throw new HttpError(401, 'MFA_CHALLENGE_INVALID', '动态码验证已过期，请重新输入密码');
                  }
                  const user = draft.users.find((item) => item.id === challenge.userId);
                  if (!user) throw new HttpError(401, 'MFA_CHALLENGE_INVALID', '登录验证已过期，请重新输入密码');
                  const groupId = input.groupId || challenge.groupId;
                  if (!hasGroupAccess(user, groupId)) throw new HttpError(403, 'GROUP_ACCESS_DENIED', '你尚未加入该分组');
                  if (user.totp && (!input.code || !consumeTotpCode(user, input.code))) {
                    challenge.attempts += 1;
                    if (challenge.attempts >= 5) draft.sessions = draft.sessions.filter((session) => session.tokenHash !== tokenHash);
                    return { valid: false };
                  }
                  draft.sessions = draft.sessions.filter((session) => session.tokenHash !== tokenHash);
                  const created = createSession(draft, user, groupId);
                  const authMethod = user.totp ? (/^\d{6}$/.test(String(input.code || '').trim()) ? 'totp' : 'recovery_code') : 'password';
                  appendAudit(draft, user.totp ? 'mfa_success' : 'login_success', user, {
                    group: activeGroup(draft, created.groupId), sessionHash: sha256(created.token),
                    ip: clientIp(req), authMethod, userAgent: userAgentOf(req),
                  });
                  return { valid: true, authMethod, ...created };
                });
                if (!outcome.valid) throw new HttpError(403, 'TOTP_INVALID', '动态码或恢复码错误');
                clearAuthFailures(req);
                securityLog('login', outcome.authMethod === 'password' ? 'success' : 'mfa_success', req, outcome.userId, { sessionHash: sha256(outcome.token), authMethod: outcome.authMethod });
                sendJson(res, 200, { token: outcome.token, ...sessionPayload(store.state, outcome.userId, outcome.groupId) });
                return;
              }
              const normalizedName = normalizeName(input.displayName);
              const scopedKey = nameKey(req, input.displayName, 'login');
              authLimiter.consume(scopedKey, 8, 60_000);
              req.authRateKeys = [ipKey(req, 'login'), scopedKey];
              if (typeof store.rateHit === 'function') {
                const ipWait = await store.rateHit(ipKey(req, 'login'), 30, 60_000);
                if (ipWait) throw rateLimited(ipWait * 1000);
                const nameWait = await store.rateHit(scopedKey, 8, 60_000);
                if (nameWait) throw rateLimited(nameWait * 1000);
              }
              const candidates = store.state.users.filter((user) => user.normalizedName === normalizedName);
              const matchedIds = [];
              if (candidates.length === 0) {
                await scrypt(context, () => dummyVerifyPassword(input.password));
              } else {
                for (const candidate of candidates) {
                  if (await scrypt(context, () => verifyPassword(input.password, candidate.salt, candidate.keyHash, candidate.kdf))) {
                    matchedIds.push(candidate.id);
                  }
                }
              }
              if (matchedIds.length === 0) throw new HttpError(403, 'FORBIDDEN', '用户名或密码错误');
              if (matchedIds.length > 1) throw new HttpError(409, 'CONFLICT', '同名用户密码冲突，请联系管理员处理');
              const matchedUserId = matchedIds[0];
              const matchedUser = candidates.find((user) => user.id === matchedUserId);
              const groups = availableGroups(store.state, matchedUser);
              if (matchedUser.totp || groups.length > 1) {
                const preAuthToken = await mutate(context, (draft) => {
                  const user = draft.users.find((item) => item.id === matchedUserId);
                  if (!user || credentialVersion(user) !== credentialVersion(matchedUser)) {
                    throw new HttpError(403, 'FORBIDDEN', '用户名或密码错误');
                  }
                  return createMfaChallenge(draft, user);
                });
                clearAuthFailures(req);
                securityLog('login', 'mfa_required', req, matchedUserId);
                sendJson(res, 200, {
                  ...(matchedUser.totp ? { mfaRequired: true } : { groupSelectionRequired: true }),
                  preAuthToken,
                  groups,
                });
                return;
              }
              assertConnected(context);
              const { token, userId, groupId } = await mutate(context, (draft) => {
                const user = draft.users.find((item) => item.id === matchedUserId);
                if (!user || credentialVersion(user) !== credentialVersion(matchedUser)) {
                  throw new HttpError(403, 'FORBIDDEN', '用户名或密码错误');
                }
                const created = createSession(draft, user);
                appendAudit(draft, 'login_success', user, {
                  group: activeGroup(draft, created.groupId), sessionHash: sha256(created.token),
                  ip: clientIp(req), authMethod: 'password', userAgent: userAgentOf(req),
                });
                return created;
              });
              clearAuthFailures(req);
              securityLog('login', 'success', req, userId, { sessionHash: sha256(token), authMethod: 'password' });
              sendJson(res, 200, { token, ...sessionPayload(store.state, userId, groupId) });
              return;
            }

            const auth = await authenticate(req, store);
            if (req.method === 'DELETE') {
              consumeWrite(req, auth.tokenHash, 'logout', 20);
              await mutate(context, (draft) => {
                const { user } = assertDraftAuth(draft, auth);
                draft.sessions = draft.sessions.filter((item) => item.tokenHash !== auth.tokenHash);
                appendAudit(draft, 'logout', user, {
                  group: activeGroup(draft, auth.group.id), sessionHash: auth.tokenHash, ip: clientIp(req), userAgent: userAgentOf(req),
                });
                return null;
              });
              for (const client of [...sseClients]) {
                if (client.tokenHash === auth.tokenHash) closeSse(client);
              }
              securityLog('logout', 'success', req);
              applySecurityHeaders(res);
              res.writeHead(204, { 'Cache-Control': 'no-store' });
              res.end();
              return;
            }
            sendJson(res, 200, sessionPayload(store.state, auth.user.id, auth.group.id));
            return;
          }

          case '/api/profile': {
            req.auditEvent = 'profile_update';
            if (req.method !== 'PATCH') throw methodNotAllowed(['PATCH']);
            const auth = await authenticate(req, store);
            consumeWrite(req, auth.tokenHash, 'profile', 15);
            const displayName = validateDisplayName(await readJson(req, context));
            const normalizedName = normalizeName(displayName);
            if (auth.user.name === displayName && auth.user.normalizedName === normalizedName) {
              securityLog('profile_update', 'success', req);
              sendJson(res, 200, sessionPayload(store.state, auth.user.id, auth.group.id));
              return;
            }
            await mutate(context, (draft) => {
              const { user, group } = assertDraftAuth(draft, auth);
              if (draft.users.some((item) => item.id !== user.id && item.normalizedName === normalizedName)) {
                throw new HttpError(409, 'NAME_TAKEN', '用户名已存在，请更换用户名');
              }
              if (user.name === displayName && user.normalizedName === normalizedName) return null;
              const fromName = user.name;
              user.name = displayName;
              user.normalizedName = normalizedName;
              appendAudit(draft, 'user_rename', user, { group, fromName, toName: displayName });
              return null;
            });
            securityLog('profile_update', 'success', req);
            sendJson(res, 200, sessionPayload(store.state, auth.user.id, auth.group.id));
            return;
          }

          case '/api/profile/password': {
            req.auditEvent = 'password_change';
            if (req.method !== 'PUT') throw methodNotAllowed(['PUT']);
            const auth = await authenticate(req, store);
            consumeWrite(req, auth.tokenHash, 'password', 10);
            const scopedKey = tokenKey(auth.tokenHash, 'password');
            req.authRateKeys = [scopedKey, ipKey(req, 'password')];
            req.authFailureLimiter = writeLimiter;
            const input = await readJson(req, context);
            if (!isObject(input) || !isValidPassword(input.currentPassword)) throw badInput('原密码格式不正确');
            validateNewPassword(input);
            if (input.password === input.currentPassword) throw badInput('新密码不能与原密码相同');
            if (!await scrypt(context, () => verifyPassword(input.currentPassword, auth.user.salt, auth.user.keyHash, auth.user.kdf))) {
              throw new HttpError(403, 'INCORRECT_PASSWORD', '原密码错误');
            }
            const credentials = await scrypt(context, () => hashPassword(input.password));
            assertConnected(context);
            const { token, userId, groupId } = await mutate(context, (draft) => {
              const { user } = assertDraftAuth(draft, auth);
              user.salt = credentials.salt;
              user.keyHash = credentials.keyHash;
              if (credentials.kdf) user.kdf = credentials.kdf;
              delete user.totpPending;
              const now = Date.now();
              rotateInvite(user, draft.users, draft.invitations, now, auth.group.id, draft.universalInvites);
              draft.sessions = draft.sessions.filter((session) => session.userId !== user.id);
              const created = createSession(draft, user, auth.group.id);
              appendAudit(draft, 'password_change', user, {
                group: activeGroup(draft, auth.group.id), target: user, sessionHash: sha256(created.token), ip: clientIp(req), userAgent: userAgentOf(req),
              });
              return created;
            });
            for (const client of [...sseClients]) {
              if (client.userId === auth.user.id) closeSse(client);
            }
            clearAuthFailures(req);
            securityLog('password_change', 'success', req);
            sendJson(res, 200, { token, ...sessionPayload(store.state, userId, groupId) });
            return;
          }

          case '/api/profile/phone': {
            req.auditEvent = 'phone_bind';
            if (req.method !== 'PUT') throw methodNotAllowed(['PUT']);
            const auth = await authenticate(req, store);
            consumeWrite(req, auth.tokenHash, 'phone_bind', 10);
            authLimiter.consume(tokenKey(auth.tokenHash, 'phone_bind'), 10, 60_000);
            req.authRateKeys = [tokenKey(auth.tokenHash, 'phone_bind'), ipKey(req, 'phone_bind')];
            const input = await readJson(req, context);
            if (!isObject(input) || !isValidPhone(input.phone)) throw badInput('请输入正确的 11 位大陆手机号');
            if (!isValidSmsCode(input.smsCode)) throw badInput('请输入新手机号收到的 6 位数字验证码');
            if (typeof input.challengeId !== 'string' || !input.challengeId || input.challengeId.length > 64) {
              throw badInput('请重新获取新手机号验证码');
            }
            if (!isValidPassword(input.currentPassword)) throw badInput('请填写当前密码');
            const freshUser = store.state.users.find((item) => item.id === auth.user.id) || auth.user;
            if (freshUser.totp && !validTotpCodeFormat(input.totpCode)) throw badInput('请输入动态码或一次性恢复码');
            if (freshUser.phoneHash && (!isValidSmsCode(input.oldSmsCode) ||
                typeof input.oldChallengeId !== 'string' || !input.oldChallengeId || input.oldChallengeId.length > 64)) {
              throw badInput('请填写原手机号收到的验证码');
            }
            if (!await scrypt(context, () => verifyPassword(input.currentPassword, freshUser.salt, freshUser.keyHash, freshUser.kdf))) {
              throw new HttpError(403, 'INCORRECT_PASSWORD', '当前密码错误');
            }
            if (freshUser.phoneEnc) {
              await verifySmsChallenge(context, req, {
                challengeId: input.oldChallengeId, purpose: 'bind_old',
                phone: decryptPhone(freshUser.phoneEnc), code: input.oldSmsCode.trim(),
                userId: auth.user.id, sessionHash: auth.tokenHash,
              });
            }
            const phone = normalizePhone(input.phone);
            const phoneHash = hashPhone(phone);
            await verifySmsChallenge(context, req, {
              challengeId: input.challengeId, purpose: 'bind', phone, code: input.smsCode.trim(),
              userId: auth.user.id, sessionHash: auth.tokenHash,
            });
            const result = await mutate(context, (draft) => {
              const { user, group } = assertDraftAuth(draft, auth);
              const oldPhoneHash = user.phoneHash || null;
              if (oldPhoneHash) {
                const oldConsumed = consumeVerifiedChallenge(draft, {
                  challengeId: input.oldChallengeId, purpose: 'bind_old', phoneHash: oldPhoneHash,
                  userId: user.id, sessionHash: auth.tokenHash,
                });
                if (!oldConsumed) throw new HttpError(403, 'SMS_CODE_INVALID', '原手机号验证已失效，请重新获取验证码');
              }
              const newConsumed = consumeVerifiedChallenge(draft, {
                challengeId: input.challengeId, purpose: 'bind', phoneHash,
                userId: user.id, sessionHash: auth.tokenHash,
              });
              if (!newConsumed) throw new HttpError(403, 'SMS_CODE_INVALID', '新手机号验证码已失效，请重新获取验证码');
              if (user.totp && !consumeTotpCode(user, input.totpCode)) {
                throw new HttpError(403, 'TOTP_INVALID', '动态码或恢复码错误');
              }
              if (draft.users.some((item) => item.id !== user.id && item.phoneHash && samePhoneHash(item.phoneHash, phoneHash))) {
                throw new HttpError(409, 'PHONE_ALREADY_BOUND', '该手机号已被其他账号绑定');
              }
              const action = oldPhoneHash ? 'rebind' : 'bind';
              const { oldPhoneMasked, newPhoneMasked } = recordPhoneChange(user, {
                phone, action, actorUserId: user.id, ip: clientIp(req),
                challengeId: input.challengeId,
                ...(newConsumed.providerMessageId ? { providerMessageId: newConsumed.providerMessageId } : {}),
              });
              invalidateChallenges(draft, (item) => item.userId === user.id ||
                (item.phoneHash && (samePhoneHash(item.phoneHash, phoneHash) || (oldPhoneHash && samePhoneHash(item.phoneHash, oldPhoneHash)))));
              draft.sessions = draft.sessions.filter((session) => session.userId !== user.id || session.tokenHash === auth.tokenHash);
              appendAudit(draft, 'phone_bind', user, {
                group, target: user, sessionHash: auth.tokenHash, ip: clientIp(req),
                oldPhoneMasked, newPhoneMasked, phoneAction: action, challengeId: input.challengeId,
                ...(newConsumed.providerMessageId ? { providerMessageId: newConsumed.providerMessageId } : {}),
              });
              return { tokenHash: auth.tokenHash, userId: user.id, groupId: group.id };
            });
            clearAuthFailures(req);
            securityLog('phone_bind', 'success', req, auth.user.id, { challengeId: input.challengeId });
            sendJson(res, 200, sessionPayload(store.state, result.userId, result.groupId));
            return;
          }

          case '/api/profile/invite': {
            req.auditEvent = 'invite_rotate';
            if (req.method !== 'POST') throw methodNotAllowed(['POST']);
            const auth = await authenticate(req, store);
            consumeWrite(req, auth.tokenHash, 'invite_rotate', 10);
            req.authRateKeys = [tokenKey(auth.tokenHash, 'invite_rotate'), ipKey(req, 'invite_rotate')];
            req.authFailureLimiter = writeLimiter;
            const input = await readJson(req, context);
            if (!isObject(input) || !isValidPassword(input.currentPassword)) throw badInput('原密码格式不正确');
            if (!await scrypt(context, () => verifyPassword(input.currentPassword, auth.user.salt, auth.user.keyHash, auth.user.kdf))) {
              throw new HttpError(403, 'INCORRECT_PASSWORD', '原密码错误');
            }
            await mutate(context, (draft) => {
              const { user, group } = assertDraftAuth(draft, auth);
              rotateInvite(user, draft.users, draft.invitations, Date.now(), group.id, draft.universalInvites);
              appendAudit(draft, 'invite_rotate', user, { group, target: user });
              return null;
            });
            clearAuthFailures(req);
            securityLog('invite_rotate', 'success', req);
            sendJson(res, 200, sessionPayload(store.state, auth.user.id, auth.group.id));
            return;
          }

          case '/api/admin/groups': {
            req.auditEvent = req.method === 'POST' ? 'group_create' : `admin_group_${req.method.toLowerCase()}`;
            if (!['GET', 'POST', 'PATCH', 'DELETE'].includes(req.method)) {
              throw methodNotAllowed(['GET', 'POST', 'PATCH', 'DELETE']);
            }
            const auth = adminAuth;
            if (req.method === 'GET') {
              sendJson(res, 200, {
                groups: store.state.groups.filter((group) => !group.deletedAt)
                  .map((group) => adminGroupSummary(store.state, group)),
                deletedGroups: store.state.groups.filter((group) => group.deletedAt)
                  .map((group) => adminGroupSummary(store.state, group)),
              });
              return;
            }
            consumeWrite(req, auth.tokenHash, `admin_groups_${req.method.toLowerCase()}`, 10);
            const input = await readJson(req, context);
            if (req.method === 'POST') {
              const name = isObject(input) && typeof input.name === 'string' ? input.name.trim() : '';
              if (!isValidGroupName(name)) throw badInput('分组名称须为 1–32 字，且不能包含控制符或隐藏字符');
              const normalizedName = normalizeName(name);
              const groupId = await mutate(context, (draft) => {
                const { user, session } = assertDraftAuth(draft, auth);
                requireAdmin(user);
                if (draft.groups.some((group) => group.normalizedName === normalizedName)) {
                  throw new HttpError(409, 'GROUP_NAME_TAKEN', '分组名称已存在');
                }
                const now = Date.now();
                const group = { id: randomUUID(), name, normalizedName, createdAt: now };
                draft.groups.push(group);
                appendAudit(draft, 'group_create', user, { group });
                user.memberships = [...new Set([...membershipIds(user), group.id])];
                ensureGroupInvite(user, draft.users, draft.invitations, group.id, now, draft.universalInvites);
                session.groupId = group.id;
                return group.id;
              });
              securityLog('group_create', 'success', req);
              sendJson(res, 201, sessionPayload(store.state, auth.user.id, groupId));
              return;
            }
            if (!isObject(input)) throw badInput();
            const groupId = validateId(input.groupId, '分组 ID');
            if (req.method === 'PATCH') {
              const name = typeof input.name === 'string' ? input.name.trim() : '';
              if (!isValidGroupName(name)) throw badInput('分组名称须为 1–32 字，且不能包含控制符或隐藏字符');
              const normalizedName = normalizeName(name);
              const result = await mutate(context, (draft) => {
                const { user } = assertDraftAuth(draft, auth);
                requireAdmin(user);
                const group = activeGroup(draft, groupId);
                if (!group) throw new HttpError(404, 'GROUP_NOT_FOUND', '分组不存在');
                if (draft.groups.some((item) => item.id !== groupId && item.normalizedName === normalizedName)) {
                  throw new HttpError(409, 'GROUP_NAME_TAKEN', '分组名称已存在');
                }
                const fromName = group.name;
                group.name = name;
                group.normalizedName = normalizedName;
                appendAudit(draft, 'group_rename', user, { group, fromName, toName: name });
                return { id: group.id, name: group.name, createdAt: group.createdAt };
              });
              securityLog('admin_group_patch', 'success', req);
              sendJson(res, 200, { renamed: true, group: result });
              return;
            }
            if (typeof input.confirmName !== 'string' || !input.confirmName || input.confirmName.length > 32) {
              throw badInput('分组确认名称格式不正确');
            }
            await mutate(context, (draft) => {
              const { user, session } = assertDraftAuth(draft, auth);
              requireAdmin(user);
              const group = activeGroup(draft, groupId);
              if (!group) throw new HttpError(404, 'GROUP_NOT_FOUND', '分组不存在');
              if (group.name !== input.confirmName) {
                throw new HttpError(409, 'GROUP_CONFIRMATION_MISMATCH', '确认名称与分组名称不一致');
              }
              if (draft.groups.filter((item) => !item.deletedAt).length <= 1) {
                throw new HttpError(409, 'LAST_GROUP_REQUIRED', '不能删除最后一个分组');
              }
              if (draft.users.some((item) => hasGroupAccess(item, groupId) && membershipIds(item).length === 1)) {
                throw new HttpError(409, 'GROUP_HAS_SINGLE_MEMBERS', '仍有用户只属于此分组，请先删除或转移这些账号');
              }
              const now = Date.now();
              for (const member of draft.users) {
                if (hasGroupAccess(member, groupId)) {
                  detachUserCards(draft, member, groupId);
                  member.memberships = membershipIds(member).filter((id) => id !== groupId);
                  if (member.groupId === groupId) {
                    migrateDefaultGroup(member, member.memberships[0], draft.users, draft.invitations, now, draft.universalInvites);
                  }
                }
                member.groupInvites = (member.groupInvites || []).filter((invite) => invite.groupId !== groupId);
              }
              group.deletedAt = new Date(now).toISOString();
              group.deletedByAccount = { id: user.id, name: user.name };
              appendAudit(draft, 'group_delete', user, { group });
              draft.idempotency = draft.idempotency.filter((record) => record.groupId !== groupId);
              if (session.groupId === groupId) session.groupId = user.memberships[0];
              draft.sessions = draft.sessions.filter((item) => item.groupId !== groupId || item.tokenHash === auth.tokenHash);
              return null;
            });
            securityLog('admin_group_delete', 'success', req);
            sendJson(res, 200, { deleted: true, groupId });
            return;
          }

          case '/api/admin/group': {
            req.auditEvent = 'admin_group_read';
            if (req.method !== 'GET') throw methodNotAllowed(['GET']);
            const query = new URL(req.url, 'http://localhost').searchParams;
            const allowedKeys = ['groupId', 'cardsOffset', 'cardsLimit', 'auditOffset', 'auditLimit', 'auditEvent', 'invitationsOffset', 'invitationsLimit'];
            if ([...query.keys()].some((key) => !allowedKeys.includes(key) || query.getAll(key).length !== 1) || query.getAll('groupId').length !== 1) {
              throw badInput('查询参数不正确');
            }
            const pageNumber = (key, fallback, min, max) => {
              if (!query.has(key)) return fallback;
              const raw = query.get(key);
              const value = Number(raw);
              if (!Number.isInteger(value) || value < min || value > max) throw badInput(`${key} 参数范围不正确`);
              return value;
            };
            const groupId = validateId(query.get('groupId'), '分组 ID');
            const cardsOffset = pageNumber('cardsOffset', 0, 0, 100_000);
            const cardsLimit = pageNumber('cardsLimit', 100, 1, 500);
            const auditOffset = pageNumber('auditOffset', 0, 0, 100_000);
            const auditLimit = pageNumber('auditLimit', 100, 1, 500);
            const invitationsOffset = pageNumber('invitationsOffset', 0, 0, 100_000);
            const invitationsLimit = pageNumber('invitationsLimit', 100, 1, 500);
            const auditEvent = query.get('auditEvent') || '';
            if (auditEvent && (auditEvent.length > 64 || !/^[a-z_]+$/.test(auditEvent))) throw badInput('auditEvent 参数格式不正确');
            const group = store.state.groups.find((item) => item.id === groupId);
            if (!group) throw new HttpError(404, 'GROUP_NOT_FOUND', '分组不存在');
            const members = store.state.users.filter((user) => hasGroupAccess(user, groupId)).map((user) => ({
              id: user.id,
              name: user.name,
              createdAt: user.createdAt,
              isAdmin: user.role === 'admin',
              totpEnabled: Boolean(user.totp),
              phoneMasked: user.phoneMasked || null,
              phoneBoundAt: user.phoneBoundAt || null,
              defaultGroupId: user.groupId,
              membershipCount: membershipIds(user).length,
            }));
            const groupCardsAll = store.state.cards.filter((card) => card.groupId === groupId)
              .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
            const cards = groupCardsAll.slice(cardsOffset, cardsOffset + cardsLimit).map((card) => adminCard(card, store.state));
            const groupAuditAll = (store.state.auditLog || []).filter((record) =>
              record.groupId === groupId && (!auditEvent || record.event === auditEvent)).slice().reverse();
            const audit = groupAuditAll.slice(auditOffset, auditOffset + auditLimit);
            const groupInvitesAll = store.state.invitations.filter((invitation) => invitation.groupId === groupId)
              .sort((a, b) => b.usedAt - a.usedAt);
            const invitations = groupInvitesAll.slice(invitationsOffset, invitationsOffset + invitationsLimit)
              .map((invitation) => ({
                id: invitation.id,
                inviterName: invitation.inviterName,
                inviteeName: invitation.inviteeName,
                usedAt: invitation.usedAt,
              }));
            const archiveTotals = store.archiveCounts ? await store.archiveCounts(groupId) : { cards: 0, audit: 0 };
            securityLog('admin_group_read', 'success', req);
            sendJson(res, 200, {
              group: {
                id: group.id,
                name: group.name,
                createdAt: group.createdAt,
                ...(group.deletedAt ? {
                  deletedAt: group.deletedAt,
                  deletedByAccount: { ...group.deletedByAccount },
                } : {}),
              },
              members,
              cards,
              cardsTotal: groupCardsAll.length,
              cardsArchivedTotal: archiveTotals.cards,
              invitations,
              invitationsTotal: groupInvitesAll.length,
              audit,
              auditTotal: groupAuditAll.length,
              auditArchivedTotal: archiveTotals.audit,
            });
            return;
          }

          case '/api/admin/archive': {
            req.auditEvent = 'admin_archive_read';
            if (req.method !== 'GET') throw methodNotAllowed(['GET']);
            const query = new URL(req.url, 'http://localhost').searchParams;
            if ([...query.keys()].some((key) => !['groupId', 'type', 'cursor', 'limit'].includes(key) || query.getAll(key).length !== 1) || query.getAll('groupId').length !== 1) {
              throw badInput('查询参数不正确');
            }
            const groupId = validateId(query.get('groupId'), '分组 ID');
            const type = query.get('type') || 'audit';
            if (type !== 'cards' && type !== 'audit') throw badInput('type 只能是 cards 或 audit');
            const limitRaw = query.has('limit') ? Number(query.get('limit')) : 50;
            if (!Number.isInteger(limitRaw) || limitRaw < 1 || limitRaw > 100) throw badInput('limit 须在 1–100 之间');
            const cursor = query.get('cursor') || '';
            if (cursor && (cursor.length > 120 || cursor.lastIndexOf('|') <= 0)) throw badInput('cursor 格式不正确');
            const page = await store.readArchive({ type, groupId, cursor, limit: limitRaw });
            const items = page.records.map((item) => (type === 'cards' ? adminCard(item, store.state) : item));
            securityLog('admin_archive_read', 'success', req);
            sendJson(res, 200, { items, nextCursor: page.nextCursor, total: page.total });
            return;
          }

          case '/api/admin/audit': {
            req.auditEvent = 'admin_audit_read';
            if (req.method !== 'GET') throw methodNotAllowed(['GET']);
            const query = new URL(req.url, 'http://localhost').searchParams;
            const entries = [...query.entries()];
            if (entries.length > 1 || (entries.length === 1 && !['cardId', 'groupId', 'userId'].includes(entries[0][0]))) {
              throw badInput('请求最多包含一个 cardId、groupId 或 userId 参数');
            }
            let audit = store.state.auditLog || [];
            if (entries.length === 1) {
              const [key, value] = entries[0];
              validateId(value, key, key === 'cardId' ? 128 : 64);
              audit = audit.filter((record) => key === 'userId'
                ? record.actorUserId === value || record.targetUserId === value
                : record[key] === value);
            }
            sendJson(res, 200, { audit: audit.slice(-500) });
            return;
          }

          case '/api/admin/members': {
            req.auditEvent = 'admin_member_remove';
            if (req.method !== 'DELETE') throw methodNotAllowed(['DELETE']);
            const auth = adminAuth;
            consumeWrite(req, auth.tokenHash, `admin_members_${req.method.toLowerCase()}`, 20);
            const input = await readJson(req, context);
            if (!isObject(input)) throw badInput();
            const userId = validateId(input.userId, '用户 ID');
            const groupId = validateId(input.groupId, '分组 ID');
            await mutate(context, (draft) => {
              const { user } = assertDraftAuth(draft, auth);
              requireAdmin(user);
              if (userId === user.id) throw new HttpError(400, 'ADMIN_SELF_OPERATION', '不能从分组中移除自己');
              const target = draft.users.find((item) => item.id === userId);
              if (!target) throw new HttpError(404, 'USER_NOT_FOUND', '用户不存在');
              const group = activeGroup(draft, groupId);
              if (!group) throw new HttpError(404, 'GROUP_NOT_FOUND', '分组不存在');
              if (!hasGroupAccess(target, groupId)) {
                throw new HttpError(404, 'GROUP_MEMBERSHIP_NOT_FOUND', '用户不属于该分组');
              }
              if (membershipIds(target).length <= 1) {
                throw new HttpError(409, 'ONLY_GROUP_REQUIRED', '不能移除用户唯一所属的分组');
              }
              detachUserCards(draft, target, groupId);
              draft.invitations = draft.invitations.filter((invitation) => invitation.groupId !== groupId ||
                (invitation.inviterId !== userId && invitation.inviteeId !== userId));
              target.memberships = membershipIds(target).filter((id) => id !== groupId);
              if (target.groupId === groupId) {
                migrateDefaultGroup(target, target.memberships[0], draft.users, draft.invitations, Date.now(), draft.universalInvites);
              } else {
                target.groupInvites = (target.groupInvites || []).filter((invite) => invite.groupId !== groupId);
              }
              draft.sessions = draft.sessions.filter((session) => session.userId !== userId || session.groupId !== groupId);
              invalidateChallenges(draft, (item) => item.userId === userId);
              appendAudit(draft, 'member_remove', user, { group, target });
              return null;
            });
            securityLog('admin_member_remove', 'success', req);
            sendJson(res, 200, { removed: true });
            return;
          }

          case '/api/admin/users/password': {
            req.auditEvent = 'admin_password_reset';
            if (req.method !== 'PUT') throw methodNotAllowed(['PUT']);
            const auth = adminAuth;
            consumeWrite(req, auth.tokenHash, 'admin_password_reset', 10);
            const input = await readJson(req, context);
            if (!isObject(input)) throw badInput();
            const userId = validateId(input.userId, '用户 ID');
            if (userId === auth.user.id) throw new HttpError(400, 'ADMIN_SELF_OPERATION', '请在个人中心修改自己的密码');
            validateNewPassword(input);
            const credentials = await scrypt(context, () => hashPassword(input.password));
            await mutate(context, (draft) => {
              const { user } = assertDraftAuth(draft, auth);
              requireAdmin(user);
              if (userId === user.id) throw new HttpError(400, 'ADMIN_SELF_OPERATION', '请在个人中心修改自己的密码');
              const target = draft.users.find((item) => item.id === userId);
              if (!target) throw new HttpError(404, 'USER_NOT_FOUND', '用户不存在');
              target.salt = credentials.salt;
              target.keyHash = credentials.keyHash;
              if (credentials.kdf) target.kdf = credentials.kdf;
              delete target.totp;
              delete target.totpPending;
              invalidateChallenges(draft, (item) => item.userId === target.id ||
                (target.phoneHash && item.phoneHash && samePhoneHash(item.phoneHash, target.phoneHash)));
              for (const targetGroupId of membershipIds(target)) {
                const group = draft.groups.find((item) => item.id === targetGroupId);
                if (group) appendAudit(draft, 'password_reset', user, { group, target, sessionHash: auth.tokenHash });
              }
              draft.sessions = draft.sessions.filter((session) => session.userId !== userId);
              return null;
            });
            securityLog('admin_password_reset', 'success', req);
            sendJson(res, 200, { reset: true });
            return;
          }

          case '/api/admin/users/phone': {
            req.auditEvent = 'phone_unbind';
            if (req.method !== 'DELETE') throw methodNotAllowed(['DELETE']);
            const auth = adminAuth;
            consumeWrite(req, auth.tokenHash, 'admin_phone_unbind', 10);
            const input = await readJson(req, context);
            if (!isObject(input)) throw badInput();
            const userId = validateId(input.userId, '用户 ID');
            if (typeof input.confirmName !== 'string' || !input.confirmName || input.confirmName.length > 20) {
              throw badInput('用户确认名称格式不正确');
            }
            const result = await mutate(context, (draft) => {
              const { user } = assertDraftAuth(draft, auth);
              requireAdmin(user);
              const target = draft.users.find((item) => item.id === userId);
              if (!target) throw new HttpError(404, 'USER_NOT_FOUND', '用户不存在');
              if (target.name !== input.confirmName) {
                throw new HttpError(409, 'USER_CONFIRMATION_MISMATCH', '确认名称与用户名称不一致');
              }
              if (!target.phoneHash) return { removed: false };
              const oldPhoneHash = target.phoneHash;
              const { oldPhoneMasked } = recordPhoneChange(target, {
                phone: null, action: 'admin_unbind', actorUserId: user.id, ip: clientIp(req),
              });
              invalidateChallenges(draft, (item) => item.userId === target.id ||
                (item.phoneHash && samePhoneHash(item.phoneHash, oldPhoneHash)));
              appendAudit(draft, 'phone_unbind', user, {
                group: activeGroup(draft, target.groupId), target,
                sessionHash: auth.tokenHash, ip: clientIp(req),
                oldPhoneMasked, phoneAction: 'admin_unbind',
              });
              return { removed: true };
            });
            securityLog('phone_unbind', result.removed ? 'success' : 'noop', req, userId);
            sendJson(res, 200, result);
            return;
          }

          case '/api/admin/users': {
            req.auditEvent = 'admin_user_delete';
            if (req.method !== 'DELETE') throw methodNotAllowed(['DELETE']);
            const auth = adminAuth;
            consumeWrite(req, auth.tokenHash, 'admin_user_delete', 10);
            const input = await readJson(req, context);
            if (!isObject(input)) throw badInput();
            const userId = validateId(input.userId, '用户 ID');
            if (userId === auth.user.id) throw new HttpError(400, 'ADMIN_SELF_OPERATION', '不能删除自己的账号');
            if (typeof input.confirmName !== 'string' || !input.confirmName || input.confirmName.length > 20) {
              throw badInput('用户确认名称格式不正确');
            }
            await mutate(context, (draft) => {
              const { user } = assertDraftAuth(draft, auth);
              requireAdmin(user);
              if (userId === user.id) throw new HttpError(400, 'ADMIN_SELF_OPERATION', '不能删除自己的账号');
              const target = draft.users.find((item) => item.id === userId);
              if (!target) throw new HttpError(404, 'USER_NOT_FOUND', '用户不存在');
              if (target.name !== input.confirmName) {
                throw new HttpError(409, 'USER_CONFIRMATION_MISMATCH', '确认名称与用户名称不一致');
              }
              requireRemainingAdmin(draft, target);
              detachUserCards(draft, target);
              invalidateChallenges(draft, (item) => item.userId === userId ||
                (target.phoneHash && item.phoneHash && samePhoneHash(item.phoneHash, target.phoneHash)));
              for (const targetGroupId of membershipIds(target)) {
                const group = draft.groups.find((item) => item.id === targetGroupId);
                if (group) appendAudit(draft, 'user_delete', user, { group, target });
              }
              draft.sessions = draft.sessions.filter((session) => session.userId !== userId);
              draft.users = draft.users.filter((item) => item.id !== userId);
              return null;
            });
            securityLog('admin_user_delete', 'success', req);
            sendJson(res, 200, { deleted: true });
            return;
          }

          case '/api/admin/invites': {
            req.auditEvent = 'admin_invite_rotate';
            if (req.method !== 'POST') throw methodNotAllowed(['POST']);
            const auth = adminAuth;
            consumeWrite(req, auth.tokenHash, 'admin_invite_rotate', 20);
            const input = await readJson(req, context);
            if (!isObject(input)) throw badInput();
            const userId = validateId(input.userId, '用户 ID');
            const groupId = validateId(input.groupId, '分组 ID');
            const result = await mutate(context, (draft) => {
              const { user } = assertDraftAuth(draft, auth);
              requireAdmin(user);
              const target = draft.users.find((item) => item.id === userId);
              if (!target) throw new HttpError(404, 'USER_NOT_FOUND', '用户不存在');
              const group = activeGroup(draft, groupId);
              if (!group) throw new HttpError(404, 'GROUP_NOT_FOUND', '分组不存在');
              if (!hasGroupAccess(target, groupId)) {
                throw new HttpError(404, 'GROUP_MEMBERSHIP_NOT_FOUND', '用户不属于该分组');
              }
              const now = Date.now();
              rotateInvite(target, draft.users, draft.invitations, now, groupId, draft.universalInvites);
              appendAudit(draft, 'invite_rotate', user, { group, target });
              const invite = inviteDetails(target, groupId);
              return { inviteCode: formatInviteCode(invite.code), inviteExpiresAt: invite.expiresAt };
            });
            securityLog('admin_invite_rotate', 'success', req);
            sendJson(res, 200, result);
            return;
          }

          case '/api/admin/universal-invites': {
            req.auditEvent = `admin_universal_invite_${req.method.toLowerCase()}`;
            if (!['GET', 'POST', 'DELETE'].includes(req.method)) throw methodNotAllowed(['GET', 'POST', 'DELETE']);
            const auth = adminAuth;
            if (req.method === 'GET') {
              if ([...new URL(req.url, 'http://localhost').searchParams.keys()].length) throw badInput('查询参数不正确');
              const universalInvites = (store.state.universalInvites || []).slice()
                .sort((a, b) => b.createdAt - a.createdAt).map(adminUniversalInvite);
              sendJson(res, 200, { universalInvites });
              return;
            }
            consumeWrite(req, auth.tokenHash, `admin_universal_invite_${req.method.toLowerCase()}`, 20);
            const input = await readJson(req, context);
            if (!isObject(input)) throw badInput();
            if (req.method === 'DELETE') {
              const id = validateId(input.id, '万能邀请码 ID');
              await mutate(context, (draft) => {
                const { user } = assertDraftAuth(draft, auth);
                requireAdmin(user);
                const invite = draft.universalInvites.find((item) => item.id === id);
                if (!invite) throw new HttpError(404, 'UNIVERSAL_INVITE_NOT_FOUND', '万能邀请码不存在');
                if (!invite.revokedAt) {
                  invite.revokedAt = Date.now();
                  invite.revokedBy = user.id;
                }
                return null;
              });
              sendJson(res, 200, { revoked: true, id });
              return;
            }
            const groupId = validateId(input.groupId, '分组 ID');
            if (!Number.isInteger(input.durationMs) || !UNIVERSAL_INVITE_DURATIONS_MS.includes(input.durationMs)) {
              throw badInput('有效期只能选择 30 分钟、1 小时、3 小时、12 小时、1 天或 3 天');
            }
            const result = await mutate(context, (draft) => {
              const { user } = assertDraftAuth(draft, auth);
              requireAdmin(user);
              const group = activeGroup(draft, groupId);
              if (!group) throw new HttpError(404, 'GROUP_NOT_FOUND', '分组不存在');
              if (!Array.isArray(draft.universalInvites)) draft.universalInvites = [];
              const excess = draft.universalInvites.length - MAX_UNIVERSAL_INVITES + 1;
              if (excess > 0) {
                const removable = draft.universalInvites.filter((invite) => invite.revokedAt || invite.expiresAt <= Date.now())
                  .sort((a, b) => a.createdAt - b.createdAt).slice(0, excess);
                const removed = new Set(removable.map((invite) => invite.id));
                draft.universalInvites = draft.universalInvites.filter((invite) => !removed.has(invite.id));
              }
              if (draft.universalInvites.length >= MAX_UNIVERSAL_INVITES) {
                throw new HttpError(409, 'UNIVERSAL_INVITE_LIMIT', '万能邀请码数量已达上限，请先撤销或等待过期');
              }
              const now = Date.now();
              const invite = {
                id: randomUUID(), groupId, code: generateInviteCode(draft.users, draft.invitations, draft.universalInvites),
                createdAt: now, expiresAt: now + input.durationMs, createdBy: user.id, usedCount: 0,
              };
              draft.universalInvites.push(invite);
              return invite;
            });
            securityLog('admin_universal_invite_create', 'success', req);
            sendJson(res, 201, { universalInvite: adminUniversalInvite(result) });
            return;
          }

          case '/api/admin/cards': {
            req.auditEvent = 'card_delete';
            if (req.method !== 'DELETE') throw methodNotAllowed(['DELETE']);
            const auth = adminAuth;
            consumeWrite(req, auth.tokenHash, 'card_delete', 20);
            const input = await readJson(req, context);
            if (!isObject(input)) throw badInput();
            const cardId = validateId(input.cardId, '贺卡 ID', 128);
            const groupId = validateId(input.groupId, '分组 ID');
            await mutate(context, (draft) => {
              const { user } = assertDraftAuth(draft, auth);
              requireAdmin(user);
              const group = activeGroup(draft, groupId);
              if (!group) throw new HttpError(404, 'GROUP_NOT_FOUND', '分组不存在');
              const card = draft.cards.find((item) => item.id === cardId && item.groupId === groupId && !item.deletedAt);
              if (!card) throw new HttpError(404, 'CARD_NOT_FOUND', '贺卡不存在或已被撤下');
              card.deletedAt = new Date().toISOString();
              card.deletedByAccount = { id: user.id, name: user.name };
              delete card.clientId;
              draft.idempotency = draft.idempotency.filter((record) => record.card.id !== cardId);
              appendAudit(draft, 'card_delete', user, {
                group,
                cardId,
                sessionHash: auth.tokenHash,
                ip: clientIp(req),
              });
              return null;
            });
            securityLog('card_delete', 'success', req);
            sendJson(res, 200, { deleted: true, cardId, groupId });
            broadcastCardDeletion(groupId, cardId);
            return;
          }

          case '/api/profile/group': {
            req.auditEvent = 'group_switch';
            if (req.method !== 'PUT') throw methodNotAllowed(['PUT']);
            const auth = await authenticate(req, store);
            consumeWrite(req, auth.tokenHash, 'group_switch', 20);
            const input = await readJson(req, context);
            if (!isObject(input) || typeof input.groupId !== 'string' || !input.groupId || input.groupId.length > 64) {
              throw badInput('分组 ID 格式不正确');
            }
            await mutate(context, (draft) => {
              const { user, session } = assertDraftAuth(draft, auth);
              if (!hasGroupAccess(user, input.groupId)) throw new HttpError(403, 'GROUP_ACCESS_DENIED', '你尚未加入该分组');
              if (!activeGroup(draft, input.groupId)) throw new HttpError(404, 'GROUP_NOT_FOUND', '分组不存在');
              ensureGroupInvite(user, draft.users, draft.invitations, input.groupId, Date.now(), draft.universalInvites);
              session.groupId = input.groupId;
              appendAudit(draft, 'group_switch', user, {
                group: activeGroup(draft, input.groupId), sessionHash: auth.tokenHash, ip: clientIp(req), userAgent: userAgentOf(req),
              });
              return null;
            });
            securityLog('group_switch', 'success', req);
            sendJson(res, 200, sessionPayload(store.state, auth.user.id, input.groupId));
            return;
          }

          case '/api/profile/groups': {
            req.auditEvent = 'group_join';
            if (req.method !== 'POST') throw methodNotAllowed(['POST']);
            const auth = await authenticate(req, store);
            consumeWrite(req, auth.tokenHash, 'group_join', 10);
            const input = await readJson(req, context);
            const inviteCode = isObject(input) ? normalizeInviteCode(input.inviteCode) : '';
            if (!isValidInviteCode(inviteCode)) throw badInput('邀请码格式不正确');
            const joinedGroupId = await mutate(context, (draft) => {
              const { user, session } = assertDraftAuth(draft, auth);
              const invite = activeInviteUser(draft, inviteCode);
              if (!invite) throw new HttpError(403, 'INVALID_INVITE', '邀请码无效、已过期或已被使用');
              const inviter = invite.user;
              const group = activeGroup(draft, invite.groupId);
              if (!group) throw new HttpError(403, 'INVALID_INVITE', '邀请码无效、已过期或已被使用');
              if (hasGroupAccess(user, group.id)) throw new HttpError(409, 'GROUP_ALREADY_JOINED', '你已经是该分组成员');
              const now = Date.now();
              user.memberships = [...new Set([...membershipIds(user), group.id])];
              ensureGroupInvite(user, draft.users, draft.invitations, group.id, now, draft.universalInvites);
              session.groupId = group.id;
              draft.invitations.push({
                id: randomUUID(),
                codeHash: sha256(inviteCode),
                inviterId: inviter.id,
                inviterName: inviter.name,
                inviteeId: user.id,
                inviteeName: user.name,
                groupId: group.id,
                usedAt: now,
              });
              rotateInvite(inviter, draft.users, draft.invitations, now, invite.groupId, draft.universalInvites);
              capInvitations(draft);
              return group.id;
            });
            securityLog('group_join', 'success', req);
            sendJson(res, 200, sessionPayload(store.state, auth.user.id, joinedGroupId));
            return;
          }

          case '/api/profile/totp': {
            req.auditEvent = `totp_${req.method === 'POST' ? 'setup' : req.method === 'PUT' ? 'enable' : 'disable'}`;
            if (!['POST', 'PUT', 'DELETE'].includes(req.method)) throw methodNotAllowed(['POST', 'PUT', 'DELETE']);
            const auth = await authenticate(req, store);
            consumeWrite(req, auth.tokenHash, 'totp', 10);
            req.authRateKeys = [tokenKey(auth.tokenHash, 'totp'), ipKey(req, 'totp')];
            req.authFailureLimiter = writeLimiter;
            const input = await readJson(req, context);
            if (req.method === 'POST') {
              if (auth.user.totp) throw new HttpError(409, 'TOTP_ALREADY_ENABLED', '动态验证已启用');
              if (!isObject(input) || !isValidPassword(input.currentPassword)) throw badInput('原密码格式不正确');
              if (!await scrypt(context, () => verifyPassword(input.currentPassword, auth.user.salt, auth.user.keyHash, auth.user.kdf))) {
                throw new HttpError(403, 'INCORRECT_PASSWORD', '原密码错误');
              }
              const enrollment = createTotpPending(auth.user.name);
              await mutate(context, (draft) => {
                const { user } = assertDraftAuth(draft, auth);
                if (user.totp) throw new HttpError(409, 'TOTP_ALREADY_ENABLED', '动态验证已启用');
                user.totpPending = enrollment.pending;
                return null;
              });
              clearAuthFailures(req);
              securityLog('totp_setup', 'success', req);
              sendJson(res, 200, { secret: enrollment.secret, otpauthUrl: enrollment.otpauthUrl });
              return;
            }
            if (req.method === 'PUT') {
              if (!isObject(input) || !validTotpCodeFormat(input.code)) throw badInput('动态码格式不正确');
              const result = await mutate(context, (draft) => {
                const { user } = assertDraftAuth(draft, auth);
                if (user.totp) throw new HttpError(409, 'TOTP_ALREADY_ENABLED', '动态验证已启用');
                if (!user.totpPending) throw new HttpError(409, 'TOTP_SETUP_REQUIRED', '请先获取动态码设置二维码');
                let setup;
                try {
                  setup = createTotpRecord(user.totpPending, input.code);
                } catch (error) {
                  if (error.expose) throw new HttpError(error.status, error.code, error.message);
                  throw error;
                }
                if (!setup) throw new HttpError(403, 'TOTP_INVALID', '动态码错误');
                user.totp = setup.record;
                delete user.totpPending;
                draft.sessions = draft.sessions.filter((session) => session.userId !== user.id);
                const created = createSession(draft, user, auth.group.id);
                appendAudit(draft, 'totp_enable', user, {
                  group: activeGroup(draft, auth.group.id), sessionHash: sha256(created.token), ip: clientIp(req), userAgent: userAgentOf(req),
                });
                return { ...created, recoveryCodes: setup.recoveryCodes };
              });
              for (const client of [...sseClients]) {
                if (client.userId === auth.user.id) closeSse(client);
              }
              clearAuthFailures(req);
              securityLog('totp_enable', 'success', req);
              sendJson(res, 200, {
                token: result.token,
                ...sessionPayload(store.state, result.userId, result.groupId),
                recoveryCodes: result.recoveryCodes,
              });
              return;
            }
            if (!isObject(input) || !isValidPassword(input.currentPassword) || !validTotpCodeFormat(input.code)) {
              throw badInput('密码或动态码格式不正确');
            }
            if (!await scrypt(context, () => verifyPassword(input.currentPassword, auth.user.salt, auth.user.keyHash, auth.user.kdf))) {
              throw new HttpError(403, 'INCORRECT_PASSWORD', '原密码错误');
            }
            const { token, userId, groupId } = await mutate(context, (draft) => {
              const { user } = assertDraftAuth(draft, auth);
              if (!user.totp) throw new HttpError(404, 'TOTP_NOT_ENABLED', '动态验证尚未启用');
              if (!consumeTotpCode(user, input.code)) throw new HttpError(403, 'TOTP_INVALID', '动态码或恢复码错误');
              delete user.totp;
              delete user.totpPending;
              draft.sessions = draft.sessions.filter((session) => session.userId !== user.id);
              const created = createSession(draft, user, auth.group.id);
              appendAudit(draft, 'totp_disable', user, {
                group: activeGroup(draft, auth.group.id), sessionHash: sha256(created.token), ip: clientIp(req), userAgent: userAgentOf(req),
              });
              return created;
            });
            for (const client of [...sseClients]) {
              if (client.userId === auth.user.id) closeSse(client);
            }
            clearAuthFailures(req);
            securityLog('totp_disable', 'success', req);
            sendJson(res, 200, { token, ...sessionPayload(store.state, userId, groupId) });
            return;
          }

          case '/api/cards': {
            req.auditEvent = req.method === 'POST' ? 'card_create' : 'cards_read';
            if (!['GET', 'POST'].includes(req.method)) throw methodNotAllowed(['GET', 'POST']);
            const auth = await authenticate(req, store);
            if (req.method === 'GET') {
              sendJson(res, 200, { cards: groupCards(store.state, auth.group.id) });
              return;
            }
            consumeWrite(req, auth.tokenHash, 'card_create', 30);
            const input = validateCardDraft(await readJson(req, context));
            const groupId = auth.group.id;
            if (input.expectedGroupId !== groupId) {
              throw new HttpError(409, 'GROUP_CONTEXT_CHANGED', '分组上下文已变化，请刷新后重试');
            }
            const clientId = input.clientId;
            const requestHash = sha256(JSON.stringify(input));
            const userId = auth.user.id;
            const result = await mutate(context, (draft) => {
              const now = Date.now();
              draft.idempotency = Array.isArray(draft.idempotency) ? draft.idempotency : [];
              draft.idempotency = draft.idempotency.filter((record) =>
                new Date(record.createdAt).getTime() >= now - IDEMPOTENCY_TTL_MS);
              const { user, group } = assertDraftAuth(draft, auth);
              if (clientId !== undefined) {
                let existing = draft.idempotency.find((record) =>
                  record.groupId === groupId && record.userId === userId && record.clientId === clientId);
                if (!existing) {
                  const oldCard = draft.cards.find((card) =>
                    card.groupId === groupId && card.userId === userId && card.clientId === clientId);
                  if (oldCard && Date.parse(oldCard.createdAt) > now - IDEMPOTENCY_TTL_MS) {
                    existing = {
                      groupId,
                      userId,
                      clientId,
                      requestHash: sha256(JSON.stringify({
                        recipient: oldCard.recipient,
                        subject: oldCard.subject,
                        body: oldCard.body,
                        anonymous: oldCard.anonymous,
                        expectedGroupId: groupId,
                        paper: { ...oldCard.paper },
                        clientId,
                      })),
                      card: structuredClone(oldCard),
                      createdAt: oldCard.createdAt,
                    };
                    draft.idempotency.push(existing);
                  }
                }
                if (existing) {
                  if (existing.requestHash && existing.requestHash !== requestHash) {
                    throw new HttpError(409, 'IDEMPOTENCY_CONFLICT', '相同 clientId 不能用于不同的贺卡内容');
                  }
                  if (!existing.requestHash) existing.requestHash = requestHash;
                  return { card: publicCard(existing.card, draft), created: false };
                }
              }
              if (draft.cards.filter((card) => card.groupId === groupId && !card.deletedAt).length >= GROUP_ACTIVE_CARD_MAX) {
                throw new HttpError(429, 'CARD_STORAGE_QUOTA', `本组当前贺卡数量已达上限（${GROUP_ACTIVE_CARD_MAX} 张），请联系管理员整理后再投递`);
              }
              const quotaError = consumeCardQuota(draft, {
                userId, groupId, now,
                userDailyLimit: USER_CARD_DAILY_LIMIT, groupDailyLimit: GROUP_CARD_DAILY_LIMIT,
                userMinuteLimit: USER_CARD_RATE_LIMIT, groupMinuteLimit: GROUP_CARD_RATE_LIMIT,
              });
              if (quotaError) {
                throw new HttpError(quotaError.status, quotaError.code, quotaError.message, {
                  'Retry-After': String(quotaError.retryAfterSec),
                });
              }
              const newCard = {
                id: randomUUID(),
                groupId,
                createdAt: new Date(now).toISOString(),
                recipient: input.recipient,
                subject: input.subject,
                body: input.body,
                anonymous: input.anonymous,
                paper: input.paper,
                authorAccount: { id: userId, name: user.name },
                ...(!input.anonymous ? { authorName: user.name } : {}),
                userId,
                ...(clientId !== undefined ? { clientId } : {}),
                createdSessionHash: auth.tokenHash,
                createdIp: clientIp(req),
              };
              const card = publicCard(newCard, draft);
              draft.cards.unshift(newCard);
              if (clientId !== undefined) {
                draft.idempotency.push({
                  groupId,
                  userId: user.id,
                  clientId,
                  requestHash,
                  card: structuredClone(newCard),
                  createdAt: new Date(now).toISOString(),
                });
              }
              appendAudit(draft, 'card_create', user, {
                group,
                cardId: newCard.id,
                sessionHash: auth.tokenHash,
                ip: clientIp(req),
              });
              return { card, rawCard: newCard, created: true };
            });
            securityLog('card_create', result.created ? 'created' : 'idempotent_replay', req);
            sendJson(res, result.created ? 201 : 200, { card: result.card, groupId });
            if (result.created) broadcastCard(groupId, result.rawCard);
            return;
          }

          case '/api/events': {
            req.auditEvent = 'sse_connect';
            if (req.method !== 'GET') throw methodNotAllowed(['GET']);
            const auth = await authenticate(req, store);
            const ip = clientIp(req);
            const tokenCount = [...sseClients].filter((client) => client.tokenHash === auth.tokenHash).length;
            const userCount = [...sseClients].filter((client) => client.userId === auth.user.id).length;
            const ipCount = [...sseClients].filter((client) => client.ip === ip).length;
            if (sseClients.size >= MAX_SSE || tokenCount >= MAX_SSE_PER_TOKEN ||
                userCount >= MAX_SSE_PER_USER || ipCount >= MAX_SSE_PER_IP) {
              securityLog('sse_connect', 'quota_exceeded', req);
              throw new HttpError(429, 'SSE_LIMIT_EXCEEDED', '实时连接数量已达到上限', { 'Retry-After': '5' });
            }
            applySecurityHeaders(res);
            res.writeHead(200, {
              'Content-Type': 'text/event-stream; charset=utf-8',
              'Cache-Control': 'no-cache, no-transform',
              Connection: 'keep-alive',
              'X-Accel-Buffering': 'no',
            });
            res.flushHeaders();
            const client = {
              groupId: auth.group.id,
              userId: auth.user.id,
              tokenHash: auth.tokenHash,
              credentialVersion: auth.credentialVersion,
              ip,
              res,
              cleanup: null,
            };
            addSseClient(client);
            req.on('aborted', client.cleanup);
            res.on('close', client.cleanup);
            res.on('error', client.cleanup);
            securityLog('sse_connect', 'success', req);
            const initialCards = groupCards(store.state, auth.group.id);
            client.snapshot = JSON.stringify(initialCards);
            if (!writeSse(client, 'retry: 2500\n\n') || !writeSse(client,
              `event: ready\ndata: ${JSON.stringify({ groupId: auth.group.id, cards: initialCards })}\n\n`)) return;
            return;
          }

          default:
            throw new HttpError(404, 'NOT_FOUND', '接口不存在');
        }
      }

      staticLimiter.consume(ipKey(req, 'static'), 240, 60_000);
      await serveStatic(req, res, pathname);
    } catch (error) {
      if (!(error instanceof HttpError) && ['STORE_BUSY', 'STORE_QUEUE_FULL'].includes(error?.code)) {
        error = new HttpError(503, error.code, '存储暂时繁忙，请稍后重试', { 'Retry-After': '1' });
      }
      if (!req.complete && !res.writableEnded) {
        req.resume();
        if (!res.headersSent && !error?.headers?.Connection) res.setHeader('Connection', 'close');
      }
      const status = error instanceof HttpError ? error.status : 500;
      const headers = error instanceof HttpError ? error.headers : {};
      if (req.apiFailureKey && [400, 401, 403, 404].includes(status)) {
        apiFailureLimiter.recordFailure(req.apiFailureKey, 60_000);
      }
      if (req.auditEvent) {
        if (status === 403 && req.authRateKeys) {
          for (const key of req.authRateKeys) (req.authFailureLimiter || authLimiter).failure(key);
        }
        securityLog(req.auditEvent, 'failure', req);
      }
      if (status >= 500 && !(error instanceof HttpError)) {
        console.error(`[server] 处理请求时发生内部错误：${error?.message || '未知错误'}`);
      }
      if (isApi) {
        sendJson(res, status, {
          error: {
            code: error instanceof HttpError ? error.code : 'INTERNAL_ERROR',
            message: error instanceof HttpError ? error.message : '服务器内部错误，请稍后重试',
          },
        }, headers);
      } else {
        sendText(req, res, status, error instanceof HttpError ? error.message : '服务器内部错误，请稍后重试', headers);
      }
    } finally {
      activeRequests.delete(context);
    }
  });

  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  server.keepAliveTimeout = 5000;
  server.maxRequestsPerSocket = 100;
  server.maxConnections = MAX_CONNECTIONS;
  server.on('connection', (socket) => {
    const trustedProxy = process.env.TRUST_PROXY === '1';
    const ip = socket.remoteAddress || 'unknown';
    const count = trustedProxy ? 0 : (connectionsByIp.get(ip) || 0);
    if (connections.size >= MAX_CONNECTIONS || count >= MAX_CONNECTIONS_PER_IP) {
      socket.destroy();
      return;
    }
    connections.add(socket);
    if (!trustedProxy) connectionsByIp.set(ip, count + 1);
    socket.setTimeout(10_000, () => socket.destroy());
    socket.once('data', () => socket.setTimeout(0));
    socket.once('close', () => {
      connections.delete(socket);
      if (trustedProxy) return;
      const current = connectionsByIp.get(ip) || 1;
      if (current <= 1) connectionsByIp.delete(ip);
      else connectionsByIp.set(ip, current - 1);
    });
  });

  const heartbeatTimer = setInterval(() => {
    for (const client of [...sseClients]) writeSse(client, ': heartbeat\n\n');
  }, 20_000);
  heartbeatTimer.unref();

  const syncTimer = setInterval(syncSseSnapshots, 2500);
  syncTimer.unref();

  const pruneTimer = setInterval(() => {
    store.pruneExpiredSessions().then(reconcileSse).catch((error) => {
      lastPersistenceFailure = Date.now();
      console.error(`[server] 清理过期会话失败：${error.message}`);
    });
  }, 60 * 60 * 1000);
  pruneTimer.unref();

  return {
    server,
    store,
    close() {
      if (closePromise) return closePromise;
      closing = true;
      clearInterval(heartbeatTimer);
      clearInterval(syncTimer);
      clearInterval(pruneTimer);
      for (const client of [...sseClients]) closeSse(client, true);
      closePromise = (async () => {
        if (server.listening) {
          const closed = new Promise((resolve) => server.close(() => resolve()));
          server.closeIdleConnections?.();
          await closed;
        }
        if (typeof store.waitForIdle === 'function') await store.waitForIdle();
        if (typeof store.close === 'function') await store.close();
      })();
      return closePromise;
    },
  };
}

async function main() {
  const { apiOnly, port, host } = parseArgs(process.argv.slice(2));
  const app = await createApp({ apiOnly });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(port, host, () => {
      app.server.off('error', reject);
      resolve();
    });
  });
  const address = app.server.address();
  const displayHost = address.family === 'IPv6' ? `[${address.address}]` : address.address;
  console.log(`[server] ${apiOnly ? '仅 API' : 'API + 静态文件'}服务已启动：http://${displayHost}:${address.port}`);

  let closing = false;
  const shutdown = () => {
    if (closing) return;
    closing = true;
    const forceTimer = setTimeout(() => process.exit(1), 3000);
    app.close().then(() => {
      clearTimeout(forceTimer);
      process.exit(0);
    }).catch((error) => {
      console.error(`[server] 关闭失败：${error.message}`);
      process.exit(1);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((error) => {
    console.error(`[server] 启动失败：${error.message}`);
    process.exit(1);
  });
}
