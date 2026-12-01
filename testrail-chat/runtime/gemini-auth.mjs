import { mkdtemp, rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { antigravityCommand, probeAntigravityAuth } from './antigravity.mjs';

export const GEMINI_LOGIN_MESSAGE = 'Войдите в Google, чтобы использовать Antigravity. Откройте Настройки → Antigravity MCP → «Подключить»: после подтверждения вход откроется автоматически.';

// Antigravity owns credentials in the OS keyring; never inspect legacy Gemini tokens.
export async function geminiAuthState(options = {}) {
  const state = await (options.probe || probeAntigravityAuth)({ ...options,
    command: options.command || antigravityCommand(options) });
  return { configured: state.authenticated !== false, ...state };
}

export async function geminiAuthStatus(options) {
  return { configured: (await geminiAuthState(options)).configured };
}

export async function recordGeminiAuthFailure() {
  // The bridge clears its cached probe on CLI rejection. No credentials are changed.
}

export async function requireGeminiAuth(options) {
  if ((await geminiAuthState(options)).authenticated === false) {
    throw Object.assign(Error(GEMINI_LOGIN_MESSAGE), { code: 'GEMINI_AUTH_REQUIRED' });
  }
}

const psQuote = value => "'" + value.replace(/'/g, "''") + "'";
const shQuote = value => "'" + value.replace(/'/g, "'\\''") + "'";

let codexLogin;

// Codex owns the browser OAuth flow and local callback server; no terminal is needed.
export function openCodexLogin(command, { launch = spawn, timeoutMs = 300_000 } = {}) {
  if (codexLogin) return codexLogin;
  const [binary, args] = command;
  const pending = new Promise((resolve, reject) => {
    const child = launch(binary, args, {
      cwd: homedir(), shell: false, windowsHide: true, stdio: 'ignore', timeout: timeoutMs
    });
    child.once('error', () => reject(Error('Не удалось запустить вход в Codex. Проверьте установку Codex и повторите попытку.')));
    child.once('spawn', () => { child.unref(); resolve({ pid: child.pid }); });
    child.once('close', () => { if (codexLogin === pending) codexLogin = null; });
  });
  codexLogin = pending;
  pending.catch(() => { if (codexLogin === pending) codexLogin = null; });
  return pending;
}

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
