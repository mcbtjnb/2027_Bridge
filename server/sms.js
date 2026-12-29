import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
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
};
export const SMS_VALID_MINUTES = 5;
export const SMS_RESEND_INTERVAL_SECONDS = 60;
export const SMS_CODE_PATTERN = /^\d{6}$/;
const PHONE_PATTERN = /^1[3-9]\d{9}$/;
const SMS_LOG_MAX = 5000;
const SMS_LOG_TTL_MS = 48 * 60 * 60 * 1000;
const PHONE_CHECK_WINDOW_MS = 15 * 60 * 1000;
const PHONE_CHECK_MAX_FAILS = 5;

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

export function hashIp(ip) {
  return createHmac('sha256', keyMaterial('bridge-sms-ip-hash-v1')).update(String(ip || 'unknown')).digest('hex');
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

export function pruneSmsLog(state) {
  const cutoff = Date.now() - SMS_LOG_TTL_MS;
  const list = Array.isArray(state.smsLog) ? state.smsLog : [];
  state.smsLog = list.filter((item) => item && Number.isFinite(item.t) && item.t >= cutoff &&
    (item.type === 'send' || item.type === 'attempt')).slice(-SMS_LOG_MAX);
}

export function isValidSmsLogEntry(item) {
  return Boolean(item && typeof item === 'object' && Number.isFinite(item.t) && item.t > 0 &&
    (item.type === 'send' || item.type === 'attempt') &&
    (item.phoneHash === undefined || /^[0-9a-f]{64}$/.test(item.phoneHash)) &&
    (item.ipHash === undefined || /^[0-9a-f]{64}$/.test(item.ipHash)) &&
    (item.id === undefined || (typeof item.id === 'string' && item.id.length <= 64)));
}

function cstDayStart(now = Date.now()) {
  const cst = new Date(now + 8 * 60 * 60 * 1000);
  return Date.UTC(cst.getUTCFullYear(), cst.getUTCMonth(), cst.getUTCDate()) - 8 * 60 * 60 * 1000;
}

export function dailySmsLimit() {
  const value = Number(process.env.SMS_DAILY_LIMIT || 200);
  return Number.isInteger(value) && value >= 1 && value <= 5000 ? value : 200;
}

export function checkSmsSendRate(state, { phoneHash, ipHash }) {
  const now = Date.now();
  const log = Array.isArray(state.smsLog) ? state.smsLog : [];
  const sends = log.filter((item) => item.type === 'send');
  const dayStart = cstDayStart(now);
  const dailyCount = sends.filter((item) => item.t >= dayStart).length;
  if (dailyCount >= dailySmsLimit()) {
    return { status: 429, code: 'SMS_DAILY_CAP', message: '今日短信发送额度已用完，请优先联系管理员 QQ 3550558896 处理，或明天再试。' };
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

export function phoneCheckAttempts(state, phoneHash) {
  const cutoff = Date.now() - PHONE_CHECK_WINDOW_MS;
  return (state.smsLog || []).filter((item) => item.type === 'attempt' && item.phoneHash === phoneHash && item.t >= cutoff).length;
}

export const smsCheckLocked = (state, phoneHash) => phoneCheckAttempts(state, phoneHash) >= PHONE_CHECK_MAX_FAILS;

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
  const enabled = Boolean(process.env.SMS_ALIYUN_AK_ID && process.env.SMS_ALIYUN_AK_SECRET && process.env.CAPTCHA_SCENE_ID);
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

  const sendSmsCode = async (phone, purpose) => {
    const templateCode = SMS_TEMPLATES[purpose];
    if (!templateCode) throw new HttpError(400, 'INVALID_PURPOSE', '短信用途不支持');
    const { dypns, runtime } = getClients(HttpError);
    let body;
    try {
      const res = await dypns.sendSmsVerifyCodeWithOptions(new SendSmsVerifyCodeRequest({
        phoneNumber: phone,
        countryCode: '86',
        signName: SMS_SIGN_NAME,
        templateCode,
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
    if (body?.code === 'OK' && body?.success) return true;
    return mapSmsError(body?.code || 'UNKNOWN', HttpError);
  };

  const checkSmsCode = async (phone, code) => {
    if (!isValidSmsCode(code)) return false;
    const { dypns, runtime } = getClients(HttpError);
    try {
      const res = await dypns.checkSmsVerifyCodeWithOptions(new CheckSmsVerifyCodeRequest({
        phoneNumber: phone,
        countryCode: '86',
        verifyCode: code.trim(),
      }), runtime);
      const model = res?.body?.model || res?.body?.Model;
      return model?.verifyResult === 'PASS';
    } catch (error) {
      const codeValue = error?.data?.Code || error?.data?.code || error?.code || '';
      if (codeValue === 'isv.ValidateFail' || error?.statusCode === 400 || error?.statusCode === 404) return false;
      console.warn(`[sms] check error code=${codeValue || 'NETWORK'}`);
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
