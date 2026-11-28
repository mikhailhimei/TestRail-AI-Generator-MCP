import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { findBridgeProcess, stopBridgeForUpdate, restartBridgeAfterUpdate, BRIDGE_RUNTIME_VERSION } from '../testrail-chat/runtime/bridge-update.mjs';
import { startBridgeService } from '../testrail-chat/runtime/codex-service.mjs';
import { ensureBridgeToken } from '../testrail-chat/runtime/codex-runtime.mjs';

const owner = { pid: 999999, executable: 'node', entry: '/cache/1.5.12/runtime/codex-service.mjs' };
const ready = () => Response.json({ status: 'ok', busy: false });

test('updater leaves active tasks, unknown listeners and mismatched tokens untouched', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'update-guards-'));
  let kills = 0;
  try {
    const options = { stateRoot: root, findProcess: async () => owner, kill: () => { kills++; } };
    await assert.rejects(stopBridgeForUpdate({ ...options, request: async () => Response.json({ status: 'ok', busy: true }) }), /выполняется задача/);
    await assert.rejects(stopBridgeForUpdate({ ...options, request: async () => new Response('{}', { status: 401 }) }), /другим ключом/);
    await assert.rejects(stopBridgeForUpdate({ ...options, request: async () => Response.json({ status: 'ok' }) }), /неизвестным сервером/);
    await assert.rejects(stopBridgeForUpdate({ ...options, request: ready, findProcess: async () => ({ ...owner, executable: 'other-app' }) }), /подтвердить процесс/);
    await assert.rejects(stopBridgeForUpdate({ ...options, request: ready, findProcess: async () => ({ ...owner, entry: null }) }), /подтвердить процесс/);
    assert.equal(kills, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('updater handles no running server and rechecks ownership and activity immediately before stopping', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'update-races-'));
  let kills = 0, checks = 0;
  const options = { stateRoot: root, kill: () => { kills++; } };
  try {
    assert.deepEqual(await stopBridgeForUpdate({ ...options, request: async () => { throw Object.assign(Error('connection refused'), { cause: { code: 'ECONNREFUSED' } }); } }), { stopped: false });
    await assert.rejects(stopBridgeForUpdate({ ...options, request: ready,
      findProcess: async () => ({ ...owner, pid: owner.pid + checks++ }) }), /процесс.*изменился/i);
    checks = 0;
    await assert.rejects(stopBridgeForUpdate({ ...options, findProcess: async () => owner,
      request: async () => Response.json({ status: 'ok', busy: checks++ > 0 }) }), /выполняется задача/);
    assert.equal(kills, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Windows updater finds only the loopback listener and handles quoted cache paths', async () => {
  const calls = [];
  const entry = 'C:\\Users\\User Name\\.codex\\cache\\1.5.12\\runtime\\codex-service.mjs';
  const info = await findBridgeProcess(3210, { platform: 'win32', run: async (binary, args, options) => {
    calls.push({ binary, args });
    assert.equal(options.windowsHide, true);
    return { stdout: binary === 'netstat.exe'
      ? ' TCP 127.0.0.1:3210 0.0.0.0:0 LISTENING 1234\n TCP 127.0.0.1:8888 127.0.0.1:3210 ESTABLISHED 111\n'
      : JSON.stringify({ ExecutablePath: 'C:\\Program Files\\nodejs\\node.exe', CommandLine: `"node.exe" "${entry}"` }) };
  } });
  assert.deepEqual(info, { pid: 1234, executable: 'C:\\Program Files\\nodejs\\node.exe', entry });
  assert.match(calls[1].args.at(-1), /ProcessId = 1234/);
  await assert.rejects(findBridgeProcess('3210; anything'), /Неверный порт/);
});

test('updater stops an actual old cached server and starts the new runtime without changing its token', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'update-cache-'));
  const listener = net.createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  const entry = path.join(root, 'old cache', '1.5.12', 'runtime', 'codex-service.mjs');
  let oldServer, newServer;
  try {
    await mkdir(path.dirname(entry), { recursive: true });
    await writeFile(entry, `import http from 'node:http';
      const server = http.createServer((req,res) => {
        res.writeHead(req.url === '/health' ? 200 : 404, {'Content-Type':'application/json'});
        res.end(JSON.stringify(req.url === '/health' ? {status:'ok',busy:false} : {error:'old route'}));
      });
      server.listen(Number(process.env.CODEX_BRIDGE_PORT), '127.0.0.1');
      process.once('SIGTERM', () => server.close(() => process.exit(0)));
    `);
    const token = await ensureBridgeToken(root);
    const headers = { Authorization: `Bearer ${token}` };
    const probe = async expected => {
      for (let i = 0; ; i++) {
        try {
          const response = await fetch(`http://127.0.0.1:${port}/auth/gemini-mcp/login`, { method: 'POST', headers, signal: AbortSignal.timeout(1000) });
          assert.equal(response.status, expected); return;
        } catch (error) { if (i === 40) throw error; await new Promise(resolve => setTimeout(resolve, 100)); }
      }
    };
    oldServer = await startBridgeService(entry, { stateRoot: root, port });
    oldServer.ref();
    await probe(404);
    assert.equal((await findBridgeProcess(port)).pid, oldServer.pid);
    const exited = new Promise(resolve => oldServer.once('close', resolve));
    assert.deepEqual(await stopBridgeForUpdate({ stateRoot: root, port }), { stopped: true, pid: oldServer.pid });
    await exited;
    await restartBridgeAfterUpdate(fileURLToPath(new URL('../testrail-chat/runtime/codex-service.mjs', import.meta.url)), {
      stateRoot: root, port, start: async (...args) => { newServer = await startBridgeService(...args); return newServer; }
    });
    newServer.ref();
    await probe(403);
    assert.equal((await readFile(path.join(root, '.codex-bridge', 'token'), 'utf8')).trim(), token);
  } finally {
    for (const child of [oldServer, newServer]) if (child && child.exitCode === null && child.signalCode === null) {
      const exited = new Promise(resolve => child.once('close', resolve)); child.kill(); await exited;
    }
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('installer retries a competing old client and never reports success for the old runtime', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'update-version-'));
  let starts = 0, kills = 0;
  let listening = true;
  const request = async () => {
    if (!listening) throw Object.assign(Error('connection refused'), { cause: { code: 'ECONNREFUSED' } });
    return Response.json({ status: 'ok', busy: false, runtimeVersion: starts >= 2 ? BRIDGE_RUNTIME_VERSION : '1.5.12' });
  };
  const start = async () => { starts++; listening = true; return { pid: 123 }; };
  const findProcess = async () => listening ? owner : null;
  const kill = () => { kills++; listening = false; };
  try {
    assert.deepEqual(await restartBridgeAfterUpdate('/runtime/codex-service.mjs', { stateRoot: root, request, start, findProcess, kill }), { pid: 123 });
    assert.equal(starts, 2);
    assert.equal(kills, 2);
    starts = 0;
    await assert.rejects(restartBridgeAfterUpdate('/runtime/codex-service.mjs', { stateRoot: root, request,
      start: async () => { listening = true; return {}; }, findProcess, kill }), /Старый MCP-клиент/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
