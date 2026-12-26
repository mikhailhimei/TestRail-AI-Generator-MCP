import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { ensureCli, qwenCommand } from './install-cli.mjs';
import { installStandaloneService } from './runtime/codex-service.mjs';
import { agentCommand } from './runtime/local-agents.mjs';
import { registerCopilotMcp } from './register-mcp.mjs';

import { bridgeStateRoot } from './runtime/codex-runtime.mjs';
import { configureTunnel, target } from './ollama-ssh.mjs';

import { installDir } from './runtime/opencode.mjs';
const providers = ['codex', 'gemini', 'copilot', 'qwen', 'ollama', 'opencode'];
const input = createInterface({
  input: process.stdin,
  output: process.stdout,
  terminal: Boolean(process.stdin.isTTY && process.stdout.isTTY),
});

console.log('TestRail AI Generator');
console.log('1. Codex\n2. Antigravity CLI (Google AI Pro / Ultra)\n3. GitHub Copilot\n4. Qwen / DeepSeek (Qwen Code)\n5. Ollama MCP (локально или Linux через SSH)\n6. OpenCode (OpenAI-compatible API)\n0. Выход');
const lines = input[Symbol.asyncIterator]();
async function ask(prompt) {
  process.stdout.write(prompt);
  const {value,done} = await lines.next();
  return done ? null : value.trim();
}

let provider, tunnel;
try {
  for (;;) {
    const choice = await ask('Выберите клиента [0–6]: ');
    if (choice===null || choice==='0') break;
    if (/^[1-6]$/.test(choice)) {
      provider = providers[Number(choice)-1];
      break;
    }
    console.log('Введите число от 0 до 6.');
  }
  if (provider==='ollama' && process.platform==='win32') {
    const mode = await ask('1. Локальная Ollama / отключить автотуннель\n2. Linux-сервер через SSH с автозапуском\n0. Отмена\nВыберите вариант: ');
    if (mode==='2') {
      const host=await ask('IP или имя Linux-сервера: ');
      const user=await ask('Пользователь Linux: ');
      const port=await ask('Порт SSH [22]: ');
      tunnel=target(host||'',user||'',port||'22');
      const auth=await ask('1. Использовать существующий ключ OpenSSH или ssh-agent\n2. Создать отдельный ключ без пароля и добавить его публичную часть в ~/.ssh/authorized_keys на сервере\n0. Отмена\nВыберите способ входа: ');
      if (auth==='1' || auth==='2') tunnel.generate=auth==='2';
      else provider=null;
    } else if (mode!=='1') provider=null;
  }
} catch(error) {
  console.error(error.message);
  provider=null;
  process.exitCode=1;
} finally {
  input.close();
}

const localFile = (name) => fileURLToPath(new URL(name, import.meta.url));

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    throw Error('Команда установки завершилась с ошибкой. Подробности указаны выше.');
  }
}

async function configureMcp(provider) {
  await ensureCli(provider);
  const destination = await installStandaloneService(path.dirname(fileURLToPath(import.meta.url)));

  const server = path.join(destination, 'server.mjs');
  const [command, prefix] = provider === 'qwen' ? qwenCommand() : agentCommand(`${provider}-mcp`);
  const args = provider === 'gemini' ? ['mcp', 'add', 'testrail-extension', process.execPath, server] : provider !== 'copilot'
    ? ['mcp', 'add', '--scope', 'user', 'testrail-extension', process.execPath, server]
    : ['mcp', 'add', 'testrail-extension', '--', process.execPath, server];
  if (provider === 'copilot') registerCopilotMcp(command, prefix, server);
  else run(command, [...prefix, ...args]);
  console.log('TestRail MCP добавлен. Откройте новую сессию и войдите в аккаунт, если потребуется.');
  if (provider === 'qwen') {
    console.log('Запустите qwen, настройте модель Qwen или DeepSeek и проверьте подключение командой /mcp list.');
    console.log('В расширении Chrome выберите «Codex (локальный сервер)», нажмите «Подключить Codex» и подтвердите доступ.');
    return;
  }
  console.log(`В расширении Chrome выберите ${provider === 'gemini' ? 'Antigravity MCP' : 'Copilot MCP'}, нажмите «Подключить» и подтвердите доступ.`);
}

try {
  if (provider === 'codex') {
    if (process.platform === 'win32') run(process.execPath, [localFile('install.mjs')]);
    else run('sh', [localFile('install-unix.sh')]);
  } else if (provider === 'opencode') {
    console.log('Установка OpenCode для текущего пользователя…');
    const args = ['install', '--no-audit', '--no-fund', '--prefix', installDir, 'opencode-ai@1.2.27'];
    if (process.platform === 'win32') {
      run(process.execPath, [path.join(path.dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js'), ...args]);
    } else run('npm', args);
    run(process.execPath, [path.join(installDir, 'node_modules/opencode-ai/bin/opencode'), '--version']);
    await installStandaloneService(path.dirname(fileURLToPath(import.meta.url)));
    console.log('OpenCode установлен. Выберите провайдера и нажмите «Подключить». Токен и модель задаются в открывшейся консоли.');
  } else if (provider === 'ollama') {
    if (process.platform==='win32') await configureTunnel(tunnel,bridgeStateRoot());
    await installStandaloneService(path.dirname(fileURLToPath(import.meta.url)));
    console.log('MCP установлен. Проверяю Ollama на 127.0.0.1:11434…');
    try {
      const response = await fetch('http://127.0.0.1:11434/api/tags', {
        signal: AbortSignal.timeout(4000), redirect:'error'
      });
      if (!response.ok) throw Error();
      const {models} = await response.json();
      const names = models.map(m=>m.name).filter(name=>typeof name==='string' && /^[a-z0-9_.:/-]+$/i.test(name) && !/cloud/i.test(name));
      console.log(names.length ? 'Доступные модели Ollama — '+names.join(', ') : 'Загрузите модель на сервере командой ollama pull qwen3:8b');
    } catch {
      if (tunnel) console.log('Ожидаю подключения SSH. Если модели не появятся, проверьте порт 11434 и перезапустите Setup.');
      else {
        console.log('Ollama недоступна. Для ручного подключения замените user@server своими данными.');
        console.log('ssh -N -o ExitOnForwardFailure=yes -L 127.0.0.1:11434:127.0.0.1:11434 user@server');
      }
    }
    console.log('В расширении выберите Ollama MCP и нажмите «Подключить». Инструкция в OLLAMA.md.');
  } else if (provider) {
    await configureMcp(provider);
  }
} catch (error) {
  process.exitCode ||= 1;
  console.error(error.message);
}
