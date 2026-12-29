import { defineConfig, loadEnv } from 'vite';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const apiOrigin = env.VITE_API_ORIGIN ? new URL(env.VITE_API_ORIGIN).origin : '';
  return {
    base: env.VITE_BASE_PATH || '/',
    plugins: [{
      name: 'content-security-policy',
      transformIndexHtml: () => [{
        tag: 'meta',
        attrs: {
          'http-equiv': 'Content-Security-Policy',
          content: `default-src 'self'; base-uri 'self'; object-src 'none'; form-action 'self'; script-src 'self' https://o.alicdn.com https://g.alicdn.com https://x.alicdn.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://o.alicdn.com https://g.alicdn.com https://static-captcha.aliyuncs.com; font-src 'self' https://o.alicdn.com https://g.alicdn.com; connect-src 'self' ${apiOrigin} https://*.captcha-open.aliyuncs.com https://*.captcha-open-b.aliyuncs.com https://cloudauth-device.aliyuncs.com https://cn-shanghai.device.saf.aliyuncs.com https://cloudauth-device-dualstack.cn-shanghai.aliyuncs.com; worker-src 'self' blob:`,
        },
        injectTo: 'head',
      }],
    }],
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
