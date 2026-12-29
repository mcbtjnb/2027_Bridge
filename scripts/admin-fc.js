import { copyFile, chmod, cp, mkdir, readFile, rm, stat } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { Readable } from 'node:stream';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import OpenApi from '@alicloud/openapi-client';
import FCMod from '@alicloud/fc20230330';
import { Store, resolveDataFile } from '../server/store.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REGION = 'cn-hangzhou';
const FUNCTION_NAME = 'bridge-post-2027';
const ADMIN_FUNCTION = 'bridge-admin-2027';
const VPC_ID = 'vpc-bp1wih6posmrkdjwnjbfh';
const VSWITCH_ID = 'vsw-bp1ut5ngn2hacbdawyaje';
const SECURITY_GROUP_ID = 'sg-bp1dfsz48xb2fvx4h0kv';
const FC = FCMod.default;
const TEST_PASSWORD = 'BridgeTest123!';
const secrets = new Set();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function loadClient() {
  const config = JSON.parse(await readFile(path.join(os.homedir(), '.aliyun', 'config.json'), 'utf8'));
  const credentials = (config.profiles || []).find((item) => item.name === (process.env.ALIYUN_PROFILE || 'christmas'));
  if (!credentials?.access_key_id || !credentials.access_key_secret) throw new Error('阿里云 profile 缺少有效凭据');
  secrets.add(credentials.access_key_secret);
  return new FC(new OpenApi.Config({
    accessKeyId: credentials.access_key_id,
    accessKeySecret: credentials.access_key_secret,
    regionId: REGION,
    readTimeout: 60_000,
    connectTimeout: 10_000,
  }));
}

async function getFunction(fc, name) {
  try {
    const response = await fc.getFunction(name, new FCMod.GetFunctionRequest({}));
    return response.body;
  } catch (error) {
    if (error.statusCode === 404 || error.code === 'FunctionNotFound') return null;
    throw error;
  }
}

async function buildAdminZip() {
  const staging = path.join(ROOT_DIR, '.deploy', 'admin');
  try {
    await rm(staging, { recursive: true, force: true });
    await mkdir(path.join(staging, 'server'), { recursive: true });
    await Promise.all([
      cp(path.join(ROOT_DIR, 'scripts', 'admin-handler.js'), path.join(staging, 'index.js')),
      cp(path.join(ROOT_DIR, 'server', 'store.js'), path.join(staging, 'server', 'store.js')),
      cp(path.join(ROOT_DIR, 'package.json'), path.join(staging, 'package.json')),
      cp(path.join(ROOT_DIR, 'package-lock.json'), path.join(staging, 'package-lock.json')),
    ]);
    execFileSync('npm', ['ci', '--omit=dev', '--ignore-scripts'], { cwd: staging, stdio: 'pipe' });
    execFileSync('zip', ['-qr', 'code.zip', 'index.js', 'server', 'package.json', 'package-lock.json', 'node_modules'], {
      cwd: staging,
      stdio: 'pipe',
    });
    return (await readFile(path.join(staging, 'code.zip'))).toString('base64');
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function ensureAdmin(fc, environmentVariables) {
  const existing = await getFunction(fc, ADMIN_FUNCTION);
  const input = {
    functionName: ADMIN_FUNCTION,
    description: '2027 Bridge private migration and test runner',
    runtime: 'nodejs20',
    handler: 'index.handler',
    code: new FCMod.InputCodeLocation({ zipFile: await buildAdminZip() }),
    memorySize: 256,
    diskSize: 512,
    cpu: 0.15,
    timeout: 60,
    internetAccess: false,
    vpcConfig: new FCMod.VPCConfig({
      vpcId: VPC_ID,
      vSwitchIds: [VSWITCH_ID],
      securityGroupId: SECURITY_GROUP_ID,
    }),
    environmentVariables,
  };
  if (existing) {
    await fc.updateFunction(ADMIN_FUNCTION, new FCMod.UpdateFunctionRequest({ body: new FCMod.UpdateFunctionInput(input) }));
  } else {
    await fc.createFunction(new FCMod.CreateFunctionRequest({ body: new FCMod.CreateFunctionInput(input) }));
  }
}

async function streamText(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString('utf8');
}

async function invoke(fc, payload) {
  const response = await fc.invokeFunction(ADMIN_FUNCTION, new FCMod.InvokeFunctionRequest({
    body: Readable.from([Buffer.from(JSON.stringify(payload))]),
  }));
  const text = await streamText(response.body);
  const result = JSON.parse(text);
  if (!result.ok) throw new Error(result.error || `管理函数调用失败（HTTP ${response.statusCode}）`);
  return result.result;
}

async function deleteAdmin(fc) {
  await fc.deleteFunction(ADMIN_FUNCTION);
}

async function loadMigration() {
  const filePath = resolveDataFile();
  const info = await stat(filePath);
  if (info.size > 5 * 1024 * 1024) throw new Error('本地迁移数据超过 5 MiB，需拆分迁移');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = filePath.replace(/\.json$/, `.backup-${stamp}.json`);
  const staging = path.join(ROOT_DIR, '.deploy', 'migration');
  const stagingFile = path.join(staging, 'river-post.json');
  let source;
  try {
    await copyFile(filePath, backupPath);
    await chmod(backupPath, 0o600);
    await mkdir(staging, { recursive: true });
    await copyFile(filePath, stagingFile);
    source = new Store(stagingFile);
    await source.init();
    return { state: source.state, backup: path.basename(backupPath) };
  } finally {
    if (source) await source.close();
    await rm(staging, { recursive: true, force: true });
  }
}

async function main() {
  const command = process.argv[2];
  if (!['seed-test', 'cleanup-test', 'create-user', 'grant-admin', 'migrate'].includes(command)) {
    console.log('用法：node scripts/admin-fc.js seed-test | cleanup-test | create-user | grant-admin | migrate');
    return;
  }
  const fc = await loadClient();
  const production = await getFunction(fc, FUNCTION_NAME);
  if (!production) throw new Error('生产函数尚未部署');
  const environment = production.environmentVariables || {};
  for (const key of ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']) {
    if (!environment[key]) throw new Error(`生产函数缺少 ${key}`);
  }
  secrets.add(environment.DB_PASSWORD);
  const environmentVariables = Object.fromEntries(['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']
    .map((key) => [key, environment[key]]));
  await ensureAdmin(fc, environmentVariables);
  await sleep(3000);
  if (command === 'seed-test') {
    const result = await invoke(fc, { action: command, name: '__bridge_tester__', password: TEST_PASSWORD });
    return { ...result, password: TEST_PASSWORD, adminFunctionRetained: true };
  }
  if (['create-user', 'grant-admin'].includes(command)) {
    const result = await invoke(fc, { action: command, name: process.argv[3] });
    await deleteAdmin(fc);
    return { ...result, adminFunctionDeleted: true };
  }
  if (command === 'cleanup-test') {
    const result = await invoke(fc, { action: command });
    await deleteAdmin(fc);
    return { ...result, adminFunctionDeleted: true };
  }
  const migration = await loadMigration();
  const result = await invoke(fc, { action: command, state: migration.state });
  await deleteAdmin(fc);
  return { ...result, backup: migration.backup, adminFunctionDeleted: true };
}

main().then((result) => {
  if (result) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}).catch((error) => {
  let message = String(error?.message || error);
  for (const value of secrets) message = message.replaceAll(value, '[redacted]');
  console.error(`[admin] ${message}`);
  process.exitCode = 1;
});
