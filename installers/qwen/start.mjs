import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {readFileSync} from 'node:fs';

const local = name => fileURLToPath(new URL(name, import.meta.url));
const [major,minor] = process.versions.node.split('.').map(Number);
if (major < 22 || major === 22 && minor < 12) throw Error('Node.js 22.12+ required');
const version = JSON.parse(readFileSync(local('testrail-chat/plugin.json'),'utf8')).version;
const args = process.argv.slice(2);
process.env.QWEN_BIN = local('chat.mjs');
process.env.QWEN_CLI_BIN = local("qwen/cli-entry.js");
if (!args.length) {
  const {serveBridge} = await import('./testrail-chat/runtime/codex-service.mjs');
  const bridge = await serveBridge();
  bridge.prependOnceListener('error', error => {
    if (error.code === 'EADDRINUSE') {
      console.error('Stop the existing TestRail MCP server before starting Qwen.');
      process.exit(1);
    }
  });
  bridge.once('listening', () => console.log('TestRail MCP',version,'with Qwen Code ready on 127.0.0.1:'+bridge.address().port,'- Ctrl+C to stop.'));
} else if (['--version','--qwen-version'].includes(args[0])) {
  console.log('TestRail MCP', version);
  const result = spawnSync(process.execPath,[local('qwen/cli-entry.js'),'--version'],{stdio:'inherit'});
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} else if (args[0] === '--chat') {
  process.argv.splice(2,1);
  await import('./chat.mjs');
} else {
  throw Error('Use --version, --chat or no arguments to start MCP');
}
