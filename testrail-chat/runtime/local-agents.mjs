import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { requireGeminiAuth, recordGeminiAuthFailure, GEMINI_LOGIN_MESSAGE } from './gemini-auth.mjs';
import { antigravityCommand } from './antigravity.mjs';

export function localAgentLabel(agent) {
  if (agent === 'qwen-mcp') return 'Qwen MCP';
  if (agent === 'opencode') return 'OpenCode';
  if (agent === 'ollama-mcp') return 'Ollama MCP';
  return agent === 'gemini-mcp' ? 'Antigravity MCP' : agent === 'copilot-mcp' ? 'Copilot MCP' : 'Codex';
}

export function agentCommand(agent) {
  if (!['gemini-mcp', 'copilot-mcp', 'qwen-mcp'].includes(agent)) throw Error('Неизвестный CLI');
  if (agent === 'gemini-mcp') return antigravityCommand();
  const qwen = agent === 'qwen-mcp';
  const executable = qwen ? 'qwen' : 'copilot';
  const configured = process.env[qwen ? 'QWEN_BIN' : 'COPILOT_BIN'];
  if (configured) return /\.[cm]?js$/i.test(configured)
    ? [process.execPath, [configured]] : [configured, []];
  if (process.platform === 'win32') {
    for (const directory of (process.env.PATH || '').split(path.delimiter)) {
      if (!directory) continue;
      const dir = directory.replace(/^"|"$/g, '');
      const exe = path.join(dir, executable + '.exe');
      if (existsSync(exe)) return [exe, []];
      const module = qwen ? '@qwen-code/qwen-code/cli-entry.js' : '@github/copilot/npm-loader.js';
      const script = path.join(dir, 'node_modules', module);
      if (existsSync(script)) return [process.execPath, [script]];
    }
  }
  return [executable, []];
}

