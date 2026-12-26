"""Package the Windows launchers and verify all installer versions from repo root."""
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

out = Path("release-dist")
docs = Path("installers/standalone")
version = json.loads(Path("testrail-chat/plugin.json").read_text(encoding="utf-8-sig"))["version"]
with ZipFile(out / "qa-support-mcp-setup.zip") as setup:
    if setup.testzip() or json.loads(setup.read("testrail-chat/plugin.json"))["version"] != version:
        raise ValueError("Invalid setup archive")

for name, files in {
    "Codex": [docs / "README.md"],
    "Copilot": [Path("copilot.exe"), docs / "copilot/README.md", docs / "copilot/LICENSE.md"],
}.items():
    cmd = Path(f"qa-support-mcp-with-{name.lower()}.cmd")
    with cmd.open("rb") as source:
        code, marker, _ = source.read(1048576).partition(b"\n// TESTRAIL_ASSETS\n")
        if not marker or version.encode() not in code:
            raise ValueError(f"Invalid MCP version in {cmd}")
    target = out / cmd.with_suffix(".zip")
    with ZipFile(target, "w", ZIP_DEFLATED, compresslevel=1) as archive:
        for file in [cmd, *files]:
            archive.write(file, file.name)
    with ZipFile(target) as archive:
        if archive.testzip():
            raise ValueError(f"Corrupt {target}")
