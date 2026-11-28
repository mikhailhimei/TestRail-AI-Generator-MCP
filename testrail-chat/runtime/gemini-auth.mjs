import { readFile, mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

export const GEMINI_LOGIN_MESSAGE = 'Войдите в Google, чтобы использовать Gemini. Откройте Настройки → Gemini MCP → «Подключить»: после подтверждения вход откроется автоматически.';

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

// A detached console spawned by the background service can remain invisible on Windows.
// Use ShellExecute through Start-Process and wait for a receipt from the new console.
export function windowsLoginLauncher(command, receipt) {
  const [, terminalArgs] = geminiLoginCommand(command, 'win32');
  const invoke = Buffer.from(terminalArgs.at(-1), 'base64').toString('utf16le');
  const interactive = `$ErrorActionPreference = 'Stop'; [Console]::Title = 'MCP login'; [IO.File]::WriteAllText(${psQuote(receipt)}, 'ready'); try { ${invoke}; if ($LASTEXITCODE -eq 0) { exit 0 } } catch { Write-Host $_ -ForegroundColor Red }; Read-Host 'Press Enter to close'; exit 1`;
  const encoded = Buffer.from(interactive, 'utf16le').toString('base64');
  const helper = `$ErrorActionPreference = 'Stop'; $loginWindow = Start-Process -FilePath powershell.exe -ArgumentList '-NoProfile -EncodedCommand ${encoded}' -WorkingDirectory ${psQuote(homedir())} -WindowStyle Normal -PassThru; $deadline = [DateTime]::UtcNow.AddSeconds(8); while (!(Test-Path -LiteralPath ${psQuote(receipt)})) { if ($loginWindow.HasExited) { throw 'Login terminal exited before startup' }; if ([DateTime]::UtcNow -gt $deadline) { Stop-Process -Id $loginWindow.Id -ErrorAction SilentlyContinue; throw 'Login terminal did not confirm startup' }; Start-Sleep -Milliseconds 100; $loginWindow.Refresh() }; Write-Output $loginWindow.Id`;
  return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(helper, 'utf16le').toString('base64')]];
}

export async function openCliLogin(command, label = 'Gemini', { platform = process.platform, execute = promisify(execFile) } = {}) {
  const agent = label === 'Gemini' ? 'gemini-mcp' : label;
  const session = [process.execPath, [fileURLToPath(new URL('./cli-login-session.mjs', import.meta.url)),
    Buffer.from(JSON.stringify({ command, agent })).toString('base64')]];
  if (platform === 'win32') {
    const directory = await mkdtemp(path.join(tmpdir(), 'mcp-login-'));
    try {
      const [binary, args] = windowsLoginLauncher(session, path.join(directory, 'started'));
      const { stdout } = await execute(binary, args, { cwd: homedir(), windowsHide: true, timeout: 12000, maxBuffer: 16384 });
      const pid = Number(stdout.trim());
      if (!Number.isSafeInteger(pid) || pid <= 0) throw Error('Missing login process');
      return { pid };
    } catch {
      throw Error(`Не удалось открыть окно входа в ${label}. Повторите попытку.`);
    } finally { await rm(directory, { recursive: true, force: true }); }
  }
  const [binary, args] = geminiLoginCommand(session, platform);
  await new Promise((resolve, reject) => {
    // A visible terminal is intentional: the user requested the interactive CLI login.
    const child = spawn(binary, args, { cwd: homedir(), shell: false, detached: true, windowsHide: false, stdio: 'ignore' });
    child.once('error', () => reject(Error(`Не удалось открыть терминал для входа в ${label}. Запустите CLI вручную и выполните вход.`)));
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

export const openGeminiLogin = command => openCliLogin(command, 'Gemini');
