import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = fileURLToPath(new URL('..', import.meta.url));
const viteBin = path.join(rootDir, 'node_modules', 'vite', 'bin', 'vite.js');
const running = new Set();
let shuttingDown = false;
let exitCode = 0;

function maybeExit() {
  if (shuttingDown && running.size === 0) process.exit(exitCode);
}

function shutdown(signal = 'SIGTERM', code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  exitCode = code;
  for (const child of running) {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal);
  }
  const forceTimer = setTimeout(() => {
    for (const child of running) {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  }, 3000);
  forceTimer.unref();
  maybeExit();
}

function start(name, args, env = process.env) {
  const child = spawn(process.execPath, args, {
    cwd: rootDir,
    env,
    stdio: 'inherit',
  });
  running.add(child);
  let settled = false;
  const onDone = (code, signal) => {
    if (settled) return;
    settled = true;
    running.delete(child);
    if (!shuttingDown) {
      shutdown(signal || 'SIGTERM', Number.isInteger(code) && code !== 0 ? code : 1);
    } else {
      maybeExit();
    }
  };
  child.on('error', (error) => {
    console.error(`[dev] ${name} 启动失败：${error.message}`);
    onDone(1, null);
  });
  child.on('exit', (code, signal) => onDone(code, signal));
  return child;
}

const host = process.env.HOST || '127.0.0.1';

start('API 服务', [path.join(rootDir, 'server.js'), '--api-only', '--port', '8787', '--host', host], {
  ...process.env,
  HOST: host,
  MAINTENANCE_MODE: 'false',
  ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS || '',
});
start('Vite', [viteBin, '--host', host, ...process.argv.slice(2)]);

process.on('SIGINT', () => shutdown('SIGINT', 0));
process.on('SIGTERM', () => shutdown('SIGTERM', 0));
process.on('SIGHUP', () => shutdown('SIGHUP', 0));
