#!/usr/bin/python3
import argparse
import ipaddress
import json
import os
import re
import signal
import socket
import subprocess
import sys
import tempfile
import time
from pathlib import Path


class DetectionError(Exception):
    pass


def command(arguments, allow_missing_unit=False):
    result = subprocess.run(arguments, capture_output=True, text=True, timeout=0.6, check=False)
    missing_unit = allow_missing_unit and "LoadState=not-found" in result.stdout.splitlines()
    if result.returncode and not missing_unit:
        raise DetectionError(f"Command failed: {' '.join(arguments)}")
    return result.stdout


def parse_listeners(text, socket_ports, executable):
    candidates = set()
    for line in text.splitlines():
        fields = line.split(maxsplit=5)
        if len(fields) < 6:
            continue
        address, _, port_text = fields[3].rpartition(":")
        if not port_text.isdigit():
            continue
        port = int(port_text)
        if not 1 <= port <= 65535:
            continue
        owners = fields[5]
        daemon = any(executable(int(pid)) == "/usr/sbin/sshd" for pid in re.findall(r'\("sshd",pid=(\d+)', owners))
        activation = port in socket_ports and '("systemd",pid=1,' in owners
        if not daemon and not activation:
            continue
        address = address.strip("[]")
        if address == "0.0.0.0":
            address = "127.0.0.1"
        elif address in ("::", "*"):
            address = "::1" if address == "::" else "127.0.0.1"
        try:
            if ipaddress.ip_address(address).is_loopback:
                candidates.add((address, port))
        except ValueError:
            continue
    return sorted(candidates, key=lambda item: (item[1], item[0] != "127.0.0.1", item[0]))


def executable(pid):
    try:
        return str(Path(f"/proc/{pid}/exe").resolve(strict=True))
    except (OSError, RuntimeError):
        return ""


def verify(endpoint):
    try:
        with socket.create_connection(endpoint, timeout=0.2) as connection:
            deadline = time.monotonic() + 0.2
            banner = bytearray()
            while len(banner) < 256 and b"\n" not in banner:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    return False
                connection.settimeout(remaining)
                chunk = connection.recv(256 - len(banner))
                if not chunk:
                    return False
                banner.extend(chunk)
            return b"\n" in banner and banner.startswith(b"SSH-2.0-OpenSSH_")
    except OSError:
        return False


def detect(requested_port=None):
    start = time.monotonic()
    socket_info = command(["/usr/bin/systemctl", "show", "ssh.socket", "-p", "LoadState", "-p", "ActiveState", "-p", "Listen"], allow_missing_unit=True)
    socket_ports = set()
    if "ActiveState=active" in socket_info:
        socket_ports = {int(port) for port in re.findall(r"(?:\]:|:|=)(\d+) \(Stream\)", socket_info)}
    listeners = command(["/usr/bin/ss", "-H", "-ltnp"])
    candidates = parse_listeners(listeners, socket_ports, executable)
    if requested_port:
        candidates = [endpoint for endpoint in candidates if endpoint[1] == requested_port]
    if len(candidates) > 8:
        raise DetectionError("Too many SSH listeners; select an explicit local SSH port.")
    if not candidates:
        raise DetectionError("No verified local OpenSSH loopback listener is available.")
    ports = {port for _, port in candidates}
    if len(ports) > 1:
        raise DetectionError("Multiple SSH ports detected: " + ", ".join(map(str, sorted(ports))) + "; select an explicit local SSH port.")
    for endpoint in candidates:
        if verify(endpoint):
            return {"host": endpoint[0], "port": endpoint[1], "detection_ms": round((time.monotonic() - start) * 1000, 2)}
    raise DetectionError("The detected OpenSSH listener did not become ready within the startup limit.")


def write_endpoint(result, output):
    if output.parent != Path("/run") or output.name != "pageway-ssh-endpoint.json":
        raise DetectionError("The startup endpoint file must be /run/pageway-ssh-endpoint.json.")
    parent = output.parent.stat()
    if parent.st_uid != 0 or parent.st_mode & 0o022:
        raise DetectionError("The endpoint directory must be owned and writable only by root.")
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode="w", dir=output.parent, prefix=".pageway-ssh-", delete=False) as stream:
            temporary = Path(stream.name)
            os.fchmod(stream.fileno(), 0o644)
            json.dump(result, stream)
            stream.write("\n")
        os.replace(temporary, output)
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def timed_out(_signal, _frame):
    raise DetectionError("SSH endpoint detection exceeded 3 seconds.")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=os.environ.get("PAGEWAY_SSH_PORT"))
    parser.add_argument("--output", type=Path)
    arguments = parser.parse_args()
    if os.geteuid() != 0:
        parser.error("Run this startup preparation step as root; the gateway itself must run unprivileged.")
    if arguments.port is not None and not 1 <= arguments.port <= 65535:
        parser.error("SSH port must be between 1 and 65535.")
    signal.signal(signal.SIGALRM, timed_out)
    signal.setitimer(signal.ITIMER_REAL, 3)
    try:
        result = detect(arguments.port)
        if arguments.output is not None:
            write_endpoint(result, arguments.output)
        print(json.dumps(result))
    except (DetectionError, subprocess.TimeoutExpired, OSError) as error:
        print(str(error), file=sys.stderr)
        return 1
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
    return 0


if __name__ == "__main__":
    sys.exit(main())
