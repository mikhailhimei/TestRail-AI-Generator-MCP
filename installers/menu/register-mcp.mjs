import { spawnSync } from 'node:child_process';

export function registerCopilotMcp(command, prefix, server, { spawn = spawnSync } = {}) {
  const add = [...prefix, 'mcp', 'add', 'testrail-extension', '--', process.execPath, server];
  const result = spawn(command, add, { encoding: 'utf8', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0 && /Server "testrail-extension" already exists\./.test(`${result.stdout || ''}\n${result.stderr || ''}`)) {
    const removed = spawn(command, [...prefix, 'mcp', 'remove', 'testrail-extension'], { stdio: 'inherit', windowsHide: true });
    checkResult(removed);
    checkResult(spawn(command, add, { stdio: 'inherit', windowsHide: true }));
    return;
  }
  if (result.stdout) process.stdout.write(result.stdout);
  if (result.stderr) process.stderr.write(result.stderr);
  checkResult(result);
}

function checkResult(result) {
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error('Команда установки завершилась с ошибкой. Подробности указаны выше.');
}
