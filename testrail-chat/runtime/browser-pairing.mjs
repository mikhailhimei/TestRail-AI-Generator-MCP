import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';

const pairingStyles = `
  :root { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #182740; background: #f3f6fb; font-synthesis: none; color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; min-height: 100dvh; display: grid; place-items: center; padding: 40px 24px; background: radial-gradient(ellipse at 50% 0%, #dceaff 0, transparent 60%); line-height: 1.5; }
  .pairing-shell { width: min(100%, 560px); }
  .brand { display: flex; align-items: center; justify-content: center; gap: 12px; margin-bottom: 28px; }
  .brand-mark { display: grid; place-items: center; width: 40px; height: 40px; border: 1px solid #d7e5fb; border-radius: 12px; background: #fff; color: #0969da; box-shadow: 0 3px 8px #183b6810; }
  .brand-name { font-size: 16px; font-weight: 650; letter-spacing: -.3px; }
  .brand-name span { color: #0969da; }
  .pairing-card { padding: 40px; border: 1px solid #e0e7f1; border-radius: 24px; background: #fff; box-shadow: 0 24px 64px -24px #24477730, 0 2px 6px #24477705; }
  .connection-icon { display: grid; place-items: center; width: 64px; height: 64px; margin-bottom: 28px; border: 1px solid #dceaff; border-radius: 20px; background: #eff6ff; color: #0969da; }
  svg { display: block; }
  .heading-row { display: flex; align-items: baseline; gap: 10px; margin-bottom: 28px; }
  h1 { margin: 0; font-size: clamp(24px, 4vw, 28px); font-weight: 650; line-height: 1.25; letter-spacing: -.8px; text-wrap: balance; }
  .origin-field { padding: 16px 18px; border: 1px solid #e2e8f0; border-radius: 12px; background: #f8fafd; }
  .origin-label { display: block; margin-bottom: 8px; color: #5f6f85; font-size: 12px; font-weight: 600; }
  code { display: block; color: #334764; font: 13px/1.7 ui-monospace, "Cascadia Code", Consolas, monospace; overflow-wrap: anywhere; }
  form { display: flex; gap: 12px; margin-top: 28px; padding-top: 24px; border-top: 1px solid #edf0f5; }
  button { font: inherit; cursor: pointer; -webkit-tap-highlight-color: transparent; }
  .action { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 46px; padding: 12px 18px; border: 1px solid #dce3ee; border-radius: 10px; background: #fff; color: #40516a; font-size: 14px; font-weight: 600; transition: background .15s, border-color .15s, box-shadow .15s; }
  .action:hover { background: #f3f6fb; border-color: #bdcadc; }
  .action-primary { flex: 1; border-color: #0969da; background: #0969da; color: #fff; box-shadow: 0 3px 6px #0969da20; }
  .action-primary:hover { border-color: #075bbd; background: #075bbd; box-shadow: 0 4px 10px #0969da30; }
  button:focus-visible { outline: 3px solid #8cbbfa; outline-offset: 4px; }
  .help-tooltip { position: relative; display: inline-flex; flex: 0 0 auto; vertical-align: middle; }
  .tooltip-icon { display: grid; place-items: center; width: 22px; height: 22px; padding: 0; border: 1px solid #c9d4e3; border-radius: 50%; background: #fff; color: #667992; font-size: 13px; font-weight: 600; cursor: help; }
  .tooltip-icon:hover { color: #0969da; border-color: #0969da; background: #eff6ff; }
  .help-tooltip-popup { visibility: hidden; opacity: 0; position: absolute; z-index: 1; top: calc(100% + 10px); right: -8px; width: min(280px, calc(100vw - 64px)); padding: 14px 16px; border: 1px solid #dce3ee; border-radius: 12px; background: #fff; color: #40516a; box-shadow: 0 8px 28px #18274020; font-size: 13px; font-weight: 400; line-height: 1.6; letter-spacing: normal; }
  .help-tooltip-popup::before { content: ""; position: absolute; inset: -12px 0 auto; height: 12px; }
  .help-tooltip:hover .help-tooltip-popup, .help-tooltip:focus-within .help-tooltip-popup { visibility: visible; opacity: 1; }
  .pairing-shell:has(.state-card) { max-width: 440px; }
  .state-card { padding: 32px 28px; text-align: center; border-radius: 20px; }
  .state-card .connection-icon { width: 52px; height: 52px; margin: 0 auto 20px; border-radius: 16px; }
  .state-card .connection-icon svg { width: 26px; height: 26px; }
  .state-card .heading-row { display: block; margin-bottom: 0; }
  .state-card h1 { display: inline; font-size: 22px; line-height: 1.4; letter-spacing: -.5px; }
  .state-card .help-tooltip { margin-left: 8px; vertical-align: 2px; text-align: left; }
  .state-expired .connection-icon { color: #667992; background: #f3f6fb; border-color: #e2e8f0; }
  .state-success .connection-icon { color: #198754; background: #effaf4; border-color: #d3efdf; }
  .state-error .connection-icon { color: #9a6700; background: #fff8e8; border-color: #f3e4be; }
  @media (max-width: 520px) {
    body { padding: 24px 16px; }
    .brand { margin-bottom: 22px; }
    .pairing-card { padding: 28px 24px; border-radius: 20px; }
    form { flex-direction: column; }
    .action { width: 100%; }
    .help-tooltip-popup { position: fixed; top: auto; bottom: 24px; left: 24px; right: 24px; width: auto; }
  }
  @media (prefers-reduced-motion: reduce) { .action { transition: none; } }
`;

