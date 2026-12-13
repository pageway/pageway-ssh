#!/usr/bin/python3
"""Debian-family preparation; all host effects go through System."""
import argparse
import ipaddress
import json
import os
from pathlib import Path
import re
import shlex
import subprocess
import sys


class PreparationError(Exception):
    pass


class StartConfirmationRequired(Exception):
    pass


class System:
    def run(self, args, *, allowed=(0,), timeout=15, interactive=False):
        result = subprocess.run(args, text=True, capture_output=not interactive, timeout=timeout, check=False)
        if result.returncode not in allowed:
            raise PreparationError(f"Command failed ({result.returncode}): {shlex.join(args)}\n{(result.stderr or '').strip()}")
        return result

    def exists(self, path):
        return Path(path).exists() or Path(path).is_symlink()

    def read(self, path):
        return Path(path).read_text()

    def trusted(self, path, directory=False):
        target = Path(path)
        info = target.lstat()
        if target.is_symlink() or info.st_uid != 0 or info.st_mode & 0o022:
            raise PreparationError(f"Unsafe root-owned path: {path}")
        if directory and not target.is_dir():
            raise PreparationError(f"Not a directory: {path}")

    def unit(self, name):
        properties = ("Id", "LoadState", "ActiveState", "SubState", "UnitFileState", "FragmentPath",
                      "DropInPaths", "ExecStart", "MainPID", "ControlGroup", "Listen", "Accept", "Triggers")
        args = ["/usr/bin/systemctl", "show", name]
        for prop in properties:
            args += ["-p", prop]
        result = self.run(args, allowed=(0, 1))
        values = dict(line.split("=", 1) for line in result.stdout.splitlines() if "=" in line)
        if result.returncode and values.get("LoadState") != "not-found":
            raise PreparationError(f"Cannot inspect {name}: {result.stderr}")
        return values

    def installed(self, package):
        result = self.run(["/usr/bin/dpkg-query", "-W", "-f=${db:Status-Status}", package], allowed=(0, 1))
        return result.returncode == 0 and result.stdout == "installed"

    def owned_by_openssh(self, path):
        result = self.run(["/usr/bin/dpkg-query", "-S", path], allowed=(0, 1))
        return result.returncode == 0 and any(line.startswith("openssh-server: ") for line in result.stdout.splitlines())

    def executable(self, pid):
        try:
            executable = os.readlink(f"/proc/{pid}/exe")
            # dpkg replaces our ELF before postinst while the old gateway still runs.
            if executable == "/usr/bin/pageway-ssh (deleted)":
                return "/usr/bin/pageway-ssh"
            return executable
        except OSError:
            return ""

    def processes(self):
        rows = []
        for entry in Path("/proc").iterdir():
            if not entry.name.isdigit():
                continue
            try:
                name = (entry / "comm").read_text().strip()
                if name in ("sshd", "sshd-session", "dropbear", "tinysshd", "lshd"):
                    rows.append((int(entry.name), name, (entry / "cgroup").read_text()))
            except FileNotFoundError:
                continue
        return rows

    def listeners(self):
        if self.exists("/usr/bin/ss"):
            return self.run(["/usr/bin/ss", "-H", "-ltnp"]).stdout
        # Minimal supported hosts can lack iproute2 before dependency installation.
        # /proc gives a fail-closed port inventory, without claiming process ownership.
        rows = []
        for filename in ("/proc/net/tcp", "/proc/net/tcp6"):
            for line in self.read(filename).splitlines()[1:]:
                fields = line.split()
                if len(fields) >= 4 and fields[3] == "0A":
                    port = int(fields[1].split(":")[1], 16)
                    rows.append(f"LISTEN 0 0 *:{port} *:*")
        return "\n".join(rows)

    def server_configuration_exists(self):
        paths = ("/etc/ssh/sshd_config", "/etc/ssh/sshd_not_to_be_run", "/etc/default/ssh", "/etc/init.d/ssh")
        return any(self.exists(path) for path in paths) or any(Path("/etc/ssh/sshd_config.d").glob("*"))

    def state_info(self):
        path = Path("/var/lib/pageway-ssh")
        info = path.lstat()
        return path.is_dir() and not path.is_symlink(), info.st_uid, info.st_gid, info.st_mode

    def detect(self, port):
        args = ["/usr/bin/python3", str(Path(__file__).with_name("detect_ssh.py"))]
        if port is not None:
            args += ["--port", str(port)]
        return json.loads(self.run(args, timeout=4).stdout)

    def account(self, database, name):
        result = self.run(["/usr/bin/getent", database, name], allowed=(0, 2))
        if result.returncode == 2:
            return None
        rows = result.stdout.strip().splitlines()
        if len(rows) != 1:
            raise PreparationError(f"Ambiguous {database} identity: {name}")
        return rows[0].split(":")


