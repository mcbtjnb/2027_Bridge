import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import OpenApi from '@alicloud/openapi-client';
import DypnsModule from '@alicloud/dypnsapi20170525';
import CaptchaModule from '@alicloud/captcha20230305';
import { SendSmsVerifyCodeRequest, CheckSmsVerifyCodeRequest } from '@alicloud/dypnsapi20170525';
import { VerifyIntelligentCaptchaRequest } from '@alicloud/captcha20230305';
import { RuntimeOptions } from '@alicloud/tea-util';

const DClient = DypnsModule.default?.prototype?.sendSmsVerifyCode ? DypnsModule.default : DypnsModule.default.default;
const CClient = CaptchaModule.default?.prototype?.verifyIntelligentCaptcha ? CaptchaModule.default : CaptchaModule.default.default;

export const SMS_SIGN_NAME = process.env.SMS_SIGN_NAME || '恒创联众';
export const SMS_TEMPLATES = {
  register: process.env.SMS_TEMPLATE_REGISTER || '100001',
  reset: process.env.SMS_TEMPLATE_RESET || '100003',
  bind: process.env.SMS_TEMPLATE_BIND || '100004',
  bind_old: process.env.SMS_TEMPLATE_BIND_OLD || '100002',
};
export const SMS_SCHEMES = {
  register: 'bridge-register',
  reset: 'bridge-reset',
  bind: 'bridge-bind',
  bind_old: 'bridge-old',
};
export const SMS_PURPOSES = ['register', 'reset', 'bind', 'bind_old'];
export const SMS_CHECK_MAX_ATTEMPTS = 5;
export const SMS_VALID_MINUTES = 5;
export const SMS_RESEND_INTERVAL_SECONDS = 60;
export const SMS_CODE_PATTERN = /^\d{6}$/;
const PHONE_PATTERN = /^1[3-9]\d{9}$/;
const MASKED_PHONE_PATTERN = /^\d{3}\*{4}\d{4}$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/;
const PHONE_ACTIONS = ['bind', 'rebind', 'admin_unbind'];
const SMS_LOG_TTL_MS = 48 * 60 * 60 * 1000;
const SMS_CHALLENGE_MAX = 2000;
const PHONE_CHECK_WINDOW_MS = 15 * 60 * 1000;
const SUFFIX_CHECK_MAX_FAILS = 10;

export const isValidPhone = (value) => typeof value === 'string' && PHONE_PATTERN.test(value.trim());
export const normalizePhone = (value) => String(value || '').trim();
export const maskPhone = (phone) => `${phone.slice(0, 3)}****${phone.slice(-4)}`;
export const isValidSmsCode = (value) => typeof value === 'string' && SMS_CODE_PATTERN.test(value.trim());
export const isValidPhoneSuffix = (value) => typeof value === 'string' && /^\d{4}$/.test(value.trim());

export function checkPhoneSuffix(phone, suffix) {
  const clean = String(suffix || '').trim();
  if (!isValidPhoneSuffix(clean)) return false;
  return timingSafeEqual(Buffer.from(phone.slice(-4), 'utf8'), Buffer.from(clean, 'utf8'));
}

function keyMaterial(purpose) {
  const secret = process.env.TOTP_KEY || '';
  if (!/^[0-9a-f]{64}$/i.test(secret)) throw new Error('TOTP_KEY 必须是 32 字节随机十六进制密钥');
  return createHash('sha256').update(`${purpose}:${secret}`).digest();
}

export function hashPhone(phone) {
  return createHmac('sha256', keyMaterial('bridge-phone-hash-v1')).update(normalizePhone(phone)).digest('hex');
}

