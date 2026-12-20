import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, readdir, readlink } from 'node:fs/promises';
import { bridgeStateRoot, ensureBridgeToken } from './codex-runtime.mjs';

const execute = promisify(execFile);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
export const BRIDGE_RUNTIME_VERSION = '1.5.44-ollama.1';

function serviceEntry(commandLine) {
  return /"([^"]+[\\/]runtime[\\/]codex-service\.mjs)"|([^\s"]+[\\/]runtime[\\/]codex-service\.mjs)(?=\s|$)/.exec(commandLine)?.slice(1).find(Boolean);
}

// Inspect the listener, not every Node process or the contents of the plugin cache.
export async function findBridgeProcess(port, { platform = process.platform, run = execute } = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Неверный порт TestRail');
  const options = { windowsHide: true, timeout: 5000, maxBuffer: 2 * 1024 * 1024 };
  if (platform === 'win32') {
    const { stdout } = await run('netstat.exe', ['-ano', '-p', 'tcp'], options);
    const line = stdout.split(/\r?\n/).map(line => line.trim().split(/\s+/))
      .find(parts => parts[0] === 'TCP' && parts[1] === `127.0.0.1:${port}` && parts[3] === 'LISTENING');
    const pid = Number(line?.[4]);
    if (!Number.isInteger(pid) || pid < 1) return null;
    const script = `Get-CimInstance Win32_Process -Filter 'ProcessId = ${pid}' | Select-Object ProcessId,ExecutablePath,CommandLine | ConvertTo-Json -Compress`;
    const result = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], options);
    const info = JSON.parse(result.stdout.trim() || 'null');
    return info ? { pid, executable: info.ExecutablePath || '', entry: serviceEntry(info.CommandLine || '') } : null;
  }
  if (platform === 'linux') {
    const sockets = new Set();
    const tcp = await readFile('/proc/net/tcp', 'utf8');
    for (const line of tcp.trim().split('\n').slice(1)) {
      const fields = line.trim().split(/\s+/);
      if (fields[1] === `0100007F:${port.toString(16).toUpperCase().padStart(4, '0')}` && fields[3] === '0A') sockets.add(fields[9]);
    }
    if (!sockets.size) return null;
    for (const pid of (await readdir('/proc')).filter(name => /^\d+$/.test(name))) {
      try {
        const directory = `/proc/${pid}`;
        let ownsSocket = false;
        for (const fd of await readdir(`${directory}/fd`)) {
          const link = await readlink(`${directory}/fd/${fd}`).catch(() => '');
          if (sockets.has(/^socket:\[(\d+)\]$/.exec(link)?.[1])) { ownsSocket = true; break; }
        }
        if (!ownsSocket) continue;
        const args = (await readFile(`${directory}/cmdline`, 'utf8')).split('\0');
        return { pid: Number(pid), executable: await readlink(`${directory}/exe`),
          entry: args.find(arg => /[\\/]runtime[\\/]codex-service\.mjs$/.test(arg)) };
      } catch { /* Other users' processes and exited processes are not readable. */ }
    }
    return null;
  }
  if (platform === 'darwin') {
    let result;
    try { result = await run('/usr/sbin/lsof', ['-nP', `-iTCP@127.0.0.1:${port}`, '-sTCP:LISTEN', '-t'], options); }
    catch (error) { if (error.code === 1 && !error.stdout?.trim()) return null; throw error; }
    const pid = Number(result.stdout.trim().split(/\s+/)[0]);
    if (!Number.isInteger(pid) || pid < 1) return null;
    const executable = (await run('/bin/ps', ['-p', String(pid), '-o', 'comm='], options)).stdout.trim();
    const args = (await run('/bin/ps', ['-p', String(pid), '-o', 'args='], options)).stdout.trim();
    return { pid, executable, entry: serviceEntry(args) };
  }
  throw Error('Эта система не поддерживает автоматический перезапуск TestRail');
}

