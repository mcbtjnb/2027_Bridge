if (window.self !== window.top) {
  const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
  const target = escapeHtml(`${window.location.origin}${window.location.pathname}`);
  document.open();
  document.write(`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>请直接访问新年邮局</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0b1520;color:#dce9ed;font:15px/1.7 system-ui,sans-serif}main{max-width:520px;margin:24px;padding:28px;border:1px solid rgba(184,216,227,.25);border-radius:12px;background:#11202d}a{display:inline-block;margin-top:8px;padding:10px 18px;border-radius:8px;background:#b8d8e3;color:#0b1520;text-decoration:none;font-weight:600}code{word-break:break-all;color:#a9bdc6;font-size:13px}</style></head><body><main><h1>请在新标签页直接打开本站</h1><p>检测到本站被嵌入在其他网页中。为防止误点登录、发卡或管理操作，已停止加载业务功能。</p><a href="${target}" target="_blank" rel="noopener noreferrer">在新标签页打开新年邮局</a><p><code>${target}</code></p></main></body></html>`);
  document.close();
  throw new Error('Framed context blocked');
}
