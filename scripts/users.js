import { randomUUID } from 'node:crypto';
import { TextDecoder } from 'node:util';
import {
  createConfiguredStore,
  hashPassword,
  normalizeName,
  passwordStrengthError,
  isValidDisplayName,
  normalizeInviteCode,
  isValidInviteCode,
  generateInviteCode,
  sha256,
  INVITE_TTL_MS,
} from '../server/store.js';
import { appendAudit, invalidateChallenges } from '../server/stateOps.js';

const CLI_ACTOR = { id: 'cli', name: 'CLI运维' };

const MAX_SECRET_LINE_BYTES = 1024;
const MAX_SECRET_TOTAL_BYTES = 4096;
const USAGE = `用户管理（list/trace 可在线只读执行；写命令要求服务已停止）：
  npm run users -- list
  npm run users -- add --name "用户名" --group "分组"
  npm run users -- password --name "用户名" --group "分组"
  npm run users -- remove --name "用户名" --group "分组"
  npm run users -- trace
说明：
  - 支持 DATA_DIR 指定数据目录；相对路径固定以 bridge/ 为基准，默认 bridge/data/river-post.json。
  - add/password 的密码和 trace 的邀请码只从隐藏 TTY 或 stdin 读取，不接受 --password、--code 或其值形式。
  - 密码自动化输入为两行（新密码、确认密码）；邀请码自动化输入为一行。单行最多 1024 字节，总计最多 4096 字节。
  - 新密码须为 8–64 位，并包含大写字母、小写字母和数字；建议包含特殊符号，不会自动 NFC 规范化。
  - password 逐用户重置密码并撤销该用户全部会话、作废其未完成的短信挑战并写入审计，可用于解除 v1 迁移继承的共享旧密码。
  - add/password/remove 等 CLI 写操作均写入操作审计（操作者标记为 CLI运维），remove 保留贺卡 authorAccount 署名快照并作废相关短信挑战。
  - 所有结果均输出 JSONL；list 含 name/group/createdAt，trace 含邀请关系快照，成员移除后仍可查询。
  - remove 删除用户、其会话和幂等记录并保留贺卡；新邀请码有效期为 30 天。
`;

const ALLOWED_FLAGS = {
  list: [],
  add: ['name', 'group'],
  password: ['name', 'group'],
  remove: ['name', 'group'],
  trace: [],
};
const WRITE_COMMANDS = new Set(['add', 'password', 'remove']);

const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);

function parseArgs(argv) {
  if (argv.length === 1 && ['--help', '-h', 'help'].includes(argv[0])) return { help: true };
  const command = argv[0];
  if (!hasOwn(ALLOWED_FLAGS, command)) throw new Error('未知命令，请使用 list、add、password、remove 或 trace');
  const allowed = ALLOWED_FLAGS[command];
  const options = {};
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--') || arg.length <= 2) throw new Error(`无法识别的参数：${arg}`);
    const eq = arg.indexOf('=');
    const flag = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    if (!allowed.includes(flag)) throw new Error(`命令 ${command} 不支持参数 --${flag}；秘密请通过隐藏输入或 stdin 提供`);
    if (hasOwn(options, flag)) throw new Error(`参数重复：--${flag}`);
    let value;
    if (eq !== -1) value = arg.slice(eq + 1);
    else {
      i += 1;
      if (i >= argv.length) throw new Error(`参数 --${flag} 缺少值`);
      value = argv[i];
    }
    options[flag] = value;
  }
  if (command !== 'list' && command !== 'trace') {
    for (const required of ['name', 'group']) {
      if (!hasOwn(options, required)) throw new Error(`缺少必填参数 --${required}`);
    }
  }
  return { command, options };
}

function validateFields(command, options) {
  if (command === 'list' || command === 'trace') return null;
  const name = options.name.trim();
  if (!isValidDisplayName(name)) throw new Error('用户名须为 1–20 字，且不能包含控制符、双向符、零宽字符或孤立代理项');
  const groupName = options.group.trim();
  if (groupName.length < 1 || groupName.length > 32) throw new Error('分组名称长度须为 1–32 字');
  return {
    name,
    normalizedName: normalizeName(name),
    groupName,
    normalizedGroup: normalizeName(groupName),
  };
}

