import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

export const GEMINI_LOGIN_MESSAGE = 'Войдите в Google, чтобы использовать Gemini. Откройте Настройки → Gemini MCP → «Авторизоваться».';

// This is a local configuration check, not a request to the model or a token validation.
export async function geminiAuthStatus({ env = process.env, home = homedir() } = {}) {
  if (env.GEMINI_API_KEY?.trim() || env.GOOGLE_API_KEY?.trim() ||
      env.GOOGLE_GENAI_USE_VERTEXAI === 'true' || env.GOOGLE_GENAI_USE_GCA === 'true') {
    return { configured: true };
  }
  try {
    const settings = JSON.parse(await readFile(path.join(env.GEMINI_CLI_HOME || home, '.gemini', 'settings.json'), 'utf8'));
    return { configured: Boolean(settings.security?.auth?.selectedType || settings.selectedAuthType) };
  } catch (error) {
    if (error.code === 'ENOENT') return { configured: false };
    throw Error('Не удалось прочитать настройки Gemini CLI. Проверьте файл .gemini/settings.json.');
  }
}

export async function requireGeminiAuth(options) {
  if (!(await geminiAuthStatus(options)).configured) throw Object.assign(Error(GEMINI_LOGIN_MESSAGE), { code: 'GEMINI_AUTH_REQUIRED' });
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
