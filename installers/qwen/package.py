"""Build a Qwen Code bundle from a verified npm tarball without running npm scripts."""
import base64
import hashlib
from pathlib import Path
import tarfile
import sys
from zipfile import ZipFile, ZIP_DEFLATED

here = Path(__file__).resolve().parent
root = here.parents[1]
source = Path(sys.argv[1])
expected = 'AvblE9w4Y0FeSQFB6I+b3H6oWOMHP31UvxiMAsjYDRRgoBikdpQ4UcboTNnYfb8r8erb/ZLl62t/f0zpdARK6Q=='
if hashlib.sha512(source.read_bytes()).digest() != base64.b64decode(expected):
    raise ValueError('Invalid @qwen-code/qwen-code 0.30.8 archive')
out = root / 'release-dist'
out.mkdir(exist_ok=True)
target = out / 'qa-support-mcp-with-qwen.zip'
with ZipFile(target, 'w', ZIP_DEFLATED, compresslevel=6) as z:
    for file in here.iterdir():
        if file.suffix in {'.mjs', '.cmd', '.md'}:
            z.write(file, file.name)
    plugin = root / 'testrail-chat'
    for file in [plugin / n for n in ['server.mjs','bridge-client.mjs','plugin.json']] + list((plugin / 'runtime').rglob('*')):
        if file.is_file():
            z.write(file, file.relative_to(root))
    with tarfile.open(source) as tar:
        for entry in tar:
            if entry.isdir():
                continue
            path = Path(entry.name).relative_to('package')
            if not entry.isfile() or '..' in path.parts:
                raise ValueError(entry.name)
            z.writestr('qwen/'+path.as_posix(), tar.extractfile(entry).read())
with ZipFile(target) as z:
    if z.testzip() or not {'qwen/cli-entry.js','qwen/LICENSE','testrail-chat/server.mjs'} <= set(z.namelist()):
        raise ValueError('Invalid Qwen bundle')
print(target)