def parse_environment(text):
    """Conservative systemd EnvironmentFile subset, never sourced as shell code."""
    result = {}
    for line in text.splitlines():
        line = line.strip()
        if not line or line.startswith(("#", ";")):
            continue
        match = re.fullmatch(r"([A-Za-z_][A-Za-z0-9_]*)=(.*)", line)
        if not match:
            raise PreparationError("Unsupported environment syntax; use one NAME=value assignment per line.")
        key, value = match.groups()
        if value.startswith(("'", '"')):
            pieces = shlex.split(value)
            if len(pieces) != 1 or "\\" in value:
                raise PreparationError("Unsupported quoted environment value.")
            value = pieces[0]
        elif any(char in value for char in "'\"\\"):
            raise PreparationError("Unsupported environment escaping.")
        result[key] = value
    return result


def listen_address(value):
    match = re.fullmatch(r"(?:\[([^]]+)\]|([^:]+)):(\d+)", value)
    if not match:
        raise PreparationError("PAGEWAY_LISTEN must be an IP:port or [IPv6]:port address.")
    host = match[1] or match[2]
    try:
        ipaddress.ip_address(host)
    except ValueError as error:
        raise PreparationError("The web listen address must be a numeric IP address.") from error
    port = int(match[3])
    if not 1024 <= port <= 65535:
        raise PreparationError("The unprivileged web port must be between 1024 and 65535.")
    return host, port


def settings(system, requested_listen=None):
    path = "/etc/pageway-ssh/environment"
    values = {}
    if system.exists("/etc/pageway-ssh"):
        system.trusted("/etc/pageway-ssh", directory=True)
    if system.exists(path):
        system.trusted(path)
        values = parse_environment(system.read(path))
        if requested_listen is not None and requested_listen != values.get("PAGEWAY_LISTEN", "0.0.0.0:7173"):
            raise PreparationError("Existing administrator environment is preserved; edit PAGEWAY_LISTEN there explicitly.")
    listen = values.get("PAGEWAY_LISTEN", requested_listen or "0.0.0.0:7173")
    listen_address(listen)
    port = values.get("PAGEWAY_SSH_PORT")
    if port is not None:
        if not port.isdigit() or not 1 <= int(port) <= 65535:
            raise PreparationError("PAGEWAY_SSH_PORT must be between 1 and 65535.")
        port = int(port)
    return listen, port


def preflight_platform(system):
    if os.geteuid() != 0:
        raise PreparationError("Run the installer as root; the Pageway gateway runs as its dedicated unprivileged user.")
    if system.run(["/usr/bin/dpkg", "--print-architecture"]).stdout.strip() != "amd64" or system.run(["/usr/bin/uname", "-m"]).stdout.strip() != "x86_64":
        raise PreparationError("Only amd64 packages are supported.")
    if not system.exists("/run/systemd/system") or system.read("/proc/1/comm").strip() != "systemd":
        raise PreparationError("A running systemd system (PID 1) is required.")
    system.run(["/usr/bin/systemctl", "show", "--property=Version", "--value"])


