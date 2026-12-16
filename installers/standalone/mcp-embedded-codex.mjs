import * as node_child_process from 'node:child_process';
import * as node_crypto from 'node:crypto';
import * as node_fs_promises from 'node:fs/promises';
import * as node_util from 'node:util';
import node_path from 'node:path';
import { unzipSync } from 'fflate';

const execute = node_util.promisify(node_child_process.execFile);
export async function prepareEmbeddedCodex(metadata, root, filename = process.argv[1]) {
	if (!metadata) return;
	if (process.platform !== "win32" || process.arch !== "x64") throw Error("This file requires Windows x64.");
	const directory = node_path.join(root, "portable-codex", metadata.sha256);
	const executableName = "codex-x86_64-pc-windows-msvc.exe";
	const executable = node_path.join(directory, executableName);
	let ready = false;
	try {
		const saved = JSON.parse(await node_fs_promises.readFile(node_path.join(directory, "complete.json"), "utf8"));
		if (saved.sha256 === metadata.sha256 && saved.files?.length) {
			ready = true;
			for (const [name, size] of saved.files) if ((await node_fs_promises.stat(node_path.join(directory, name))).size !== size) {
				ready = false;
				break;
			}
		}
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	if (!ready) {
		try {
			await node_fs_promises.stat(directory);
			throw Error("The extracted Codex runtime is incomplete. Check the antivirus report before retrying.");
		} catch (error) {
			if (error.code !== "ENOENT") throw error;
		}
		process.stderr.write("Preparing bundled Codex locally (no downloads)...\n");
		const archive = Buffer.alloc(metadata.bytes);
		const source = await node_fs_promises.open(filename, "r");
		try {
			const offset = (await source.stat()).size - metadata.bytes;
			let position = 0;
			while (position < archive.length) {
				const { bytesRead } = await source.read(archive, position, archive.length - position, offset + position);
				if (!bytesRead) throw Error("Bundled Codex archive is incomplete");
				position += bytesRead;
			}
		} finally {
			await source.close();
		}
		if (node_crypto.createHash("sha256").update(archive).digest("hex") !== metadata.sha256) throw Error("Bundled Codex SHA-256 mismatch");
		await node_fs_promises.mkdir(node_path.dirname(directory), { recursive: true });
		const staging = await node_fs_promises.mkdtemp(node_path.join(node_path.dirname(directory), "extract-"));
		try {
			const files = [];
			const extracted = unzipSync(archive);
			for (const [name, contents] of Object.entries(extracted)) {
				const destination = node_path.resolve(staging, name);
				if (!destination.startsWith(staging + node_path.sep)) throw Error("Unsafe Codex archive path");
				if (name.endsWith("/")) {
					await node_fs_promises.mkdir(destination, { recursive: true });
					continue;
				}
				await node_fs_promises.mkdir(node_path.dirname(destination), { recursive: true });
				await node_fs_promises.writeFile(destination, contents);
				files.push([name, contents.length]);
				delete extracted[name];
			}
			for (const [name, text] of Object.entries(metadata.documents)) {
				await node_fs_promises.writeFile(node_path.join(staging, name), text);
				files.push([name, Buffer.byteLength(text)]);
			}
			await execute(node_path.join(staging, executableName), ["--version"], {
				windowsHide: true,
				timeout: 15e3
			});
			await node_fs_promises.writeFile(node_path.join(staging, "complete.json"), JSON.stringify({
				sha256: metadata.sha256,
				files
			}));
			await node_fs_promises.rename(staging, directory);
		} finally {
			await node_fs_promises.rm(staging, {
				recursive: true,
				force: true
			});
		}
	}
	process.env.CODEX_BIN = executable;
	return executable;
}
