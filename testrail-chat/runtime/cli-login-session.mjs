import {openCodeConsole} from './opencode-profile.mjs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { localAuthStatus } from './local-auth-status.mjs';

// Keep the CLI attached to the real terminal so browser login and interactive input work.
export async function runLoginSession(command, { agent, checkAuth = () => localAuthStatus(agent), intervalMs = 1000 } = {}) {
  const watchSession = agent === 'qwen-mcp';
  const before = watchSession ? await checkAuth().catch(() => ({ authenticated: null })) : null;
  const [binary, args] = command;
  return new Promise(resolve => {
    const child = spawn(binary, args, { shell: false, stdio: 'inherit', windowsHide: false });
    let done = false, confirmed = false, checking = false;
    const finish = code => {
      if (done) return;
      done = true;
      clearInterval(timer);
      resolve(confirmed || code === 0 ? 0 : code || 1);
    };
    const timer = watchSession && before.authenticated !== true ? setInterval(async () => {
      if (checking || done || confirmed) return;
      checking = true;
      try {
        const status = await checkAuth();
        if (status.authenticated !== true || done) return;
        confirmed = true;
        // Stop only the interactive CLI owned by this login window, never the MCP server.
        if (process.platform === 'win32') {
          const stop = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
          stop.once('error', () => child.kill());
          stop.once('close', code => { if (code && !done) child.kill(); });
        } else child.kill('SIGTERM');
      } catch { /* Unknown state and errors must leave the login window available. */ }
      finally { checking = false; }
    }, intervalMs) : null;
    child.once('error', error => { console.error(error.message); finish(1); });
    child.once('close', code => finish(code === 0 ? 0 : code || 1));
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { command, agent } = JSON.parse(Buffer.from(process.argv[2], 'base64').toString('utf8'));
  if (agent === 'opencode') await openCodeConsole(command);
  else process.exitCode = await runLoginSession(command, { agent });
}
