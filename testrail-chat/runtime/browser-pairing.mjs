import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';

export function openPairingBrowser(url) {
  const [binary, args] = process.platform === 'win32'
    ? ['rundll32.exe', ['url.dll,FileProtocolHandler', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  return new Promise((resolve, reject) => {
    const child = spawn(binary, args, { shell: false, windowsHide: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(Error('Не удалось открыть браузер')));
  });
}

export function createBrowserPairing({ openBrowser = openPairingBrowser, timeoutMs = 60_000 } = {}) {
  const requests = new Map();
  const html = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'Referrer-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'" });
    res.end(`<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>TestRail AI Generator</title><style>body{font:16px system-ui;max-width:650px;margin:70px auto;padding:24px;line-height:1.6}button{font:inherit;padding:10px 20px;margin:12px 12px 0 0;cursor:pointer}code{overflow-wrap:anywhere}.help-tooltip{position:relative;display:inline-block;font-size:16px}.tooltip-icon{border:1px solid;border-radius:50%;padding:0;width:24px;height:24px;margin:0;cursor:help}.help-tooltip-popup{display:none;position:absolute;top:30px;right:0;width:260px;padding:12px;background:#fff;border:1px solid #aaa;border-radius:8px;box-shadow:0 4px 16px #0002;font-weight:normal}.help-tooltip:hover .help-tooltip-popup,.help-tooltip:focus-within .help-tooltip-popup{display:block}</style><h1>TestRail AI Generator</h1>${body}</html>`);
  };
  return {
    confirm(origin, baseUrl) {
      if (!/^chrome-extension:\/\/[a-p]{32}$/.test(origin)) return Promise.resolve(false);
      const existing = [...requests.values()].find(item => item.origin === origin && item.baseUrl === baseUrl);
      if (existing) { existing.reopen(); return existing.promise; }
      const id = randomBytes(32).toString('hex'), secret = randomBytes(32).toString('hex');
      let resolveApproval, timer;
      const promise = new Promise(resolve => { resolveApproval = resolve; });
      const finish = allowed => {
        if (!requests.has(id)) return;
        clearTimeout(timer); requests.delete(id); resolveApproval(allowed);
      };
      const reopen = () => {
        clearTimeout(timer);
        timer = setTimeout(() => finish(false), timeoutMs);
        timer.unref();
        Promise.resolve().then(() => openBrowser(`${baseUrl}/pair/confirm/${id}`)).catch(() => finish(false));
      };
      requests.set(id, { origin, baseUrl, secret, finish, reopen, promise });
      reopen();
      return promise;
    },
    handle(req, res) {
      if (!req.url?.startsWith('/pair/confirm/')) return false;
      const match = /^\/pair\/confirm\/([a-f0-9]{64})(?:\/([a-f0-9]{64})\/(allow|deny))?$/.exec(req.url);
      const pending = match && requests.get(match[1]);
      if (!pending) { html(res, 410, '<p>Запрос подключения истёк. Повторите подключение в расширении.</p>'); return true; }
      if (req.headers.host !== new URL(pending.baseUrl).host || (req.headers.origin && req.headers.origin !== pending.baseUrl)) {
        html(res, 403, '<p>Источник запроса запрещён.</p>'); return true;
      }
      if (req.method === 'GET' && !match[2]) {
        const action = `/pair/confirm/${match[1]}/${pending.secret}`;
        html(res, 200, `<h2>Разрешить подключение расширения? <span class="help-tooltip"><button class="tooltip-icon" type="button" aria-label="О доступе расширения" aria-describedby="pair-help">?</button><span id="pair-help" class="help-tooltip-popup" role="tooltip">Расширение сможет работать с локальным сервером TestRail AI Generator. Разрешайте доступ, только если вы нажали «Подключить» в расширении.</span></span></h2><p><code>${pending.origin}</code></p><form method="post" action="${action}/allow"><button type="submit">Разрешить подключение</button><button type="submit" formaction="${action}/deny">Отказать</button></form>`);
      } else if (req.method === 'POST' && match[2] === pending.secret && req.headers.origin === pending.baseUrl) {
        pending.finish(match[3] === 'allow');
        html(res, 200, `<p>${match[3] === 'allow' ? 'Подключение разрешено. Вернитесь в расширение.' : 'В подключении отказано.'}</p>`);
      } else html(res, 403, '<p>Подтверждение не принято.</p>');
      return true;
    },
    close() { for (const pending of requests.values()) pending.finish(false); }
  };
}
