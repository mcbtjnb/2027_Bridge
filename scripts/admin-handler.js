import { randomBytes, randomUUID } from 'node:crypto';
import {
  MySqlStore,
  hashPassword,
  normalizeName,
  isValidDisplayName,
  generateInviteCode,
  formatInviteCode,
  INVITE_TTL_MS,
} from './server/store.js';
import { appendAudit } from './server/stateOps.js';

const OPS_ACTOR = { id: 'fc_ops', name: '运维脚本' };

const TEST_GROUP = '__bridge_test__';
const TEST_GROUP_PREFIX = '__bridge_test';

function config() {
  return {
    host: process.env.DB_HOST,
    port: process.env.DB_PORT || 3306,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
  };
}

async function seedTest(store, input) {
  const name = input.name || '__bridge_tester__';
  if (!isValidDisplayName(name)) throw new Error('测试用户名无效');
  const credentials = await hashPassword(input.password);
  return store.mutate((draft) => {
    const normalizedGroup = normalizeName(TEST_GROUP);
    if (draft.groups.some((group) => group.normalizedName === normalizedGroup)) throw new Error('测试组已存在');
    if (draft.users.some((user) => user.normalizedName === normalizeName(name))) throw new Error('测试用户名已存在');
    const now = Date.now();
    const group = { id: randomUUID(), name: TEST_GROUP, normalizedName: normalizedGroup, createdAt: now };
    const user = {
      id: randomUUID(),
      groupId: group.id,
      memberships: [group.id],
      name,
      normalizedName: normalizeName(name),
      salt: credentials.salt,
      keyHash: credentials.keyHash,
      kdf: credentials.kdf,
      inviteCode: generateInviteCode(draft.users, draft.invitations),
      inviteCreatedAt: now,
      inviteExpiresAt: now + INVITE_TTL_MS,
      createdAt: now,
    };
    draft.groups.push(group);
    draft.users.push(user);
    return { groupId: group.id, userId: user.id, inviteCode: user.inviteCode };
  });
}

async function cleanupTest(store) {
  return store.mutate((draft) => {
    const groups = draft.groups.filter((item) => item.normalizedName.startsWith(TEST_GROUP_PREFIX));
    if (!groups.length) return { removed: false, users: 0, cards: 0 };
    const groupIds = new Set(groups.map((group) => group.id));
    const userIds = new Set(draft.users.filter((user) => groupIds.has(user.groupId)).map((user) => user.id));
    const result = {
      removed: true,
      users: userIds.size,
      cards: draft.cards.filter((card) => groupIds.has(card.groupId)).length,
    };
    draft.groups = draft.groups.filter((item) => !groupIds.has(item.id));
    draft.users = draft.users.filter((user) => !groupIds.has(user.groupId));
    for (const user of draft.users) {
      if (!Array.isArray(user.memberships)) continue;
      user.memberships = user.memberships.filter((id) => !groupIds.has(id));
      user.groupInvites = (user.groupInvites || []).filter((invite) => !groupIds.has(invite.groupId));
      if (groupIds.has(user.groupId) && user.memberships.length) user.groupId = user.memberships[0];
    }
    draft.sessions = draft.sessions.filter((session) => !groupIds.has(session.groupId));
    draft.cards = draft.cards.filter((card) => !groupIds.has(card.groupId));
    draft.invitations = draft.invitations.filter((record) => !groupIds.has(record.groupId));
    draft.idempotency = draft.idempotency.filter((record) => !groupIds.has(record.groupId));
    draft.auditLog = (draft.auditLog || []).filter((record) => !groupIds.has(record.groupId));
    return result;
  });
}

async function createUser(store, input) {
  const name = input.name || '管理员';
  const groupName = input.group || '管理员的小组';
  if (!isValidDisplayName(name) || !isValidDisplayName(groupName)) throw new Error('用户名或分组名无效');
  const password = `Bp1!${randomBytes(21).toString('base64url')}`;
  const credentials = await hashPassword(password);
  const result = await store.mutate((draft) => {
    const normalizedGroup = normalizeName(groupName);
    if (draft.groups.some((group) => group.normalizedName === normalizedGroup)) throw new Error('分组已存在，请使用新的分组名');
    if (draft.users.some((user) => user.normalizedName === normalizeName(name))) throw new Error('用户名已存在，请使用新的用户名');
    const now = Date.now();
    const group = { id: randomUUID(), name: groupName, normalizedName: normalizedGroup, createdAt: now };
    const user = {
      id: randomUUID(),
      groupId: group.id,
      memberships: [group.id],
      name,
      normalizedName: normalizeName(name),
      salt: credentials.salt,
      keyHash: credentials.keyHash,
      kdf: credentials.kdf,
      inviteCode: generateInviteCode(draft.users, draft.invitations),
      inviteCreatedAt: now,
      inviteExpiresAt: now + INVITE_TTL_MS,
      createdAt: now,
    };
    draft.groups.push(group);
    draft.users.push(user);
    appendAudit(draft, 'user_add', OPS_ACTOR, { group, target: user });
    return {
      name: user.name,
      group: group.name,
      password,
      inviteCode: formatInviteCode(user.inviteCode),
      inviteExpiresAt: new Date(user.inviteExpiresAt).toISOString(),
    };
  });
  return result;
}

async function grantAdmin(store, input) {
  const name = input.name || '管理员';
  return store.mutate((draft) => {
    const user = draft.users.find((item) => item.normalizedName === normalizeName(name));
    if (!user) throw new Error('未找到该用户');
    user.role = 'admin';
    appendAudit(draft, 'role_grant', OPS_ACTOR, { group: draft.groups.find((g) => g.id === user.groupId), target: user });
    return { name: user.name, role: user.role };
  });
}

export async function handler(event) {
  let store;
  try {
    const input = JSON.parse(Buffer.isBuffer(event) ? event.toString('utf8') : String(event));
    store = new MySqlStore(config());
    await store.init();
    let result;
    if (input.action === 'seed-test') result = await seedTest(store, input);
    else if (input.action === 'cleanup-test') result = await cleanupTest(store);
    else if (input.action === 'create-user') result = await createUser(store, input);
    else if (input.action === 'grant-admin') result = await grantAdmin(store, input);
    else if (input.action === 'migrate') result = await store.importState(input.state);
    else throw new Error('未知管理操作');
    return { ok: true, result };
  } catch (error) {
    return { ok: false, error: String(error?.message || error) };
  } finally {
    if (store) await store.close();
  }
}
