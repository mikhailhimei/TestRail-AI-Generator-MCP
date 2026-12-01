import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, cp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canReuseInstalledPlugin } from '../testrail-chat/install-state.mjs';

test('cache reuse requires enabled registration, matching version/source and intact runtime bytes', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'plugin-reuse-'));
  try {
    const source = path.join(dir, 'source'), codex = path.join(dir, 'codex');
    const manifest = { name: 'testrail-chat', version: '1.0.0' };
    const cache = path.join(codex, 'plugins/cache/testrail-local/testrail-chat/1.0.0');
    await mkdir(path.join(source, 'runtime'), { recursive: true });
    for (const name of ['plugin.json', 'mcp.json', 'server.mjs', 'bridge-client.mjs', 'runtime/bridge.mjs']) await writeFile(path.join(source, name), name);
    await cp(source, cache, { recursive: true });
    const installed = { pluginId: 'testrail-chat@testrail-local', installed: true, enabled: true, version: '1.0.0', source: { path: source } };
    const options = { cli: 'codex', manifest, pluginDirectory: source, env: { CODEX_HOME: codex },
      run(_cli, args) { assert.deepEqual(args, ['plugin','list','--json','--marketplace','testrail-local']); return JSON.stringify({ installed: [installed] }); } };
    assert.equal(await canReuseInstalledPlugin(options), true);
    for (const patch of [{ enabled: false }, { installed: false }, { version: '0.9.0' }, { source: { path: dir } }]) {
      assert.equal(await canReuseInstalledPlugin({ ...options, run: () => JSON.stringify({ installed: [{ ...installed, ...patch }] }) }), false);
    }
    await writeFile(path.join(cache, 'runtime/bridge.mjs'), 'changed runtime');
    assert.equal(await canReuseInstalledPlugin(options), false);
    await rm(path.join(cache, 'runtime/bridge.mjs'));
    assert.equal(await canReuseInstalledPlugin(options), false);
    assert.equal(await canReuseInstalledPlugin({ ...options, run() { throw Error('unsupported CLI'); } }), false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
