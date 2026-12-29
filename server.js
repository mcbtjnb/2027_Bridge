import http from 'node:http';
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
} from './server/store.js';
import { createTotpPending, createTotpRecord, consumeTotpCode, validTotpCodeFormat } from './server/totp.js';
import {
  smsFeatureStatus, makeHttpHelpers, isValidPhone, normalizePhone, maskPhone,
  hashPhone, hashIp, encryptPhone, decryptPhone, samePhoneHash,
  checkSmsSendRate, smsCheckLocked, isValidSmsCode, isValidPhoneSuffix, checkPhoneSuffix,
  SMS_RESEND_INTERVAL_SECONDS, SMS_VALID_MINUTES,
} from './server/sms.js';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const MAX_BODY_BYTES = 16 * 1024;
const MAINTENANCE_MODE = process.env.MAINTENANCE_MODE !== 'false';
const MAX_CARDS = 200;
const CARD_RATE_WINDOW_MS = 60 * 1000;
const USER_CARD_RATE_LIMIT = 5;
const GROUP_CARD_RATE_LIMIT = 30;
const API_FAILURE_RATE_LIMIT = 30;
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
  return req.socket.remoteAddress || 'unknown';
}

function securityLog(event, result, req, userId) {
  console.log(JSON.stringify({
    time: new Date().toISOString(),
    event,
    result,
    userId: userId || req.auditUserId || undefined,
    ip: clientIp(req),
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
  return { displayName, password: value.password, inviteCode, phone: normalizePhone(value.phone), smsCode: value.smsCode.trim() };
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
  return JSON.stringify([user.salt, user.keyHash, user.kdf || null]);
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

function ensureGroupInvite(user, users, invitations, groupId, now = Date.now()) {
  if (groupId === user.groupId) return inviteDetails(user, groupId);
  let invite = inviteDetails(user, groupId);
  if (!invite) {
    user.groupInvites = user.groupInvites || [];
    invite = { groupId, code: generateInviteCode(users, invitations), createdAt: now, expiresAt: now + INVITE_TTL_MS };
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

function rotateInvite(user, users, invitations, now = Date.now(), groupId = user.groupId) {
  if (groupId === user.groupId) {
    user.inviteCode = generateInviteCode(users, invitations);
    user.inviteCreatedAt = now;
    user.inviteExpiresAt = now + INVITE_TTL_MS;
    return;
  }
  const invite = ensureGroupInvite(user, users, invitations, groupId, now);
  invite.code = generateInviteCode(users, invitations);
  invite.createdAt = now;
  invite.expiresAt = now + INVITE_TTL_MS;
}

function migrateDefaultGroup(user, groupId, users, invitations, now = Date.now()) {
  const previousGroupId = user.groupId;
  if (previousGroupId === groupId) return;
  const invite = (user.groupInvites || []).find((item) => item.groupId === groupId);
  user.groupInvites = (user.groupInvites || []).filter((item) => item.groupId !== previousGroupId && item.groupId !== groupId);
  user.groupId = groupId;
  user.inviteCode = invite?.code || generateInviteCode(users, invitations);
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

function appendAudit(draft, event, actor, { group, target, cardId, sessionHash, ip, fromName, toName } = {}) {
  const record = {
    id: randomUUID(),
    event,
    at: new Date().toISOString(),
    actorUserId: actor.id,
    actorName: actor.name,
    ...(group ? { groupId: group.id, groupName: group.name } : {}),
    ...(target ? { targetUserId: target.id, targetUserName: target.name } : {}),
    ...(cardId ? { cardId } : {}),
    ...(sessionHash ? { sessionHash } : {}),
    ...(ip ? { ip } : {}),
    ...(fromName ? { fromName } : {}),
    ...(toName ? { toName } : {}),
  };
  draft.auditLog.push(record);
  return record;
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
  const recordSmsAttempt = async (context, req, phoneHash) => {
    await mutate(context, (draft) => {
      if (!Array.isArray(draft.smsLog)) draft.smsLog = [];
      draft.smsLog.push({ id: randomUUID(), t: Date.now(), type: 'attempt', phoneHash, ipHash: hashIp(clientIp(req)) });
      return null;
    }).catch(() => {});
  };
  const verifySmsForAction = async (context, req, phone, phoneHash, code) => {
    if (smsCheckLocked(store.state, phoneHash)) {
      throw new HttpError(429, 'SMS_CHECK_LOCKED', '验证码错误次数过多，请 15 分钟后再试或联系管理员');
    }
    if (!await smsAuth.checkSmsCode(phone, code)) {
      await recordSmsAttempt(context, req, phoneHash);
      throw new HttpError(403, 'SMS_CODE_INVALID', '短信验证码错误或已过期');
    }
    assertConnected(context);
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

  const ipKey = (req, scope) => `${scope}:ip:${clientIp(req)}`;
  const nameKey = (req, name, scope) => `${scope}:name:${clientIp(req)}:${normalizeName(name)}`;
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
        await store.refresh?.();
        let adminAuth = null;
        if (pathname === '/api/admin' || pathname.startsWith('/api/admin/')) {
          consumeIp(req, 'admin', 60);
          adminAuth = await authenticate(req, store);
          requireAdmin(adminAuth.user);
        }
        switch (pathname) {
          case '/api/health': {
            if (req.method !== 'GET') throw methodNotAllowed(['GET']);
            const health = await readiness();
            sendJson(res, health.ready ? 200 : 503, { ok: health.ready, ...health });
            return;
          }

          case '/api/auth-config': {
            if (req.method !== 'GET') throw methodNotAllowed(['GET']);
            consumeIp(req, 'auth_config', 30);
            sendJson(res, 200, smsFeatureStatus());
            return;
          }

          case '/api/sms/send': {
            req.auditEvent = 'sms_send';
            if (req.method !== 'POST') throw methodNotAllowed(['POST']);
            consumeIp(req, 'sms_send', 10);
            const input = await readJson(req, context);
            if (!isObject(input)) throw badInput();
            const purpose = input.purpose;
            if (!['register', 'reset', 'bind'].includes(purpose)) throw badInput('短信用途不支持');
            if (purpose !== 'reset' && !isValidPhone(input.phone)) throw badInput('请输入正确的 11 位大陆手机号');
            if (purpose === 'reset' && !isValidPhoneSuffix(input.phoneSuffix)) throw badInput('请填写手机号后四位（4 位数字）');
            const inviteCode = purpose === 'register' ? normalizeInviteCode(input.inviteCode) : '';
            if (purpose === 'register' && (!isValidInviteCode(inviteCode) || !activeInviteUser(store.state, inviteCode))) {
              throw new HttpError(403, 'INVALID_INVITE', '邀请码无效、已过期或已被使用，请确认后再发送短信');
            }
            await smsAuth.verifyCaptchaTicket(input.captchaVerifyParam);
            assertConnected(context);
            const reserved = await mutate(context, (draft) => {
              let phone;
              if (purpose === 'reset') {
                if (typeof input.displayName !== 'string' || !input.displayName.trim() || input.displayName.trim().length > 20) {
                  throw badInput('请输入用户名');
                }
                const target = draft.users.find((item) => item.normalizedName === normalizeName(input.displayName));
                if (!target || !target.phoneHash || !target.phoneEnc) {
                  throw new HttpError(404, 'SMS_RESET_UNAVAILABLE', '该账号不存在或未绑定手机号，请优先联系管理员 QQ 3550558896 找回');
                }
                if (smsCheckLocked(draft, target.phoneHash)) {
                  throw new HttpError(429, 'SMS_CHECK_LOCKED', '操作尝试次数过多，请 15 分钟后再试或联系管理员');
                }
                phone = decryptPhone(target.phoneEnc);
                if (!checkPhoneSuffix(phone, input.phoneSuffix)) {
                  if (!Array.isArray(draft.smsLog)) draft.smsLog = [];
                  draft.smsLog.push({ id: randomUUID(), t: Date.now(), type: 'attempt', phoneHash: target.phoneHash, ipHash: hashIp(clientIp(req)) });
                  return { suffixFailed: true };
                }
              } else {
                phone = normalizePhone(input.phone);
              }
              if (purpose === 'register' && !activeInviteUser(draft, inviteCode)) {
                throw new HttpError(403, 'INVALID_INVITE', '邀请码无效、已过期或已被使用');
              }
              const phoneHash = hashPhone(phone);
              if (purpose !== 'reset' && draft.users.some((item) => item.phoneHash && samePhoneHash(item.phoneHash, phoneHash))) {
                throw new HttpError(409, 'PHONE_ALREADY_BOUND', '该手机号已绑定其他账号');
              }
              const ipHash = hashIp(clientIp(req));
              const rateError = checkSmsSendRate(draft, { phoneHash, ipHash });
              if (rateError) throw new HttpError(rateError.status, rateError.code, rateError.message);
              const id = randomUUID();
              if (!Array.isArray(draft.smsLog)) draft.smsLog = [];
              draft.smsLog.push({ id, t: Date.now(), type: 'send', phoneHash, ipHash });
              return { id, phone, maskedPhone: maskPhone(phone) };
            });
            if (reserved?.suffixFailed) throw new HttpError(403, 'PHONE_SUFFIX_MISMATCH', '手机号后四位不正确，请核对后重新验证');
            try {
              await smsAuth.sendSmsCode(reserved.phone, purpose);
            } catch (error) {
              await mutate(context, (draft) => {
                draft.smsLog = (draft.smsLog || []).filter((item) => item.id !== reserved.id);
                return null;
              }).catch(() => {});
              throw error;
            }
            sendJson(res, 200, {
              sent: true,
              interval: SMS_RESEND_INTERVAL_SECONDS,
              validMinutes: SMS_VALID_MINUTES,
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
            const normalizedName = normalizeName(displayName);
            const scopedKey = nameKey(req, displayName, 'sms_reset');
            authLimiter.consume(scopedKey, 10, 60_000);
            req.authRateKeys = [ipKey(req, 'sms_reset'), scopedKey];
            const target = store.state.users.find((item) => item.normalizedName === normalizedName);
            if (!target || !target.phoneHash || !target.phoneEnc) {
              throw new HttpError(403, 'SMS_CODE_INVALID', '该账号未绑定手机号，无法自助重置，请联系管理员 QQ 3550558896');
            }
            await verifySmsForAction(context, req, decryptPhone(target.phoneEnc), target.phoneHash, input.smsCode.trim());
            const credentials = await scrypt(context, () => hashPassword(input.password));
            assertConnected(context);
            await mutate(context, (draft) => {
              const draftUser = draft.users.find((item) => item.id === target.id);
              if (!draftUser || !draftUser.phoneHash || !samePhoneHash(draftUser.phoneHash, target.phoneHash)) {
                throw new HttpError(409, 'PHONE_CHANGED', '账号绑定手机号已变化，请重新获取验证码');
              }
              draftUser.salt = credentials.salt;
              draftUser.keyHash = credentials.keyHash;
              if (credentials.kdf) draftUser.kdf = credentials.kdf;
              delete draftUser.totpPending;
              rotateInvite(draftUser, draft.users, draft.invitations, Date.now(), draftUser.groupId);
              draft.sessions = draft.sessions.filter((session) => session.userId !== draftUser.id);
              draft.smsLog = (draft.smsLog || []).filter((item) => !(item.type === 'attempt' && item.phoneHash === target.phoneHash));
              appendAudit(draft, 'password_reset_sms', draftUser, {
                group: activeGroup(draft, draftUser.groupId),
                target: draftUser,
                ip: clientIp(req),
              });
              return null;
            });
            for (const client of [...sseClients]) {
              if (client.userId === target.id) closeSse(client);
            }
            clearAuthFailures(req);
            securityLog('password_reset_sms', 'success', req, target.id);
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
            if (store.state.users.length >= MAX_USERS || !activeInviteUser(store.state, input.inviteCode) ||
                store.state.users.some((user) => user.normalizedName === normalizedName)) {
              const invalidInvite = !activeInviteUser(store.state, input.inviteCode);
              throw invalidInvite
                ? new HttpError(403, 'INVALID_INVITE', '邀请码无效、已过期或已被使用')
                : store.state.users.length >= MAX_USERS
                  ? new HttpError(503, 'USER_QUOTA_EXCEEDED', '用户数量已达到上限')
                  : new HttpError(409, 'NAME_TAKEN', '用户名已存在，请更换用户名');
            }
            if (store.state.users.some((user) => user.phoneHash && samePhoneHash(user.phoneHash, phoneHash))) {
              throw new HttpError(409, 'PHONE_ALREADY_BOUND', '该手机号已绑定其他账号');
            }
            await verifySmsForAction(context, req, input.phone, phoneHash, input.smsCode);
            const credentials = await scrypt(context, () => hashPassword(input.password));
            assertConnected(context);
            const result = await mutate(context, (draft) => {
              if (draft.users.length >= MAX_USERS) throw new HttpError(503, 'USER_QUOTA_EXCEEDED', '用户数量已达到上限');
              const invite = activeInviteUser(draft, input.inviteCode);
              if (!invite) throw new HttpError(403, 'INVALID_INVITE', '邀请码无效、已过期或已被使用');
              const inviter = invite.user;
              if (draft.users.some((user) => user.normalizedName === normalizedName)) {
                throw new HttpError(409, 'NAME_TAKEN', '用户名已存在，请更换用户名');
              }
              if (draft.users.some((user) => user.phoneHash && samePhoneHash(user.phoneHash, phoneHash))) {
                throw new HttpError(409, 'PHONE_ALREADY_BOUND', '该手机号已绑定其他账号');
              }
              const group = activeGroup(draft, invite.groupId);
              if (!group) throw new HttpError(403, 'INVALID_INVITE', '邀请码无效或已被使用');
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
                phoneEnc: encryptPhone(input.phone),
                phoneHash,
                phoneMasked: maskPhone(input.phone),
                inviteCreatedAt: now,
                inviteExpiresAt: now + INVITE_TTL_MS,
                createdAt: now,
              };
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
              rotateInvite(inviter, draft.users, draft.invitations, now, invite.groupId);
              user.inviteCode = generateInviteCode([...draft.users, user], draft.invitations);
              draft.users.push(user);
              draft.smsLog = (draft.smsLog || []).filter((item) => !(item.type === 'attempt' && item.phoneHash === phoneHash));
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
                  return { valid: true, ...createSession(draft, user, groupId) };
                });
                if (!outcome.valid) throw new HttpError(403, 'TOTP_INVALID', '动态码或恢复码错误');
                clearAuthFailures(req);
                securityLog('login', 'mfa_success', req, outcome.userId);
                sendJson(res, 200, { token: outcome.token, ...sessionPayload(store.state, outcome.userId, outcome.groupId) });
                return;
              }
              const normalizedName = normalizeName(input.displayName);
              const scopedKey = nameKey(req, input.displayName, 'login');
              authLimiter.consume(scopedKey, 8, 60_000);
              req.authRateKeys = [ipKey(req, 'login'), scopedKey];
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
                return createSession(draft, user);
              });
              clearAuthFailures(req);
              securityLog('login', 'success', req, userId);
              sendJson(res, 200, { token, ...sessionPayload(store.state, userId, groupId) });
              return;
            }

            const auth = await authenticate(req, store);
            if (req.method === 'DELETE') {
              consumeWrite(req, auth.tokenHash, 'logout', 20);
              await mutate(context, (draft) => {
                assertDraftAuth(draft, auth);
                draft.sessions = draft.sessions.filter((item) => item.tokenHash !== auth.tokenHash);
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
              rotateInvite(user, draft.users, draft.invitations, now, auth.group.id);
              draft.sessions = draft.sessions.filter((session) => session.userId !== user.id);
              return createSession(draft, user, auth.group.id);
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
            const input = await readJson(req, context);
            if (!isObject(input) || !isValidPhone(input.phone)) throw badInput('请输入正确的 11 位大陆手机号');
            if (!isValidSmsCode(input.smsCode)) throw badInput('请输入 6 位数字短信验证码');
            const phone = normalizePhone(input.phone);
            const phoneHash = hashPhone(phone);
            if (store.state.users.some((user) => user.id !== auth.user.id && user.phoneHash && samePhoneHash(user.phoneHash, phoneHash))) {
              throw new HttpError(409, 'PHONE_ALREADY_BOUND', '该手机号已被其他账号绑定');
            }
            await verifySmsForAction(context, req, phone, phoneHash, input.smsCode.trim());
            await mutate(context, (draft) => {
              const { user, group } = assertDraftAuth(draft, auth);
              if (draft.users.some((item) => item.id !== user.id && item.phoneHash && samePhoneHash(item.phoneHash, phoneHash))) {
                throw new HttpError(409, 'PHONE_ALREADY_BOUND', '该手机号已被其他账号绑定');
              }
              user.phoneEnc = encryptPhone(phone);
              user.phoneHash = phoneHash;
              user.phoneMasked = maskPhone(phone);
              draft.smsLog = (draft.smsLog || []).filter((item) => !(item.type === 'attempt' && item.phoneHash === phoneHash));
              appendAudit(draft, 'phone_bind', user, { group, target: user });
              return null;
            });
            securityLog('phone_bind', 'success', req, auth.user.id);
            sendJson(res, 200, sessionPayload(store.state, auth.user.id, auth.group.id));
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
              rotateInvite(user, draft.users, draft.invitations, Date.now(), group.id);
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
                ensureGroupInvite(user, draft.users, draft.invitations, group.id, now);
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
                    migrateDefaultGroup(member, member.memberships[0], draft.users, draft.invitations, now);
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
            if ([...query.keys()].some((key) => key !== 'groupId') || query.getAll('groupId').length !== 1) {
              throw badInput('请求必须包含且仅包含一个 groupId 参数');
            }
            const groupId = validateId(query.get('groupId'), '分组 ID');
            const group = store.state.groups.find((item) => item.id === groupId);
            if (!group) throw new HttpError(404, 'GROUP_NOT_FOUND', '分组不存在');
            const members = store.state.users.filter((user) => hasGroupAccess(user, groupId)).map((user) => ({
              id: user.id,
              name: user.name,
              createdAt: user.createdAt,
              isAdmin: user.role === 'admin',
              totpEnabled: Boolean(user.totp),
              defaultGroupId: user.groupId,
              membershipCount: membershipIds(user).length,
            }));
            const cards = store.state.cards.filter((card) => card.groupId === groupId)
              .map((card) => adminCard(card, store.state));
            const invitations = store.state.invitations.filter((invitation) => invitation.groupId === groupId)
              .map((invitation) => ({
                id: invitation.id,
                inviterName: invitation.inviterName,
                inviteeName: invitation.inviteeName,
                usedAt: invitation.usedAt,
              }));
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
              invitations,
              audit: (store.state.auditLog || []).filter((record) => record.groupId === groupId),
            });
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
            sendJson(res, 200, { audit });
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
                migrateDefaultGroup(target, target.memberships[0], draft.users, draft.invitations);
              } else {
                target.groupInvites = (target.groupInvites || []).filter((invite) => invite.groupId !== groupId);
              }
              draft.sessions = draft.sessions.filter((session) => session.userId !== userId || session.groupId !== groupId);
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
              for (const targetGroupId of membershipIds(target)) {
                const group = draft.groups.find((item) => item.id === targetGroupId);
                if (group) appendAudit(draft, 'password_reset', user, { group, target });
              }
              draft.sessions = draft.sessions.filter((session) => session.userId !== userId);
              return null;
            });
            securityLog('admin_password_reset', 'success', req);
            sendJson(res, 200, { reset: true });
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
              rotateInvite(target, draft.users, draft.invitations, now, groupId);
              appendAudit(draft, 'invite_rotate', user, { group, target });
              const invite = inviteDetails(target, groupId);
              return { inviteCode: formatInviteCode(invite.code), inviteExpiresAt: invite.expiresAt };
            });
            securityLog('admin_invite_rotate', 'success', req);
            sendJson(res, 200, result);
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
              ensureGroupInvite(user, draft.users, draft.invitations, input.groupId);
              session.groupId = input.groupId;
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
              ensureGroupInvite(user, draft.users, draft.invitations, group.id, now);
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
              rotateInvite(inviter, draft.users, draft.invitations, now, invite.groupId);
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
                return { ...createSession(draft, user, auth.group.id), recoveryCodes: setup.recoveryCodes };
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
              return createSession(draft, user, auth.group.id);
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
              const recent = (draft.auditLog || []).filter((record) => record.event === 'card_create' &&
                record.groupId === groupId && Date.parse(record.at) > now - CARD_RATE_WINDOW_MS);
              const userHits = recent.filter((record) => record.actorUserId === userId);
              if (userHits.length >= USER_CARD_RATE_LIMIT || recent.length >= GROUP_CARD_RATE_LIMIT) {
                const userRetry = userHits.length >= USER_CARD_RATE_LIMIT
                  ? Date.parse(userHits[0].at) + CARD_RATE_WINDOW_MS - now : 0;
                const groupRetry = recent.length >= GROUP_CARD_RATE_LIMIT
                  ? Date.parse(recent[0].at) + CARD_RATE_WINDOW_MS - now : 0;
                const retryMs = Math.max(250, userRetry, groupRetry);
                throw new HttpError(429, 'CARD_RATE_LIMITED', '贺卡发布过于频繁，请稍后重试', {
                  'Retry-After': String(Math.max(1, Math.ceil(retryMs / 1000))),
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
      if (req.apiFailureKey && [400, 401, 403].includes(status)) {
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
    const ip = socket.remoteAddress || 'unknown';
    const count = connectionsByIp.get(ip) || 0;
    if (connections.size >= MAX_CONNECTIONS || count >= MAX_CONNECTIONS_PER_IP) {
      socket.destroy();
      return;
    }
    connections.add(socket);
    connectionsByIp.set(ip, count + 1);
    socket.setTimeout(10_000, () => socket.destroy());
    socket.once('data', () => socket.setTimeout(0));
    socket.once('close', () => {
      connections.delete(socket);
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