export function redactCliOutput(value) {
  return String(value).replace(/Bearer\s+[^\s"']+/gi, 'Bearer [скрыто]')
    .replace(/\b(?:sk-[a-zA-Z0-9_-]+|gh[pousr]_[a-zA-Z0-9_]+|github_pat_[a-zA-Z0-9_]+|AIza[a-zA-Z0-9_-]{35})\b/g, '[ключ скрыт]');
}

export function runJsonCli({ command, args, cwd, prompt, signal, label, onEvent, env }) {
  signal.throwIfAborted();
  const [binary, prefix] = command();
  return new Promise((resolve, reject) => {
    const child = spawn(binary, [...prefix, ...args], {
      cwd, env, shell: false, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    const stop = () => {
      if (!child.pid) return;
      if (process.platform === 'win32') {
        const killer = spawn('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true, stdio: 'ignore' });
        killer.once('error', () => child.kill());
        killer.once('close', code => { if (code !== 0) child.kill(); });
      } else {
        try { process.kill(-child.pid, 'SIGTERM'); } catch { child.kill(); }
      }
    };
    signal.addEventListener('abort', stop, { once: true });
    if (signal.aborted) stop();
    let pending = '';
    let diagnostics = '';
    let failure = '';
    const handleLine = line => {
      let event;
      try { event = JSON.parse(line); } catch { return; }
      if (!event || typeof event !== 'object') return;
      failure = onEvent(event) || failure;
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      pending += chunk;
      let end;
      while ((end = pending.indexOf('\n')) !== -1) {
        handleLine(pending.slice(0, end));
        pending = pending.slice(end + 1);
      }
      pending = pending.slice(-4000000);
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-4000); });
    child.stdin.on('error', () => {});
    child.once('error', error => {
      signal.removeEventListener('abort', stop);
      reject(error.code === 'ENOENT' ? Error(`${label}: CLI не найден. Установите CLI и выполните вход.`) : error);
    });
    child.once('close', code => {
      signal.removeEventListener('abort', stop);
      if (pending) handleLine(pending);
      if (signal.aborted) reject(signal.reason);
      else if (code === 0 && !failure) resolve();
      else if (['Gemini MCP', 'Antigravity MCP'].includes(label) && /Please set an Auth method|authentication required|not (?:logged|signed) in/i.test(failure + diagnostics)) {
        reject(Object.assign(Error(GEMINI_LOGIN_MESSAGE), { code: 'GEMINI_AUTH_REQUIRED' }));
      } else if (['Gemini MCP', 'Antigravity MCP'].includes(label) && code === 41) {
        const detail = redactCliOutput((failure || diagnostics).trim());
        reject(Object.assign(Error(`Gemini CLI отклонил авторизацию.${detail ? `\n${detail}` : ' CLI не сообщил причину. Проверьте вход и настройки аккаунта.'}`), { code: 'GEMINI_AUTH_FAILED' }));
      } else reject(Error(redactCliOutput(failure || `${label} завершился с кодом ${code}. ${diagnostics.trim()}`)));
    });
    child.stdin.end(prompt);
  });
}

export async function runLocalAgent({ automation = false, agent, cwd, prompt, signal, model, attachments = [], sourceDirectories = [], report, onModel = () => {} }) {
  const gemini = agent === 'gemini-mcp';
  if (gemini) await requireGeminiAuth();
  const editing = Boolean(report);
  const label = localAgentLabel(agent);
  if (agent === 'qwen-mcp') {
    const args = ['--output-format', 'stream-json', '--approval-mode', automation ? 'auto-edit' : 'plan',
      '--allowed-mcp-server-names', 'qa-none', '--disable-mcp-server', 'testrail-extension'];
    if (automation) args.push('--allowed-tools', 'run_shell_command(npx playwright test)');
    if (model) args.push('--model', model);
    for (const directory of sourceDirectories) args.push('--include-directories', directory);
    if (attachments.length) prompt = 'Изучи вложения через read_file: ' + attachments.map(file => path.basename(file)).join(', ') + '\n' + prompt;
    let answer = '';
    const env = { ...process.env };
    delete env.CODEX_BRIDGE_TOKEN;
    await runJsonCli({ command: () => env.QWEN_CLI_BIN ? [process.execPath, [env.QWEN_CLI_BIN]] : agentCommand(agent),
      args, cwd, env, prompt, signal, label, onEvent(event) {
        if (event.type === 'system' && event.subtype === 'init') {
          if (typeof event.model === 'string') onModel(event.model);
          report?.('Qwen MCP подключён. Изучение проекта…');
        }
        if (event.type === 'assistant' && Array.isArray(event.message?.content)) {
          for (const part of event.message.content) if (part.type === 'tool_use') report?.('Инструмент: ' + part.name);
        }
        if (event.type === 'error' || event.is_error || (event.type === 'result' && event.subtype !== 'success')) {
          return event.error?.message || event.message || event.result || 'Ошибка Qwen Code. Проверьте вход и модель.';
        }
        if (event.type === 'result' && typeof event.result === 'string') answer = event.result;
      } });
    if (!answer.trim()) throw Error('Qwen MCP: CLI вернул пустой ответ.');
    report?.(answer);
    return answer;
  }
  const args = gemini
    ? ['--input-format', 'stream-json', '--output-format', 'stream-json', '--disable-slash-commands', '--mode', editing ? 'auto' : 'plan', '--sandbox', '--settings', JSON.stringify({
      allowNonWorkspaceAccess: false, toolPermission: 'request-review',
      permissions: { deny: editing ? ['command(git commit)', 'command(git push)', 'mcp(*)'] : ['command(*)', 'write_file(*)', 'mcp(*)', 'read_url(*)', 'execute_url(*)'] }
    })]
    : ['--output-format', 'json', '--no-ask-user'];
  if (model) args.push('--model', model);
  if (gemini && !editing) {
    // This directory was created by the bridge and contains only the request attachments.
    if (attachments.length) prompt = attachments.map(file => '@./' + path.basename(file)).join(' ') + '\n\n' + prompt;
  }
  if (!gemini) {
    if (editing) {
      args.push('--disable-mcp-server', 'github-mcp-server', '--allow-tool=write', '--deny-tool=shell(git commit)', '--deny-tool=shell(git push)');
    } else {
      args.push('--disable-builtin-mcps', '--available-tools=view', '--deny-tool=write', '--deny-tool=shell');
      if (sourceDirectories.length) {
        args.push('--allow-tool=read');
        for (const directory of sourceDirectories) args.push('--add-dir', directory);
      }
    }
    for (const file of attachments) args.push('--attachment', file);
  }

  let text = '';
  let streamed = '';
  const flush = () => {
    if (streamed.trim()) {
      text = streamed;
      report?.(streamed);
    }
    streamed = '';
  };
  await runJsonCli({ command: () => agentCommand(agent), args, cwd,
    prompt: gemini ? JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n' : prompt,
    signal, label, onEvent(event) {
    if (gemini && event.event) {
      if (event.event === 'init') {
        if (typeof event.init?.model === 'string') onModel(event.init.model);
        report?.(`${label} подключён. Изучение проекта…`);
      }
      if (event.event === 'step_update') {
        const step = event.step_update || {};
        if (step.step_type === 'agent_response' && typeof step.text_delta === 'string') streamed += step.text_delta;
        if (step.step_type === 'tool') {
          flush();
          if (editing) text = '';
          report?.(`Инструмент: ${step.tool_name || step.tool_info?.name || ''}`);
        }
      }
      if (event.event === 'result') {
        streamed = '';
        if (event.result?.status !== 'SUCCESS') return event.result?.error || `Ошибка ${label}`;
        text = event.result.response || '';
        if (text) report?.(text);
      }
      return;
    }
    const data = event.data || {};
    const actualModel = event.model || data.model || data.selectedModel;
    if (typeof actualModel === 'string') onModel(actualModel);
    if (event.type === 'init' || event.type === 'session.start') report?.(`${label} подключён. Изучение проекта…`);
    if (gemini && event.type === 'message' && event.role === 'assistant' && typeof event.content === 'string') {
      streamed += event.content;
    }
    if (!gemini && event.type === 'assistant.message' && typeof data.content === 'string' && data.content.trim()) {
      text = data.content;
      report?.(text);
    }
    if (event.type === 'tool_use' || event.type === 'tool.execution_start') {
      flush();
      // A message preceding a tool call cannot be the final answer.
      if (editing) text = '';
      const name = event.tool_name || data.toolName || '';
      const params = event.parameters || data.arguments || {};
      const detail = params.command || params.file_path || params.path || '';
      report?.(`Инструмент: ${name}${typeof detail === 'string' && detail ? ' · ' + detail : ''}`);
    }
    if (event.type === 'tool_result' || event.type === 'tool.execution_complete') {
      if (event.status === 'error' || data.success === false) report?.('Инструмент завершился с ошибкой.');
    }
    if (event.type === 'result' && Array.isArray(event.usage?.codeChanges?.filesModified)) {
      const files = event.usage.codeChanges.filesModified.filter(file => typeof file === 'string');
      if (files.length) report?.(`Изменения файлов: ${files.join(', ')}`);
    }
    if (event.type === 'error' || event.type === 'session.error' ||
        (event.type === 'result' && event.status === 'error')) {
      return event.error?.message || data.message || event.message || `Ошибка ${label}`;
    }
  } }).catch(async error => {
    if (gemini && ['GEMINI_AUTH_REQUIRED', 'GEMINI_AUTH_FAILED'].includes(error?.code)) await recordGeminiAuthFailure();
    throw error;
  });
  flush();
  if (!editing && !text.trim()) throw Error(`${label}: CLI вернул пустой ответ.`);
  return text;
}
