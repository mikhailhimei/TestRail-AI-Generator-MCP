import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';

export const GEMINI_LOGIN_MESSAGE = 'Войдите в Google, чтобы использовать Gemini. Откройте Настройки → Gemini MCP → «Авторизоваться».';

let rejectedSession = null;
const directoryFor = (env, home) => path.join(env.GEMINI_CLI_HOME || home, '.gemini');
const identityFor = (settings, credentials) => createHash('sha256').update(JSON.stringify({ settings, credentials })).digest('hex');
async function readAuthJson(filename) {
  try { return JSON.parse(await readFile(filename, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

// The UI and generation use the same local session snapshot. CLI rejection takes precedence.
export async function geminiAuthState({ env = process.env, home = homedir(), now = Date.now() } = {}) {
  if (env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim() ||
      env.GOOGLE_GENAI_USE_VERTEXAI === 'true') {
    return { configured: true, authenticated: null, basis: 'configured' };
  }
  try {
    const directory = directoryFor(env, home);
    const settings = await readAuthJson(path.join(directory, 'settings.json'));
    const method = settings?.security?.auth?.selectedType || settings?.selectedAuthType;
    const configured = Boolean(method || env.GOOGLE_GENAI_USE_GCA === 'true');
    if (!configured) return { configured: false, authenticated: false, basis: 'saved-session' };
    if (method && method !== 'oauth-personal') return { configured: true, authenticated: null, basis: 'configured' };
    if (env.GEMINI_FORCE_ENCRYPTED_FILE_STORAGE === 'true') return { configured: true, authenticated: null, basis: 'secure-storage' };
    const credentials = await readAuthJson(path.join(directory, 'oauth_creds.json'));
    if (credentials && identityFor(settings, credentials) === rejectedSession) return { configured: true, authenticated: false, basis: 'cli' };
    const hasRefresh = typeof credentials?.refresh_token === 'string' && Boolean(credentials.refresh_token.trim());
    const hasAccess = typeof credentials?.access_token === 'string' && Boolean(credentials.access_token.trim()) && Number(credentials.expiry_date) > now;
    return { configured: true, authenticated: Boolean(hasRefresh || hasAccess), basis: 'saved-session' };
  } catch (error) {
    throw Error('Не удалось прочитать настройки Gemini CLI. Проверьте файл .gemini/settings.json.');
  }
}

export async function geminiAuthStatus(options) {
  return { configured: (await geminiAuthState(options)).configured };
}

export async function recordGeminiAuthFailure({ env = process.env, home = homedir() } = {}) {
  try {
    const directory = directoryFor(env, home);
    const settings = await readAuthJson(path.join(directory, 'settings.json'));
    const credentials = await readAuthJson(path.join(directory, 'oauth_creds.json'));
    if (credentials) rejectedSession = identityFor(settings, credentials);
  } catch { /* Never replace the CLI's original error with a snapshot read failure. */ }
}

export async function requireGeminiAuth(options) {
  const state = await geminiAuthState(options);
  if (!state.configured || state.authenticated === false) throw Object.assign(Error(GEMINI_LOGIN_MESSAGE), { code: 'GEMINI_AUTH_REQUIRED' });
}

const psQuote = value => "'" + value.replace(/'/g, "''") + "'";
const shQuote = value => "'" + value.replace(/'/g, "'\\''") + "'";

export function geminiLoginCommand(command, platform = process.platform) {
  const [binary, args] = command;
  if (platform === 'win32') {
    const script = `& ${[binary, ...args].map(psQuote).join(' ')}`;
    return ['powershell.exe', ['-NoProfile', '-NoExit', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')]];
  }
  if (platform === 'darwin') {
    const script = [binary, ...args].map(shQuote).join(' ');
    return ['osascript', ['-e', `tell application "Terminal" to do script ${JSON.stringify(script)}`]];
  }
  return ['x-terminal-emulator', ['-e', binary, ...args]];
}

export async function openCliLogin(command, label = 'Gemini') {
  const [binary, args] = geminiLoginCommand(command);
  await new Promise((resolve, reject) => {
    // A visible terminal is intentional: the user requested the interactive CLI login.
    const child = spawn(binary, args, { cwd: homedir(), shell: false, detached: true, windowsHide: false, stdio: 'ignore' });
    child.once('error', () => reject(Error(`Не удалось открыть терминал для входа в ${label}. Запустите CLI вручную и выполните вход.`)));
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

export const openGeminiLogin = command => openCliLogin(command, 'Gemini');
