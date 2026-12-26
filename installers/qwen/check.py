"""Check the extracted Windows launcher, bundled CLI and authenticated bridge."""
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
import time
import urllib.request
import zipfile

version = json.loads(Path('testrail-chat/plugin.json').read_text(encoding='utf-8-sig'))['version']
with tempfile.TemporaryDirectory() as tmp:
    cwd = Path(tmp) / 'Qwen MCP'
    with zipfile.ZipFile('release-dist/qa-support-mcp-with-qwen.zip') as bundle:
        bundle.extractall(cwd)
    env = dict(os.environ, CODEX_BRIDGE_DIR=tmp, CODEX_BRIDGE_PORT='35172',
               CODEX_BRIDGE_TOKEN=secrets.token_hex(32))
    cmd = ['cmd.exe', '/d', '/c', 'qa-support-mcp-with-qwen.cmd'] if os.name == 'nt' else ['node','start.mjs']
    for args in [['--version'],['--chat','--version']]:
        output = subprocess.check_output(cmd+args, cwd=cwd, env=env, timeout=30, text=True, stdin=subprocess.DEVNULL)
        if '0.30.8' not in output:
            raise RuntimeError(output)
    process = subprocess.Popen(cmd, cwd=cwd, env=env, stdin=subprocess.DEVNULL)
    try:
        request = urllib.request.Request('http://127.0.0.1:35172/health',
            headers={'Authorization':'Bearer '+env['CODEX_BRIDGE_TOKEN']})
        for _ in range(30):
            if process.poll() is not None:
                raise RuntimeError('Qwen launcher stopped')
            try:
                with urllib.request.urlopen(request, timeout=2) as response:
                    health = json.load(response)
                if health['status'] != 'ok' or health['runtimeVersion'] != version:
                    raise RuntimeError(health)
                print('Qwen MCP ready',version)
                break
            except urllib.error.URLError:
                time.sleep(0.5)
        else:
            raise TimeoutError('Qwen bridge unavailable')
    finally:
        if process.poll() is None:
            if os.name == 'nt':
                subprocess.run(['taskkill','/PID',str(process.pid),'/T','/F'],check=True)
            else:
                process.terminate()
        process.wait(timeout=10)
