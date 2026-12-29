import http from 'node:http';
import https from 'node:https';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, rm, readFile, access } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha256 = (v) => createHash('sha256').update(v).digest('hex');

process.env.MAINTENANCE_MODE = 'false';
process.env.TRUST_PROXY = '1';
process.env.TOTP_KEY = '0123456789abcdef'.repeat(4);
process.env.SMS_ALIYUN_AK_ID = 'test-ak-only';
process.env.SMS_ALIYUN_AK_SECRET = 'test-sk-only';
process.env.CAPTCHA_SCENE_ID = 'test-scene';
process.env.CAPTCHA_PREFIX = 'testprefix';
process.env.SMS_DAILY_LIMIT = '500';
delete process.env.DB_HOST;
delete process.env.ALLOWED_ORIGINS;

const provider = { codes: new Map(), sends: [], checks: 0, configErrorCode: '999998' };
const mockServer = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const all = {
    ...Object.fromEntries(url.searchParams.entries()),
    ...Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString('utf8')).entries()),
  };
  const q = (k) => all[k] ?? all[k[0].toLowerCase() + k.slice(1)] ?? '';
  const action = q('Action') || req.headers['x-acs-action'] || '';
  const reply = (status, obj) => {
    const body = JSON.stringify(obj);
    res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
  };
  if (action === 'VerifyIntelligentCaptcha') {
    return reply(200, { Code: 'Success', Result: { VerifyResult: q('CaptchaVerifyParam') === 'good-ticket', SceneId: q('SceneId') } });
  }
  if (action === 'SendSmsVerifyCode') {
    const phone = q('PhoneNumber');
    const scheme = q('SchemeName');
    const code = String(provider.sends.length + 100001);
    provider.sends.push({ phone, scheme, outId: q('OutId') });
    provider.codes.set(`${scheme}|${phone}`, code);
    return reply(200, { Code: 'OK', Success: true, Model: { BizId: `biz-${code}`, OutId: q('OutId') } });
  }
  if (action === 'CheckSmsVerifyCode') {
    provider.checks += 1;
    const code = q('VerifyCode');
    if (code === provider.configErrorCode) {
      return reply(400, { Code: 'InvalidAccessKeyId.NotFound', Message: 'simulated config credential error', Success: false });
    }
    const key = `${q('SchemeName')}|${q('PhoneNumber')}`;
    if (provider.codes.get(key) === code) {
      provider.codes.delete(key);
      return reply(200, { Code: 'OK', Success: true, Model: { VerifyResult: 'PASS', OutId: q('OutId') } });
    }
    return reply(400, { Code: 'isv.ValidateFail', Message: 'Validate fail', Success: false });
  }
  return reply(404, { Code: 'UnknownAction' });
});

await new Promise((resolve) => mockServer.listen(0, '127.0.0.1', resolve));
const mockPort = mockServer.address().port;
const origHttpRequest = http.request.bind(http);
const origHttpsRequest = https.request.bind(https);
const reroute = (options, cb) => {
  const opts = { ...options };
  const host = opts.hostname || opts.host || '';
  if (host.includes('dypnsapi.aliyuncs.com') || host.includes('captcha.cn-shanghai.aliyuncs.com')) {
    return origHttpRequest({
      protocol: 'http:', hostname: '127.0.0.1', host: '127.0.0.1', port: mockPort,
      path: opts.path || '/', method: opts.method || 'POST',
      headers: { ...(opts.headers || {}), host: `127.0.0.1:${mockPort}` },
    }, cb);
  }
  return origHttpsRequest(options, cb);
};
http.request = reroute;
https.request = reroute;

const { createApp, KNOWN_API_ROUTES } = await import(pathToFileURL(path.join(ROOT, 'server.js')).href);
const storeMod = await import(pathToFileURL(path.join(ROOT, 'server/store.js')).href);
const { hashPassword, generateInviteCode, normalizeName, sha256: storeSha256 } = storeMod;
const { recordPhoneChange, makeHttpHelpers } = await import(pathToFileURL(path.join(ROOT, 'server/sms.js')).href);

const dataDir = await mkdtemp(path.join(os.tmpdir(), 'bridge-regression-'));
const app = await createApp({ apiOnly: true, dataDir });
await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${app.server.address().port}`;
let ipSeq = 1;
const nextIp = () => `198.51.100.${(ipSeq++ % 240) + 2}`;

async function api(method, route, body, { token, ip, headers: extraHeaders } = {}) {
  const headers = {
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(extraHeaders || {}),
  };
  if (ip !== null) headers['X-Forwarded-For'] = `203.0.113.200, ${ip || nextIp()}`;
  const res = await fetch(`${base}${route}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, body: json };
}

