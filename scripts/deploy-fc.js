import { cp, mkdir, readFile, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import OpenApi from '@alicloud/openapi-client';
import FCMod from '@alicloud/fc20230330';
import RDSMod from '@alicloud/rds20140815';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const REGION = 'cn-hangzhou';
const FUNCTION_NAME = 'bridge-post-2027';
const RDS_INSTANCE_ID = 'rm-bp149fp62864sf2ja';
const DB_NAME = 'bridge_post';
const DB_USER = 'bridge_app';
const PAGES_ORIGIN = 'https://mcbtjnb.github.io';
const VPC_ID = 'vpc-bp1wih6posmrkdjwnjbfh';
const VSWITCH_ID = 'vsw-bp1ut5ngn2hacbdawyaje';
const SECURITY_GROUP_ID = 'sg-bp1dfsz48xb2fvx4h0kv';
const FC = FCMod.default;
const RDS = RDSMod.default;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const secrets = new Set();

async function loadClients() {
  const config = JSON.parse(await readFile(path.join(os.homedir(), '.aliyun', 'config.json'), 'utf8'));
  const credentials = (config.profiles || []).find((item) => item.name === (process.env.ALIYUN_PROFILE || 'christmas'));
  if (!credentials?.access_key_id || !credentials.access_key_secret) throw new Error('阿里云 profile 缺少有效凭据');
  secrets.add(credentials.access_key_secret);
  const options = {
    accessKeyId: credentials.access_key_id,
    accessKeySecret: credentials.access_key_secret,
    regionId: REGION,
    readTimeout: 30_000,
    connectTimeout: 10_000,
  };
  return { fc: new FC(new OpenApi.Config(options)), rds: new RDS(new OpenApi.Config(options)) };
}

async function getFunction(fc, required = false) {
  try {
    const response = await fc.getFunction(FUNCTION_NAME, new FCMod.GetFunctionRequest({}));
    return response.body;
  } catch (error) {
    if (!required && (error.statusCode === 404 || error.code === 'FunctionNotFound')) return null;
    throw error;
  }
}

async function getTrigger(fc) {
  try {
    const response = await fc.getTrigger(FUNCTION_NAME, 'http');
    return response.body;
  } catch (error) {
    if (error.statusCode === 404 || error.code === 'TriggerNotFound') return null;
    throw error;
  }
}

async function getDatabase(rds) {
  const response = await rds.describeDatabases(new RDSMod.DescribeDatabasesRequest({
    DBInstanceId: RDS_INSTANCE_ID,
    DBName: DB_NAME,
    pageSize: 100,
  }));
  return (response.body.databases?.database || []).find((item) => item.DBName === DB_NAME) || null;
}

async function getAccount(rds) {
  const response = await rds.describeAccounts(new RDSMod.DescribeAccountsRequest({
    DBInstanceId: RDS_INSTANCE_ID,
    accountName: DB_USER,
    pageSize: 100,
  }));
  return (response.body.accounts?.DBInstanceAccount || []).find((item) => item.accountName === DB_USER) || null;
}

async function waitForDatabase(rds) {
  for (let attempt = 0; attempt < 40; attempt += 1) {
    const database = await getDatabase(rds);
    if (database?.DBStatus === 'Running') return database;
    await sleep(1500);
  }
  throw new Error('等待 RDS 数据库就绪超时');
}

async function ensureDatabase(rds, password, resetPassword) {
  const account = await getAccount(rds);
  if (!account) {
    await rds.createAccount(new RDSMod.CreateAccountRequest({
      DBInstanceId: RDS_INSTANCE_ID,
      accountName: DB_USER,
      accountPassword: password,
      accountType: 'Normal',
      accountDescription: '2027 Bridge application',
    }));
  } else if (resetPassword) {
    await rds.resetAccountPassword(new RDSMod.ResetAccountPasswordRequest({
      DBInstanceId: RDS_INSTANCE_ID,
      accountName: DB_USER,
      accountPassword: password,
    }));
  }
  if (!(await getDatabase(rds))) {
    await rds.createDatabase(new RDSMod.CreateDatabaseRequest({
      DBInstanceId: RDS_INSTANCE_ID,
      DBName: DB_NAME,
      characterSetName: 'utf8mb4',
      collationName: 'utf8mb4_general_ci',
      DBDescription: '2027 Bridge post data',
      accountName: DB_USER,
      accountPrivilege: 'ReadWrite',
    }));
    await waitForDatabase(rds);
    return;
  }
  const current = await getAccount(rds);
  const privileges = current?.databasePrivileges?.databasePrivilege || [];
  if (!privileges.some((item) => item.DBName === DB_NAME && item.accountPrivilege === 'ReadWrite')) {
    await rds.grantAccountPrivilege(new RDSMod.GrantAccountPrivilegeRequest({
      DBInstanceId: RDS_INSTANCE_ID,
      accountName: DB_USER,
      DBName: DB_NAME,
      accountPrivilege: 'ReadWrite',
    }));
  }
}

async function buildZip() {
  const staging = path.join(ROOT_DIR, '.deploy', 'fc');
  try {
    await rm(staging, { recursive: true, force: true });
    await mkdir(staging, { recursive: true });
    await Promise.all([
      cp(path.join(ROOT_DIR, 'server.js'), path.join(staging, 'server.js')),
      cp(path.join(ROOT_DIR, 'server'), path.join(staging, 'server'), { recursive: true }),
      cp(path.join(ROOT_DIR, 'package.json'), path.join(staging, 'package.json')),
      cp(path.join(ROOT_DIR, 'package-lock.json'), path.join(staging, 'package-lock.json')),
    ]);
    execFileSync('npm', ['ci', '--omit=dev', '--ignore-scripts'], { cwd: staging, stdio: 'pipe' });
    execFileSync('zip', ['-qr', 'code.zip', 'server.js', 'server', 'package.json', 'package-lock.json', 'node_modules'], {
      cwd: staging,
      stdio: 'pipe',
    });
    return (await readFile(path.join(staging, 'code.zip'))).toString('base64');
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function deploy() {
  if (process.argv.slice(2).some((arg) => arg !== '--')) throw new Error('该命令不接受参数');
  const { fc, rds } = await loadClients();
  const existing = await getFunction(fc);
  const account = await getAccount(rds);
  const existingPassword = existing?.environmentVariables?.DB_PASSWORD;
  if (existing && !existingPassword && !process.env.DB_PASSWORD) {
    throw new Error('函数中缺少可复用的数据库凭据；请通过环境变量 DB_PASSWORD 提供');
  }
  const resetPassword = !existing && Boolean(account) && !process.env.DB_PASSWORD;
  const password = existingPassword || process.env.DB_PASSWORD || `Bp1!${randomBytes(21).toString('base64url')}`;
  const totpKey = existing?.environmentVariables?.TOTP_KEY || randomBytes(32).toString('hex');
  secrets.add(password);
  secrets.add(totpKey);
  const zipFile = await buildZip();
  await ensureDatabase(rds, password, resetPassword);
  const dbConfig = {
    host: `${RDS_INSTANCE_ID}.mysql.rds.aliyuncs.com`,
    port: 3306,
    user: DB_USER,
    password,
    database: DB_NAME,
  };
  let smsSecrets = {};
  try {
    const raw = JSON.parse(await readFile(path.join(os.homedir(), '.bridge-sms-secrets.json'), 'utf8'));
    for (const [key, value] of Object.entries(raw || {})) {
      if (/^(SMS_|CAPTCHA_)/.test(key) && typeof value === 'string' && value) smsSecrets[key] = value;
    }
  } catch {}
  for (const value of Object.values(smsSecrets)) secrets.add(value);
  const input = {
    functionName: FUNCTION_NAME,
    description: '2027 Bridge API with SSE and MySQL',
    runtime: 'custom.debian10',
    handler: 'index.handler',
    code: new FCMod.InputCodeLocation({ zipFile }),
    customRuntimeConfig: new FCMod.CustomRuntimeConfig({
      command: ['/var/fc/lang/nodejs20/bin/node'],
      args: ['server.js', '--api-only', '--host', '0.0.0.0', '--port', '9000'],
      port: 9000,
    }),
    memorySize: 512,
    diskSize: 512,
    cpu: 0.3,
    timeout: 86400,
    idleTimeout: 300,
    instanceConcurrency: 50,
    internetAccess: true,
    vpcConfig: new FCMod.VPCConfig({
      vpcId: VPC_ID,
      vSwitchIds: [VSWITCH_ID],
      securityGroupId: SECURITY_GROUP_ID,
    }),
    environmentVariables: {
      ...(existing?.environmentVariables || {}),
      NODE_ENV: 'production',
      HOST: '0.0.0.0',
      PORT: '9000',
      TRUST_PROXY: '1',
      ALLOWED_ORIGINS: PAGES_ORIGIN,
      TOTP_KEY: totpKey,
      DB_HOST: dbConfig.host,
      DB_PORT: '3306',
      DB_USER: DB_USER,
      DB_PASSWORD: password,
      DB_NAME: DB_NAME,
      ...smsSecrets,
    },
  };
  if (existing) {
    await fc.updateFunction(FUNCTION_NAME, new FCMod.UpdateFunctionRequest({ body: new FCMod.UpdateFunctionInput(input) }));
  } else {
    await fc.createFunction(new FCMod.CreateFunctionRequest({ body: new FCMod.CreateFunctionInput(input) }));
  }
  const trigger = await getTrigger(fc);
  const triggerConfig = JSON.stringify({
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    authType: 'anonymous',
    disableURLInternet: false,
  });
  let deployedTrigger;
  if (trigger) {
    const response = await fc.updateTrigger(FUNCTION_NAME, 'http', new FCMod.UpdateTriggerRequest({
      body: new FCMod.UpdateTriggerInput({ triggerConfig }),
    }));
    deployedTrigger = response.body;
  } else {
    const response = await fc.createTrigger(FUNCTION_NAME, new FCMod.CreateTriggerRequest({
      body: new FCMod.CreateTriggerInput({
        triggerName: 'http',
        triggerType: 'http',
        qualifier: 'LATEST',
        description: '2027 Bridge public HTTPS API',
        triggerConfig,
      }),
    }));
    deployedTrigger = response.body;
  }
  return {
    functionName: FUNCTION_NAME,
    apiOrigin: deployedTrigger.httpTrigger?.urlInternet || trigger?.httpTrigger?.urlInternet,
    database: DB_NAME,
  };
}

deploy().then((result) => {
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}).catch((error) => {
  let message = String(error?.message || error);
  for (const value of secrets) message = message.replaceAll(value, '[redacted]');
  console.error(`[deploy] ${message}`);
  process.exitCode = 1;
});