function secretError(message) {
  return new Error(message);
}

function readHiddenTty(prompts) {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    const answers = [];
    let index = 0;
    let value = '';
    let totalBytes = 0;
    let skipLf = false;
    let settled = false;
    const wasRaw = input.isRaw;

    const cleanup = () => {
      input.off('data', onData);
      input.off('end', onEnd);
      input.off('error', onError);
      input.off('close', onEnd);
      for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.off(signal, onSignal);
      if (input.isRaw !== wasRaw) input.setRawMode(wasRaw);
      input.pause();
      input.unref?.();
    };
    const fail = (message) => {
      if (settled) return;
      settled = true;
      cleanup();
      process.stderr.write('\n');
      reject(secretError(message));
    };
    const onSignal = () => fail('输入被信号中断，终端模式已恢复');
    const onEnd = () => fail('秘密输入提前结束');
    const onError = () => fail('读取秘密输入失败');
    const onData = (chunk) => {
      totalBytes += Buffer.byteLength(chunk);
      if (totalBytes > MAX_SECRET_TOTAL_BYTES) {
        fail(`秘密输入总计不能超过 ${MAX_SECRET_TOTAL_BYTES} 字节`);
        return;
      }
      const text = chunk.replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '');
      for (const ch of text) {
        if (ch === '\n' && skipLf) {
          skipLf = false;
          continue;
        }
        skipLf = ch === '\r';
        if (ch === '\u0003') {
          fail('已取消秘密输入');
          return;
        }
        if (ch === '\r' || ch === '\n') {
          answers.push(value);
          value = '';
          index += 1;
          process.stderr.write('\n');
          if (index >= prompts.length) {
            settled = true;
            const result = answers.slice();
            cleanup();
            resolve(result);
            return;
          }
          process.stderr.write(prompts[index]);
        } else if (ch === '\u007f' || ch === '\b') {
          const chars = Array.from(value);
          chars.pop();
          value = chars.join('');
        } else if (ch.codePointAt(0) >= 32) {
          value += ch;
          if (Buffer.byteLength(value) > MAX_SECRET_LINE_BYTES) {
            fail(`每行秘密输入不能超过 ${MAX_SECRET_LINE_BYTES} 字节`);
            return;
          }
        }
      }
    };

    try {
      input.setEncoding('utf8');
      input.setRawMode(true);
    } catch {
      reject(secretError('无法切换终端隐藏输入模式'));
      return;
    }
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, onSignal);
    input.on('data', onData);
    input.on('end', onEnd);
    input.on('error', onError);
    input.on('close', onEnd);
    input.resume();
    process.stderr.write(prompts[0]);
  });
}