function runCli(args, input, env) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts/users.js'), ...args], {
      cwd: ROOT, env, stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

let passed = 0;
const ok = (name) => { passed += 1; console.log(`ok ${passed} - ${name}`); };

const now = Date.now();
const group = { id: randomUUID(), name: '回归测试组', normalizedName: normalizeName('回归测试组'), createdAt: now };
const adminPass = await hashPassword('AdminPass123');
const adminUser = {
  id: randomUUID(), groupId: group.id, memberships: [group.id], role: 'admin',
  name: '回归管理员', normalizedName: normalizeName('回归管理员'), salt: adminPass.salt, keyHash: adminPass.keyHash, kdf: adminPass.kdf,
  inviteCode: generateInviteCode([]), inviteCreatedAt: now, inviteExpiresAt: now + 30 * 86400_000, createdAt: now,
};
await app.store.mutate((draft) => { draft.groups.push(group); draft.users.push(adminUser); });
const adminToken = 'admin-' + randomUUID();
await app.store.mutate((draft) => {
  draft.sessions.push({ tokenHash: storeSha256(adminToken), userId: adminUser.id, groupId: group.id, createdAt: Date.now(), expiresAt: Date.now() + 3600_000 });
});

async function makeUser(name, password = 'UserPass123', phone = null) {
  const cred = await hashPassword(password);
  let u;
  await app.store.mutate((draft) => {
    const t = Date.now() + passed;
    u = { id: randomUUID(), groupId: group.id, memberships: [group.id], name, normalizedName: normalizeName(name),
      salt: cred.salt, keyHash: cred.keyHash, kdf: cred.kdf,
      inviteCode: generateInviteCode(draft.users, draft.invitations), inviteCreatedAt: t, inviteExpiresAt: t + 30 * 86400_000, createdAt: t };
    if (phone) recordPhoneChange(u, { phone, action: 'bind', actorUserId: u.id, ip: '127.0.0.1' });
    draft.users.push(u);
  });
  return app.store.state.users.find((x) => x.normalizedName === normalizeName(name));
}
async function makeSession(userId) {
  const token = 'sess-' + randomUUID();
  await app.store.mutate((draft) => {
    draft.sessions.push({ tokenHash: storeSha256(token), userId, groupId: group.id, createdAt: Date.now(), expiresAt: Date.now() + 3600_000 });
  });
  return token;
}
async function sendSms(payload, token) {
  const res = await api('POST', '/api/sms/send', { ...payload, captchaVerifyParam: 'good-ticket' }, { token });
  assert.equal(res.status, 200, `sendSms failed: ${JSON.stringify(res.body)}`);
  return res.body;
}
const codeFor = (scheme, phone) => provider.codes.get(`${scheme}|${phone}`);
const fakePaper = { color: '#eee5d2', colorName: '暖米白', pattern: 'plain', patternName: '素纸' };

