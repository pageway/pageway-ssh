import argparse
import os
from pathlib import Path
import shutil
import socket
import subprocess

RUN_ID = "a27409b1-cb50-4521-8cbf-b3adfb62fbd9"
ROOT = Path("/tmp/pageway-ssh-proof-20261129")
RUNTIME = Path("/usr/local/lib/pageway-ssh-native-proof-20261129")
DATA = Path("/var/lib/pageway-ssh-proof-20261129")
UNIT = Path("/run/systemd/system/pageway-ssh-native-proof-20261129.service")
ENDPOINT = Path("/run/pageway-ssh-endpoint.json")
MARKER = RUNTIME / ".owner"


def command(*arguments):
    subprocess.run(arguments, check=True)


def cleanup():
    if not MARKER.is_file() or MARKER.read_text() != RUN_ID:
        raise RuntimeError("The native test resources do not belong to this run.")
    subprocess.run(["systemctl", "stop", UNIT.name], check=False)
    UNIT.unlink(missing_ok=True)
    command("systemctl", "daemon-reload")
    ENDPOINT.unlink(missing_ok=True)
    if DATA.exists():
        shutil.rmtree(DATA)
    shutil.rmtree(RUNTIME)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--cleanup", action="store_true")
    parser.add_argument("--port", type=int, default=22273)
    arguments = parser.parse_args()
    if os.geteuid() != 0:
        parser.error("This controlled systemd test preparation needs root.")
    if arguments.cleanup:
        cleanup()
        return
    if not 1 <= arguments.port <= 65535:
        parser.error("Invalid local SSH fixture port.")
    if any(path.exists() or path.is_symlink() for path in [RUNTIME, DATA, UNIT, ENDPOINT]):
        raise RuntimeError("Existing Pageway test resources will not be overwritten.")
    with socket.socket() as listener:
        listener.bind(("192.168.10.127", 7173))
    RUNTIME.mkdir(mode=0o755)
    RUNTIME.chmod(0o755)
    MARKER.write_text(RUN_ID)
    try:
        shutil.copy2(ROOT / "pageway-ssh", RUNTIME / "pageway-ssh")
        (RUNTIME / "pageway-ssh").chmod(0o755)
        shutil.copy2(ROOT / "packaging/detect_ssh.py", RUNTIME / "detect_ssh.py")
        web = RUNTIME / "web"
        web.mkdir(mode=0o755)
        for filename in ["index.html", "worker.js", "page.js"]:
            shutil.copy2(ROOT / filename, web / filename)
        shutil.copytree(ROOT / "pkg", web / "pkg")
        (web / "trust.html").write_text('<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>Pageway SSH HTTPS 边界验证</title><h1>HTTPS 授信边界</h1><p>这是受控测试页面，不提供 SSH 登录。</p></html>')
        unit = (ROOT / "packaging/pageway-ssh.service").read_text()
        unit = unit.replace("User=pageway-ssh", "User=pwysshproof20261129")
        unit = unit.replace("Group=pageway-ssh", "Group=pwysshproof20261129")
        unit = unit.replace("EnvironmentFile=-/etc/pageway-ssh/environment", f"Environment=PAGEWAY_SSH_PORT={arguments.port}")
        unit = unit.replace("/usr/lib/pageway-ssh/detect_ssh.py", str(RUNTIME / "detect_ssh.py"))
        unit = unit.replace("ExecStart=/usr/bin/pageway-ssh", f"ExecStart={RUNTIME}/pageway-ssh --listen 192.168.10.127:7173 --static {web} --cert-dir {DATA}")
        unit = unit.replace("StateDirectory=pageway-ssh\n", "StateDirectory=pageway-ssh-proof-20261129\n")
        UNIT.write_text(unit)
        command("systemd-analyze", "verify", str(UNIT))
        command("systemctl", "daemon-reload")
        command("systemctl", "start", UNIT.name)
        command("systemctl", "show", UNIT.name, "-p", "ActiveState", "-p", "User", "-p", "ExecMainStatus")
    except BaseException:
        cleanup()
        raise


if __name__ == "__main__":
    main()