export async function stopBridgeForUpdate({ stateRoot = bridgeStateRoot(), port = Number(process.env.CODEX_BRIDGE_PORT || 3210),
  findProcess = findBridgeProcess, request = fetch, kill = process.kill.bind(process) } = {}) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Неверный порт TestRail');
  const token = await ensureBridgeToken(stateRoot);
  const health = async () => {
    let response;
    try { response = await request(`http://127.0.0.1:${port}/health`, {
      headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(2000)
    }); } catch (error) {
      if (error.cause?.code === 'ECONNREFUSED') return null;
      throw Error('Сервер TestRail не отвечает. Обновление остановлено; проверьте активные задачи.');
    }
    if (response.status === 401) throw Error('Порт TestRail занят сервером с другим ключом. Обновление остановлено.');
    const data = await response.json().catch(() => null);
    if (!response.ok || data?.status !== 'ok' || typeof data.busy !== 'boolean') throw Error('Порт TestRail занят неизвестным сервером. Обновление остановлено.');
    if (data.busy) throw Error('В TestRail выполняется задача. Дождитесь завершения или остановите её и повторите установку.');
    return data;
  };
  if (!await health()) return { stopped: false };
  const inspect = async () => {
    try { return await findProcess(port); }
    catch { throw Error('Не удалось проверить процесс сервера TestRail. Обновление остановлено; перезапустите сервер вручную.'); }
  };
  const owner = await inspect();
  if (!owner || owner.pid === process.pid || !Number.isInteger(owner.pid) || owner.pid < 1 ||
      !/(?:^|[\\/])node(?:\.exe)?$/i.test(owner.executable) || !owner.entry) {
    throw Error('Не удалось подтвердить процесс фонового сервера TestRail. Обновление остановлено; перезапустите сервер вручную.');
  }
  if (!await health()) return { stopped: false };
  const current = await inspect();
  if (!current || current.pid !== owner.pid || current.executable !== owner.executable || current.entry !== owner.entry) {
    throw Error('Процесс сервера TestRail изменился. Повторите установку.');
  }
  try { kill(owner.pid, 'SIGTERM'); } catch (error) { if (error.code !== 'ESRCH') throw error; }
  for (let attempt = 0; attempt < 50; attempt++) {
    const listener = await inspect();
    if (!listener || listener.pid !== owner.pid) return { stopped: true, pid: owner.pid };
    await pause(100);
  }
  throw Error('Старый сервер TestRail не завершился. Обновление остановлено.');
}

export async function restartBridgeAfterUpdate(entry, { start, stateRoot = bridgeStateRoot(),
  port = Number(process.env.CODEX_BRIDGE_PORT || 3210), request = fetch, ...inspection } = {}) {
  const token = await ensureBridgeToken(stateRoot);
  for (let retry = 0; retry < 3; retry++) {
    await stopBridgeForUpdate({ stateRoot, port, request, ...inspection });
    const child = await start(entry, { stateRoot, port });
    for (let attempt = 0; attempt < 50; attempt++) {
      let response;
      try { response = await request(`http://127.0.0.1:${port}/health`, {
        headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(2000)
      }); } catch (error) {
        if (error.cause?.code !== 'ECONNREFUSED') throw Error('Обновлённый сервер TestRail не отвечает. Проверьте .codex-bridge/server.log.');
        await pause(100); continue;
      }
      const data = await response.json().catch(() => null);
      if (!response.ok || data?.status !== 'ok') throw Error('Не удалось подтвердить запуск обновлённого сервера TestRail.');
      if (data.runtimeVersion === BRIDGE_RUNTIME_VERSION) return child;
      // A still-open old MCP client may race the installer to occupy the port.
      break;
    }
  }
  throw Error('Старый MCP-клиент повторно запускает прежний сервер. Закройте старые MCP-чаты и повторите установку.');
}

