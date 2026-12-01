import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, copyFile, rm } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { BRIDGE_RUNTIME_VERSION } from '../testrail-chat/runtime/bridge-update.mjs';

const run = promisify(execFile);

test('plugin manifest and bridge runtime have the same version to avoid reusing an active cache entry', async () => {
  const manifest = JSON.parse(await readFile(new URL('../testrail-chat/plugin.json', import.meta.url), 'utf8'));
  assert.equal(manifest.version, BRIDGE_RUNTIME_VERSION);
});

test('the real installer starts the service before plugin registration, including cache backup failures', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'testrail-installer-'));
  try {
    for (const fails of [false, true]) {
      const source = path.join(dir, fails ? 'failure' : 'success');
      const root = path.join(dir, fails ? 'state-failure' : 'state-success');
      await mkdir(path.join(source, 'runtime'), { recursive: true });
      await copyFile(new URL('../testrail-chat/install.mjs', import.meta.url), path.join(source, 'install.mjs'));
      await copyFile(new URL('../testrail-chat/plugin.json', import.meta.url), path.join(source, 'plugin.json'));
      const events = path.join(dir, `events-${fails}.txt`);
      const record = `import {appendFileSync} from 'node:fs'; const record = message => appendFileSync(process.env.INSTALL_TEST_EVENTS, message+'\\n');\n`;
      const files = {
        'install-cli.mjs': 'export async function ensureCli() {}',
        'runtime/codex-runtime.mjs': "export const bridgeStateRoot = () => process.env.CODEX_BRIDGE_DIR; export async function ensureBridgeToken() {}",
        'runtime/codex-bridge.mjs': "export const codexCommand = ({env}) => [process.execPath, [env.CODEX_BIN]];",
        'runtime/bridge-update.mjs': record + "export async function stopBridgeForUpdate() {record('stop');}",
        'runtime/codex-service.mjs': record + "export async function installBackgroundService() {record('service-ready');}",
        'fake-cli.mjs': record + "record(process.argv.slice(2).join(' ')); if(process.env.INSTALL_TEST_FAIL === '1' && process.argv[3] === 'add') {console.error('failed to back up plugin cache entry: access denied');process.exitCode=1;}"
      };
      for (const [name, text] of Object.entries(files)) await writeFile(path.join(source, name), text);
      const promise = run(process.execPath, [path.join(source, 'install.mjs')], { timeout: 5000,
        env: { ...process.env, CODEX_INSTALL_CLI: path.join(source, 'fake-cli.mjs'), CODEX_BRIDGE_DIR: root,
          INSTALL_TEST_EVENTS: events, INSTALL_TEST_FAIL: fails ? '1' : '0' } });
      if (fails) await assert.rejects(promise, error => error.code === 1 && /Локальный сервер TestRail запущен/.test(error.stderr));
      else await promise;
      const log = (await readFile(events, 'utf8')).trim().split('\n');
      assert.deepEqual(log.slice(0, 2), ['stop', 'service-ready']);
      assert.match(log[2], /^plugin marketplace add /);
      assert.equal(log[3], 'plugin add testrail-chat@testrail-local');
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
