import { readFile, writeFile, rename } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import { rolldown } from 'rolldown';

// Keep the bundled, licensed Codex archive while rebuilding the MCP from source.
const target = pathToFileURL(path.resolve(process.argv[2] || 'qa-support-mcp-with-codex.cmd'));
const copilot = process.argv.includes("--copilot");
const previous = await readFile(target);
const marker = Buffer.from('\n// TESTRAIL_ASSETS\n');
const boundary = previous.indexOf(marker);
if (boundary < 0) throw Error('Missing embedded Codex archive');
const source = previous.subarray(0, boundary).toString('utf8');
const metadataMatch = /const EMBEDDED_CODEX = (\{[\s\S]*?\n\});/.exec(source);
const archive = previous.subarray(boundary + marker.length);
let metadata;
if (metadataMatch) {
  metadata = JSON.parse(metadataMatch[1].replace(/\\x([\da-f]{2})/gi, '\\u00$1'));
} else {
  const documents = {};
  for (const name of ['LICENSE.txt', 'NOTICE.txt', 'source.json']) {
    documents[name] = await readFile(new URL(`../vendor/codex/windows-x64/${name}`, import.meta.url), 'utf8');
  }
  const origin = JSON.parse(documents['source.json'].replace(/^\uFEFF/, ''));
  metadata = { bytes: archive.length, sha256: origin.archiveSha256, documents };
}
if (archive.length !== metadata.bytes || createHash('sha256').update(archive).digest('hex') !== metadata.sha256) {
  throw Error('Embedded Codex archive failed integrity verification');
}

// The login subprocess needs its own entry point even in a single-file build.
const loginBundle = await rolldown({
  input: fileURLToPath(new URL('../../testrail-chat/runtime/cli-login-session.mjs', import.meta.url)),
  platform: 'node', external: /^node:/,
});
let loginSources;
try {
  const result = await loginBundle.generate({ format: 'es' });
  loginSources = { 'cli-login-session.mjs': result.output[0].code };
} finally { await loginBundle.close(); }
const loginHash = createHash('sha256').update(JSON.stringify(loginSources)).digest('hex');

const bundle = await rolldown({
  input: fileURLToPath(new URL('./mcp-standalone.mjs', import.meta.url)),
  platform: 'node',
  external: /^node:/,
  plugins: [{
    name: 'standalone-login-path',
    transform(code, id) {
      if (id.replaceAll('\\', '/').endsWith('/gemini-auth.mjs')) {
        code = code.replace("fileURLToPath(new URL('./cli-login-session.mjs', import.meta.url))", 'process.env.TESTRAIL_LOGIN_ENTRY');
      }
      return code.replaceAll('import.meta.url', 'require("node:url").pathToFileURL(process.argv[1]).href');
    },
  }],
});
let code;
try {
  const result = await bundle.generate({ format: 'cjs', banner:
    `const EMBEDDED_CODEX = ${JSON.stringify(copilot ? null : metadata, null, 2)};\n` +
    `const EMBEDDED_LOGIN_FILES = ${JSON.stringify(loginSources)};\n` +
    `const EMBEDDED_LOGIN_HASH = ${JSON.stringify(loginHash)};`,
  });
  code = result.output[0].code;
} finally { await bundle.close(); }

const header = source.slice(0, source.indexOf('// TESTRAIL_MCP_CODE\r\n') + '// TESTRAIL_MCP_CODE\r\n'.length);
if (!header.startsWith('@echo off') || !header.endsWith('// TESTRAIL_MCP_CODE\r\n')) throw Error('Invalid CMD launcher');
const prefix = Buffer.from(header + code + '\n');
if (prefix.length + marker.length > 1048576) throw Error('MCP code exceeds the CMD launcher read limit');
if (copilot) {
  const output = new URL('./qa-support-mcp-with-copilot.cmd', target);
  await writeFile(output, Buffer.concat([prefix, marker]));
  console.log('Created', fileURLToPath(output));
  process.exit(0);
}
const temporary = pathToFileURL(fileURLToPath(target) + '.tmp');
await writeFile(temporary, Buffer.concat([prefix, marker, archive]));
for (let attempt = 0; ; attempt++) {
  try { await rename(temporary, target); break; }
  catch (error) {
    if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt === 9) throw error;
    await new Promise(resolve => setTimeout(resolve, 200));
  }
}
console.log(`Updated ${fileURLToPath(target)} (${prefix.length} bytes of MCP code; Codex SHA-256 verified)`);
