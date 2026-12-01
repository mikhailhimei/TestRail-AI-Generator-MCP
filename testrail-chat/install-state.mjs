import { execFileSync } from 'node:child_process';
import { readFile, readdir, realpath } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';

// Read the supported CLI inventory and cached runtime without changing the cache.
export async function canReuseInstalledPlugin({ cli, prefix = [], manifest, pluginDirectory,
  env = process.env, home = homedir(), run = execFileSync }) {
  try {
    const inventory = JSON.parse(run(cli, [...prefix, 'plugin', 'list', '--json', '--marketplace', 'testrail-local'], {
      encoding: 'utf8', windowsHide: true, timeout: 15000, stdio: ['ignore', 'pipe', 'pipe'], env
    }));
    const installed = inventory.installed?.find(item => item.pluginId === `${manifest.name}@testrail-local` &&
      item.installed === true && item.enabled === true && item.version === manifest.version);
    if (!installed || typeof installed.source?.path !== 'string' ||
        await realpath(installed.source.path) !== await realpath(pluginDirectory)) return false;
    const cache = path.join(env.CODEX_HOME || path.join(home, '.codex'), 'plugins', 'cache', 'testrail-local', manifest.name, manifest.version);
    const files = ['plugin.json', 'mcp.json', 'server.mjs', 'bridge-client.mjs'];
    const runtimeFiles = (await readdir(path.join(pluginDirectory, 'runtime'), { withFileTypes: true }))
      .filter(item => item.isFile() && item.name.endsWith('.mjs')).map(item => path.join('runtime', item.name));
    for (const name of [...files, ...runtimeFiles]) {
      const [desired, cached] = await Promise.all([readFile(path.join(pluginDirectory, name)), readFile(path.join(cache, name))]);
      if (!desired.equals(cached)) return false;
    }
    return true;
  } catch { return false; }
}
