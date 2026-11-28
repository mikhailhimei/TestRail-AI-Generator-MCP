import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const unknown = (basis = 'unavailable') => ({ authenticated: null, basis });
const text = value => typeof value === 'string' && Boolean(value.trim());
async function jsonFile(filename) {
  try { return JSON.parse(await readFile(filename, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function savedSession(credentials, now) {
  if (!credentials) return { authenticated: false, basis: 'saved-session' };
  const refreshable = text(credentials.refresh_token);
  const unexpired = text(credentials.access_token) && Number(credentials.expiry_date) > now;
  return { authenticated: Boolean(refreshable || unexpired), basis: 'saved-session' };
}

export async function probeCopilotAuth(command, { timeoutMs = 8000 } = {}) {
  const [binary, prefix] = command;
  return new Promise(resolve => {
    const child = spawn(binary, [...prefix, '--headless', '--no-auto-update', '--stdio'], {
      cwd: homedir(), shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe']
    });
    let buffer = Buffer.alloc(0), done = false;
    const finish = result => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.stdin.end();
      if (child.pid) {
        if (process.platform === 'win32') {
          const stop = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
          stop.once('error', () => child.kill());
          stop.once('close', code => { if (code) child.kill(); });
        } else { try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill(); } }
      }
      resolve(result);
    };
    const timer = setTimeout(() => finish(unknown()), timeoutMs);
    child.once('error', () => finish(unknown()));
    child.once('close', () => finish(unknown()));
    child.stderr.resume();
    child.stdin.on('error', () => finish(unknown()));
    child.stdout.on('data', chunk => {
      buffer = Buffer.concat([buffer, chunk]);
      if (buffer.length > 1024 * 1024) return finish(unknown());
      while (!done) {
        const end = buffer.indexOf('\r\n\r\n');
        if (end === -1) return;
        const length = Number(/Content-Length:\s*(\d+)/i.exec(buffer.subarray(0, end).toString())?.[1]);
        if (!Number.isSafeInteger(length) || length < 0 || length > 1024 * 1024) return finish(unknown());
        if (buffer.length < end + 4 + length) return;
        let response;
        try { response = JSON.parse(buffer.subarray(end + 4, end + 4 + length).toString()); }
        catch { return finish(unknown()); }
        buffer = buffer.subarray(end + 4 + length);
        if (response.id === 1) return finish(typeof response.result?.isAuthenticated === 'boolean'
          ? { authenticated: response.result.isAuthenticated, basis: 'cli' } : unknown());
      }
    });
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'auth.getStatus', params: {} });
    child.stdin.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
  });
}

export async function localAuthStatus(agent, { command, env = process.env, home = homedir(), now = Date.now(), run = execute,
  copilotProbe = probeCopilotAuth } = {}) {
  try {
    if (agent === 'codex') {
      const [binary, prefix] = command();
      try {
        await run(binary, [...prefix, 'login', 'status'], { cwd: home, windowsHide: true, timeout: 8000, maxBuffer: 65536, env });
        return { authenticated: true, basis: 'cli' };
      } catch (error) {
        return error.code === 1 && /not logged in/i.test(`${error.stdout || ''}\n${error.stderr || ''}`)
          ? { authenticated: false, basis: 'cli' } : unknown();
      }
    }
    if (agent === 'copilot-mcp') return await copilotProbe(command());
    if (agent === 'gemini-mcp') {
      const directory = path.join(env.GEMINI_CLI_HOME || home, '.gemini');
      const settings = await jsonFile(path.join(directory, 'settings.json'));
      const method = settings?.security?.auth?.selectedType || settings?.selectedAuthType;
      if (env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim() || env.GOOGLE_GENAI_USE_VERTEXAI === 'true' ||
          method === 'gemini-api-key' || method === 'vertex-ai') return unknown('configured');
      if (!method && env.GOOGLE_GENAI_USE_GCA !== 'true') return { authenticated: false, basis: 'saved-session' };
      if (method && method !== 'oauth-personal') return unknown('configured');
      if (env.GEMINI_FORCE_ENCRYPTED_FILE_STORAGE === 'true') return unknown('secure-storage');
      return savedSession(await jsonFile(path.join(directory, 'oauth_creds.json')), now);
    }
    if (agent === 'qwen-mcp') {
      const directory = path.join(home, '.qwen');
      const settings = await jsonFile(path.join(directory, 'settings.json'));
      const method = settings?.security?.auth?.selectedType || settings?.selectedAuthType;
      if ((method && !method.startsWith('qwen-oauth')) || settings?.security?.auth?.apiKey || env.OPENAI_API_KEY || env.DASHSCOPE_API_KEY) return unknown('configured');
      if (env.QWEN_CODE_FORCE_ENCRYPTED_FILE_STORAGE === 'true') return unknown('secure-storage');
      return savedSession(await jsonFile(path.join(directory, 'oauth_creds.json')), now);
    }
    return unknown();
  } catch { return unknown(); }
}

export function createAuthStatusReader(options) {
  const cache = new Map();
  const read = agent => {
    const previous = cache.get(agent);
    if (previous && previous.until > Date.now()) return previous.promise;
    const entry = { until: Infinity, promise: null };
    const promise = localAuthStatus(agent, { ...options, command: () => options.command(agent) }).finally(() => { entry.until = Date.now() + 5000; });
    entry.promise = promise;
    cache.set(agent, entry);
    return promise;
  };
  read.clear = agent => cache.delete(agent);
  return read;
}