let appClosed = false;
try {
  // 1. Route whitelist consistency + unknown API pre-404 without DB refresh + 404 in failure limiter
  const src = await readFile(path.join(ROOT, 'server.js'), 'utf8');
  const cases = new Set([...src.matchAll(/case '(\/api\/[^']*)':/g)].map((m) => m[1]));
  const expectedRoutes = new Set([...cases, '/api/health', '/api/auth-config']);
  assert.deepEqual(new Set([...KNOWN_API_ROUTES]), expectedRoutes, 'KNOWN_API_ROUTES must match switch cases exactly');
  assert.equal(KNOWN_API_ROUTES.has('/api/nonexistent'), false);

  let refreshCalls = 0;
  app.store.refresh = async () => { refreshCalls += 1; };
  for (let i = 0; i < 10; i++) assert.equal((await api('GET', '/api/nonexistent')).status, 404);
  assert.equal(refreshCalls, 0, 'unknown API routes must not trigger store.refresh');
  delete app.store.refresh;
  let sawRateLimit = false;
  for (let i = 0; i < 35; i++) {
    const r = await api('GET', '/api/nonexistent', undefined, { ip: '203.0.113.77' });
    if (r.status === 429) sawRateLimit = true;
  }
  assert.ok(sawRateLimit, 'repeated unknown API 404s from one IP trigger failure rate limit');
  ok('未知 /api/* 路由前置 404（不刷新数据库），路由白名单与 switch 一致，404 计入失败限流');

  // 2. Login -> sessionHash -> card -> logout persistent audit chain
  const chainUser = await makeUser('审计链用户', 'ChainPass123');
  const loginRes = await api('POST', '/api/session', { displayName: chainUser.name, password: 'ChainPass123' });
  assert.equal(loginRes.status, 200, JSON.stringify(loginRes.body));
  const chainToken = loginRes.body.token;
  const expectedSessionHash = sha256(chainToken);
  const loginAudit = app.store.state.auditLog.find((r) => r.event === 'login_success' && r.sessionHash === expectedSessionHash);
  assert.ok(loginAudit, 'login_success persisted with sessionHash');
  assert.equal(loginAudit.authMethod, 'password');
  assert.ok(loginAudit.ip && loginAudit.userAgent !== undefined || loginAudit.ip);

  const cardRes = await api('POST', '/api/cards', {
    recipient: '朋友', subject: '新年', body: '测试正文', anonymous: true, expectedGroupId: group.id, paper: fakePaper,
  }, { token: chainToken });
  assert.equal(cardRes.status, 201, JSON.stringify(cardRes.body));
  const storedCard = app.store.state.cards.find((c) => c.id === cardRes.body.card.id);
  assert.equal(storedCard.createdSessionHash, expectedSessionHash);
  const linkedAudit = app.store.state.auditLog.filter((r) => r.sessionHash === storedCard.createdSessionHash && r.event === 'login_success');
  assert.equal(linkedAudit.length, 1, 'card sessionHash links back to exact login audit event');

  const logoutRes = await api('DELETE', '/api/session', undefined, { token: chainToken });
  assert.equal(logoutRes.status, 204);
  assert.ok(app.store.state.auditLog.some((r) => r.event === 'logout' && r.sessionHash === expectedSessionHash));
  ok('登录→sessionHash→写卡→退出登录持久审计链路完整可追溯');

  // 3. Purpose isolation + atomic attempts (10 concurrent -> 5 provider checks)
  const phoneUser = await makeUser('并发用户', 'RacePass123', '13811112222');
  const resetSend = await sendSms({ purpose: 'reset', displayName: phoneUser.name, phoneSuffix: '2222' });
  assert.ok(!('maskedPhone' in resetSend));
  const checksBefore = provider.checks;
  const race = await Promise.all(Array.from({ length: 10 }, (_, i) => api('POST', '/api/password/reset', {
    displayName: phoneUser.name, password: `HackPass${i}aA`, confirmPassword: `HackPass${i}aA`,
    smsCode: '000000', challengeId: resetSend.challengeId,
  }, { ip: `203.0.114.${10 + i}` })));
  assert.equal(provider.checks - checksBefore, 5, 'exactly 5 provider checks despite 10 concurrent wrong codes');
  assert.equal(race.filter((r) => r.status === 403).length, 5);
  assert.equal(race.filter((r) => r.status === 429).length, 5);
  ok('10 路并发错码原子预占只放行 5 次到服务商、其余 429');

  // 4. checkSmsCode narrows wrong code (isv.ValidateFail) vs config/credential error
  class TestHttpError extends Error { constructor(status, code, message) { super(message); this.status = status; this.code = code; } }
  const rawSms = makeHttpHelpers(TestHttpError);
  assert.equal(await rawSms.checkSmsCode('13899990000', '123456', 'bind'), false, 'isv.ValidateFail returns false');
  await assert.rejects(
    () => rawSms.checkSmsCode('13899990000', provider.configErrorCode, 'bind'),
    (err) => err instanceof TestHttpError && err.status === 503 && err.code === 'SMS_CHECK_UNAVAILABLE',
  );
  ok('checkSmsCode 只对 isv.ValidateFail 返回 false，凭据/配置类 400 错误返回 503 而非伪装成输错');

  // 5. Uniform reset errors (nonexistent vs wrong code)
  const uniformA = await api('POST', '/api/password/reset', {
    displayName: '不存在用户甲', password: 'SamePass123', confirmPassword: 'SamePass123', smsCode: '123456', challengeId: randomUUID(),
  }, { ip: '203.0.115.10' });
  const uniformB = await api('POST', '/api/password/reset', {
    displayName: phoneUser.name, password: 'SamePass123', confirmPassword: 'SamePass123', smsCode: '654321', challengeId: randomUUID(),
  }, { ip: '203.0.115.11' });
  assert.equal(uniformA.status, 403);
  assert.deepEqual(uniformA.body, uniformB.body);
  ok('找回密码对不存在账号与无效验证码返回完全一致的 403 响应');

  // 6. Rebind protection + cross-user challenge binding + other sessions revoked
  const rebindUser = await makeUser('换绑用户', 'RebindPass123', '13711113333');
  const stolen = await makeSession(rebindUser.id);
  const own = await makeSession(rebindUser.id);
  const anonBind = await api('POST', '/api/sms/send', { purpose: 'bind', phone: '13722224444', captchaVerifyParam: 'good-ticket' });
  assert.equal(anonBind.status, 401);
  const oldSend = await sendSms({ purpose: 'bind_old' }, own);
  const newSend = await sendSms({ purpose: 'bind', phone: '13722224444' }, own);
  const noPwd = await api('PUT', '/api/profile/phone', {
    phone: '13722224444', smsCode: codeFor('bridge-bind', '13722224444'), challengeId: newSend.challengeId,
    oldSmsCode: codeFor('bridge-old', '13711113333'), oldChallengeId: oldSend.challengeId,
  }, { token: stolen });
  assert.equal(noPwd.status, 400);
  const rebound = await api('PUT', '/api/profile/phone', {
    phone: '13722224444', smsCode: codeFor('bridge-bind', '13722224444'), challengeId: newSend.challengeId,
    currentPassword: 'RebindPass123', oldSmsCode: codeFor('bridge-old', '13711113333'), oldChallengeId: oldSend.challengeId,
  }, { token: own });
  assert.equal(rebound.status, 200, JSON.stringify(rebound.body));
  assert.equal((await api('GET', '/api/session', undefined, { token: stolen })).status, 401);
  assert.equal((await api('GET', '/api/session', undefined, { token: own })).status, 200);
  ok('换绑须密码+原手机码，匿名 bind 发码 401，换绑后其他会话失效且当前会话保留');

  // 7. Card quota uses independent cardCounters, unaffected by audit eviction
  const quotaUser = await makeUser('配额用户', 'QuotaPass123');
  const quotaToken = await makeSession(quotaUser.id);
  await app.store.mutate((draft) => {
    const today = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
    draft.cardCounters[`d:u:${quotaUser.id}:${today}`] = 49;
    for (const item of draft.auditLog) {
      if (item.event === 'card_create') { item.event = 'user_rename'; delete item.cardId; item.fromName = '甲'; item.toName = '乙'; }
    }
  });
  const card50 = await api('POST', '/api/cards', {
    recipient: '朋友', subject: '配额50', body: '正文', anonymous: true, expectedGroupId: group.id, paper: fakePaper,
  }, { token: quotaToken });
  assert.equal(card50.status, 201, JSON.stringify(card50.body));
  const card51 = await api('POST', '/api/cards', {
    recipient: '朋友', subject: '配额51', body: '正文', anonymous: true, expectedGroupId: group.id, paper: fakePaper,
  }, { token: quotaToken });
  assert.equal(card51.status, 429);
  assert.equal(card51.body.error.code, 'CARD_QUOTA_EXCEEDED');
  ok('发卡日配额由独立 cardCounters 计算，不受 auditLog 热裁剪/归档影响');

  // 8. Local Store lossless archive + /api/admin/archive + admin group totals
  const groupAuditBefore = app.store.state.auditLog.filter((r) => r.groupId === group.id).length;
  await app.store.mutate((draft) => {
    for (let i = 0; i < 5100; i++) {
      draft.auditLog.push({ id: randomUUID(), event: 'user_rename', at: new Date(Date.now() - i * 50).toISOString(),
        actorUserId: adminUser.id, actorName: adminUser.name, groupId: group.id, groupName: group.name, fromName: '甲', toName: '乙' });
    }
  });
  assert.equal(app.store.state.auditLog.length, 5000, 'hot auditLog capped at 5000');
  await access(path.join(dataDir, 'archive-audit.ndjson'));
  const arch1 = await api('GET', `/api/admin/archive?groupId=${group.id}&type=audit&limit=50`, undefined, { token: adminToken });
  assert.equal(arch1.status, 200);
  assert.ok(arch1.body.total >= 100, `archive total > 0, got ${arch1.body.total}`);
  assert.equal(arch1.body.items.length, 50);
  assert.ok(arch1.body.nextCursor);
  const arch2 = await api('GET', `/api/admin/archive?groupId=${group.id}&type=audit&limit=50&cursor=${encodeURIComponent(arch1.body.nextCursor)}`, undefined, { token: adminToken });
  assert.equal(arch2.status, 200);
  const ids1 = new Set(arch1.body.items.map((x) => x.id));
  assert.ok(arch2.body.items.every((x) => !ids1.has(x.id)), 'archive pages disjoint');
  const adminGroupView = await api('GET', `/api/admin/group?groupId=${group.id}`, undefined, { token: adminToken });
  assert.equal(adminGroupView.body.auditArchivedTotal, arch1.body.total);
  assert.ok(groupAuditBefore >= 0);
  ok('本地 JSON 模式溢出审计写入 archive-audit.ndjson 无损归档，归档分页 API 与后台总数一致');

  // Prepare a user + pending SMS challenge + card for CLI tests after server shutdown
  const cliUser = await makeUser('命令行用户', 'CliPass123', '13577778888');
  const cliChallengeSend = await sendSms({ purpose: 'reset', displayName: cliUser.name, phoneSuffix: '8888' });
  const cliSessionToken = await makeSession(cliUser.id);
  await api('POST', '/api/cards', {
    recipient: '朋友', subject: 'CLI保留卡', body: '正文', anonymous: true, expectedGroupId: group.id, paper: fakePaper,
  }, { token: cliSessionToken });

  await app.close();
  appClosed = true;

  const cliEnv = { ...process.env, DATA_DIR: dataDir };
  delete cliEnv.DB_HOST;
  const pwdRun = await runCli(['password', '--name', cliUser.name, '--group', group.name], 'CliNewPass456\nCliNewPass456\n', cliEnv);
  assert.equal(pwdRun.code, 0, `users.js password failed: ${pwdRun.stderr}`);
  let saved = JSON.parse(await readFile(path.join(dataDir, 'river-post.json'), 'utf8'));
  assert.ok(saved.auditLog.some((r) => r.event === 'password_reset' && r.actorUserId === 'cli' && r.targetUserId === cliUser.id), 'CLI password reset audit recorded');
  const chAfterCli = saved.smsChallenges.find((c) => c.id === cliChallengeSend.challengeId);
  assert.ok(chAfterCli?.consumed, 'CLI password reset invalidates SMS challenge');
  assert.ok(!saved.sessions.some((s) => s.userId === cliUser.id), 'CLI password reset revokes sessions');

  const rmRun = await runCli(['remove', '--name', cliUser.name, '--group', group.name], '', cliEnv);
  assert.equal(rmRun.code, 0, `users.js remove failed: ${rmRun.stderr}`);
  saved = JSON.parse(await readFile(path.join(dataDir, 'river-post.json'), 'utf8'));
  assert.ok(!saved.users.some((u) => u.id === cliUser.id));
  assert.ok(saved.auditLog.some((r) => r.event === 'user_delete' && r.actorUserId === 'cli' && r.targetUserId === cliUser.id), 'CLI remove audit recorded');
  const detachedCard = saved.cards.find((c) => c.subject === 'CLI保留卡');
  assert.ok(detachedCard && detachedCard.authorAccount?.id === cliUser.id && !detachedCard.userId, 'CLI remove preserves authorAccount snapshot');
  ok('CLI users.js password/remove 写入审计、作废挑战与撤销会话并保留 authorAccount');

  // Packaging sanity for admin-fc: admin-handler imports resolve inside zip layout
  const fcScript = await readFile(path.join(ROOT, 'scripts/admin-fc.js'), 'utf8');
  assert.ok(fcScript.includes("path.join(ROOT_DIR, 'server'), path.join(staging, 'server')"), 'admin-fc.js copies full server directory');
  ok('admin-fc 打包脚本包含完整 server 目录（含 sms.js/stateOps.js）');

  console.log(`\n1..${passed}`);
  console.log(`ALL ${passed} security regression tests PASSED.`);
} catch (error) {
  console.error('TEST FAILED:', error);
  process.exitCode = 1;
} finally {
  if (!appClosed) await app.close().catch(() => {});
  mockServer.closeAllConnections?.();
  await new Promise((resolve) => mockServer.close(resolve));
  await rm(dataDir, { recursive: true, force: true });
}
process.exit(process.exitCode || 0);
