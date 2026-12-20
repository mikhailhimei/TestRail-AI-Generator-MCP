import * as node_child_process from 'node:child_process';
import * as node_fs_promises from 'node:fs/promises';
import * as node_util from 'node:util';
import * as node_readline from 'node:readline';
import node_path from 'node:path';
import { createBridge } from '../../testrail-chat/runtime/codex-bridge.mjs';
import { bridgeStateRoot, ensureBridgeToken } from '../../testrail-chat/runtime/codex-runtime.mjs';
import { prepareEmbeddedCodex } from './mcp-embedded-codex.mjs';

async function main() {
	const [major, minor] = process.versions.node.split(".").map(Number);
	if (major < 22 || major === 22 && minor < 12) throw Error("Node.js 22.12 or newer is required.");
	const stdio = process.argv.includes("--stdio");
	const port = Number(process.env.CODEX_BRIDGE_PORT || 3210);
	if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error("Invalid CODEX_BRIDGE_PORT");
	const root = bridgeStateRoot();
	const copilot = EMBEDDED_CODEX === null;
	const cli = copilot
		? node_path.join(node_path.dirname(process.argv[1]), 'copilot.exe')
		: await prepareEmbeddedCodex(EMBEDDED_CODEX, root);
	if (copilot) {
		await node_fs_promises.access(cli);
		process.env.COPILOT_BIN = cli;
		process.env.PATH = node_path.dirname(cli) + node_path.delimiter + process.env.PATH;
	}
	if (process.argv.includes(copilot ? "--copilot-version" : "--codex-version")) {
		if (!cli) throw Error("Missing bundled CLI.");
		const { stdout } = await node_util.promisify(node_child_process.execFile)(cli, ["--version"], {
			windowsHide: true,
			timeout: 15e3
		});
		process.stdout.write(stdout);
		return;
	}
	const loginDirectory = node_path.join(root, 'portable-login', EMBEDDED_LOGIN_HASH);
	await node_fs_promises.mkdir(loginDirectory, { recursive: true });
	for (const [name, contents] of Object.entries(EMBEDDED_LOGIN_FILES)) {
		await node_fs_promises.writeFile(node_path.join(loginDirectory, name), contents);
	}
	process.env.TESTRAIL_LOGIN_ENTRY = node_path.join(loginDirectory, 'cli-login-session.mjs');
	const token = await ensureBridgeToken(root);
	const origin = `http://127.0.0.1:${port}`;
	const headers = { Authorization: `Bearer ${token}` };
	let running = false;
	try {
		const response = await fetch(`${origin}/health`, {
			headers,
			signal: AbortSignal.timeout(2e3)
		});
		if (!response.ok || (await response.json()).status !== "ok") throw Error("Port is occupied by another server or connection key.");
		if (copilot && !stdio) throw Error("Stop the existing TestRail MCP before launching the Copilot bundle.");
		running = true;
	} catch (error) {
		if (error.cause?.code !== "ECONNREFUSED") throw error;
	}
	let server;
	if (!running) {
		server = createBridge({
			token,
			autotestOptions: { storagePath: node_path.join(root, ".codex-bridge", "autotest-jobs.json") }
		});
		await new Promise((resolve, reject) => {
			server.once("error", reject);
			server.listen(port, "127.0.0.1", resolve);
		});
	}
	const stop = () => {
		server?.closeAllConnections();
		if (server) server.close(() => process.exit(0));
		else process.exit(0);
	};
	for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, stop);
	if (!stdio) {
		console.log(running
			? `TestRail MCP is already running: ${origin}`
			: `TestRail MCP is ready: ${origin}`);
		console.log("Open the Chrome extension settings and connect your MCP provider.");
		console.log(running
			? "You can close this window. The existing server will keep running."
			: "Keep this window open. Press Ctrl+C to stop.");
		return;
	}
	const input = node_readline.createInterface({
		input: process.stdin,
		crlfDelay: Infinity
	});
	let pending = 0;
	let ended = false;
	input.once("close", () => {
		ended = true;
		if (!pending) stop();
	});
	input.on("line", async (line) => {
		pending++;
		let message;
		try {
			if (line.length > 12582912) throw Error("Request too large");
			message = JSON.parse(line);
			const response = await fetch(`${origin}/mcp`, {
				method: "POST",
				headers: {
					...headers,
					"Content-Type": "application/json",
					Accept: "application/json"
				},
				body: JSON.stringify(message),
				signal: AbortSignal.timeout(2e4)
			});
			if (!response.ok) throw Error(`MCP HTTP ${response.status}`);
			if (response.status !== 202) process.stdout.write(`${JSON.stringify(await response.json())}\n`);
		} catch (error) {
			if (message?.id !== void 0 || !message) process.stdout.write(`${JSON.stringify({
				jsonrpc: "2.0",
				id: message?.id ?? null,
				error: {
					code: message ? -32603 : -32700,
					message: error.message
				}
			})}\n`);
		} finally {
			pending--;
			if (ended && !pending) stop();
		}
	});
}
main().catch((error) => {
	console.error(`TestRail MCP: ${error.message}`);
	process.exitCode = 1;
});
