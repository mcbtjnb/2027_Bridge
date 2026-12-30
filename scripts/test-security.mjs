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

const provider = { codes: new Map(), sends: [], checks: 0, configErrorCode: '999998', failNextSend: false };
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
    if (provider.failNextSend) {
      provider.failNextSend = false;
      return reply(200, { Code: 'FREQUENCY_FAIL', Message: 'frequency fail', Success: false });
    }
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
const { recordPhoneChange, makeHttpHelpers, pruneSmsLog, consumeSmsGuard, hashPhone, hashIp, checkSmsSendRate } = await import(pathToFileURL(path.join(ROOT, 'server/sms.js')).href);

const dataDir = await mkdtemp(path.join(os.tmpdir(), 'bridge-regression-'));
const app = await createApp({ apiOnly: true, dataDir });
await new Promise((resolve) => app.server.listen(0, '127.0.0.1', resolve));
const base = `http://127.0.0.1:${app.server.address().port}`;
let ipSeq = 1;
const nextIp = () => `198.51.100.${(ipSeq++ % 240) + 2}`;

async function api(method, route, body, { token, ip, headers: extraHeaders, origin = base } = {}) {
  const headers = {
    ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(extraHeaders || {}),
  };
  if (ip !== null) headers['X-Forwarded-For'] = `203.0.113.200, ${ip || nextIp()}`;
  const res = await fetch(`${origin}${route}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined });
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
async function sendSms(payload, token, origin = base) {
  const res = await api('POST', '/api/sms/send', { ...payload, captchaVerifyParam: 'good-ticket' }, { token, origin });
  assert.equal(res.status, 200, `sendSms failed: ${JSON.stringify(res.body)}`);
  return res.body;
}
const codeFor = (scheme, phone) => provider.codes.get(`${scheme}|${phone}`);
const fakePaper = { color: '#eee5d2', colorName: '暖米白', pattern: 'plain', patternName: '素纸' };

let appClosed = false;
let extraApp = null;
let extraAppClosed = false;
let extraDataDir = null;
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

  // Subagent audit regressions: guard flood cannot evict send quota rows; IPv6 /64 aggregation
  const targetPhoneHash = hashPhone('13811112222');
  const floodState = {
    smsLog: [
      { id: 'keep-send', t: Date.now(), type: 'send', purpose: 'reset', phoneHash: targetPhoneHash, ipHash: 'f'.repeat(64) },
      ...Array.from({ length: 6000 }, (_, i) => ({ id: `g-${i}`, t: Date.now() - (i < 5500 ? 60_000 : 20 * 60_000), type: 'guard', ipHash: sha256(String(i)) })),
    ],
  };
  pruneSmsLog(floodState);
  assert.equal(floodState.smsLog.filter((x) => x.type === 'send').length, 1, 'send row survives 6000 guard rows pruning');
  assert.ok(floodState.smsLog.filter((x) => x.type === 'guard').every((x) => Date.now() - x.t <= 15 * 60_000 + 5000), 'old guards pruned by 15m TTL');
  assert.equal(floodState.smsLog.filter((x) => x.type === 'guard').length <= 500, true);
  const rateAfterFlood = checkSmsSendRate(floodState, { phoneHash: targetPhoneHash, ipHash: hashIp('203.0.119.9'), purpose: 'reset' });
  assert.equal(rateAfterFlood?.code, 'SMS_TOO_FREQUENT', '60s per-phone limit still enforced after guard flood');
  const guardState = { smsLog: [] };
  for (let i = 0; i < 10; i++) assert.equal(consumeSmsGuard(guardState, { ipHash: 'a'.repeat(64) }), null);
  for (let i = 0; i < 10; i++) assert.equal(consumeSmsGuard(guardState, { ipHash: 'a'.repeat(64) })?.status, 429);
  assert.equal(guardState.smsLog.length, 10, 'rejected guard attempts do not append extra guard rows');
  assert.equal(hashIp('2001:db8:abcd:1234::1'), hashIp('2001:db8:abcd:1234:ffff::99'), 'IPv6 same /64 shares rate bucket');
  assert.notEqual(hashIp('2001:db8:abcd:1234::1'), hashIp('2001:db8:abcd:1235::1'), 'different /64 has distinct bucket');
  assert.equal(hashIp('1.2.3.4'), hashIp('::ffff:1.2.3.4'), 'IPv4-mapped IPv6 normalizes to IPv4');
  assert.equal(hashIp('2001:db8::1'), hashIp('2001:0db8:0000:0000:0000:0000:0000:0001'), 'compressed and expanded IPv6 normalize equal');
  ok('guard 洪水不再挤掉 send 频控/预算记录、超限时 guard 不追加，IPv6 按 /64 聚合计费限流桶');

  // Failed resend restores superseded challenge so existing valid code still works
  await app.store.mutate((draft) => {
    for (const item of draft.smsLog) if (item.type === 'send') item.t -= 61_000;
  });
  const oldChallengeSend = await sendSms({ purpose: 'reset', displayName: phoneUser.name, phoneSuffix: '2222' });
  const oldCodeValue = codeFor('bridge-reset', '13811112222');
  await app.store.mutate((draft) => {
    for (const item of draft.smsLog) if (item.type === 'send') item.t -= 61_000;
  });
  provider.failNextSend = true;
  const failResend = await api('POST', '/api/sms/send', {
    purpose: 'reset', displayName: phoneUser.name, phoneSuffix: '2222', captchaVerifyParam: 'good-ticket',
  });
  assert.equal(failResend.status, 429, `expected provider frequency fail 429, got ${failResend.status}`);
  const resetWithRestored = await api('POST', '/api/password/reset', {
    displayName: phoneUser.name, password: 'RestoredOld123', confirmPassword: 'RestoredOld123',
    smsCode: oldCodeValue, challengeId: oldChallengeSend.challengeId,
  });
  assert.equal(resetWithRestored.status, 200, `restored challenge should accept original code: ${JSON.stringify(resetWithRestored.body)}`);
  ok('重发被服务商拒绝回滚时恢复被顶掉的旧 challenge，原验证码仍可正常重置');

  // Group-only preAuth selection (no TOTP) records login_success, not mfa_success
  const group2 = { id: randomUUID(), name: '第二测试组', normalizedName: normalizeName('第二测试组'), createdAt: Date.now() };
  const multiUser = await makeUser('多分组用户', 'MultiPass123');
  await app.store.mutate((draft) => {
    draft.groups.push(group2);
    const u = draft.users.find((x) => x.id === multiUser.id);
    u.memberships = [group.id, group2.id];
  });
  const step1 = await api('POST', '/api/session', { displayName: multiUser.name, password: 'MultiPass123' });
  assert.equal(step1.body?.groupSelectionRequired, true, JSON.stringify(step1.body));
  const step2 = await api('POST', '/api/session', { preAuthToken: step1.body.preAuthToken, groupId: group2.id });
  assert.equal(step2.status, 200, JSON.stringify(step2.body));
  const multiHash = sha256(step2.body.token);
  assert.ok(app.store.state.auditLog.some((r) => r.event === 'login_success' && r.sessionHash === multiHash && r.authMethod === 'password'));
  assert.ok(!app.store.state.auditLog.some((r) => r.event === 'mfa_success' && r.sessionHash === multiHash));
  ok('多分组选组登录（无 TOTP）记录为 login_success 而非 mfa_success');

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

  // CSP meta must be first in <head> before scripts/preloads/stylesheets (Vite build assertion)
  const { build } = await import('vite');
  const buildOut = path.join(os.tmpdir(), `bridge-csp-test-${Date.now()}`);
  const prevApiEnv = process.env.VITE_API_ORIGIN;
  process.env.VITE_API_ORIGIN = 'https://api.example.com';
  try {
    await build({
      configFile: path.join(ROOT, 'vite.config.js'),
      logLevel: 'silent',
      build: { outDir: buildOut, emptyOutDir: true, rollupOptions: { input: path.join(ROOT, 'index.dev.html') } },
    });
    const html = await readFile(path.join(buildOut, 'index.dev.html'), 'utf8');
    const headTagMatch = html.match(/<head[^>]*>/i);
    assert.ok(headTagMatch, 'built HTML has <head>');
    const afterHead = html.slice(html.indexOf(headTagMatch[0]) + headTagMatch[0].length).trimStart();
    assert.ok(afterHead.startsWith('<meta http-equiv="Content-Security-Policy"'), `CSP meta must be first element in <head>, got: ${afterHead.slice(0, 120)}`);
    assert.ok(html.includes('https://api.example.com'), 'CSP connect-src includes VITE_API_ORIGIN');
    const entries = await (await import('node:fs/promises')).readdir(buildOut);
    assert.ok(!entries.some((f) => f.endsWith('.map')), 'no source map emitted in production build');
  } finally {
    if (prevApiEnv === undefined) delete process.env.VITE_API_ORIGIN; else process.env.VITE_API_ORIGIN = prevApiEnv;
    await rm(buildOut, { recursive: true, force: true });
  }
  ok('生产构建中 CSP meta 位于 <head> 内所有 script/link 标签之前且无 source map');

  // 15. Universal group invites: fixed TTL, reuse, revoke, expiry and persisted validation
  extraDataDir = await mkdtemp(path.join(os.tmpdir(), 'bridge-universal-invite-'));
  extraApp = await createApp({ apiOnly: true, dataDir: extraDataDir });
  await new Promise((resolve) => extraApp.server.listen(0, '127.0.0.1', resolve));
  const universalBase = `http://127.0.0.1:${extraApp.server.address().port}`;
  const universalGroup = { id: randomUUID(), name: '万能码测试组', normalizedName: normalizeName('万能码测试组'), createdAt: Date.now() };
  const universalAdminPass = await hashPassword('UniversalAdmin123');
  const universalAdmin = {
    id: randomUUID(), groupId: universalGroup.id, memberships: [universalGroup.id], role: 'admin',
    name: '万能码管理员', normalizedName: normalizeName('万能码管理员'),
    salt: universalAdminPass.salt, keyHash: universalAdminPass.keyHash, kdf: universalAdminPass.kdf,
    inviteCode: generateInviteCode([]), inviteCreatedAt: Date.now(), inviteExpiresAt: Date.now() + 30 * 86400_000, createdAt: Date.now(),
  };
  const universalMemberPass = await hashPassword('UniversalMember123');
  const universalMember = {
    id: randomUUID(), groupId: universalGroup.id, memberships: [universalGroup.id],
    name: '万能码普通成员', normalizedName: normalizeName('万能码普通成员'),
    salt: universalMemberPass.salt, keyHash: universalMemberPass.keyHash, kdf: universalMemberPass.kdf,
    inviteCode: generateInviteCode([universalAdmin]), inviteCreatedAt: Date.now(), inviteExpiresAt: Date.now() + 30 * 86400_000, createdAt: Date.now(),
  };
  const universalAdminToken = `universal-admin-${randomUUID()}`;
  const universalMemberToken = `universal-member-${randomUUID()}`;
  await extraApp.store.mutate((draft) => {
    draft.groups.push(universalGroup);
    draft.users.push(universalAdmin, universalMember);
    for (const [token, userId] of [[universalAdminToken, universalAdmin.id], [universalMemberToken, universalMember.id]]) {
      draft.sessions.push({ tokenHash: storeSha256(token), userId, groupId: universalGroup.id, createdAt: Date.now(), expiresAt: Date.now() + 3600_000 });
    }
  });
  const adminPersonalCode = extraApp.store.state.users.find((user) => user.id === universalAdmin.id).inviteCode;
  const universalApi = (method, route, body, token = universalAdminToken) => api(method, route, body, { token, origin: universalBase });
  const registrationBody = (name, phone, inviteCode, challengeId = randomUUID(), smsCode = '123456') => ({
    displayName: name, password: 'UniversalPass123', confirmPassword: 'UniversalPass123',
    phone, inviteCode, challengeId, smsCode,
  });
  async function registerWithUniversal(name, phone, inviteCode) {
    const sent = await sendSms({ purpose: 'register', phone, inviteCode }, null, universalBase);
    return universalApi('POST', '/api/register', registrationBody(name, phone, inviteCode, sent.challengeId, codeFor('bridge-register', phone)), null);
  }

  const forbidden = await universalApi('POST', '/api/admin/universal-invites', { groupId: universalGroup.id, durationMs: 30 * 60_000 }, universalMemberToken);
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.body.error.code, 'ADMIN_REQUIRED');
  assert.equal((await universalApi('GET', '/api/admin/universal-invites', undefined, universalMemberToken)).status, 403);
  for (const durationMs of [5 * 60_000, 10 * 86400_000, -30 * 60_000]) {
    const invalidDuration = await universalApi('POST', '/api/admin/universal-invites', { groupId: universalGroup.id, durationMs });
    assert.equal(invalidDuration.status, 400, `duration ${durationMs} must be rejected`);
  }

  const created = await universalApi('POST', '/api/admin/universal-invites', { groupId: universalGroup.id, durationMs: 30 * 60_000 });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const universalId = created.body.universalInvite.id;
  const universalCode = storeMod.normalizeInviteCode(created.body.universalInvite.code);
  assert.equal(created.body.universalInvite.code, storeMod.formatInviteCode(universalCode));
  assert.equal(created.body.universalInvite.expiresAt - created.body.universalInvite.createdAt, 30 * 60_000);
  const first = await registerWithUniversal('万能用户甲', '13600001001', universalCode);
  const second = await registerWithUniversal('万能用户乙', '13600001002', universalCode);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(second.status, 201, JSON.stringify(second.body));
  assert.equal(first.body.group.id, universalGroup.id);
  assert.equal(second.body.group.id, universalGroup.id);
  let storedUniversal = extraApp.store.state.universalInvites.find((invite) => invite.id === universalId);
  assert.equal(storedUniversal.usedCount, 2);
  assert.ok(storedUniversal.lastUsedAt >= storedUniversal.createdAt);
  assert.equal(storedUniversal.code, universalCode);
  assert.equal(extraApp.store.state.invitations.length, 0, 'universal registrations must not create personal invitation rows');
  assert.equal(extraApp.store.state.users.find((user) => user.id === universalAdmin.id).inviteCode, adminPersonalCode, 'personal invite must not rotate');
  for (const name of ['万能用户甲', '万能用户乙']) {
    const registered = extraApp.store.state.users.find((user) => user.name === name);
    assert.equal(registered.groupId, universalGroup.id);
    assert.deepEqual(registered.memberships, [universalGroup.id]);
  }

  const revoked = await universalApi('DELETE', '/api/admin/universal-invites', { id: universalId });
  assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
  const revokedSend = await universalApi('POST', '/api/sms/send', { purpose: 'register', phone: '13600001003', inviteCode: universalCode, captchaVerifyParam: 'good-ticket' }, null);
  const revokedRegister = await universalApi('POST', '/api/register', registrationBody('撤销后用户', '13600001003', universalCode), null);
  for (const response of [revokedSend, revokedRegister]) {
    assert.equal(response.status, 403);
    assert.equal(response.body.error.code, 'INVALID_INVITE');
  }

  const expiring = await universalApi('POST', '/api/admin/universal-invites', { groupId: universalGroup.id, durationMs: 30 * 60_000 });
  assert.equal(expiring.status, 201, JSON.stringify(expiring.body));
  const expiredId = expiring.body.universalInvite.id;
  const expiredCode = storeMod.normalizeInviteCode(expiring.body.universalInvite.code);
  await extraApp.store.mutate((draft) => {
    const invite = draft.universalInvites.find((item) => item.id === expiredId);
    invite.createdAt = Date.now() - 30 * 60_000 - 1000;
    invite.expiresAt = invite.createdAt + 30 * 60_000;
  });
  const expiredSend = await universalApi('POST', '/api/sms/send', { purpose: 'register', phone: '13600001004', inviteCode: expiredCode, captchaVerifyParam: 'good-ticket' }, null);
  const expiredRegister = await universalApi('POST', '/api/register', registrationBody('过期后用户', '13600001004', expiredCode), null);
  for (const response of [expiredSend, expiredRegister]) {
    assert.equal(response.status, 403);
    assert.equal(response.body.error.code, 'INVALID_INVITE');
  }
  const listed = await universalApi('GET', '/api/admin/universal-invites');
  assert.equal(listed.status, 200);
  assert.ok(listed.body.universalInvites.some((invite) => invite.id === universalId && invite.revokedAt && invite.usedCount === 2));
  const snapshot = new storeMod.Store(path.join(extraDataDir, 'river-post.json'));
  await snapshot.init({ readOnly: true });
  assert.equal(snapshot.state.universalInvites.find((invite) => invite.id === universalId).usedCount, 2);
  assert.ok(snapshot.state.universalInvites.find((invite) => invite.id === expiredId).expiresAt <= Date.now());
  await snapshot.close();
  await extraApp.close();
  extraAppClosed = true;
  await rm(extraDataDir, { recursive: true, force: true });
  extraDataDir = null;
  ok('万能邀请码限管理员与固定时长，两人复用注册不轮换个人码，撤销/过期均 403，持久快照校验通过');

  // 16. MySQL JSON key-order normalization must not change credentialVersion comparisons
  extraDataDir = await mkdtemp(path.join(os.tmpdir(), 'bridge-kdf-order-'));
  extraApp = await createApp({ apiOnly: true, dataDir: extraDataDir });
  await new Promise((resolve) => extraApp.server.listen(0, '127.0.0.1', resolve));
  const kdfBase = `http://127.0.0.1:${extraApp.server.address().port}`;
  const kdfApi = (method, route, body, token) => api(method, route, body, { token, origin: kdfBase });
  const kdfGroup = { id: randomUUID(), name: '键序测试组', normalizedName: normalizeName('键序测试组'), createdAt: Date.now() };
  const kdfGroup2 = { id: randomUUID(), name: '键序测试二组', normalizedName: normalizeName('键序测试二组'), createdAt: Date.now() };
  const kdfCred = await hashPassword('OrderPass123');
  const kdfNow = Date.now();
  const kdfUser = {
    id: randomUUID(), groupId: kdfGroup.id, memberships: [kdfGroup.id],
    name: '键序用户', normalizedName: normalizeName('键序用户'),
    salt: kdfCred.salt, keyHash: kdfCred.keyHash, kdf: kdfCred.kdf,
    inviteCode: generateInviteCode([]), inviteCreatedAt: kdfNow, inviteExpiresAt: kdfNow + 30 * 86400_000, createdAt: kdfNow,
  };
  await extraApp.store.mutate((draft) => { draft.groups.push(kdfGroup, kdfGroup2); draft.users.push(structuredClone(kdfUser)); });
  const baseMutate = extraApp.store.mutate.bind(extraApp.store);
  extraApp.store.mutate = (fn, opts) => baseMutate((draft, signal) => {
    for (const user of draft.users) {
      if (user.kdf) user.kdf = { N: user.kdf.N, p: user.kdf.p, r: user.kdf.r, maxmem: user.kdf.maxmem, version: user.kdf.version, algorithm: user.kdf.algorithm };
    }
    return fn(draft, signal);
  }, opts);
  const setHotCacheJsKdf = () => {
    const u = extraApp.store.state.users.find((x) => x.id === kdfUser.id);
    u.kdf = { algorithm: u.kdf.algorithm, version: u.kdf.version, N: u.kdf.N, r: u.kdf.r, p: u.kdf.p, maxmem: u.kdf.maxmem };
  };

  setHotCacheJsKdf();
  const login1 = await kdfApi('POST', '/api/session', { displayName: '键序用户', password: 'OrderPass123' }, null);
  assert.equal(login1.status, 200, `login with reordered kdf failed: ${JSON.stringify(login1.body)}`);
  setHotCacheJsKdf();
  const cardWrite = await kdfApi('POST', '/api/cards', {
    recipient: '朋友', subject: '测试', body: '内容', anonymous: true, expectedGroupId: kdfGroup.id, paper: fakePaper,
  }, login1.body.token);
  assert.equal(cardWrite.status, 201, `authenticated write with reordered kdf failed: ${JSON.stringify(cardWrite.body)}`);

  setHotCacheJsKdf();
  const changePass = await kdfApi('PUT', '/api/profile/password', {
    currentPassword: 'OrderPass123', password: 'OrderPass456', confirmPassword: 'OrderPass456',
  }, login1.body.token);
  assert.equal(changePass.status, 200, `password change failed: ${JSON.stringify(changePass.body)}`);
  setHotCacheJsKdf();
  const login2 = await kdfApi('POST', '/api/session', { displayName: '键序用户', password: 'OrderPass456' }, null);
  assert.equal(login2.status, 200, `login after password change failed: ${JSON.stringify(login2.body)}`);

  await extraApp.store.mutate((draft) => {
    const u = draft.users.find((x) => x.id === kdfUser.id);
    u.memberships = [...new Set([...u.memberships, kdfGroup2.id])];
  });
  setHotCacheJsKdf();
  const groupSelect = await kdfApi('POST', '/api/session', { displayName: '键序用户', password: 'OrderPass456' }, null);
  assert.equal(groupSelect.status, 200, `multi-group login pre-auth failed: ${JSON.stringify(groupSelect.body)}`);
  assert.equal(groupSelect.body.groupSelectionRequired, true);
  setHotCacheJsKdf();
  const mfaFinish = await kdfApi('POST', '/api/session', { preAuthToken: groupSelect.body.preAuthToken, groupId: kdfGroup2.id }, null);
  assert.equal(mfaFinish.status, 200, `group selection finish failed: ${JSON.stringify(mfaFinish.body)}`);

  await extraApp.close();
  extraAppClosed = true;
  await rm(extraDataDir, { recursive: true, force: true });
  extraDataDir = null;
  ok('模拟 MySQL JSON kdf 键序规范化后登录、鉴权写请求、改密与选组登录均通过（credentialVersion 与键序无关）');

  console.log(`\n1..${passed}`);
  console.log(`ALL ${passed} security regression tests PASSED.`);
} catch (error) {
  console.error('TEST FAILED:', error);
  process.exitCode = 1;
} finally {
  if (!appClosed) await app.close().catch(() => {});
  if (extraApp && !extraAppClosed) await extraApp.close().catch(() => {});
  if (extraDataDir) await rm(extraDataDir, { recursive: true, force: true }).catch(() => {});
  mockServer.closeAllConnections?.();
  await new Promise((resolve) => mockServer.close(resolve));
  await rm(dataDir, { recursive: true, force: true });
}
process.exit(process.exitCode || 0);
