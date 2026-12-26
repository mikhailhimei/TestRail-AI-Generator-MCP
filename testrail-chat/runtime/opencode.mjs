import {apiBase} from './opencode-profile.mjs';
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
const wrapper = () => path.join(bridgeStateRoot(), 'opencode', 'node_modules/opencode-ai/bin/opencode');
export const installed = () => existsSync(wrapper());

// Legacy clients send a string only for Wormsoft. Keep credentials in the
// transient request, outside the CLI environment and persisted job snapshots.
export function openCodeEndpoint(profile) {
  const legacy = typeof profile === 'string';
  const { baseUrl, apiKey } = legacy
    ? {baseUrl: 'https://ai.wormsoft.ru/api/gpt', apiKey: profile}
    : profile ?? {};
  if (typeof apiKey !== 'string' || /[\r\n]/.test(apiKey) || (legacy && !apiKey.trim()))
    throw Error('Проверьте токен OpenCode.');
  return { endpoint: apiBase(baseUrl) + '/chat/completions', apiKey: apiKey.trim() };
}

export function validateOpenCode(key, model) {
  if (!installed()) throw Error('Запустите установщик MCP и выберите 6. OpenCode.');
  if (typeof model !== 'string' || !model.trim() || model.length > 200 || /[\x00-\x1f]/.test(model))
    throw Error('Укажите модель OpenCode.');
  return openCodeEndpoint(key);
}

// The CLI and any commands it starts receive only a per-run loopback credential.
function gateway({endpoint, apiKey}, model, signal) {
  const nonce = randomUUID();
  const server = createServer(async (req, res) => {
    try {
      if (req.method !== 'POST' || req.url !== '/chat/completions' || req.headers.authorization !== 'Bearer ' + nonce)
        return res.writeHead(403).end();
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString());
      const response = await fetch(endpoint, {
        method: 'POST', redirect: 'error', signal, body: JSON.stringify({ ...body, model }),
        headers: { ...(apiKey ? {Authorization: 'Bearer ' + apiKey} : {}), 'Content-Type': 'application/json' }
      });
      if (!response.ok) {
        await response.body?.cancel();
        res.writeHead(response.status, {'Content-Type':'application/json'});
        return res.end(JSON.stringify({error:{message:'API OpenCode HTTP '+response.status+'. Проверьте URL, токен, доступ к модели и поддержку Chat Completions.'}}));
      }
      res.writeHead(response.status, { 'Content-Type': response.headers.get('content-type') || 'application/json' });
      if (!response.body) return res.end();
      Readable.fromWeb(response.body).on('error', () => res.destroy()).pipe(res);
    } catch { res.destroy(); }
  });
  return { nonce, server };
}

export async function runOpenCode({ openCodeKey, model, cwd, prompt, signal, attachments = [], sourceDirectories = [], report, automation = false }) {
  const upstream = validateOpenCode(openCodeKey, model);
  signal.throwIfAborted();
  const temp = await mkdtemp(path.join(tmpdir(), 'qa-opencode-'));
  const controller = new AbortController();
  const { nonce, server } = gateway(upstream, model, controller.signal);
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const allowed = Object.fromEntries(sourceDirectories.map(dir => [path.join(dir, '*').replaceAll('\\','/'), 'allow']));
    const config = {
      enabled_providers: ['qaapi'], share: 'disabled', autoupdate: false,
      provider: { qaapi: { npm: '@ai-sdk/openai-compatible', name: 'QA API',
        options: { baseURL: 'http://127.0.0.1:' + server.address().port, apiKey: nonce },
        models: { selected: { name: 'Selected model', attachment: true, tool_call: true } } } },
      permission: !automation && !sourceDirectories.length ? { '*': 'deny' } : { '*': 'deny', read: { '*': 'allow', '*.env*': 'deny', '*.pem': 'deny', '*/.opencode-profiles/*': 'deny' },
        glob: 'allow', grep: 'allow', list: 'allow', external_directory: { '*': 'deny', ...allowed },
        ...(automation ? { edit: 'allow', bash: 'allow' } : {}) }
    };
    const env = { ...process.env, XDG_CONFIG_HOME: temp, XDG_DATA_HOME: temp, XDG_STATE_HOME: temp,
      OPENCODE_DISABLE_PROJECT_CONFIG: 'true', OPENCODE_DISABLE_DEFAULT_PLUGINS: 'true',
      OPENCODE_DISABLE_AUTOUPDATE: 'true', OPENCODE_DISABLE_MODELS_FETCH: 'true',
      OPENCODE_CONFIG_CONTENT: JSON.stringify(config) };
    delete env.CODEX_BRIDGE_TOKEN;
    const args = ['run','--format','json','--model','qaapi/selected', ...attachments.flatMap(file => ['--file',file])];
    signal.throwIfAborted();
    const child = spawn(process.execPath, [wrapper(), ...args], { cwd, env, windowsHide: true, detached: process.platform !== 'win32' });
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