export function ipRateKey(rawIp) {
  let ip = String(rawIp || 'unknown').trim();
  if (ip.startsWith('[') && ip.endsWith(']')) ip = ip.slice(1, -1);
  const zoneIdx = ip.indexOf('%');
  if (zoneIdx >= 0) ip = ip.slice(0, zoneIdx);
  const mapped = /^::ffff:(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/i.exec(ip);
  if (mapped) return mapped[1];
  if (!ip.includes(':')) return ip;
  const parts = ip.split('::');
  if (parts.length > 2) return ip;
  const expand = (segment) => {
    if (!segment) return [];
    const out = [];
    for (const group of segment.split(':')) {
      if (group.includes('.')) {
        const octets = group.split('.').map(Number);
        if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
        out.push(((octets[0] << 8) | octets[1]).toString(16), ((octets[2] << 8) | octets[3]).toString(16));
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(group)) return null;
        out.push(Number.parseInt(group, 16).toString(16));
      }
    }
    return out;
  };
  const head = expand(parts[0]);
  const tail = parts.length === 2 ? expand(parts[1]) : [];
  if (!head || !tail || (parts.length === 2 && head.length + tail.length > 7)) return ip;
  const groups = parts.length === 2
    ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail]
    : head;
  if (groups.length !== 8) return ip;
  return `${groups.slice(0, 4).join(':')}::/64`;
}

export function hashIp(ip) {
  return createHmac('sha256', keyMaterial('bridge-sms-ip-hash-v1')).update(ipRateKey(ip)).digest('hex');
}