function readHiddenPiped(prompts) {
  return new Promise((resolve, reject) => {
    const input = process.stdin;
    const answers = [];
    let buffer = Buffer.alloc(0);
    let totalBytes = 0;
    let settled = false;
    const decoder = new TextDecoder('utf-8', { fatal: true });

    const cleanup = () => {
      input.off('data', onData);
      input.off('end', onEnd);
      input.off('error', onError);
      input.off('close', onEnd);
      for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.off(signal, onSignal);
      input.pause();
      input.unref?.();
    };
    const fail = (message) => {
      if (settled) return;
      settled = true;
      cleanup();
      process.stderr.write('\n');
      reject(secretError(message));
    };
    const acceptLine = (bytes) => {
      if (settled) return;
      if (bytes.length > MAX_SECRET_LINE_BYTES) {
        fail(`每行秘密输入不能超过 ${MAX_SECRET_LINE_BYTES} 字节`);
        return;
      }
      let line;
      try {
        line = decoder.decode(bytes);
      } catch {
        fail('秘密输入不是有效的 UTF-8');
        return;
      }
      if (line.endsWith('\r')) line = line.slice(0, -1);
      answers.push(line);
      process.stderr.write('\n');
      if (answers.length >= prompts.length) {
        settled = true;
        const result = answers.slice();
        cleanup();
        resolve(result);
      } else {
        process.stderr.write(prompts[answers.length]);
      }
    };
    const onData = (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_SECRET_TOTAL_BYTES) {
        fail(`秘密输入总计不能超过 ${MAX_SECRET_TOTAL_BYTES} 字节`);
        return;
      }
      buffer = Buffer.concat([buffer, chunk]);
      let pos;
      while (!settled && (pos = buffer.indexOf(10)) !== -1) {
        const line = buffer.subarray(0, pos);
        buffer = buffer.subarray(pos + 1);
        acceptLine(line);
      }
      if (!settled && buffer.length > MAX_SECRET_LINE_BYTES) fail(`每行秘密输入不能超过 ${MAX_SECRET_LINE_BYTES} 字节`);
    };
    const onEnd = () => {
      if (settled) return;
      if (buffer.length > 0) {
        const line = buffer;
        buffer = Buffer.alloc(0);
        acceptLine(line);
      }
      if (!settled) fail('输入结束，秘密行数不足');
    };
    const onError = () => fail('读取秘密输入失败');
    const onSignal = () => fail('输入被信号中断');

    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, onSignal);
    input.on('data', onData);
    input.on('end', onEnd);
    input.on('error', onError);
    input.on('close', onEnd);
    process.stderr.write(prompts[0]);
    input.resume();
  });
}

async function readSecrets(prompts) {
  return process.stdin.isTTY ? readHiddenTty(prompts) : readHiddenPiped(prompts);
}

async function askHiddenPassword() {
  const [first, second] = await readSecrets(['请设置密码（建议包含特殊符号，不回显）：', '请再次输入密码确认：']);
  if (first !== second) throw new Error('两次输入的密码不一致');
  const strengthError = passwordStrengthError(first);
  if (strengthError) throw new Error(strengthError);
  return first;
}

async function askInviteCode() {
  const [value] = await readSecrets(['请输入已使用邀请码（不回显）：']);
  const code = normalizeInviteCode(value);
  if (!isValidInviteCode(code)) throw new Error('邀请码格式不正确');
  return code;
}

function writeJsonLine(value) {
  process.stdout.write(`${JSON.stringify(value)}\n`);
}

