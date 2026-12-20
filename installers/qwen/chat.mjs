import {fileURLToPath} from 'node:url';
const server = fileURLToPath(new URL('./testrail-chat/server.mjs', import.meta.url));
const config = {mcpServers:{'testrail-extension':{command:process.execPath,args:[server]}}};
process.argv[1] = fileURLToPath(new URL('./qwen/cli-entry.js', import.meta.url));
process.argv.splice(2,0,'--mcp-config',JSON.stringify(config));
await import('./qwen/cli-entry.js');
