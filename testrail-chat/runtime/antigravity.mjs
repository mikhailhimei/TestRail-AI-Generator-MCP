import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

export function antigravityCommand({ env = process.env, home = homedir(), platform = process.platform } = {}) {
  if (env.AGY_BIN) return /\.[cm]?js$/i.test(env.AGY_BIN) ? [process.execPath, [env.AGY_BIN]] : [env.AGY_BIN, []];
  const filename = platform === 'win32' ? 'agy.exe' : 'agy';
  const directories = [...(env.PATH || '').split(platform === 'win32' ? ';' : ':'),
    platform === 'win32' ? path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'agy', 'bin') : path.join(home, '.local', 'bin')];
  for (const directory of directories.filter(Boolean)) {
    const candidate = path.join(directory.replace(/^"|"$/g, ''), filename);
    if (existsSync(candidate)) return [candidate, []];
  }
  return ['agy', []];
}

// ACP session/new validates native keyring authentication without sending a model prompt.
export async function probeAntigravityAuth({ command = antigravityCommand(), home = homedir(), env = process.env, timeoutMs = 8000 } = {}) {
  return new Promise(resolve => {
    const [binary, prefix] = command;
    const child = spawn(binary, [...prefix, 'acp', '--include-default-customizations=false'], {
      cwd: home, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32'
    });
    let pending = '', done = false;
    const finish = authenticated => {
      if (done) return;
      done = true; clearTimeout(timer);
      child.stdin.end();
      if (child.pid) {
        if (process.platform === 'win32') {
          const stop = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
          stop.once('error', () => child.kill());
          stop.once('close', code => { if (code) child.kill(); });
        } else { try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill(); } }
      }
      resolve({ authenticated, basis: authenticated === null ? 'unavailable' : 'cli' });
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    child.once('error', () => finish(null));
    child.once('close', () => finish(null));
    child.stdin.on('error', () => finish(null));
    child.stderr.resume();
    const send = (id, method, params) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      pending += chunk;
      if (pending.length > 1024 * 1024) return finish(null);
      let end;
      while (!done && (end = pending.indexOf('\n')) !== -1) {
        const line = pending.slice(0, end); pending = pending.slice(end + 1);
        let response; try { response = JSON.parse(line); } catch { return finish(null); }
        if (response.id === 1) {
          if (response.error || response.result?.protocolVersion !== 1) return finish(null);
          send(2, 'session/new', { cwd: home, mcpServers: [] });
        } else if (response.id === 2) {
          if (response.error) return finish(/authentication required|not (?:logged|signed) in/i.test(response.error.message || '') ? false : null);
          return finish(typeof response.result?.sessionId === 'string' && response.result.sessionId ? true : null);
        } else if (response.method && response.id != null) {
          child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: response.id, error: { code: -32601, message: 'Not supported by auth probe' } }) + '\n');
        }
      }
    });
    send(1, 'initialize', { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: 'testrail-auth-check', version: '1' } });
  });
}