function findUser(state, fields) {
  const group = state.groups.find((item) => item.normalizedName === fields.normalizedGroup);
  const user = group && state.users.find((item) =>
    item.groupId === group.id && item.normalizedName === fields.normalizedName);
  if (!user) throw new Error('未找到该分组下的该用户');
  return { group, user };
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.help) {
    process.stdout.write(USAGE);
    return;
  }
  const { command, options } = parsed;
  const fields = validateFields(command, options);
  const readOnly = !WRITE_COMMANDS.has(command);
  if (!readOnly) console.error('[users] 写命令要求先停止 Node 服务；检测到在线写锁时会拒绝操作。');

  const store = createConfiguredStore();
  await store.init({ readOnly });
  try {
    if (command === 'list') {
      const groupNames = new Map(store.state.groups.map((group) => [group.id, group.name]));
      for (const user of store.state.users) {
        writeJsonLine({ name: user.name, group: groupNames.get(user.groupId), createdAt: new Date(user.createdAt).toISOString() });
      }
      return;
    }

    if (command === 'trace') {
      const code = await askInviteCode();
      const record = store.state.invitations.find((item) => item.codeHash === sha256(code));
      if (!record) throw new Error('未找到该邀请码的使用记录');
      const group = store.state.groups.find((item) => item.id === record.groupId);
      const inviter = store.state.users.find((item) => item.id === record.inviterId);
      const invitee = store.state.users.find((item) => item.id === record.inviteeId);
      writeJsonLine({
        inviter: inviter?.name || record.inviterName,
        invitee: invitee?.name || record.inviteeName,
        group: group?.name || record.groupId,
        usedAt: new Date(record.usedAt).toISOString(),
        inviterRemoved: !inviter,
        inviteeRemoved: !invitee,
        ...(invitee && invitee.name !== record.inviteeName ? { registeredName: record.inviteeName } : {}),
      });
      return;
    }

    if (command === 'add') {
      if (store.state.users.some((user) => user.normalizedName === fields.normalizedName)) {
        throw new Error('用户名已存在');
      }
      const password = await askHiddenPassword();
      const credentials = await hashPassword(password);
      const result = await store.mutate((draft) => {
        let group = draft.groups.find((item) => item.normalizedName === fields.normalizedGroup);
        if (draft.users.some((user) => user.normalizedName === fields.normalizedName)) {
          throw new Error('用户名已存在');
        }
        if (!group) {
          group = {
            id: randomUUID(),
            normalizedName: fields.normalizedGroup,
            name: fields.groupName,
            createdAt: Date.now(),
          };
          draft.groups.push(group);
        }
        const now = Date.now();
        const user = {
          id: randomUUID(),
          groupId: group.id,
          memberships: [group.id],
          name: fields.name,
          normalizedName: fields.normalizedName,
          salt: credentials.salt,
          keyHash: credentials.keyHash,
          kdf: credentials.kdf,
          inviteCode: generateInviteCode(draft.users, draft.invitations),
          inviteCreatedAt: now,
          inviteExpiresAt: now + INVITE_TTL_MS,
          createdAt: now,
        };
        draft.users.push(user);
        appendAudit(draft, 'user_add', CLI_ACTOR, { group, target: user });
        return { name: user.name, groupName: group.name };
      });
      writeJsonLine({ added: true, name: result.name, group: result.groupName });
      return;
    }

    if (command === 'password') {
      const password = await askHiddenPassword();
      const credentials = await hashPassword(password);
      const result = await store.mutate((draft) => {
        const { user } = findUser(draft, fields);
        user.salt = credentials.salt;
        user.keyHash = credentials.keyHash;
        user.kdf = credentials.kdf;
        delete user.totpPending;
        draft.sessions = draft.sessions.filter((session) => session.userId !== user.id);
        invalidateChallenges(draft, (item) => item.userId === user.id || (user.phoneHash && item.phoneHash === user.phoneHash));
        appendAudit(draft, 'password_reset', CLI_ACTOR, { group: draft.groups.find((g) => g.id === user.groupId), target: user });
        return { name: user.name, id: user.id };
      });
      writeJsonLine({ passwordReset: true, name: result.name, sessionsRevoked: true });
      return;
    }

    const result = await store.mutate((draft) => {
      const { group, user } = findUser(draft, fields);
      draft.users = draft.users.filter((item) => item.id !== user.id);
      draft.sessions = draft.sessions.filter((session) => session.userId !== user.id);
      draft.idempotency = draft.idempotency.filter((record) => record.userId !== user.id);
      draft.cards = draft.cards.map((card) => {
        if (card.userId !== user.id) return card;
        const copy = { ...card };
        if (!copy.authorAccount) copy.authorAccount = { id: user.id, name: user.name };
        delete copy.userId;
        delete copy.clientId;
        return copy;
      });
      invalidateChallenges(draft, (item) => item.userId === user.id || (user.phoneHash && item.phoneHash === user.phoneHash));
      appendAudit(draft, 'user_delete', CLI_ACTOR, { group, target: { id: user.id, name: user.name } });
      return { name: user.name, groupName: group.name };
    });
    writeJsonLine({ removed: true, name: result.name, group: result.groupName, cardsRetained: true });
  } finally {
    await store.close();
  }
}

main().catch((error) => {
  console.error(`[users] 操作失败：${error.message}`);
  console.error('提示：list/trace 为只读命令；写命令须先停止 Node 服务，只读模式不会迁移、清理或写盘。');
  process.exitCode = 1;
});
