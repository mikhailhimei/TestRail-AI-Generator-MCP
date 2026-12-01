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
      await copyFile(new URL('../testrail-chat/install-state.mjs', import.meta.url), path.join(source, 'install-state.mjs'));
      const events = path.join(dir, `events-${fails}.txt`);
      const record = `import {appendFileSync} from 'node:fs'; const record = message => appendFileSync(process.env.INSTALL_TEST_EVENTS, message+'\\n');\n`;
      const files = {
        'mcp.json': '{}', 'server.mjs': '// fixture', 'bridge-client.mjs': '// fixture',
        'install-cli.mjs': 'export async function ensureCli() {}',
        'runtime/codex-runtime.mjs': "export const bridgeStateRoot = () => process.env.CODEX_BRIDGE_DIR; export async function ensureBridgeToken() {}",
        'runtime/codex-bridge.mjs': "export const codexCommand = ({env}) => [process.execPath, [env.CODEX_BIN]];",
        'runtime/bridge-update.mjs': record + "export async function stopBridgeForUpdate() {record('stop');}",
        'runtime/codex-service.mjs': record + "export async function installBackgroundService() {record('service-ready');}",
        'fake-cli.mjs': record + `import {readFileSync, writeFileSync, cpSync, existsSync} from 'node:fs'; import path from 'node:path';
record(process.argv.slice(2).join(' '));
const registry=process.env.INSTALL_TEST_REGISTRY, plugin=process.env.INSTALL_TEST_PLUGIN_DIRECTORY;
if(process.argv[3]==='list') console.log(existsSync(registry)?readFileSync(registry,'utf8'):JSON.stringify({installed:[]}));
if(process.argv[3]==='add') {
  if(process.env.INSTALL_TEST_FAIL==='1') { console.error('failed to back up plugin cache entry: access denied');process.exitCode=1; }
  else {const manifest=JSON.parse(readFileSync(path.join(plugin,'plugin.json'),'utf8'));
    const cache=path.join(process.env.CODEX_HOME,'plugins','cache','testrail-local',manifest.name,manifest.version);
    cpSync(plugin,cache,{recursive:true});
    writeFileSync(registry,JSON.stringify({installed:[{pluginId:manifest.name+'@testrail-local',installed:true,enabled:true,version:manifest.version,source:{path:plugin}}]}));
  }
}`
      };
      for (const [name, text] of Object.entries(files)) await writeFile(path.join(source, name), text);
      const options = { timeout: 5000,
        env: { ...process.env, CODEX_INSTALL_CLI: path.join(source, 'fake-cli.mjs'), CODEX_BRIDGE_DIR: root,
          CODEX_HOME: path.join(dir, `codex-${fails}`), INSTALL_TEST_REGISTRY: path.join(dir, `registry-${fails}.json`),
          INSTALL_TEST_PLUGIN_DIRECTORY: path.join(root, 'plugin-marketplace', 'plugins', 'testrail-chat'),
          INSTALL_TEST_EVENTS: events, INSTALL_TEST_FAIL: fails ? '1' : '0' } };
      const promise = run(process.execPath, [path.join(source, 'install.mjs')], options);
      if (fails) await assert.rejects(promise, error => error.code === 1 && /Локальный сервер TestRail запущен/.test(error.stderr));
      else await promise;
      const log = (await readFile(events, 'utf8')).trim().split('\n');
      assert.deepEqual(log.slice(0, 2), ['stop', 'service-ready']);
      assert.match(log[2], /^plugin marketplace add /);
      assert.match(log[3], /^plugin list --json /);
      assert.equal(log[4], 'plugin add testrail-chat@testrail-local');
      if (!fails) {
        await writeFile(events, '');
        const repeated = await run(process.execPath, [path.join(source, 'install.mjs')], options);
        const repeatedLog = (await readFile(events, 'utf8')).trim().split('\n');
        assert.equal(repeatedLog.some(line => line === 'plugin add testrail-chat@testrail-local'), false, 'identical installed runtime never triggers cache backup');
        assert.match(repeated.stdout, /Повторная установка не требуется/);
      }
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
