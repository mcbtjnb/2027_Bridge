import { appendFile, chmod, mkdir, open, readFile, readdir, rename, stat, unlink } from 'node:fs/promises';
import { createHash, randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { isDeepStrictEqual, promisify } from 'node:util';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';
import { pruneSmsLog, isValidSmsLogEntry, isValidSmsChallenge, isValidPhoneHistoryEntry } from './sms.js';
import { pruneCardCounters } from './stateOps.js';

const BRIDGE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scryptAsync = promisify(scrypt);
const DUMMY_SALT_HEX = '7f3a91c4e82b60d59f147ac2b8310e65';
const DUMMY_KEY_HASH_HEX = 'a'.repeat(128);
const LOCK_STALE_MS = 5 * 60 * 1000;
const TMP_STALE_MS = 60 * 60 * 1000;
const DEFAULT_MAX_QUEUE = 64;
export const INVITE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const UNIVERSAL_INVITE_DURATIONS_MS = Object.freeze([30, 60, 180, 720, 1440, 4320].map((minutes) => minutes * 60 * 1000));
export const MAX_UNIVERSAL_INVITES = 200;
export const IDEMPOTENCY_TTL_MS = INVITE_TTL_MS;
export const GROUP_ACTIVE_CARD_MAX = (() => {
  const value = Number(process.env.CARD_GROUP_ACTIVE_MAX || 1500);
  return Number.isInteger(value) && value >= 200 && value <= 10000 ? value : 1500;
})();
export const GROUP_CARD_RETAINED_MAX = 2500;
export const AUDIT_HOT_MAX = 5000;
export const IDEMPOTENCY_HOT_MAX = 2000;
export const USER_CARD_DAILY_LIMIT = 50;
export const GROUP_CARD_DAILY_LIMIT = 200;

const LEGACY_KDF = Object.freeze({ algorithm: 'scrypt', version: 1, N: 2 ** 14, r: 8, p: 1, maxmem: 32 * 1024 * 1024 });
const CURRENT_KDF = Object.freeze({ algorithm: 'scrypt', version: 2, N: 2 ** 15, r: 8, p: 3, maxmem: 64 * 1024 * 1024 });
const heldLocks = new Set();

export const PAPER_COLORS = new Map([
  ['#eee5d2', '暖米白'],
  ['#f4efe4', '雪原白'],
  ['#e6d7c3', '浅麦色'],
  ['#dce3dc', '青瓷灰'],
  ['#e7d6d2', '淡藕粉'],
]);
export const PAPER_PATTERNS = new Map([
  ['plain', '素纸'],
  ['lines', '细线'],
  ['snow', '落雪'],
]);

export const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
export const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
export const normalizeName = (name) => name.trim().normalize('NFC').toLowerCase();
export const sha256 = (value) => createHash('sha256').update(value).digest('hex');

function hasUnpairedSurrogate(value) {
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

function hasUnsafeDisplayCharacter(value) {
  return /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/.test(value) || hasUnpairedSurrogate(value);
}

export const isValidDisplayName = (name) => typeof name === 'string' &&
  name.trim().length >= 1 && name.trim().length <= 20 && !hasUnsafeDisplayCharacter(name);
export const isValidGroupName = (name) => typeof name === 'string' &&
  name.trim().length >= 1 && name.trim().length <= 32 && !hasUnsafeDisplayCharacter(name);
export const isValidPassword = (password) => typeof password === 'string' &&
  password.length >= 6 && password.length <= 64 && !hasUnpairedSurrogate(password);
export const passwordStrengthError = (password) => {
  if (typeof password !== 'string' || password.length < 8 || password.length > 64) return '密码长度须为 8–64 字';
  if (hasUnpairedSurrogate(password)) return '密码包含无效的 Unicode 字符';
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/[0-9]/.test(password)) {
    return '密码须同时包含大写字母、小写字母和数字';
  }
  return null;
};

const INVITE_ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
export const normalizeInviteCode = (value) => typeof value === 'string'
  ? value.trim().toUpperCase().replace(/[\s-]/g, '') : '';
export const isValidInviteCode = (value) => typeof value === 'string' && value === normalizeInviteCode(value) && new RegExp(`^[${INVITE_ALPHABET}]{12}$`).test(value);
export const formatInviteCode = (value) => value.replace(/(.{4})(?=.)/g, '$1-');
export const generateInviteCode = (users, invitations = [], universalInvites = []) => {
  const active = new Set([
    ...users.flatMap((user) => [user.inviteCode, ...(user.groupInvites || []).map((invite) => invite.code)]),
    ...universalInvites.map((invite) => invite.code),
  ]);
  const used = new Set(invitations.map((item) => item.codeHash));
  let code;
  do {
    let value = randomBytes(8).readBigUInt64BE() & ((1n << 60n) - 1n);
    code = '';
    for (let i = 0; i < 12; i += 1) {
      code = INVITE_ALPHABET[Number(value & 31n)] + code;
      value >>= 5n;
    }
  } while (active.has(code) || used.has(sha256(code)));
  return code;
};
export const resolveDataFile = (dataDir) => path.join(
  path.resolve(BRIDGE_DIR, dataDir || process.env.DATA_DIR || 'data'),
  'river-post.json',
);

function validKdf(kdf) {
  if (!isObject(kdf) || Object.keys(kdf).length !== 6) return false;
  return [LEGACY_KDF, CURRENT_KDF].some((profile) =>
    ['algorithm', 'version', 'N', 'r', 'p', 'maxmem'].every((key) => kdf[key] === profile[key]));
}

export async function hashPassword(password) {
  const strengthError = passwordStrengthError(password);
  if (strengthError) throw new Error(strengthError);
  const salt = randomBytes(16);
  const hash = await derivePassword(password, Buffer.from(salt), CURRENT_KDF);
  return { salt: salt.toString('hex'), keyHash: hash.toString('hex'), kdf: { ...CURRENT_KDF } };
}

export async function verifyPassword(password, saltHex, keyHashHex, kdf = LEGACY_KDF) {
  if (!isValidPassword(password) || typeof saltHex !== 'string' || !/^[0-9a-f]{32}$/.test(saltHex) ||
      typeof keyHashHex !== 'string' || !/^[0-9a-f]{128}$/.test(keyHashHex) || !validKdf(kdf)) return false;
  const actual = await derivePassword(password, Buffer.from(saltHex, 'hex'), kdf);
  const expected = Buffer.from(keyHashHex, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function dummyVerifyPassword(password) {
  return verifyPassword(password, DUMMY_SALT_HEX, DUMMY_KEY_HASH_HEX, CURRENT_KDF);
}

function derivePassword(password, salt, kdf) {
  return scryptAsync(password, salt, 64, { N: kdf.N, r: kdf.r, p: kdf.p, maxmem: kdf.maxmem })
    .then((value) => Buffer.from(value));
}

function isValidClientId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(value);
}

function isValidTimestamp(value) {
  return typeof value === 'number' && Number.isFinite(value) && Number.isFinite(new Date(value).getTime());
}

function isValidIsoDate(value) {
  return typeof value === 'string' && value.length > 0 && Number.isFinite(new Date(value).getTime());
}

function emptyState() {
  return { version: 4, groups: [], users: [], sessions: [], cards: [], invitations: [], universalInvites: [], idempotency: [], auditLog: [], smsLog: [], smsChallenges: [], cardCounters: {} };
}

function pruneDraftSessions(draft) {
  const now = Date.now();
  draft.sessions = draft.sessions.filter((session) => session.expiresAt > now);
}

function pruneIdempotency(draft) {
  const cutoff = Date.now() - IDEMPOTENCY_TTL_MS;
  draft.idempotency = draft.idempotency.filter((record) => new Date(record.createdAt).getTime() >= cutoff).slice(-IDEMPOTENCY_HOT_MAX);
}

function sortCards(cards) {
  cards.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

function pruneHotCollections(state) {
  const evictedAudit = state.auditLog.length > AUDIT_HOT_MAX ? state.auditLog.splice(0, state.auditLog.length - AUDIT_HOT_MAX) : [];
  sortCards(state.cards);
  const groupCounts = new Map();
  const activeCounts = new Map();
  for (const card of state.cards) {
    groupCounts.set(card.groupId, (groupCounts.get(card.groupId) || 0) + 1);
    if (!card.deletedAt) activeCounts.set(card.groupId, (activeCounts.get(card.groupId) || 0) + 1);
  }
  const withdrawnByGroup = new Map();
  for (let i = state.cards.length - 1; i >= 0; i -= 1) {
    const card = state.cards[i];
    if (!card.deletedAt) continue;
    if (!withdrawnByGroup.has(card.groupId)) withdrawnByGroup.set(card.groupId, []);
    withdrawnByGroup.get(card.groupId).push(card);
  }
  const evictedIds = new Set();
  for (const [groupId, withdrawn] of withdrawnByGroup) {
    let excess = (groupCounts.get(groupId) || 0) - Math.max(GROUP_CARD_RETAINED_MAX, activeCounts.get(groupId) || 0);
    for (const card of withdrawn) {
      if (excess <= 0) break;
      evictedIds.add(card.id);
      excess -= 1;
    }
  }
  const evictedCards = evictedIds.size ? state.cards.filter((card) => evictedIds.has(card.id)) : [];
  if (evictedIds.size) state.cards = state.cards.filter((card) => !evictedIds.has(card.id));
  return { evictedCards, evictedAudit };
}

function checkCollections(data) {
  if (!isObject(data) || !['groups', 'users', 'sessions', 'cards'].every((key) => Array.isArray(data[key])) ||
      (data.version >= 3 && !Array.isArray(data.invitations)) ||
      (data.version >= 4 && !Array.isArray(data.idempotency)) ||
      (hasOwn(data, 'auditLog') && !Array.isArray(data.auditLog))) {
    throw new Error('数据文件缺少版本所需的集合格式');
  }
}

function checkAccountSnapshot(value, label) {
  if (!isObject(value) || Object.keys(value).length !== 2 || typeof value.id !== 'string' || !value.id ||
      !isValidDisplayName(value.name)) {
    throw new Error(`${label}账号快照无效`);
  }
}

function checkDeletion(record, label) {
  if (hasOwn(record, 'deletedAt') !== hasOwn(record, 'deletedByAccount')) {
    throw new Error(`${label}撤除记录缺少时间或操作者`);
  }
  if (hasOwn(record, 'deletedAt') && !isValidIsoDate(record.deletedAt)) throw new Error(`${label}撤除时间无效`);
  if (hasOwn(record, 'deletedByAccount')) checkAccountSnapshot(record.deletedByAccount, `${label}撤除操作者`);
}

function checkGroups(groups, legacy) {
  const groupIds = new Set();
  const groupNames = new Set();
  for (const group of groups) {
    if (!isObject(group) || typeof group.id !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(group.id) ||
        typeof group.normalizedName !== 'string' ||
        group.normalizedName !== normalizeName(String(group.name || '')) ||
        !isValidGroupName(group.name) ||
        !isValidTimestamp(group.createdAt)) {
      throw new Error('存在格式错误或时间戳无效的分组记录');
    }
    checkDeletion(group, '分组');
    if (legacy) {
      if (typeof group.salt !== 'string' || !/^[0-9a-f]{32}$/.test(group.salt) ||
          typeof group.keyHash !== 'string' || !/^[0-9a-f]{128}$/.test(group.keyHash)) {
        throw new Error('v1 分组缺少有效的密码哈希字段');
      }
    } else if (hasOwn(group, 'salt') || hasOwn(group, 'keyHash')) {
      throw new Error('v2 及后续版本的分组不应包含密码哈希字段');
    }
    if (groupIds.has(group.id) || groupNames.has(group.normalizedName)) throw new Error('存在重复的分组记录');
    groupIds.add(group.id);
    groupNames.add(group.normalizedName);
  }
  return groupIds;
}

function checkUsers(users, groupIds, version) {
  const userIds = new Set();
  const usersById = new Map();
  const normalizedNames = new Set();
  const inviteCodes = new Set();
  const phoneHashes = new Set();
  for (const user of users) {
    if (!isObject(user) || typeof user.id !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(user.id) ||
        typeof user.groupId !== 'string' || !groupIds.has(user.groupId) ||
        !isValidDisplayName(user.name) || !isValidTimestamp(user.createdAt) || userIds.has(user.id)) {
      throw new Error('存在格式错误、名称无效或时间戳无效的用户记录');
    }
    if (version >= 2) {
      const nameKey = version >= 3 ? user.normalizedName : `${user.groupId}\u0000${user.normalizedName}`;
      if (user.normalizedName !== normalizeName(user.name) ||
          typeof user.salt !== 'string' || !/^[0-9a-f]{32}$/.test(user.salt) ||
          typeof user.keyHash !== 'string' || !/^[0-9a-f]{128}$/.test(user.keyHash) ||
          (version >= 4 && !validKdf(user.kdf)) || (hasOwn(user, 'kdf') && !validKdf(user.kdf)) ||
          normalizedNames.has(nameKey)) {
        throw new Error('用户密码字段无效或规范化用户名重复');
      }
      normalizedNames.add(nameKey);
    }
    if (version >= 3) {
      if (!isValidInviteCode(user.inviteCode) || inviteCodes.has(user.inviteCode)) {
        throw new Error('用户邀请码无效或重复');
      }
      inviteCodes.add(user.inviteCode);
    }
    if (version >= 4 && (!isValidTimestamp(user.inviteCreatedAt) || !isValidTimestamp(user.inviteExpiresAt) ||
        user.inviteExpiresAt !== user.inviteCreatedAt + INVITE_TTL_MS)) {
      throw new Error('用户邀请码有效期无效');
    }
    if (hasOwn(user, 'groupInvites')) {
      if (!Array.isArray(user.groupInvites)) throw new Error('用户分组邀请码无效');
      const inviteGroups = new Set();
      for (const invite of user.groupInvites) {
        if (!isObject(invite) || typeof invite.groupId !== 'string' || !groupIds.has(invite.groupId) ||
            invite.groupId === user.groupId || !belongsToGroup(user, invite.groupId) || inviteGroups.has(invite.groupId) ||
            !isValidInviteCode(invite.code) || inviteCodes.has(invite.code) || !isValidTimestamp(invite.createdAt) ||
            !isValidTimestamp(invite.expiresAt) || invite.expiresAt !== invite.createdAt + INVITE_TTL_MS) {
          throw new Error('用户分组邀请码无效');
        }
        inviteGroups.add(invite.groupId);
        inviteCodes.add(invite.code);
      }
    }
    if (hasOwn(user, 'role') && !['admin', 'member'].includes(user.role)) throw new Error('用户角色无效');
    if (hasOwn(user, 'memberships') && (!Array.isArray(user.memberships) || user.memberships.length === 0 ||
        new Set(user.memberships).size !== user.memberships.length ||
        user.memberships.some((id) => typeof id !== 'string' || !groupIds.has(id)) || !user.memberships.includes(user.groupId))) {
      throw new Error('用户分组关系无效');
    }
    if (hasOwn(user, 'totp') && (!isObject(user.totp) || typeof user.totp.secret !== 'string' ||
        user.totp.secret.length < 64 || user.totp.secret.length > 2048 || !isValidTimestamp(user.totp.enabledAt) ||
        !Number.isInteger(user.totp.lastCounter) || user.totp.lastCounter < -1 || !Array.isArray(user.totp.recoveryHashes) ||
        user.totp.recoveryHashes.length > 8 || user.totp.recoveryHashes.some((hash) => typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)))) {
      throw new Error('用户 TOTP 记录无效');
    }
    if (hasOwn(user, 'totpPending') && (!isObject(user.totpPending) || typeof user.totpPending.secret !== 'string' ||
        user.totpPending.secret.length < 64 || user.totpPending.secret.length > 2048 || !isValidTimestamp(user.totpPending.createdAt))) {
      throw new Error('用户 TOTP 设置记录无效');
    }
    if (hasOwn(user, 'phoneHash') || hasOwn(user, 'phoneEnc')) {
      if (typeof user.phoneHash !== 'string' || !/^[0-9a-f]{64}$/.test(user.phoneHash) ||
          typeof user.phoneEnc !== 'string' || user.phoneEnc.length < 32 || user.phoneEnc.length > 300 ||
          typeof user.phoneMasked !== 'string' || !/^\d{3}\*{4}\d{4}$/.test(user.phoneMasked) ||
          phoneHashes.has(user.phoneHash)) {
        throw new Error('用户手机号绑定记录无效或重复');
      }
      phoneHashes.add(user.phoneHash);
    }
    if (hasOwn(user, 'phoneBoundAt') && !isValidTimestamp(user.phoneBoundAt)) throw new Error('用户手机号绑定时间无效');
    if (hasOwn(user, 'phoneBindingId') && (typeof user.phoneBindingId !== 'string' || !user.phoneBindingId || user.phoneBindingId.length > 64)) {
      throw new Error('用户手机号绑定 ID 无效');
    }
    if (hasOwn(user, 'phoneHistory') && (!Array.isArray(user.phoneHistory) || user.phoneHistory.length > 20 || !user.phoneHistory.every(isValidPhoneHistoryEntry))) {
      throw new Error('用户手机号历史记录无效');
    }
    userIds.add(user.id);
    usersById.set(user.id, user);
  }
  return usersById;
}

function belongsToGroup(user, groupId) {
  return Array.isArray(user.memberships) ? user.memberships.includes(groupId) : user.groupId === groupId;
}

function checkSessions(sessions, usersById) {
  const tokenHashes = new Set();
  for (const session of sessions) {
    const user = isObject(session) ? usersById.get(session.userId) : null;
    if (!session || typeof session.tokenHash !== 'string' || !/^[0-9a-f]{64}$/.test(session.tokenHash) ||
        !user || typeof session.groupId !== 'string' || !belongsToGroup(user, session.groupId) ||
        !isValidTimestamp(session.createdAt) || !isValidTimestamp(session.expiresAt) || tokenHashes.has(session.tokenHash)) {
      throw new Error('存在格式错误或时间戳无效的会话记录');
    }
    if (hasOwn(session, 'mfaPending') && (session.mfaPending !== true || !Number.isInteger(session.attempts) ||
        session.attempts < 0 || session.attempts > 5 || session.expiresAt - session.createdAt > 5 * 60 * 1000)) {
      throw new Error('存在格式错误的动态码登录挑战');
    }
    tokenHashes.add(session.tokenHash);
  }
}

const CARD_KEYS = new Set(['id', 'groupId', 'createdAt', 'recipient', 'subject', 'body', 'anonymous', 'authorName', 'authorAccount', 'paper', 'userId', 'clientId', 'deletedAt', 'deletedByAccount', 'createdSessionHash', 'createdIp']);
const PAPER_KEYS = ['color', 'colorName', 'pattern', 'patternName'];

function checkCard(card, groupIds, usersById) {
  if (!isObject(card) || typeof card.id !== 'string' || !card.id ||
      typeof card.groupId !== 'string' || !groupIds.has(card.groupId) || !isValidIsoDate(card.createdAt) ||
      typeof card.anonymous !== 'boolean' || Object.keys(card).some((key) => !CARD_KEYS.has(key)) ||
      (!card.anonymous && (typeof card.authorName !== 'string' || !card.authorName || card.authorName.length > 20)) ||
      (card.anonymous && hasOwn(card, 'authorName'))) {
    throw new Error('存在格式错误或时间戳无效的贺卡记录');
  }
  for (const [key, max] of [['recipient', 20], ['subject', 40], ['body', 600]]) {
    if (typeof card[key] !== 'string' || card[key].length < 1 || card[key].length > max) {
      throw new Error('存在字段越界的贺卡记录');
    }
  }
  if (hasOwn(card, 'authorAccount')) checkAccountSnapshot(card.authorAccount, '贺卡作者');
  checkDeletion(card, '贺卡');
  if (hasOwn(card, 'createdSessionHash') && (typeof card.createdSessionHash !== 'string' ||
      !/^[0-9a-f]{64}$/.test(card.createdSessionHash))) throw new Error('贺卡创建会话摘要无效');
  if (hasOwn(card, 'createdIp') && (typeof card.createdIp !== 'string' || !card.createdIp || card.createdIp.length > 128)) {
    throw new Error('贺卡创建 IP 无效');
  }
  if (!isObject(card.paper) || Object.keys(card.paper).length !== PAPER_KEYS.length ||
      Object.keys(card.paper).some((key) => !PAPER_KEYS.includes(key)) ||
      card.paper.colorName !== PAPER_COLORS.get(card.paper.color) ||
      card.paper.patternName !== PAPER_PATTERNS.get(card.paper.pattern)) {
    throw new Error('存在卡纸字段、颜色或花纹标签错误的贺卡记录');
  }

  const hasClientId = hasOwn(card, 'clientId');
  const hasUserId = hasOwn(card, 'userId');
  if (hasClientId && !isValidClientId(card.clientId)) throw new Error('存在格式错误的贺卡 clientId');
  if (hasUserId) {
    const author = typeof card.userId === 'string' ? usersById.get(card.userId) : null;
    if (!author || !belongsToGroup(author, card.groupId)) throw new Error('存在 userId 无效或跨组的贺卡记录');
  }
  if (hasClientId && !hasUserId) throw new Error('带 clientId 的贺卡缺少 userId');
}

function checkCards(cards, groupIds, usersById) {
  const ids = new Set();
  const idempotencyKeys = new Set();
  const cardsByKey = new Map();
  for (const card of cards) {
    checkCard(card, groupIds, usersById);
    if (ids.has(card.id)) throw new Error('存在重复的贺卡 id');
    ids.add(card.id);
    if (hasOwn(card, 'clientId')) {
      const key = JSON.stringify([card.groupId, card.userId, card.clientId]);
      if (idempotencyKeys.has(key)) throw new Error('存在重复的贺卡幂等键');
      idempotencyKeys.add(key);
      cardsByKey.set(key, card);
    }
  }
  return cardsByKey;
}

function checkInvitations(invitations, groupIds, usersById, deletedGroupIds = new Set()) {
  const ids = new Set();
  const codeHashes = new Set();
  for (const item of invitations) {
    if (!isObject(item) || typeof item.id !== 'string' || !item.id ||
        typeof item.codeHash !== 'string' || !/^[0-9a-f]{64}$/.test(item.codeHash) ||
        typeof item.inviterId !== 'string' || !item.inviterId ||
        typeof item.inviteeId !== 'string' || !item.inviteeId || item.inviterId === item.inviteeId ||
        !isValidDisplayName(item.inviterName) || !isValidDisplayName(item.inviteeName) ||
        typeof item.groupId !== 'string' || !groupIds.has(item.groupId) ||
        !isValidTimestamp(item.usedAt) || ids.has(item.id) || codeHashes.has(item.codeHash)) {
      throw new Error('存在格式错误、时间戳无效或重复的邀请记录');
    }
    if (!deletedGroupIds.has(item.groupId)) {
      for (const [id, groupId] of [[item.inviterId, item.groupId], [item.inviteeId, item.groupId]]) {
        const user = usersById.get(id);
        if (user && !belongsToGroup(user, groupId)) throw new Error('邀请记录中的成员分组不一致');
      }
    }
    ids.add(item.id);
    codeHashes.add(item.codeHash);
  }
  return codeHashes;
}

const UNIVERSAL_INVITE_KEYS = new Set([
  'id', 'groupId', 'code', 'createdAt', 'expiresAt', 'createdBy', 'usedCount',
  'lastUsedAt', 'revokedAt', 'revokedBy',
]);
const UNIVERSAL_INVITE_DURATIONS = new Set(UNIVERSAL_INVITE_DURATIONS_MS);

function checkUniversalInvites(records, groupIds, users, usedCodes) {
  if (!Array.isArray(records) || records.length > MAX_UNIVERSAL_INVITES) throw new Error('分组万能邀请码集合无效');
  const ids = new Set();
  const codes = new Set(users.flatMap((user) => [user.inviteCode, ...(user.groupInvites || []).map((invite) => invite.code)]));
  for (const invite of records) {
    if (!isObject(invite) || Object.keys(invite).some((key) => !UNIVERSAL_INVITE_KEYS.has(key)) ||
        typeof invite.id !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(invite.id) || ids.has(invite.id) ||
        typeof invite.groupId !== 'string' || !groupIds.has(invite.groupId) ||
        !isValidInviteCode(invite.code) || codes.has(invite.code) || usedCodes.has(sha256(invite.code)) ||
        typeof invite.createdBy !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(invite.createdBy) ||
        !isValidTimestamp(invite.createdAt) || !isValidTimestamp(invite.expiresAt) ||
        !UNIVERSAL_INVITE_DURATIONS.has(invite.expiresAt - invite.createdAt) ||
        !Number.isInteger(invite.usedCount) || invite.usedCount < 0 || invite.usedCount > 1_000_000_000 ||
        (invite.usedCount === 0) !== !hasOwn(invite, 'lastUsedAt') ||
        hasOwn(invite, 'revokedAt') !== hasOwn(invite, 'revokedBy')) {
      throw new Error('分组万能邀请码格式错误、重复或有效期无效');
    }
    if (hasOwn(invite, 'lastUsedAt') && (!isValidTimestamp(invite.lastUsedAt) || invite.lastUsedAt < invite.createdAt)) {
      throw new Error('分组万能邀请码最近使用时间无效');
    }
    if (hasOwn(invite, 'revokedAt') && (!isValidTimestamp(invite.revokedAt) || invite.revokedAt < invite.createdAt ||
        typeof invite.revokedBy !== 'string' || !/^[A-Za-z0-9-]{1,64}$/.test(invite.revokedBy))) {
      throw new Error('分组万能邀请码撤销记录无效');
    }
    ids.add(invite.id);
    codes.add(invite.code);
  }
}

function checkIdempotency(records, groupIds, usersById, cardsByKey) {
  const keys = new Set();
  for (const record of records) {
    if (!isObject(record) || Object.keys(record).length !== 6 ||
        !['groupId', 'userId', 'clientId', 'requestHash', 'card', 'createdAt'].every((key) => hasOwn(record, key)) ||
        typeof record.groupId !== 'string' || !groupIds.has(record.groupId) ||
        typeof record.userId !== 'string' || !usersById.has(record.userId) || !belongsToGroup(usersById.get(record.userId), record.groupId) ||
        !isValidClientId(record.clientId) ||
        (record.requestHash !== '' && (typeof record.requestHash !== 'string' || !/^[0-9a-f]{64}$/.test(record.requestHash))) ||
        !isValidIsoDate(record.createdAt)) {
      throw new Error('存在格式错误或时间戳无效的幂等记录');
    }
    checkCard(record.card, groupIds, usersById);
    if (record.card.groupId !== record.groupId || record.card.userId !== record.userId || record.card.clientId !== record.clientId) {
      throw new Error('幂等记录与首次贺卡的身份字段不一致');
    }
    const key = JSON.stringify([record.groupId, record.userId, record.clientId]);
    if (keys.has(key)) throw new Error('存在重复的幂等记录');
    keys.add(key);
    const currentCard = cardsByKey.get(key);
    if (currentCard && !isDeepStrictEqual(currentCard, record.card)) throw new Error('幂等记录与现有贺卡不一致');
  }
}

const AUDIT_EVENTS = new Set([
  'card_create', 'card_delete', 'group_create', 'group_rename', 'group_delete',
  'user_rename', 'user_delete', 'member_remove', 'password_reset', 'invite_rotate',
  'password_reset_sms', 'phone_bind', 'phone_unbind', 'login_success', 'mfa_success',
  'logout', 'password_change', 'totp_enable', 'totp_disable', 'group_switch', 'user_add', 'role_grant',
]);
const AUDIT_KEYS = new Set([
  'id', 'event', 'at', 'actorUserId', 'actorName', 'groupId', 'groupName',
  'targetUserId', 'targetUserName', 'cardId', 'sessionHash', 'ip', 'fromName', 'toName',
  'oldPhoneMasked', 'newPhoneMasked', 'phoneAction', 'challengeId', 'providerMessageId',
  'authMethod', 'userAgent',
]);

function checkAuditLog(records) {
  const ids = new Set();
  for (const record of records) {
    if (!isObject(record) || Object.keys(record).some((key) => !AUDIT_KEYS.has(key)) ||
        typeof record.id !== 'string' || !record.id || record.id.length > 64 || ids.has(record.id) ||
        !AUDIT_EVENTS.has(record.event) || !isValidIsoDate(record.at) ||
        typeof record.actorUserId !== 'string' || !record.actorUserId || record.actorUserId.length > 128 ||
        !isValidDisplayName(record.actorName) ||
        hasOwn(record, 'groupId') !== hasOwn(record, 'groupName') ||
        hasOwn(record, 'targetUserId') !== hasOwn(record, 'targetUserName')) {
      throw new Error('审计记录格式错误或重复');
    }
    if (hasOwn(record, 'groupId') && (typeof record.groupId !== 'string' || !record.groupId ||
        record.groupId.length > 64 || !isValidGroupName(record.groupName))) {
      throw new Error('审计记录分组快照无效');
    }
    if (hasOwn(record, 'targetUserId') && (typeof record.targetUserId !== 'string' || !record.targetUserId ||
        record.targetUserId.length > 128 || !isValidDisplayName(record.targetUserName))) {
      throw new Error('审计记录目标账号快照无效');
    }
    if (hasOwn(record, 'cardId') && (typeof record.cardId !== 'string' || !record.cardId || record.cardId.length > 128)) {
      throw new Error('审计记录贺卡 ID 无效');
    }
    if (['card_create', 'card_delete'].includes(record.event) && (!hasOwn(record, 'cardId') || !hasOwn(record, 'groupId'))) {
      throw new Error('贺卡审计记录缺少分组或贺卡 ID');
    }
    if (hasOwn(record, 'sessionHash') && (typeof record.sessionHash !== 'string' || !/^[0-9a-f]{64}$/.test(record.sessionHash))) {
      throw new Error('审计记录会话摘要无效');
    }
    if (hasOwn(record, 'ip') && (typeof record.ip !== 'string' || !record.ip || record.ip.length > 128)) {
      throw new Error('审计记录 IP 无效');
    }
    for (const key of ['fromName', 'toName']) {
      if (hasOwn(record, key) && (typeof record[key] !== 'string' || !record[key].trim() ||
          record[key].length > 64 || hasUnsafeDisplayCharacter(record[key]))) throw new Error('审计记录名称快照无效');
    }
    for (const key of ['oldPhoneMasked', 'newPhoneMasked']) {
      if (hasOwn(record, key) && (typeof record[key] !== 'string' || !/^\d{3}\*{4}\d{4}$/.test(record[key]))) {
        throw new Error('审计记录脱敏手机号无效');
      }
    }
    if (hasOwn(record, 'phoneAction') && !['bind', 'rebind', 'admin_unbind'].includes(record.phoneAction)) {
      throw new Error('审计记录手机号操作类型无效');
    }
    if (hasOwn(record, 'challengeId') && (typeof record.challengeId !== 'string' || !record.challengeId || record.challengeId.length > 64)) {
      throw new Error('审计记录挑战 ID 无效');
    }
    if (hasOwn(record, 'providerMessageId') && (typeof record.providerMessageId !== 'string' || !record.providerMessageId || record.providerMessageId.length > 128)) {
      throw new Error('审计记录服务商消息 ID 无效');
    }
    if (hasOwn(record, 'authMethod') && !['password', 'totp', 'recovery_code'].includes(record.authMethod)) {
      throw new Error('审计记录登录方式无效');
    }
    if (hasOwn(record, 'userAgent') && (typeof record.userAgent !== 'string' || !record.userAgent || record.userAgent.length > 200 || /[\u0000-\u001f\u007f]/.test(record.userAgent))) {
      throw new Error('审计记录 User-Agent 无效');
    }
    ids.add(record.id);
  }
}

function validateV1(data) {
  checkCollections(data);
  if (data.version !== 1 && data.version !== undefined) throw new Error('不是 v1 数据文件');
  const groupIds = checkGroups(data.groups, true);
  const usersById = checkUsers(data.users, groupIds, 1);
  checkSessions(data.sessions, usersById);
  checkCards(data.cards, groupIds, usersById);
}

function validateV2(data) {
  checkCollections(data);
  if (data.version !== 2) throw new Error('数据文件版本必须是 2');
  const groupIds = checkGroups(data.groups, false);
  const usersById = checkUsers(data.users, groupIds, 2);
  checkSessions(data.sessions, usersById);
  checkCards(data.cards, groupIds, usersById);
}

function validateV3(data) {
  checkCollections(data);
  if (data.version !== 3) throw new Error('数据文件版本必须是 3');
  const groupIds = checkGroups(data.groups, false);
  const usersById = checkUsers(data.users, groupIds, 3);
  checkSessions(data.sessions, usersById);
  checkCards(data.cards, groupIds, usersById);
  const usedCodes = checkInvitations(data.invitations, groupIds, usersById);
  if (data.users.some((user) => usedCodes.has(sha256(user.inviteCode)))) {
    throw new Error('有效邀请码与历史邀请码重复');
  }
}

function validateV4(data) {
  checkCollections(data);
  if (data.version !== 4) throw new Error('数据文件版本必须是 4');
  const groupIds = checkGroups(data.groups, false);
  const usersById = checkUsers(data.users, groupIds, 4);
  checkSessions(data.sessions, usersById);
  const cardsByKey = checkCards(data.cards, groupIds, usersById);
  const deletedGroupIds = new Set(data.groups.filter((group) => group.deletedAt).map((group) => group.id));
  const usedCodes = checkInvitations(data.invitations, groupIds, usersById, deletedGroupIds);
  checkUniversalInvites(data.universalInvites, groupIds, data.users, usedCodes);
  if (data.users.some((user) => usedCodes.has(sha256(user.inviteCode)))) {
    throw new Error('有效邀请码与历史邀请码重复');
  }
  checkIdempotency(data.idempotency, groupIds, usersById, cardsByKey);
  if (data.auditLog) checkAuditLog(data.auditLog);
  if (data.smsLog !== undefined && (!Array.isArray(data.smsLog) || data.smsLog.length > 8000 || !data.smsLog.every(isValidSmsLogEntry))) {
    throw new Error('短信安全计数记录无效');
  }
  if (data.smsChallenges !== undefined && (!Array.isArray(data.smsChallenges) || data.smsChallenges.length > 2500 || !data.smsChallenges.every(isValidSmsChallenge))) {
    throw new Error('短信验证挑战记录无效');
  }
  if (data.cardCounters !== undefined) {
    if (!isObject(data.cardCounters) || Object.keys(data.cardCounters).length > 10_000 ||
        !Object.entries(data.cardCounters).every(([key, count]) =>
          key.length <= 110 && /^(?:d|m):(?:u|g):[A-Za-z0-9-]{1,64}:(?:\d{4}-\d{2}-\d{2}|\d{6,10})$/.test(key) &&
          Number.isInteger(count) && count >= 0 && count <= 1_000_000)) {
      throw new Error('贺卡配额计数器无效');
    }
  }
}

function checkMigrationNameConflicts(data) {
  const names = new Map();
  const groupsById = new Map(data.groups.map((group) => [group.id, group]));
  for (const user of data.users) {
    const key = normalizeName(user.name);
    if (!names.has(key)) names.set(key, []);
    names.get(key).push(user);
  }
  const conflicts = [];
  for (const users of names.values()) {
    if (new Set(users.map((user) => user.groupId)).size < 2) continue;
    for (const user of users) {
      const group = groupsById.get(user.groupId);
      conflicts.push(`用户ID=${JSON.stringify(user.id)}，姓名=${JSON.stringify(user.name)}，组=${JSON.stringify(group?.name || user.groupId)}（组ID=${JSON.stringify(user.groupId)}）`);
    }
  }
  if (conflicts.length) throw new Error(`迁移前发现跨组同名冲突，请先在旧版本中改名或合并：\n${conflicts.map((line) => `- ${line}`).join('\n')}`);
}

function migrateV3Data(data) {
  validateV3(data);
  const migrated = { ...structuredClone(data), version: 4, universalInvites: [], idempotency: [], auditLog: [] };
  const now = Date.now();
  for (const user of migrated.users) {
    user.kdf = { ...(user.kdf || LEGACY_KDF) };
    user.inviteCreatedAt = now;
    user.inviteExpiresAt = now + INVITE_TTL_MS;
  }
  for (const card of migrated.cards) {
    if (!hasOwn(card, 'clientId')) continue;
    migrated.idempotency.push({
      groupId: card.groupId,
      userId: card.userId,
      clientId: card.clientId,
      requestHash: '',
      card: structuredClone(card),
      createdAt: card.createdAt,
    });
  }
  pruneDraftSessions(migrated);
  pruneIdempotency(migrated);
  sortCards(migrated.cards);
  validateV4(migrated);
  return migrated;
}

function migrateV2Data(data) {
  validateV2(data);
  checkMigrationNameConflicts(data);
  const migrated = { ...structuredClone(data), version: 3, invitations: [] };
  for (const user of migrated.users) user.inviteCode = generateInviteCode(migrated.users);
  return migrateV3Data(migrated);
}

function migrateV1Data(data) {
  validateV1(data);
  checkMigrationNameConflicts(data);
  const groupsById = new Map(data.groups.map((group) => [group.id, group]));
  const migrated = {
    version: 2,
    groups: data.groups.map((group) => ({
      id: group.id,
      normalizedName: group.normalizedName,
      name: group.name,
      createdAt: group.createdAt,
    })),
    users: data.users.map((user) => {
      const group = groupsById.get(user.groupId);
      return {
        id: user.id,
        groupId: user.groupId,
        name: user.name,
        normalizedName: normalizeName(user.name),
        salt: group.salt,
        keyHash: group.keyHash,
        createdAt: user.createdAt,
      };
    }),
    sessions: data.sessions.map((session) => ({ ...session })),
    cards: data.cards.map((card) => structuredClone(card)),
  };
  return migrateV2Data(migrated);
}

function migrateData(data) {
  if (data.version === 2) return migrateV2Data(data);
  if (data.version === 1 || data.version === undefined) return migrateV1Data(data);
  if (data.version === 3) return migrateV3Data(data);
  const loaded = structuredClone(data);
  if (!Array.isArray(loaded.universalInvites)) loaded.universalInvites = [];
  validateV4(loaded);
  if (!loaded.auditLog) loaded.auditLog = [];
  if (!Array.isArray(loaded.smsLog)) loaded.smsLog = [];
  if (!Array.isArray(loaded.smsChallenges)) loaded.smsChallenges = [];
  if (!isObject(loaded.cardCounters)) loaded.cardCounters = {};
  pruneCardCounters(loaded);
  pruneSmsLog(loaded);
  pruneDraftSessions(loaded);
  pruneIdempotency(loaded);
  sortCards(loaded.cards);
  return loaded;
}

function storeError(message, status, code) {
  return Object.assign(new Error(message), { status, code, expose: true });
}

function abortError() {
  return Object.assign(new Error('操作已取消'), { name: 'AbortError', code: 'ABORT_ERR' });
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError();
}

function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function completeRuntimeState(draft, previous) {
  if (!Array.isArray(draft.universalInvites)) draft.universalInvites = [];
  if (!draft.auditLog) draft.auditLog = [];
  if (!Array.isArray(draft.smsChallenges)) draft.smsChallenges = [];
  pruneCardCounters(draft);
  pruneSmsLog(draft);
  const previousUsers = new Map(previous.users.map((user) => [user.id, user]));
  const now = Date.now();
  for (const user of draft.users) {
    const old = previousUsers.get(user.id);
    if (!hasOwn(user, 'kdf')) user.kdf = { ...(old?.kdf || CURRENT_KDF) };
    if (old && (old.salt !== user.salt || old.keyHash !== user.keyHash) && isDeepStrictEqual(old.kdf, user.kdf)) {
      user.kdf = { ...CURRENT_KDF };
    }
    user.memberships = [...new Set([user.groupId, ...(user.memberships || [])])];
    const groupInvites = user.groupInvites || (user.groupInvites = []);
    for (const groupId of user.memberships) {
      if (groupId === user.groupId || groupInvites.some((invite) => invite.groupId === groupId)) continue;
      groupInvites.push({ groupId, code: generateInviteCode(draft.users, draft.invitations, draft.universalInvites), createdAt: now, expiresAt: now + INVITE_TTL_MS });
    }
    if (user.totpPending && now - user.totpPending.createdAt > 10 * 60 * 1000) delete user.totpPending;
    if (user.phoneHash) {
      if (!isValidTimestamp(user.phoneBoundAt)) user.phoneBoundAt = user.createdAt;
      if (typeof user.phoneBindingId !== 'string' || !user.phoneBindingId) user.phoneBindingId = randomUUID();
      if (!Array.isArray(user.phoneHistory)) user.phoneHistory = [];
    }
    if (old && old.inviteCode !== user.inviteCode) {
      user.inviteCreatedAt = now;
      user.inviteExpiresAt = now + INVITE_TTL_MS;
    } else {
      if (!isValidTimestamp(user.inviteCreatedAt)) user.inviteCreatedAt = old?.inviteCreatedAt || now;
      if (!isValidTimestamp(user.inviteExpiresAt)) user.inviteExpiresAt = user.inviteCreatedAt + INVITE_TTL_MS;
    }
  }
  const used = new Set(draft.invitations.map((item) => item.codeHash));
  for (const user of draft.users) {
    if (!used.has(sha256(user.inviteCode))) continue;
    user.inviteCode = generateInviteCode(draft.users, draft.invitations, draft.universalInvites);
    user.inviteCreatedAt = now;
    user.inviteExpiresAt = now + INVITE_TTL_MS;
  }
  for (const card of [...draft.cards, ...draft.idempotency.map((record) => record.card)]) {
    if (card.authorAccount || !card.userId) continue;
    const author = previous.users.find((user) => user.id === card.userId);
    if (author) card.authorAccount = { id: author.id, name: author.name };
  }
  const previousCardKeys = new Set(previous.cards.filter((card) => hasOwn(card, 'clientId'))
    .map((card) => JSON.stringify([card.groupId, card.userId, card.clientId])));
  const keys = new Set(draft.idempotency.map((record) => JSON.stringify([record.groupId, record.userId, record.clientId])));
  for (const card of draft.cards) {
    if (!hasOwn(card, 'clientId')) continue;
    const key = JSON.stringify([card.groupId, card.userId, card.clientId]);
    if (keys.has(key) || previousCardKeys.has(key)) continue;
    draft.idempotency.push({
      groupId: card.groupId,
      userId: card.userId,
      clientId: card.clientId,
      requestHash: '',
      card: structuredClone(card),
      createdAt: card.createdAt,
    });
    keys.add(key);
  }
  return pruneHotCollections(draft);
}

export class Store {
  constructor(filePath = resolveDataFile(), { maxQueue = DEFAULT_MAX_QUEUE } = {}) {
    if (!Number.isInteger(maxQueue) || maxQueue < 1) throw new TypeError('maxQueue 必须是正整数');
    this.filePath = path.resolve(filePath);
    this.cardsArchivePath = path.join(path.dirname(this.filePath), 'archive-cards.ndjson');
    this.auditArchivePath = path.join(path.dirname(this.filePath), 'archive-audit.ndjson');
    this.state = emptyState();
    this.queue = Promise.resolve();
    this.maxQueue = maxQueue;
    this.tasks = [];
    this.pending = 0;
    this.active = false;
    this.readOnly = false;
    this.initialized = false;
    this.closing = false;
    this.closePromise = null;
    this.diskDigest = undefined;
    this.lockToken = null;
  }

  get lockPath() {
    return `${this.filePath}.lock`;
  }

  async acquireLock() {
    if (heldLocks.has(this.filePath)) throw storeError('同一数据文件已由另一个 Store 实例锁定', 409, 'STORE_LOCKED');
    const token = randomUUID();
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let handle;
      try {
        handle = await open(this.lockPath, 'wx', 0o600);
        heldLocks.add(this.filePath);
        this.lockToken = token;
        await handle.writeFile(JSON.stringify({ pid: process.pid, token, createdAt: new Date().toISOString() }));
        await handle.sync();
        return;
      } catch (error) {
        if (error.code !== 'EEXIST') {
          if (handle) {
            heldLocks.delete(this.filePath);
            this.lockToken = null;
            await unlink(this.lockPath).catch(() => {});
          }
          throw error;
        }
        const stale = await this.isStaleLock();
        if (!stale) throw storeError(`数据文件正在被其他进程使用：${this.filePath}`, 409, 'STORE_LOCKED');
        await unlink(this.lockPath);
      } finally {
        await handle?.close().catch(() => {});
      }
    }
    throw storeError('无法取得数据文件独占锁', 409, 'STORE_LOCKED');
  }

  async isStaleLock() {
    let raw;
    let info;
    try {
      raw = await readFile(this.lockPath, 'utf8');
      info = await stat(this.lockPath);
    } catch {
      return false;
    }
    let record;
    try {
      record = JSON.parse(raw);
    } catch {
      record = null;
    }
    const createdAt = record ? new Date(record.createdAt).getTime() : NaN;
    const wellFormed = isObject(record) && typeof record.token === 'string' && record.token.length > 0 &&
      Number.isInteger(record.pid) && record.pid > 0 && Number.isFinite(createdAt);
    if (wellFormed && !processAlive(record.pid)) return true;
    const timestamp = Number.isFinite(createdAt) ? createdAt : info.mtimeMs;
    if (!Number.isFinite(timestamp) || Date.now() - timestamp <= LOCK_STALE_MS) return false;
    return !processAlive(record?.pid);
  }

  async releaseLock() {
    if (!this.lockToken) return;
    const token = this.lockToken;
    this.lockToken = null;
    heldLocks.delete(this.filePath);
    try {
      const raw = await readFile(this.lockPath, 'utf8');
      if (JSON.parse(raw).token === token) await unlink(this.lockPath);
    } catch (error) {
      if (error.code !== 'ENOENT' && error.name !== 'SyntaxError') throw error;
    }
  }

  async cleanupTmpFiles() {
    const base = path.basename(this.filePath);
    const now = Date.now();
    let entries;
    try {
      entries = await readdir(path.dirname(this.filePath), { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      if (!entry.name.startsWith(`${base}.`) || !entry.name.endsWith('.tmp')) continue;
      const filePath = path.join(path.dirname(this.filePath), entry.name);
      try {
        const info = await stat(filePath);
        if (now - info.mtimeMs > TMP_STALE_MS) await unlink(filePath);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  }

  async init({ readOnly = false } = {}) {
    if (this.initialized) return;
    this.readOnly = readOnly;
    if (!readOnly) {
      await mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
      await chmod(path.dirname(this.filePath), 0o700);
      await this.acquireLock();
    }
    try {
      if (!readOnly) await this.cleanupTmpFiles();
      let raw;
      try {
        raw = await readFile(this.filePath);
      } catch (error) {
        if (error.code !== 'ENOENT') throw new Error(`无法读取数据文件 ${this.filePath}：${error.message}`);
        this.diskDigest = null;
        if (!readOnly) await this.persist(this.state);
        this.initialized = true;
        return;
      }
      this.diskDigest = sha256(raw);
      if (!readOnly) await chmod(this.filePath, 0o600);

      let data;
      try {
        data = JSON.parse(raw.toString('utf8'));
      } catch {
        throw new Error(`数据文件已损坏（非法 JSON），未做任何修改：${this.filePath}`);
      }
      if (readOnly) {
        try {
          if (data?.version !== 4) throw new Error(`只读模式不会迁移 v${data?.version || 1} 数据；请先通过写命令完成升级`);
          validateV4(data);
          this.state = structuredClone(data);
          this.initialized = true;
        } catch (error) {
          throw new Error(`只读数据加载失败，未修改文件内容（${this.filePath}）：${error.message}`);
        }
        return;
      }
      let migrated;
      try {
        migrated = migrateData(data);
      } catch (error) {
        throw new Error(`v${data?.version || 1} 数据加载或迁移校验失败，未修改文件内容（${this.filePath}）：${error.message}`);
      }
      this.state = migrated;
      if (!isDeepStrictEqual(data, migrated)) await this.persist(this.state);
      this.initialized = true;
    } catch (error) {
      if (!readOnly) await this.releaseLock().catch(() => {});
      throw error;
    }
  }

  async currentDiskDigest() {
    try {
      return sha256(await readFile(this.filePath));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  async persist(state) {
    if (this.readOnly) throw storeError('只读 Store 不能写入数据文件', 409, 'STORE_READ_ONLY');
    if (!this.lockToken) throw storeError('数据文件尚未取得写锁', 409, 'STORE_NOT_INITIALIZED');
    if (this.diskDigest !== await this.currentDiskDigest()) {
      throw storeError('数据文件已被外部修改，已拒绝旧快照覆盖；请重新初始化 Store', 409, 'STORE_STALE');
    }
    const serialized = JSON.stringify(state, null, 2);
    const directory = path.dirname(this.filePath);
    const tmpPath = path.join(directory, `${path.basename(this.filePath)}.${randomBytes(16).toString('hex')}.tmp`);
    let handle;
    let renamed = false;
    try {
      handle = await open(tmpPath, 'wx', 0o600);
      await handle.writeFile(serialized, 'utf8');
      await handle.sync();
      await handle.close();
      handle = null;
      await rename(tmpPath, this.filePath);
      renamed = true;
      this.diskDigest = sha256(serialized);
      const directoryHandle = await open(directory, 'r');
      try {
        await directoryHandle.sync();
      } finally {
        await directoryHandle.close();
      }
      await chmod(this.filePath, 0o600);
    } finally {
      await handle?.close().catch(() => {});
      if (!renamed) await unlink(tmpPath).catch(() => {});
    }
  }

  mutate(fn, options = {}) {
    const signal = options?.signal || (typeof options?.aborted === 'boolean' ? options : null);
    if (this.readOnly) return Promise.reject(storeError('只读 Store 不能执行写事务', 409, 'STORE_READ_ONLY'));
    if (!this.initialized || this.closing) return Promise.reject(storeError('Store 未初始化或正在关闭', 409, 'STORE_CLOSED'));
    if (signal?.aborted) return Promise.reject(abortError());
    if (this.pending >= this.maxQueue) return Promise.reject(storeError('存储队列繁忙，请稍后重试', 503, 'STORE_BUSY'));

    if (this.pending === 0) {
      let resolveIdle;
      this.queue = new Promise((resolve) => { resolveIdle = resolve; });
      this.resolveIdle = resolveIdle;
    }
    this.pending += 1;
    return new Promise((resolve, reject) => {
      const task = { fn, signal, resolve, reject, started: false };
      task.onAbort = () => {
        if (task.started) return;
        const index = this.tasks.indexOf(task);
        if (index !== -1) this.tasks.splice(index, 1);
        this.finishTask();
        reject(abortError());
      };
      signal?.addEventListener('abort', task.onAbort, { once: true });
      this.tasks.push(task);
      this.pump();
    });
  }

  pump() {
    if (this.active || this.tasks.length === 0) return;
    const task = this.tasks.shift();
    task.started = true;
    this.active = true;
    this.runMutation(task).then(task.resolve, task.reject).finally(() => {
      task.signal?.removeEventListener('abort', task.onAbort);
      this.active = false;
      this.finishTask();
      this.pump();
    });
  }

  finishTask() {
    this.pending -= 1;
    if (this.pending === 0) {
      this.resolveIdle?.();
      this.resolveIdle = null;
    }
  }

  async runMutation({ fn, signal }) {
    throwIfAborted(signal);
    const draft = structuredClone(this.state);
    pruneDraftSessions(draft);
    pruneIdempotency(draft);
    const result = await fn(draft, signal);
    throwIfAborted(signal);
    const { evictedCards, evictedAudit } = completeRuntimeState(draft, this.state);
    pruneDraftSessions(draft);
    pruneIdempotency(draft);
    validateV4(draft);
    if (isDeepStrictEqual(draft, this.state)) return result;
    throwIfAborted(signal);
    if (!this.readOnly) await this.appendLocalArchive(evictedCards, evictedAudit);
    await this.persist(draft);
    this.state = draft;
    return result;
  }

  async appendLocalArchive(evictedCards, evictedAudit) {
    for (const [filePath, items] of [[this.cardsArchivePath, evictedCards], [this.auditArchivePath, evictedAudit]]) {
      if (!items?.length) continue;
      const text = `${items.map((item) => JSON.stringify(item)).join('\n')}\n`;
      await appendFile(filePath, text, { encoding: 'utf8', mode: 0o600 });
    }
  }

  async readLocalArchiveMap(type) {
    const filePath = type === 'cards' ? this.cardsArchivePath : this.auditArchivePath;
    let text;
    try {
      text = await readFile(filePath, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return new Map();
      throw error;
    }
    const map = new Map();
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try {
        const item = JSON.parse(line);
        if (isObject(item) && typeof item.id === 'string' && item.id) map.set(item.id, item);
      } catch {}
    }
    return map;
  }

  async readArchive({ type, groupId, cursor = '', limit = 50 }) {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 50)));
    const map = await this.readLocalArchiveMap(type);
    const allRows = [...map.values()].filter((item) => item.groupId === groupId).map((item) => ({
      id: item.id,
      sortKey: type === 'cards' ? item.createdAt : item.at,
      item,
    })).sort((a, b) => b.sortKey.localeCompare(a.sortKey) || b.id.localeCompare(a.id));
    let rows = allRows;
    if (cursor) {
      const sep = cursor.lastIndexOf('|');
      const cursorTs = sep > 0 ? cursor.slice(0, sep) : '';
      const cursorId = sep > 0 ? cursor.slice(sep + 1) : '';
      rows = rows.filter((row) => row.sortKey < cursorTs || (row.sortKey === cursorTs && row.id < cursorId));
    }
    const page = rows.slice(0, safeLimit);
    const nextCursor = page.length === safeLimit && rows.length > safeLimit
      ? `${page[page.length - 1].sortKey}|${page[page.length - 1].id}` : null;
    return { records: page.map((row) => row.item), nextCursor, total: allRows.length };
  }

  async archiveCounts(groupId) {
    const [cards, audit] = await Promise.all([this.readLocalArchiveMap('cards'), this.readLocalArchiveMap('audit')]);
    let cardCount = 0;
    let auditCount = 0;
    for (const item of cards.values()) if (item.groupId === groupId) cardCount += 1;
    for (const item of audit.values()) if (item.groupId === groupId) auditCount += 1;
    return { cards: cardCount, audit: auditCount };
  }

  pruneExpiredSessions() {
    if (this.readOnly || this.closing || !this.state.sessions.some((session) => session.expiresAt <= Date.now())) {
      return Promise.resolve();
    }
    return this.mutate((draft) => {
      pruneDraftSessions(draft);
      return null;
    });
  }

  waitForIdle() {
    return this.queue;
  }

  close() {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    this.closePromise = (async () => {
      await this.waitForIdle();
      if (!this.readOnly) await this.releaseLock();
      this.initialized = false;
    })();
    return this.closePromise;
  }
}


const MYSQL_LOCK_NAME = 'bridge_post_state_v4';

export class MySqlStore extends Store {
  constructor({ host, port = 3306, user, password, database, maxQueue = DEFAULT_MAX_QUEUE } = {}) {
    super(resolveDataFile(), { maxQueue });
    if (![host, user, database].every((value) => typeof value === 'string' && value.trim()) ||
        typeof password !== 'string' || !password || !Number.isInteger(Number(port)) || Number(port) < 1 || Number(port) > 65535) {
      throw new TypeError('MySQL 连接配置不完整或无效');
    }
    this.pool = mysql.createPool({
      host: host.trim(),
      port: Number(port),
      user: user.trim(),
      password,
      database: database.trim(),
      connectionLimit: 4,
      maxIdle: 2,
      idleTimeout: 60_000,
      queueLimit: 32,
      connectTimeout: 5000,
      enableKeepAlive: true,
      charset: 'utf8mb4',
    });
    this.backend = 'mysql';
    this.revision = undefined;
  }

  async readState(executor, migrate = true) {
    const [rows] = await executor.execute('SELECT revision, payload FROM bridge_state WHERE id = 1');
    if (rows.length !== 1) throw storeError('MySQL 数据快照不存在', 409, 'STORE_NOT_INITIALIZED');
    const raw = typeof rows[0].payload === 'string' ? JSON.parse(rows[0].payload) : structuredClone(rows[0].payload);
    if (migrate) return { raw, state: migrateData(raw), revision: Number(rows[0].revision) };
    validateV4(raw);
    return { raw, state: structuredClone(raw), revision: Number(rows[0].revision) };
  }

  async init({ readOnly = false } = {}) {
    if (this.initialized) return;
    this.readOnly = readOnly;
    try {
      if (!readOnly) {
        await this.pool.query(`CREATE TABLE IF NOT EXISTS bridge_state (
          id TINYINT UNSIGNED NOT NULL PRIMARY KEY,
          revision BIGINT UNSIGNED NOT NULL,
          payload JSON NOT NULL
        ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4`);
        await this.pool.execute(
          'INSERT IGNORE INTO bridge_state (id, revision, payload) VALUES (1, 0, ?)',
          [JSON.stringify(emptyState())],
        );
        await this.pool.query(`CREATE TABLE IF NOT EXISTS bridge_card_archive (
          id VARCHAR(64) NOT NULL PRIMARY KEY,
          group_id VARCHAR(64) NOT NULL,
          created_at VARCHAR(32) NOT NULL,
          payload JSON NOT NULL,
          KEY idx_group_created (group_id, created_at)
        ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4`);
        await this.pool.query(`CREATE TABLE IF NOT EXISTS bridge_audit_archive (
          id VARCHAR(64) NOT NULL PRIMARY KEY,
          group_id VARCHAR(64) NULL,
          at VARCHAR(32) NOT NULL,
          payload JSON NOT NULL,
          KEY idx_group_at (group_id, at)
        ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4`);
        await this.pool.query(`CREATE TABLE IF NOT EXISTS bridge_rate_windows (
          bucket_key VARCHAR(190) NOT NULL PRIMARY KEY,
          window_start BIGINT NOT NULL,
          hits INT UNSIGNED NOT NULL,
          KEY idx_window_start (window_start)
        ) ENGINE = InnoDB DEFAULT CHARSET = utf8mb4`);
      }
      this.initialized = true;
      await this.refresh();
    } catch (error) {
      this.closing = true;
      this.initialized = false;
      await this.waitForIdle();
      await this.pool.end().catch(() => {});
      throw error;
    }
  }

  async refresh() {
    if (this.readOnly) {
      const { state } = await this.readState(this.pool, false);
      this.state = state;
      this.revision = null;
      return;
    }
    const [head] = await this.pool.execute('SELECT revision FROM bridge_state WHERE id = 1');
    if (head.length !== 1) throw storeError('MySQL 数据快照不存在', 409, 'STORE_NOT_INITIALIZED');
    const headRevision = Number(head[0].revision);
    if (this.state && this.revision === headRevision) return;
    const { state, revision } = await this.readState(this.pool);
    if (this.revision !== undefined && revision < this.revision) return;
    this.state = state;
    this.revision = revision;
  }

  async rateHit(key, limit, windowMs) {
    const now = Date.now();
    const connection = await this.pool.getConnection();
    try {
      await connection.beginTransaction();
      const [rows] = await connection.execute(
        'SELECT window_start, hits FROM bridge_rate_windows WHERE bucket_key = ? FOR UPDATE',
        [key],
      );
      let windowStart = now;
      let hits = 1;
      if (rows.length && Number(rows[0].window_start) <= now && now - Number(rows[0].window_start) < windowMs) {
        windowStart = Number(rows[0].window_start);
        hits = Number(rows[0].hits) + 1;
      }
      if (hits > limit) {
        await connection.rollback();
        return Math.max(1, Math.ceil((windowStart + windowMs - now) / 1000));
      }
      await connection.execute(
        'INSERT INTO bridge_rate_windows (bucket_key, window_start, hits) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE window_start = VALUES(window_start), hits = VALUES(hits)',
        [key, windowStart, hits],
      );
      await connection.commit();
      if (Math.random() < 0.01) {
        await this.pool.query('DELETE FROM bridge_rate_windows WHERE window_start < ?', [now - 3600_000]).catch(() => {});
      }
      return 0;
    } catch (error) {
      await connection.rollback().catch(() => {});
      throw storeError(`限流计数存储不可用：${error.message}`, 503, 'STORE_BUSY');
    } finally {
      connection.release();
    }
  }

  async runMutation({ fn, signal }) {
    const connection = await this.pool.getConnection();
    let locked = false;
    let transaction = false;
    try {
      const [lockRows] = await connection.query('SELECT GET_LOCK(?, 10) AS acquired', [MYSQL_LOCK_NAME]);
      if (Number(lockRows[0]?.acquired) !== 1) throw storeError('MySQL 写锁繁忙，请稍后重试', 503, 'STORE_BUSY');
      locked = true;
      const { raw, state: latest, revision } = await this.readState(connection);
      throwIfAborted(signal);
      const draft = structuredClone(latest);
      pruneDraftSessions(draft);
      pruneIdempotency(draft);
      const result = await fn(draft, signal);
      throwIfAborted(signal);
      const { evictedCards, evictedAudit } = completeRuntimeState(draft, latest);
      pruneDraftSessions(draft);
      pruneIdempotency(draft);
      validateV4(draft);
      const changed = !isDeepStrictEqual(raw, latest) || !isDeepStrictEqual(draft, latest);
      if (!changed) {
        this.state = latest;
        this.revision = revision;
        return result;
      }
      await connection.beginTransaction();
      transaction = true;
      const [update] = await connection.execute(
        'UPDATE bridge_state SET revision = revision + 1, payload = ? WHERE id = 1 AND revision = ?',
        [JSON.stringify(draft), revision],
      );
      if (update.affectedRows !== 1) throw storeError('MySQL 数据已被其他实例更新，请重试', 409, 'STORE_STALE');
      if (evictedCards.length) {
        await connection.query('INSERT IGNORE INTO bridge_card_archive (id, group_id, created_at, payload) VALUES ?', [
          evictedCards.map((card) => [card.id, card.groupId, card.createdAt, JSON.stringify(card)]),
        ]);
      }
      if (evictedAudit.length) {
        await connection.query('INSERT IGNORE INTO bridge_audit_archive (id, group_id, at, payload) VALUES ?', [
          evictedAudit.map((item) => [item.id, item.groupId || null, item.at, JSON.stringify(item)]),
        ]);
      }
      await connection.commit();
      transaction = false;
      this.state = draft;
      this.revision = revision + 1;
      return result;
    } catch (error) {
      if (transaction) await connection.rollback().catch(() => {});
      throw error;
    } finally {
      if (locked) await connection.query('SELECT RELEASE_LOCK(?)', [MYSQL_LOCK_NAME]).catch(() => {});
      connection.release();
    }
  }

  async readArchive({ type, groupId, cursor = '', limit = 50 }) {
    const safeLimit = Math.max(1, Math.min(100, Math.floor(Number(limit) || 50)));
    const table = type === 'cards' ? 'bridge_card_archive' : 'bridge_audit_archive';
    const col = type === 'cards' ? 'created_at' : 'at';
    let cursorTs = '';
    let cursorId = '';
    if (cursor) {
      const sep = cursor.lastIndexOf('|');
      cursorTs = sep > 0 ? cursor.slice(0, sep) : '';
      cursorId = sep > 0 ? cursor.slice(sep + 1) : '';
    }
    const where = cursorTs ? `WHERE group_id = ? AND (${col} < ? OR (${col} = ? AND id < ?))` : 'WHERE group_id = ?';
    const params = cursorTs ? [groupId, cursorTs, cursorTs, cursorId] : [groupId];
    const [rows] = await this.pool.execute(
      `SELECT id, ${col} AS sortKey, payload FROM ${table} ${where} ORDER BY ${col} DESC, id DESC LIMIT ${safeLimit}`,
      params,
    );
    const [countRows] = await this.pool.execute(`SELECT COUNT(*) AS c FROM ${table} WHERE group_id = ?`, [groupId]);
    const records = rows.map((row) => (typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload));
    const nextCursor = rows.length === safeLimit ? `${rows[rows.length - 1].sortKey}|${rows[rows.length - 1].id}` : null;
    return { records, nextCursor, total: Number(countRows[0]?.c || 0) };
  }

  async archiveCounts(groupId) {
    const [[cardRows], [auditRows]] = await Promise.all([
      this.pool.execute('SELECT COUNT(*) AS c FROM bridge_card_archive WHERE group_id = ?', [groupId]),
      this.pool.execute('SELECT COUNT(*) AS c FROM bridge_audit_archive WHERE group_id = ?', [groupId]),
    ]);
    return { cards: Number(cardRows[0]?.c || 0), audit: Number(auditRows[0]?.c || 0) };
  }

  async importState(state) {
    validateV4(state);
    return this.mutate((draft) => {
      if (['groups', 'users', 'sessions', 'cards', 'invitations', 'universalInvites', 'idempotency', 'auditLog'].some((key) => draft[key].length)) {
        throw storeError('目标 MySQL 数据库不是空库，已拒绝覆盖', 409, 'STORE_NOT_EMPTY');
      }
      for (const key of ['groups', 'users', 'sessions', 'cards', 'invitations', 'universalInvites', 'idempotency', 'auditLog']) {
        draft[key] = structuredClone(state[key] || []);
      }
      return {
        groups: draft.groups.length,
        users: draft.users.length,
        sessions: draft.sessions.length,
        cards: draft.cards.length,
        invitations: draft.invitations.length,
        universalInvites: draft.universalInvites.length,
        idempotency: draft.idempotency.length,
        auditLog: draft.auditLog.length,
      };
    });
  }

  close() {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    this.closePromise = (async () => {
      await this.waitForIdle();
      await this.pool.end();
      this.initialized = false;
    })();
    return this.closePromise;
  }
}

export function createConfiguredStore({ dataDir, maxQueue = DEFAULT_MAX_QUEUE } = {}) {
  if (!process.env.DB_HOST) return new Store(resolveDataFile(dataDir), { maxQueue });
  return new MySqlStore({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    maxQueue,
  });
}
