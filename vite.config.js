import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, loadEnv } from 'vite';

const ROOT_DIR = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const apiOrigin = env.VITE_API_ORIGIN ? new URL(env.VITE_API_ORIGIN).origin : '';
  return {
    base: env.VITE_BASE_PATH || '/',
    plugins: [
      ...(command === 'serve' ? [{
        name: 'dev-entry-html',
        configureServer(server) {
          server.middlewares.use(async (req, res, next) => {
            const pathname = String(req.url || '').split('?')[0];
            if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
              try {
                const html = await readFile(path.join(ROOT_DIR, 'index.dev.html'), 'utf8');
                res.statusCode = 200;
                res.setHeader('Content-Type', 'text/html; charset=utf-8');
                res.end(await server.transformIndexHtml(req.url, html));
                return;
              } catch {}
            }
            next();
          });
        },
      }] : []),
      {
      name: 'content-security-policy',
      transformIndexHtml: {
        order: 'post',
        handler(html) {
          const csp = `default-src 'self'; base-uri 'self'; object-src 'none'; form-action 'self'; script-src 'self' https://o.alicdn.com https://g.alicdn.com https://x.alicdn.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://o.alicdn.com https://g.alicdn.com https://static-captcha.aliyuncs.com; font-src 'self' https://o.alicdn.com https://g.alicdn.com; connect-src 'self' ${apiOrigin} https://*.captcha-open.aliyuncs.com https://*.captcha-open-b.aliyuncs.com https://cloudauth-device.aliyuncs.com https://cn-shanghai.device.saf.aliyuncs.com https://cloudauth-device-dualstack.cn-shanghai.aliyuncs.com; worker-src 'self' blob:`;
          const meta = `<meta http-equiv="Content-Security-Policy" content="${csp.replace(/"/g, '&quot;')}">`;
          return html.replace(/<head[^>]*>/i, (open) => `${open}\n    ${meta}`);
        },
      },
      },
    ],
    server: {
      host: '127.0.0.1',
      allowedHosts: ['localhost', '127.0.0.1', '::1'],
      fs: {
        deny: [
          '.env',
          '.env.*',
          '*.{crt,pem,key}',
          '**/.git/**',
          '**/data/**',
          '**/server/**',
          '**/scripts/**',
          'server.js',
          'vite.config.js',
          '*.md',
          'package.json',
          'package-lock.json',
          'pnpm-lock.yaml',
          'yarn.lock',
          '*.lock',
          '*.bak',
          '*.bak.*',
          '*.orig',
          '*.backup',
          '*.tmp',
          '*.log',
        ],
      },
      proxy: {
        '/api': {
          target: 'http://127.0.0.1:8787',
        },
      },
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('/three/build/') || id.includes('/three/src/')) return 'three-core';
            if (id.includes('/three/examples/')) return 'three-addons';
          },
        },
      },
    },
  };
});