def identity(system, create=False):
    group = system.account("group", "pageway-ssh")
    user = system.account("passwd", "pageway-ssh")
    if group is not None and (len(group) != 4 or not 100 <= int(group[2]) < 1000 or group[3]):
        raise PreparationError("Existing pageway-ssh group is not a dedicated system group; it will not be changed.")
    if user is not None:
        if (len(user) != 7 or group is None or not 100 <= int(user[2]) < 1000
                or user[3] != group[2] or user[4].rstrip(",") != "Pageway SSH service"
                or user[5:] != ["/var/lib/pageway-ssh", "/usr/sbin/nologin"]):
            raise PreparationError("Existing pageway-ssh user is not the dedicated service identity; it will not be changed.")
    elif group is not None:
        # No marker proves that an orphaned existing group belongs to this product.
        raise PreparationError("Existing pageway-ssh group without the service user requires administrator review.")
    if system.exists("/var/lib/pageway-ssh"):
        directory, uid, gid, mode = system.state_info()
        if user is None or not directory or uid != int(user[2]) or gid != int(group[2]) or mode & 0o077:
            raise PreparationError("Existing Pageway CA/state directory has unexpected ownership or permissions; not modifying it.")
    if create and user is None:
        system.run(["/usr/sbin/addgroup", "--system", "pageway-ssh"])
        system.run(["/usr/sbin/adduser", "--system", "--ingroup", "pageway-ssh", "--home", "/var/lib/pageway-ssh",
                    "--no-create-home", "--shell", "/usr/sbin/nologin", "--gecos", "Pageway SSH service", "pageway-ssh"])
        identity(system)


def web_port_check(system, listen):
    _, port = listen_address(listen)
    own = system.unit("pageway-ssh.service")
    if own.get("LoadState") == "masked" or own.get("UnitFileState") in ("masked", "masked-runtime"):
        raise PreparationError("Pageway service is masked; administrator policy is not overridden.")
    own_pid = int(own.get("MainPID", "0") or "0")
    for row in system.listeners().splitlines():
        fields = row.split(maxsplit=5)
        if len(fields) < 5 or fields[3].rpartition(":")[2] != str(port):
            continue
        pids = {int(pid) for pid in re.findall(r"pid=(\d+)", fields[5] if len(fields) > 5 else "")}
        if not (own.get("ActiveState") == "active" and pids == {own_pid}
                and system.executable(own_pid) == "/usr/bin/pageway-ssh"):
            raise PreparationError(f"Web port {port} is already occupied (conservative all-address check).")


def policy_check(system, service):
    if system.exists("/usr/sbin/policy-rc.d"):
        result = system.run(["/usr/sbin/policy-rc.d", service, "start"], allowed=(0, 100, 101, 102, 103, 104, 105, 106))
        if result.returncode != 0:
            raise PreparationError(f"policy-rc.d does not permit starting {service}; no override is attempted.")


def native_unit(system, name, unit):
    if unit.get("LoadState") == "not-found":
        return False
    if unit.get("LoadState") != "loaded" or unit.get("UnitFileState") in ("masked", "masked-runtime"):
        raise PreparationError(f"{name} is masked or unavailable; not bypassing administrator policy.")
    fragment = unit.get("FragmentPath", "")
    if fragment not in (f"/lib/systemd/system/{name}", f"/usr/lib/systemd/system/{name}") or not system.owned_by_openssh(fragment):
        raise PreparationError(f"Cannot reliably identify the native OpenSSH unit {name}.")
    drops = unit.get("DropInPaths", "").split()
    for drop in drops:
        if name != "ssh.socket" or drop != "/run/systemd/generator/ssh.socket.d/addresses.conf":
            raise PreparationError(f"Custom SSH drop-in is outside automatic preparation scope: {drop}")
        system.trusted(drop)
        if not system.owned_by_openssh("/usr/lib/systemd/system-generators/sshd-socket-generator"):
            raise PreparationError("Unverified OpenSSH socket generator.")
    if name == "ssh.service":
        start = unit.get("ExecStart", "")
        match = re.search(r"path=([^ ;]+)\s*;\s*argv\[\]=([^;]+);", start)
        if not match or match[1] != "/usr/sbin/sshd" or shlex.split(match[2].strip()) not in (["/usr/sbin/sshd", "-D"], ["/usr/sbin/sshd", "-D", "$SSHD_OPTS"]):
            raise PreparationError("Custom OpenSSH service command is outside automatic preparation scope.")
    elif unit.get("Accept") != "no" or unit.get("Triggers") != "ssh.service":
        raise PreparationError("Unrecognized SSH socket activation target.")
    return True


