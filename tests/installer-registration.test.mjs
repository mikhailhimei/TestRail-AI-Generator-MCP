import test from 'node:test';
import assert from 'node:assert/strict';
import { registerCopilotMcp } from '../installers/menu/register-mcp.mjs';

function fixture(results) {
  const calls = [];
  return { calls, spawn(command, args) {
    calls.push([command, args]);
    assert.ok(results.length, 'Unexpected CLI invocation');
    return results.shift();
  } };
}

const duplicate = { status: 1, stderr: 'Error: Server "testrail-extension" already exists. To update it, remove it first:' };
const ok = { status: 0 };
const prefix = ['C:/CLI folder/npm-loader.js'];
const server = 'C:/TestRail folder/server.mjs';

test('first registration succeeds without removing an MCP server', () => {
  const cli = fixture([ok]);
  registerCopilotMcp('node', prefix, server, cli);
  assert.deepEqual(cli.calls, [['node', [...prefix, 'mcp', 'add', 'testrail-extension', '--', process.execPath, server]]]);
});

test('repeated installation replaces only the existing TestRail registration', () => {
  const cli = fixture([duplicate, ok, ok]);
  registerCopilotMcp('node', prefix, server, cli);
  assert.equal(cli.calls.length, 3);
  assert.deepEqual(cli.calls[1], ['node', [...prefix, 'mcp', 'remove', 'testrail-extension']]);
  assert.deepEqual(cli.calls[2], cli.calls[0]);
});

test('unrelated CLI errors do not remove existing configuration', () => {
  const cli = fixture([{ status: 1 }]);
  assert.throws(() => registerCopilotMcp('node', prefix, server, cli), /Команда установки/);
  assert.equal(cli.calls.length, 1);
});

test('failed removal stops installation before retrying registration', () => {
  const cli = fixture([duplicate, { status: 1 }]);
  assert.throws(() => registerCopilotMcp('node', prefix, server, cli), /Команда установки/);
  assert.equal(cli.calls.length, 2);
});

test('failed retry and launch errors are reported', () => {
  const cli = fixture([duplicate, ok, { status: 1 }]);
  assert.throws(() => registerCopilotMcp('node', prefix, server, cli), /Команда установки/);
  const error = new Error('CLI not found');
  assert.throws(() => registerCopilotMcp('node', prefix, server, fixture([{ error }])), error);
});