export function encryptPhone(phone) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyMaterial('bridge-phone-enc-v1'), iv);
  const encrypted = Buffer.concat([cipher.update(normalizePhone(phone), 'utf8'), cipher.final()]);
  return `${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptPhone(payload) {
  const [iv, tag, encrypted] = String(payload || '').split('.');
  if (!iv || !tag || !encrypted) throw new Error('手机号密文无效');
  const decipher = createDecipheriv('aes-256-gcm', keyMaterial('bridge-phone-enc-v1'), Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(encrypted, 'base64url')), decipher.final()]).toString('utf8');
}

export function samePhoneHash(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== 64 || b.length !== 64) return false;
  return timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));
}

const isOptString = (value, max) => value === undefined || (typeof value === 'string' && value.length > 0 && value.length <= max);
const isOptHash = (value) => value === undefined || (typeof value === 'string' && HASH_PATTERN.test(value));

export function pruneSmsLog(state) {
  const now = Date.now();
  const cutoff = now - SMS_LOG_TTL_MS;
  const guardCutoff = now - PHONE_CHECK_WINDOW_MS;
  const list = Array.isArray(state.smsLog) ? state.smsLog : [];
  const valid = (item) => item && Number.isFinite(item.t) && item.t > 0;
  const sendCap = Math.min(5000, Math.max(1000, dailySmsLimit() * 3));
  const sends = list.filter((item) => valid(item) && item.type === 'send' && item.t >= cutoff).slice(-sendCap);
  const attempts = list.filter((item) => valid(item) && item.type === 'attempt' && item.t >= cutoff).slice(-1500);
  const guards = list.filter((item) => valid(item) && item.type === 'guard' && item.t >= guardCutoff).slice(-500);
  state.smsLog = [...sends, ...attempts, ...guards];
  const challenges = Array.isArray(state.smsChallenges) ? state.smsChallenges : [];
  state.smsChallenges = challenges.filter((item) => item && Number.isFinite(item.createdAt) &&
    item.expiresAt > now - 10 * 60 * 1000 &&
    (!item.consumed || now - (item.consumedAt || item.createdAt) < 60 * 60 * 1000)).slice(-SMS_CHALLENGE_MAX);
}

export function isValidSmsLogEntry(item) {
  return Boolean(item && typeof item === 'object' && Number.isFinite(item.t) && item.t > 0 &&
    (item.type === 'send' || item.type === 'attempt' || item.type === 'guard') &&
    (item.purpose === undefined || SMS_PURPOSES.includes(item.purpose)) &&
    (item.kind === undefined || item.kind === 'suffix' || item.kind === 'code') &&
    isOptHash(item.phoneHash) && isOptHash(item.ipHash) && isOptHash(item.nameHash) && isOptHash(item.sessionHash) &&
    isOptString(item.id, 64) && isOptString(item.challengeId, 64) &&
    isOptString(item.providerMessageId, 128) && isOptString(item.userId, 128) && isOptString(item.inviterId, 64));
}

export function isValidSmsChallenge(item) {
  const keys = new Set(['id', 'purpose', 'phoneHash', 'userId', 'sessionHash', 'ipHash', 'createdAt', 'expiresAt', 'attempts', 'consumed', 'consumedAt', 'verified', 'providerMessageId']);
  return Boolean(item && typeof item === 'object' && Object.keys(item).every((key) => keys.has(key)) &&
    typeof item.id === 'string' && item.id.length > 0 && item.id.length <= 64 &&
    SMS_PURPOSES.includes(item.purpose) && typeof item.phoneHash === 'string' && HASH_PATTERN.test(item.phoneHash) &&
    Number.isFinite(item.createdAt) && item.createdAt > 0 && Number.isFinite(item.expiresAt) && item.expiresAt > item.createdAt &&
    Number.isInteger(item.attempts) && item.attempts >= 0 && item.attempts <= 1000 && typeof item.consumed === 'boolean' &&
    (item.consumedAt === undefined || (Number.isFinite(item.consumedAt) && item.consumedAt > 0)) &&
    (item.verified === undefined || typeof item.verified === 'boolean') &&
    isOptString(item.userId, 128) && isOptHash(item.sessionHash) && isOptHash(item.ipHash) && isOptString(item.providerMessageId, 128));
}

export function isValidPhoneHistoryEntry(item) {
  const keys = new Set(['at', 'action', 'oldPhoneMasked', 'newPhoneMasked', 'actorUserId', 'ip', 'challengeId', 'providerMessageId']);
  return Boolean(item && typeof item === 'object' && Object.keys(item).every((key) => keys.has(key)) &&
    Number.isFinite(item.at) && item.at > 0 && PHONE_ACTIONS.includes(item.action) &&
    (item.oldPhoneMasked === null || (typeof item.oldPhoneMasked === 'string' && MASKED_PHONE_PATTERN.test(item.oldPhoneMasked))) &&
    (item.newPhoneMasked === undefined || (typeof item.newPhoneMasked === 'string' && MASKED_PHONE_PATTERN.test(item.newPhoneMasked))) &&
    isOptString(item.actorUserId, 128) && typeof item.ip === 'string' && item.ip.length > 0 && item.ip.length <= 128 &&
    isOptString(item.challengeId, 64) && isOptString(item.providerMessageId, 128));
}

export function recordPhoneChange(user, { phone, action, actorUserId, ip, challengeId, providerMessageId }) {
  const now = Date.now();
  const oldPhoneMasked = user.phoneMasked || null;
  const nextMasked = phone ? maskPhone(phone) : null;
  const entry = {
    at: now,
    action,
    oldPhoneMasked,
    ...(nextMasked ? { newPhoneMasked: nextMasked } : {}),
    actorUserId: String(actorUserId),
    ip: String(ip || 'unknown').slice(0, 128),
    ...(challengeId ? { challengeId } : {}),
    ...(providerMessageId ? { providerMessageId } : {}),
  };
  user.phoneHistory = [...(Array.isArray(user.phoneHistory) ? user.phoneHistory : []), entry].slice(-20);
  if (phone) {
    user.phoneEnc = encryptPhone(phone);
    user.phoneHash = hashPhone(phone);
    user.phoneMasked = nextMasked;
    user.phoneBoundAt = now;
    user.phoneBindingId = randomUUID();
  } else {
    delete user.phoneEnc;
    delete user.phoneHash;
    delete user.phoneMasked;
    delete user.phoneBoundAt;
    delete user.phoneBindingId;
  }
  return { oldPhoneMasked, newPhoneMasked: nextMasked };
}

export function smsDayStart(now = Date.now()) {
  const cst = new Date(now + 8 * 60 * 60 * 1000);
  return Date.UTC(cst.getUTCFullYear(), cst.getUTCMonth(), cst.getUTCDate()) - 8 * 60 * 60 * 1000;
}

function envInt(name, fallback, min, max) {
  const value = Number(process.env[name] || fallback);
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

export function dailySmsLimit() {
  return envInt('SMS_DAILY_LIMIT', 200, 1, 5000);
}

export function dailyNonResetLimit() {
  return Math.min(dailySmsLimit(), envInt('SMS_DAILY_NON_RESET_LIMIT', 80, 1, 5000));
}

export function checkSmsSendRate(state, { phoneHash, ipHash, purpose, inviterId, userId }) {
  const now = Date.now();
  const log = Array.isArray(state.smsLog) ? state.smsLog : [];
  const sends = log.filter((item) => item.type === 'send');
  const dayStart = smsDayStart(now);
  const todaySends = sends.filter((item) => item.t >= dayStart);
  if (todaySends.length >= dailySmsLimit()) {
    return { status: 429, code: 'SMS_DAILY_CAP', message: '今日短信发送额度已用完，请优先联系管理员 QQ 3550558896 处理，或明天再试。' };
  }
  if (purpose !== 'reset' && todaySends.filter((item) => item.purpose !== 'reset').length >= dailyNonResetLimit()) {
    return { status: 429, code: 'SMS_DAILY_POOL', message: '今日注册/绑定短信额度已用完（已为密码找回预留额度），请明天再试或联系管理员 QQ 3550558896。' };
  }
  if (purpose === 'register' && inviterId &&
      todaySends.filter((item) => item.purpose === 'register' && item.inviterId === inviterId).length >= envInt('SMS_DAILY_INVITER_LIMIT', 10, 1, 500)) {
    return { status: 429, code: 'SMS_INVITER_LIMIT', message: '该邀请码今日已关联较多注册短信发送，请明天再试或联系管理员确认。' };
  }
  if ((purpose === 'bind' || purpose === 'bind_old') && userId &&
      todaySends.filter((item) => (item.purpose === 'bind' || item.purpose === 'bind_old') && item.userId === userId).length >= envInt('SMS_DAILY_USER_BIND_LIMIT', 10, 1, 500)) {
    return { status: 429, code: 'SMS_USER_DAILY_LIMIT', message: '该账号今日发送绑定验证码次数较多，请明天再试。' };
  }
  const phoneSends = sends.filter((item) => item.phoneHash === phoneHash);
  const lastPhoneSend = phoneSends.reduce((max, item) => Math.max(max, item.t), 0);
  if (now - lastPhoneSend < SMS_RESEND_INTERVAL_SECONDS * 1000) {
    const wait = Math.ceil((lastPhoneSend + SMS_RESEND_INTERVAL_SECONDS * 1000 - now) / 1000);
    return { status: 429, code: 'SMS_TOO_FREQUENT', message: `发送太频繁，请 ${Math.max(wait, 1)} 秒后再试。` };
  }
  if (phoneSends.filter((item) => item.t >= now - 60 * 60 * 1000).length >= 3 ||
      phoneSends.filter((item) => item.t >= dayStart).length >= 5) {
    return { status: 429, code: 'SMS_PHONE_LIMIT', message: '该手机号今日接收验证码次数较多，请稍后再试或联系管理员 QQ 3550558896。' };
  }
  const ipSends = sends.filter((item) => item.ipHash === ipHash);
  if (ipSends.filter((item) => item.t >= now - 60 * 60 * 1000).length >= 15 ||
      ipSends.filter((item) => item.t >= dayStart).length >= 40) {
    return { status: 429, code: 'SMS_IP_LIMIT', message: '当前网络发送验证码次数较多，请稍后再试或联系管理员。' };
  }
  return null;
}

export function suffixCheckLocked(state, nameHash, ipHash) {
  const cutoff = Date.now() - PHONE_CHECK_WINDOW_MS;
  return (state.smsLog || []).filter((item) => item.type === 'attempt' && item.kind === 'suffix' &&
    item.nameHash === nameHash && item.ipHash === ipHash && item.t >= cutoff).length >= SUFFIX_CHECK_MAX_FAILS;
}

export function consumeSmsGuard(state, { ipHash }) {
  const now = Date.now();
  const guards = (Array.isArray(state.smsLog) ? state.smsLog : []).filter((item) => item.type === 'guard' && item.ipHash === ipHash);
  const hitInfo = (windowMs, limit) => {
    const hits = guards.filter((item) => item.t >= now - windowMs).sort((a, b) => a.t - b.t);
    return hits.length >= limit ? Math.max(1, Math.ceil((hits[0].t + windowMs - now) / 1000)) : 0;
  };
  const retryAfter = hitInfo(60_000, 10) || hitInfo(900_000, 40);
  if (retryAfter) return { status: 429, code: 'RATE_LIMITED', message: '操作过于频繁，请稍后再试', retryAfter };
  state.smsLog.push({ id: randomUUID(), t: now, type: 'guard', ipHash });
  return null;
}

let clients = null;
function getClients(HttpError) {
  if (clients) return clients;
  const accessKeyId = process.env.SMS_ALIYUN_AK_ID || '';
  const accessKeySecret = process.env.SMS_ALIYUN_AK_SECRET || '';
  const sceneId = process.env.CAPTCHA_SCENE_ID || '';
  if (!accessKeyId || !accessKeySecret || !sceneId) {
    throw new HttpError(503, 'SMS_NOT_CONFIGURED', '短信验证功能暂未开放，请联系管理员 QQ 3550558896');
  }
  const runtime = new RuntimeOptions({ connectTimeout: 5000, readTimeout: 8000 });
  clients = {
    sceneId,
    runtime,
    dypns: new DClient(new OpenApi.Config({ accessKeyId, accessKeySecret, endpoint: 'dypnsapi.aliyuncs.com' })),
    captcha: new CClient(new OpenApi.Config({ accessKeyId, accessKeySecret, endpoint: 'captcha.cn-shanghai.aliyuncs.com' })),
  };
  return clients;
}

export function smsFeatureStatus() {
  const enabled = Boolean(process.env.SMS_ALIYUN_AK_ID && process.env.SMS_ALIYUN_AK_SECRET &&
    process.env.CAPTCHA_SCENE_ID && process.env.CAPTCHA_PREFIX);
  return {
    smsEnabled: enabled,
    captcha: {
      enabled,
      sceneId: process.env.CAPTCHA_SCENE_ID || '',
      prefix: process.env.CAPTCHA_PREFIX || '',
    },
  };
}

export function makeHttpHelpers(HttpError) {
  const verifyCaptchaTicket = async (captchaVerifyParam) => {
    if (typeof captchaVerifyParam !== 'string' || !captchaVerifyParam || captchaVerifyParam.length > 8192) {
      throw new HttpError(400, 'CAPTCHA_PARAM_REQUIRED', '请先完成人机验证');
    }
    const { captcha, runtime, sceneId } = getClients(HttpError);
    let body;
    try {
      const res = await captcha.verifyIntelligentCaptchaWithOptions(
        new VerifyIntelligentCaptchaRequest({ captchaVerifyParam, sceneId }),
        runtime,
      );
      body = res?.body;
    } catch (error) {
      console.warn(`[captcha] verify error code=${error?.data?.Code || error?.code || 'NETWORK'}`);
      throw new HttpError(503, 'CAPTCHA_UNAVAILABLE', '人机验证服务暂时不可用，请稍后重试');
    }
    const result = body?.result;
    if (body?.code !== 'Success' || result?.verifyResult !== true || (result.sceneId && result.sceneId !== sceneId)) {
      throw new HttpError(403, 'CAPTCHA_FAILED', '人机验证未通过，请重新验证后再试');
    }
    return true;
  };

  const sendSmsCode = async (phone, purpose, outId) => {
    const templateCode = SMS_TEMPLATES[purpose];
    const schemeName = SMS_SCHEMES[purpose];
    if (!templateCode || !schemeName) throw new HttpError(400, 'INVALID_PURPOSE', '短信用途不支持');
    const { dypns, runtime } = getClients(HttpError);
    let body;
    try {
      const res = await dypns.sendSmsVerifyCodeWithOptions(new SendSmsVerifyCodeRequest({
        phoneNumber: phone,
        countryCode: '86',
        signName: SMS_SIGN_NAME,
        templateCode,
        schemeName,
        ...(outId ? { outId } : {}),
        templateParam: JSON.stringify({ code: '##code##', min: String(SMS_VALID_MINUTES) }),
        codeLength: 6,
        codeType: 1,
        validTime: SMS_VALID_MINUTES * 60,
        duplicatePolicy: 1,
        interval: SMS_RESEND_INTERVAL_SECONDS,
        returnVerifyCode: false,
      }), runtime);
      body = res?.body;
    } catch (error) {
      const code = error?.data?.Code || error?.data?.code || error?.code || 'NETWORK';
      console.warn(`[sms] send error code=${code}`);
      return mapSmsError(code, HttpError);
    }
    if (body?.code === 'OK' && body?.success) {
      const model = body.model || body.Model || {};
      return { messageId: String(model.bizId || body.bizId || body.requestId || '').slice(0, 128) };
    }
    return mapSmsError(body?.code || 'UNKNOWN', HttpError);
  };

  const checkSmsCode = async (phone, code, purpose, outId) => {
    if (!isValidSmsCode(code) || !SMS_SCHEMES[purpose]) return false;
    const { dypns, runtime } = getClients(HttpError);
    try {
      const res = await dypns.checkSmsVerifyCodeWithOptions(new CheckSmsVerifyCodeRequest({
        phoneNumber: phone,
        countryCode: '86',
        schemeName: SMS_SCHEMES[purpose],
        ...(outId ? { outId } : {}),
        verifyCode: code.trim(),
      }), runtime);
      const body = res?.body || {};
      const model = body.model || body.Model;
      if (body.code && body.code !== 'OK') {
        if (body.code === 'FREQUENCY_FAIL' || body.code === 'BUSINESS_LIMIT_CONTROL') {
          throw new HttpError(429, 'SMS_CHECK_LIMITED', '核验请求过于频繁，请稍后再试');
        }
        throw new HttpError(503, 'SMS_CHECK_UNAVAILABLE', '短信核验暂时不可用，请稍后重试');
      }
      if (model?.outId && outId && model.outId !== outId) return false;
      return model?.verifyResult === 'PASS';
    } catch (error) {
      if (error instanceof HttpError) throw error;
      const codeValue = error?.data?.Code || error?.data?.code || error?.code || '';
      if (codeValue === 'FREQUENCY_FAIL' || codeValue === 'BUSINESS_LIMIT_CONTROL') {
        throw new HttpError(429, 'SMS_CHECK_LIMITED', '核验请求过于频繁，请稍后再试');
      }
      if (codeValue === 'isv.ValidateFail') return false;
      console.warn(`[sms] check error code=${codeValue || 'NETWORK'} status=${error?.statusCode || 'unknown'}`);
      throw new HttpError(503, 'SMS_CHECK_UNAVAILABLE', '短信核验暂时不可用，请稍后重试');
    }
  };

  return { verifyCaptchaTicket, sendSmsCode, checkSmsCode };
}

function mapSmsError(code, HttpError) {
  if (code === 'FREQUENCY_FAIL' || code === 'isv.BUSINESS_LIMIT_CONTROL' || code === 'BUSINESS_LIMIT_CONTROL') {
    throw new HttpError(429, 'SMS_PLATFORM_LIMIT', '触发运营商发送频率限制，请 1 分钟后再试，或联系管理员找回。');
  }
  throw new HttpError(502, 'SMS_SEND_FAILED', '短信发送失败，请稍后重试或直接联系管理员 QQ 3550558896。');
}