def reject_other_ssh(system, service):
    for package in ("dropbear", "dropbear-bin", "tinyssh", "lsh-server"):
        if system.installed(package):
            raise PreparationError(f"Other SSH implementation installed ({package}); automatic preparation is refused.")
    listener_pids = {int(pid) for pid in re.findall(r"pid=(\d+)", system.listeners())}
    for pid, name, cgroup in system.processes():
        if name not in ("sshd", "sshd-session") or system.executable(pid) != "/usr/sbin/sshd":
            raise PreparationError("Another SSH implementation is running; no automatic system changes.")
        expected = service.get("ControlGroup")
        groups = [line.split(":", 2)[-1] for line in cgroup.splitlines()]
        # PAM moves authenticated SSH children into systemd user-session scopes.
        if pid not in listener_pids and any(re.fullmatch(r"/user.slice/user-\d+\.slice/session-[A-Za-z0-9]+\.scope", group) for group in groups):
            continue
        if not expected or not any(group == expected or group.startswith(expected + "/") for group in groups):
            raise PreparationError("An SSH daemon belongs to a custom/unidentified service; no automatic preparation.")


def ssh_configuration(system, requested_port):
    if not system.owned_by_openssh("/usr/sbin/sshd"):
        raise PreparationError("/usr/sbin/sshd is not owned by openssh-server.")
    if system.exists("/etc/ssh/sshd_not_to_be_run"):
        raise PreparationError("Administrator disabled SSH with sshd_not_to_be_run.")
    if system.exists("/etc/default/ssh"):
        values = parse_environment(system.read("/etc/default/ssh"))
        if values.get("SSHD_OPTS", ""):
            raise PreparationError("Nonempty SSHD_OPTS cannot be safely interpreted; configure SSH manually.")
    if not system.exists("/run/sshd"):
        system.run(["/usr/bin/install", "-d", "-m", "0755", "-o", "root", "-g", "root", "/run/sshd"])
    system.trusted("/run/sshd", directory=True)
    system.run(["/usr/sbin/sshd", "-t"])
    text = system.run(["/usr/sbin/sshd", "-T"]).stdout
    endpoints = []
    for line in text.splitlines():
        if line.startswith("listenaddress "):
            value = line.split(None, 1)[1]
            match = re.fullmatch(r"(?:\[([^]]+)\]|([^:]+)):(\d+)", value)
            if not match:
                raise PreparationError("Unrecognized sshd listenaddress.")
            address = ipaddress.ip_address(match[1] or match[2])
            endpoints.append((address, int(match[3])))
    if not endpoints or not any(address.is_unspecified or address.is_loopback for address, _ in endpoints):
        raise PreparationError("OpenSSH configuration has no loopback-reachable listener; not rewriting it.")
    ports = {port for _, port in endpoints}
    if requested_port is not None and requested_port not in ports:
        raise PreparationError("PAGEWAY_SSH_PORT is not present in the OpenSSH configuration.")
    if requested_port is None and len(ports) > 1:
        raise PreparationError("Multiple configured SSH ports; set PAGEWAY_SSH_PORT in /etc/pageway-ssh/environment and retry configuration.")
    return ports


def detect_running_ssh(system, requested_port, service, activation):
    active = service.get("ActiveState") == "active" or activation.get("ActiveState") == "active"
    if not active:
        for pid, name, _ in system.processes():
            if name == "sshd" and system.executable(pid) == "/usr/sbin/sshd":
                break
        else:
            return None
    return system.detect(requested_port)