const icon = (paths, size = 28) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const connectionIcon = icon('<rect x="3" y="4" width="18" height="13" rx="3"/><path d="M8 21h8m-4-4v4m-4-10 3 3 5-5"/>', 32);
// Static HTML counterpart of HelpTooltip: this page runs without React or JavaScript.
const helpTooltip = (label, text) => `<span class="help-tooltip"><button class="tooltip-icon" type="button" aria-label="${label}" aria-describedby="pair-help">?</button><span id="pair-help" class="help-tooltip-popup" role="tooltip">${text}</span></span>`;
const stateCard = (title, help, state = 'error') => {
  const symbol = state === 'success' ? '<path d="m5 12 4 4L19 6"/>'
    : state === 'expired' ? '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'
    : '<circle cx="12" cy="12" r="9"/><path d="M12 7v6m0 4h.01"/>';
  return `<section class="pairing-card state-card state-${state}" aria-labelledby="pair-title"><div class="connection-icon">${icon(symbol, 32)}</div><div class="heading-row"><h1 id="pair-title">${title}</h1>${helpTooltip('О состоянии подключения', help)}</div></section>`;
};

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
    res.end(`<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>TestRail AI Generator</title><style>${pairingStyles}</style></head><body><main class="pairing-shell"><header class="brand"><span class="brand-mark">${icon('<path d="m7 12 3 3 7-7"/><rect x="3" y="3" width="18" height="18" rx="5"/>', 24)}</span><span class="brand-name">TestRail <span>AI Generator</span></span></header>${body}</main></body></html>`);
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
      if (!pending) { html(res, 410, stateCard('Время ожидания истекло', 'Запрос подключения больше не действует. Нажмите «Подключить» в расширении, чтобы открыть новый запрос.', 'expired')); return true; }
      if (req.headers.host !== new URL(pending.baseUrl).host || (req.headers.origin && req.headers.origin !== pending.baseUrl)) {
        html(res, 403, stateCard('Источник запроса запрещён', 'Начните подключение из расширения и используйте открывшуюся страницу подтверждения.')); return true;
      }
      if (req.method === 'GET' && !match[2]) {
        const action = `/pair/confirm/${match[1]}/${pending.secret}`;
        html(res, 200, `<section class="pairing-card" aria-labelledby="pair-title"><div class="connection-icon">${connectionIcon}</div><div class="heading-row"><h1 id="pair-title">Разрешить подключение расширения?</h1>${helpTooltip('О доступе расширения', 'Расширение сможет работать с локальным сервером TestRail AI Generator. Разрешайте доступ, только если вы нажали «Подключить» в расширении.')}</div><div class="origin-field"><span class="origin-label">Адрес расширения</span><code>${pending.origin}</code></div><form method="post" action="${action}/allow"><button class="action action-primary" type="submit">Разрешить подключение</button><button class="action" type="submit" formaction="${action}/deny">Отказать</button></form></section>`);
      } else if (req.method === 'POST' && match[2] === pending.secret && req.headers.origin === pending.baseUrl) {
        pending.finish(match[3] === 'allow');
        html(res, 200, match[3] === 'allow'
          ? stateCard('Подключение разрешено', 'Вернитесь в расширение. Эту вкладку можно закрыть.', 'success')
          : stateCard('В подключении отказано', 'Доступ не предоставлен. При необходимости повторите подключение в расширении.'));
      } else html(res, 403, stateCard('Подтверждение не принято', 'Повторите подключение из расширения и подтвердите его на открывшейся странице.'));
      return true;
    },
    close() { for (const pending of requests.values()) pending.finish(false); }
  };
}
