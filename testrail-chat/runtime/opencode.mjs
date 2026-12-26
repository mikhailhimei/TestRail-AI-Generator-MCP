import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createInterface } from 'node:readline';
import { bridgeStateRoot } from './codex-runtime.mjs';

export const installDir = path.join(bridgeStateRoot(), 'opencode');
const wrapper = path.join(installDir, 'node_modules/opencode-ai/bin/opencode');
export const installed = () => existsSync(wrapper);

export function validateOpenCode(key, model) {
  if (!installed()) throw Error('Запустите установщик MCP и выберите 6. OpenCode.');
  if (typeof key !== 'string' || !key.trim() || /[\r\n]/.test(key) || !/^[\w][\w.:/@+-]{0,199}$/.test(model || ''))
    throw Error('Проверьте токен и модель Wormsoft в настройках OpenCode.');
}

// The CLI and any commands it starts receive only a per-run loopback credential.
function gateway(key, model, signal) {
  const nonce = randomUUID();
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/chat/completions' || req.headers.authorization !== 'Bearer ' + nonce)
        return res.writeHead(403).end();
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const response = await fetch('https://ai.wormsoft.ru/api/gpt/chat/completions', {
        method: 'POST', redirect: 'error', signal, body: JSON.stringify({ ...body, model }),
        headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' }
      });
      res.writeHead(response.status, { 'Content-Type': response.headers.get('content-type') || 'application/json' });
      if (!response.body) return res.end();
      Readable.fromWeb(response.body).on('error', () => res.destroy()).pipe(res);
    } catch { res.destroy(); }
  });
  return { nonce, server };
}

export async function runOpenCode({ openCodeKey, model, cwd, prompt, signal, attachments = [], sourceDirectories = [], report, automation = false }) {
  validateOpenCode(openCodeKey, model);
  signal.throwIfAborted();
  const temp = await mkdtemp(path.join(tmpdir(), 'qa-opencode-'));
  const controller = new AbortController();
  const { nonce, server } = gateway(openCodeKey, model, controller.signal);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const allowed = Object.fromEntries(sourceDirectories.map(dir => [path.join(dir, '*').replaceAll('\\','/'), 'allow']));
    const config = {
      enabled_providers: ['wormsoft'], share: 'disabled', autoupdate: false,
      provider: { wormsoft: { npm: '@ai-sdk/openai-compatible', name: 'Wormsoft',
        options: { baseURL: 'http://127.0.0.1:' + server.address().port, apiKey: nonce },
        models: { [model]: { name: model, attachment: true, tool_call: true } } } },
      permission: !automation && !sourceDirectories.length ? { '*': 'deny' } : { '*': 'deny', read: { '*': 'allow', '*.env*': 'deny', '*.pem': 'deny' },
        glob: 'allow', grep: 'allow', list: 'allow', external_directory: { '*': 'deny', ...allowed },
        ...(automation ? { edit: 'allow', bash: 'allow' } : {}) }
    };
    const env = { ...process.env, XDG_CONFIG_HOME: temp, XDG_DATA_HOME: temp, XDG_STATE_HOME: temp,
      OPENCODE_DISABLE_PROJECT_CONFIG: 'true', OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true',
      OPENCODE_DISABLE_AUTOUPDATE: 'true', OPENCODE_DISABLE_MODELS_FETCH: 'true',
      OPENCODE_CONFIG_CONTENT: JSON.stringify(config) };
    delete env.CODEX_BRIDGE_TOKEN;
    const args = ['run','--format','json','--model','wormsoft/' + model, ...attachments.flatMap(file => ['--file',file])];
    signal.throwIfAborted();
    const child = spawn(process.execPath, [wrapper, ...args], { cwd, env, windowsHide: true, detached: process.platform !== 'win32' });
    const closed = once(child, 'close');
    const stop = () => {
      if (!child.pid) return;
      if (process.platform === 'win32') spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
      else try { process.kill(-child.pid, 'SIGTERM'); } catch {}
    };
    signal.addEventListener('abort', stop, { once: true });
    try {
      child.stdin.on('error', () => {});
      child.stdin.end(prompt);
      let answer = '', error = '', stderr = '';
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr = (stderr + chunk).slice(-500); });
      const lines = createInterface({ input: child.stdout });
      lines.on('line', line => {
        let event;
        try { event = JSON.parse(line); } catch { return; }
        if (event.type === 'step_start') answer = '';
        if (event.type === 'text') answer += event.part?.text || '';
        if (event.type === 'tool_use') report?.('OpenCode · ' + event.part.tool + ' · ' + event.part.state?.status);
        if (event.type === 'error') error = event.error?.data?.message || event.error?.name || 'Ошибка модели';
      });
      const [code] = await closed;
      signal.throwIfAborted();
      if (code || error || !answer.trim()) throw Error('OpenCode: ' + (error || stderr || 'Пустой ответ. Проверьте модель и поддержку инструментов.').replaceAll(nonce,'***'));
      return answer.trim();
    } finally { signal.removeEventListener('abort', stop); }
  } finally {
    controller.abort();
    server.close();
    server.closeAllConnections();
    await rm(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}