def ensure_ssh(system, requested_port=None, allow_start=False, approve_start=None):
    service, activation = system.unit("ssh.service"), system.unit("ssh.socket")
    # Reusing a verified listener is read-only; stock unit checks gate only automatic startup.
    endpoint = detect_running_ssh(system, requested_port, service, activation)
    if endpoint is not None:
        return endpoint
    if not native_unit(system, "ssh.service", service):
        raise PreparationError("Native ssh.service is missing; install the native OpenSSH server package.")
    has_socket = native_unit(system, "ssh.socket", activation)
    ports = ssh_configuration(system, requested_port)
    # A dependency postinst may start OpenSSH while these checks are running.
    service, activation = system.unit("ssh.service"), system.unit("ssh.socket")
    endpoint = detect_running_ssh(system, requested_port, service, activation)
    if endpoint is not None:
        return endpoint
    native_unit(system, "ssh.service", service)
    has_socket = native_unit(system, "ssh.socket", activation)
    reject_other_ssh(system, service)
    if not allow_start:
        raise PreparationError("OpenSSH is not running; explicit confirmation is required before it can be started.")
    if service.get("ActiveState") != "inactive" or service.get("SubState") != "dead" or service.get("UnitFileState") not in ("enabled", "disabled"):
        raise PreparationError("Only an inactive, ordinary enabled/disabled native ssh.service can be started automatically.")
    if has_socket and (activation.get("ActiveState") != "inactive" or activation.get("UnitFileState") != "disabled"):
        raise PreparationError("Inactive but enabled/custom SSH socket requires administrator activation; not starting a competing service.")
    policy_check(system, "ssh")
    for row in system.listeners().splitlines():
        fields = row.split()
        if len(fields) >= 5 and fields[3].rpartition(":")[2] in {str(port) for port in ports}:
            raise PreparationError("Configured SSH port is occupied; no service is started.")
    print("Starting native OpenSSH creates an SSH network listener using its existing configuration. No authentication/firewall settings are changed.")
    if approve_start is not None:
        approve_start()
    was_disabled = service["UnitFileState"] == "disabled"
    system.run(["/usr/bin/systemctl", "start", "ssh.service"], timeout=60)
    # A detection failure is surfaced, never repaired with restart/reconfiguration.
    endpoint = system.detect(requested_port)
    if was_disabled:
        system.run(["/usr/bin/systemctl", "enable", "ssh.service"])
    return endpoint


def missing_ssh_check(system):
    reject_other_ssh(system, {})
    for name in ("ssh.service", "ssh.socket"):
        unit = system.unit(name)
        if unit.get("LoadState") != "not-found":
            raise PreparationError("SSH units exist without an installed native OpenSSH package; manual review required.")
    policy_check(system, "ssh")
    if system.server_configuration_exists():
        raise PreparationError("Existing SSH configuration without an installed package requires administrator review.")
    for row in system.listeners().splitlines():
        fields = row.split()
        if len(fields) >= 5 and fields[3].rpartition(":")[2] == "22":
            raise PreparationError("Default native SSH port 22 is occupied; refusing installation.")


def start_confirmation_required():
    raise StartConfirmationRequired()


def create_environment(listen):
    parent = Path("/etc/pageway-ssh")
    parent.mkdir(mode=0o755, exist_ok=True)
    System().trusted(str(parent), directory=True)
    path = parent / "environment"
    try:
        descriptor = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644)
    except FileExistsError:
        return
    with os.fdopen(descriptor, "w") as stream:
        stream.write(f"# Pageway SSH service configuration. Existing files are never overwritten.\n"
                     f"# 0.0.0.0 listens on all IPv4 interfaces; use 127.0.0.1 for same-host Nginx or local-only access.\n"
                     f"PAGEWAY_LISTEN={listen}\n"
                     f"# Nginx example: /usr/share/doc/pageway-ssh/examples/nginx.conf\n"
                     f"# Preserve Host and forward WebSocket Upgrade/Connection for /ssh when using a proxy.\n"
                     f"# PAGEWAY_SSH_PORT=22\n")


def configure(system, debconf_start=False, start_approved=False):
    preflight_platform(system)
    listen, port = settings(system)
    identity(system)
    web_port_check(system, listen)
    approval = start_confirmation_required if debconf_start else None
    ensure_ssh(system, port, allow_start=debconf_start or start_approved, approve_start=approval)
    policy_check(system, "pageway-ssh")
    identity(system, create=True)
    create_environment(listen)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--configure", action="store_true", help="Maintainer-script configuration; never invokes apt")
    parser.add_argument("--print-listen", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--debconf-start", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument("--start-approved", action="store_true", help=argparse.SUPPRESS)
    args = parser.parse_args()
    system = System()
    try:
        if args.print_listen:
            listen, _ = settings(system)
            print(listen)
        elif args.configure:
            configure(system, debconf_start=args.debconf_start, start_approved=args.start_approved)
        else:
            preflight_platform(system)
            listen, port = settings(system)
            identity(system)
            web_port_check(system, listen)
            ensure_ssh(system, port)
    except StartConfirmationRequired:
        return 42
    except (PreparationError, OSError, ValueError, subprocess.TimeoutExpired) as error:
        print(str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
