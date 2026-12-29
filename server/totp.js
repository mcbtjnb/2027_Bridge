import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { Secret, TOTP } from 'otpauth';

const PENDING_TTL_MS = 10 * 60 * 1000;

function encryptionKey() {
  const value = process.env.TOTP_KEY || '';
  if (!/^[0-9a-f]{64}$/i.test(value)) throw new Error('TOTP_KEY 必须是 32 字节随机十六进制密钥');
  return Buffer.from(value, 'hex');
}

function encrypt(value) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  return `${iv.toString('base64url')}.${cipher.getAuthTag().toString('base64url')}.${encrypted.toString('base64url')}`;
}

function decrypt(payload) {
  const [iv, tag, encrypted] = String(payload).split('.');
  if (!iv || !tag || !encrypted) throw new Error('TOTP 密钥记录无效');
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(iv, 'base64url'));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(encrypted, 'base64url')), decipher.final()]).toString('utf8');
}

function normalizeCode(value) {
  return typeof value === 'string' ? value.trim().toUpperCase().replace(/[\s-]/g, '') : '';
}

function recoveryCode() {
  const raw = randomBytes(10).toString('hex').toUpperCase();
  return raw.replace(/(.{4})(?=.)/g, '$1-');
}

function hashCode(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function createTotpPending(userName) {
  const secret = new Secret({ size: 20 });
  const totp = new TOTP({ issuer: '2027 Bridge', label: userName, algorithm: 'SHA1', digits: 6, period: 30, secret });
  return {
    pending: { secret: encrypt(secret.base32), createdAt: Date.now() },
    secret: secret.base32,
    otpauthUrl: totp.toString(),
  };
}

export function createTotpRecord(pending, code) {
  if (!pending || Date.now() - pending.createdAt > PENDING_TTL_MS || pending.createdAt > Date.now() + 60_000) {
    throw Object.assign(new Error('动态码设置已过期，请重新获取二维码'), { status: 409, code: 'TOTP_SETUP_EXPIRED', expose: true });
  }
  const secret = decrypt(pending.secret);
  const normalized = normalizeCode(code);
  const delta = TOTP.validate({ secret, token: normalized, window: 1 });
  if (delta === null) return null;
  const recoveryCodes = Array.from({ length: 8 }, recoveryCode);
  return {
    record: {
      secret: pending.secret,
      enabledAt: Date.now(),
      lastCounter: Math.floor(Date.now() / 30000) + delta,
      recoveryHashes: recoveryCodes.map((code) => hashCode(code.replaceAll('-', ''))),
    },
    recoveryCodes,
  };
}

export function consumeTotpCode(user, code) {
  if (!user.totp) return false;
  const normalized = normalizeCode(code);
  if (/^\d{6}$/.test(normalized)) {
    const delta = TOTP.validate({ secret: decrypt(user.totp.secret), token: normalized, window: 1 });
    if (delta === null) return false;
    const counter = Math.floor(Date.now() / 30000) + delta;
    if (counter <= user.totp.lastCounter) return false;
    user.totp.lastCounter = counter;
    return true;
  }
  if (!/^[0-9A-F]{20}$/.test(normalized)) return false;
  const hash = hashCode(normalized);
  const index = user.totp.recoveryHashes.indexOf(hash);
  if (index < 0) return false;
  user.totp.recoveryHashes.splice(index, 1);
  return true;
}

export function validTotpCodeFormat(value) {
  const normalized = normalizeCode(value);
  return /^\d{6}$/.test(normalized) || /^[0-9A-F]{20}$/.test(normalized);
}
