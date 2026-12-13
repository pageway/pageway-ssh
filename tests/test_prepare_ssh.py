"""Host operations below are test doubles, NOT VM installation acceptance."""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import struct
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch

PACKAGING = Path(__file__).resolve().parents[1] / "packaging"


def load(name):
    spec = importlib.util.spec_from_file_location(name, PACKAGING / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


prepare = load("prepare_ssh")
builder = load("build_deb")


def native(name, active="inactive", enabled="disabled"):
    result = {"Id": name, "LoadState": "loaded", "ActiveState": active,
              "SubState": "running" if active == "active" else "dead", "UnitFileState": enabled,
              "FragmentPath": f"/lib/systemd/system/{name}", "DropInPaths": "",
              "MainPID": "120" if active == "active" and name.endswith("service") else "0",
              "ControlGroup": "/system.slice/ssh.service"}
    if name == "ssh.service":
        result["ExecStart"] = "{ path=/usr/sbin/sshd ; argv[]=/usr/sbin/sshd -D $SSHD_OPTS ; ignore_errors=no ; }"
    else:
        result.update(Accept="no", Triggers="ssh.service", Listen="[::]:22 (Stream)")
    return result


class FakeSystem:
    """Does not inherit System: an unimplemented method cannot touch the host."""
    def __init__(self):
        self.commands = []
        self.files = {"/etc/os-release": 'ID=debian\nVERSION_ID="12"\n',
                      "/proc/1/comm": "systemd\n", "/run/systemd/system": ""}
        self.units = {"ssh.service": native("ssh.service", "active", "enabled"),
                      "ssh.socket": {"LoadState": "not-found"},
                      "pageway-ssh.service": {"LoadState": "not-found", "MainPID": "0"}}
        self.packages = {"python3", "openssh-server", "iproute2", "adduser", "init-system-helpers"}
        self.rows = ""
        self.process_rows = []
        self.executables = {}
        self.accounts = {}
        self.ownership = True
        self.policy = 0
        self.config_ok = True
        self.config = "port 22\nlistenaddress 0.0.0.0:22\nlistenaddress [::]:22\n"
        self.detect_error = False
        self.start_during_configuration = False
        self.detected = []
        self.architecture = "amd64"
        self.unsafe = set()
        self.state = (True, 123, 124, 0o40700)

    def run(self, args, **kwargs):
        self.commands.append(list(args))
        output = ""
        if args[0] == "/usr/bin/dpkg":
            output = self.architecture
        elif args[0] == "/usr/bin/uname":
            output = "x86_64"
        elif args[0] == "/usr/bin/dpkg-deb":
            output = "Package: pageway-ssh\nArchitecture: amd64\n"
        elif args[:2] == ["/usr/sbin/sshd", "-t"] and not self.config_ok:
            raise prepare.PreparationError("Bad SSH configuration")
        elif args[:2] == ["/usr/sbin/sshd", "-T"]:
            if self.start_during_configuration:
                self.units["ssh.service"] = native("ssh.service", "active", "enabled")
            output = self.config
        elif args[0] == "/usr/sbin/policy-rc.d":
            return SimpleNamespace(returncode=self.policy, stdout="", stderr="")
        elif args[0] == "/usr/sbin/addgroup":
            self.accounts["group"] = ["pageway-ssh", "x", "124", ""]
        elif args[0] == "/usr/sbin/adduser":
            self.accounts["passwd"] = ["pageway-ssh", "x", "123", "124", "Pageway SSH service,,,", "/var/lib/pageway-ssh", "/usr/sbin/nologin"]
        elif args[:3] == ["/usr/bin/systemctl", "start", "ssh.service"]:
            self.units["ssh.service"]["ActiveState"] = "active"
        return SimpleNamespace(returncode=0, stdout=output, stderr="")

    def exists(self, path):
        return path in self.files

    def read(self, path):
        return self.files[path]

    def trusted(self, path, directory=False):
        if path in self.unsafe:
            raise prepare.PreparationError("Unsafe root-owned path")

    def unit(self, name):
        return dict(self.units[name])

    def installed(self, package):
        return package in self.packages

    def owned_by_openssh(self, path):
        return self.ownership

    def executable(self, pid):
        return self.executables.get(pid, "")

    def processes(self):
        return self.process_rows

    def listeners(self):
        return self.rows

    def server_configuration_exists(self):
        paths = ("/etc/ssh/sshd_config", "/etc/ssh/sshd_not_to_be_run", "/etc/default/ssh", "/etc/init.d/ssh")
        return any(self.exists(path) for path in paths) or any(path.startswith("/etc/ssh/sshd_config.d/") for path in self.files)

    def state_info(self):
        return self.state

    def detect(self, port):
        self.detected.append(port)
        if self.detect_error:
            raise prepare.PreparationError("No verified local OpenSSH loopback listener")
        return {"host": "127.0.0.1", "port": port or 22}

    def account(self, database, name):
        return self.accounts.get(database)


def mutations(fake):
    return [command for command in fake.commands if command[0] in (
        "/usr/bin/apt-get", "/usr/sbin/addgroup", "/usr/sbin/adduser", "/usr/sbin/delgroup")
        or command[:2] in (["/usr/bin/systemctl", "enable"], ["/usr/bin/systemctl", "start"])]


class FakeHostTests(unittest.TestCase):
    def setUp(self):
        self.fake = FakeSystem()
        self.root = patch.object(prepare.os, "geteuid", return_value=0, create=True)
        self.root.start()
        self.addCleanup(self.root.stop)
        self.quiet = contextlib.redirect_stdout(io.StringIO())
        self.quiet.__enter__()
        self.addCleanup(self.quiet.__exit__, None, None, None)


class PreparationTests(FakeHostTests):
    def test_supported_platforms_with_doubles_only(self):
        for release in ('ID=debian\nVERSION_ID="12"\n',
                        'ID=debian\nVERSION_ID="13"\n',
                        'ID=ubuntu\nVERSION_ID="22.04"\n',
                        'ID=ubuntu\nVERSION_ID="24.04"\n',
                        'ID=linuxmint\nID_LIKE="ubuntu debian"\nVERSION_ID="22"\n'):
            self.fake.files["/etc/os-release"] = release
            prepare.preflight_platform(self.fake)
        self.assertEqual(mutations(self.fake), [])

    def test_unsupported_architecture_or_pid1_fails(self):
        for release, arch, pid1 in (("ID=debian\nVERSION_ID=12", "arm64", "systemd"),
                                    ("ID=debian\nVERSION_ID=12", "amd64", "init")):
            self.fake.files.update({"/etc/os-release": release, "/proc/1/comm": pid1})
            self.fake.architecture = arch
            with self.assertRaises(prepare.PreparationError):
                prepare.preflight_platform(self.fake)
        self.assertFalse(mutations(self.fake))

    def test_nonroot_fails(self):
        with patch.object(prepare.os, "geteuid", return_value=1000):
            with self.assertRaisesRegex(prepare.PreparationError, "root"):
                prepare.preflight_platform(self.fake)

    def test_environment_is_not_shell_evaluated(self):
        values = prepare.parse_environment('PAGEWAY_LISTEN="[::1]:8181"\nOTHER=$(touch /tmp/evil)\n')
        self.assertEqual(values["OTHER"], "$(touch /tmp/evil)")
        self.assertEqual(prepare.listen_address(values["PAGEWAY_LISTEN"]), ("::1", 8181))
        with self.assertRaises(prepare.PreparationError):
            prepare.parse_environment("export PAGEWAY_LISTEN=0.0.0.0:7173")

    def test_privileged_invalid_and_hostname_web_ports_fail(self):
        for address in ("0.0.0.0:22", "0.0.0.0:65536", "localhost:7173", "::1:7173"):
            with self.assertRaises(prepare.PreparationError):
                prepare.listen_address(address)

    def test_existing_environment_preserved_and_unsafe_file_rejected(self):
        self.fake.files["/etc/pageway-ssh/environment"] = "PAGEWAY_LISTEN=127.0.0.1:8181\nPAGEWAY_SSH_PORT=22022"
        self.assertEqual(prepare.settings(self.fake), ("127.0.0.1:8181", 22022))
        with self.assertRaisesRegex(prepare.PreparationError, "preserved"):
            prepare.settings(self.fake, "0.0.0.0:7173")
        self.fake.unsafe.add("/etc/pageway-ssh/environment")
        with self.assertRaises(prepare.PreparationError):
            prepare.settings(self.fake)

    def test_invalid_explicit_ssh_port_fails(self):
        self.fake.files["/etc/pageway-ssh/environment"] = "PAGEWAY_SSH_PORT=not-a-port"
        with self.assertRaises(prepare.PreparationError):
            prepare.settings(self.fake)

    def test_identity_creation_and_reuse_never_modifies_existing(self):
        prepare.identity(self.fake, create=True)
        commands = list(mutations(self.fake))
        self.assertEqual([command[0] for command in commands], ["/usr/sbin/addgroup", "/usr/sbin/adduser"])
        self.assertIn("--system", commands[0])
        self.assertIn("--no-create-home", commands[1])
        prepare.identity(self.fake, create=True)
        self.assertEqual(mutations(self.fake), commands)
        self.fake.accounts["passwd"][4] = "Pageway SSH service,Office,,"
        with self.assertRaises(prepare.PreparationError):
            prepare.identity(self.fake, create=True)
        self.assertEqual(mutations(self.fake), commands)

    def test_custom_user_or_group_is_not_overwritten(self):
        for database, value in (("passwd", ["pageway-ssh", "x", "0", "0", "custom", "/root", "/bin/bash"]),
                                ("group", ["pageway-ssh", "x", "0", ""]),
                                ("group", ["pageway-ssh", "x", "124", ""]),
                                ("group", ["pageway-ssh", "x", "124", "administrator"])):
            self.fake.accounts = {database: value}
            with self.assertRaises(prepare.PreparationError):
                prepare.identity(self.fake, create=True)
        self.assertFalse(mutations(self.fake))

    def test_existing_ca_state_must_not_be_chowned(self):
        prepare.identity(self.fake, create=True)
        self.fake.files["/var/lib/pageway-ssh"] = ""
        prepare.identity(self.fake)
        self.fake.state = (True, 0, 0, 0o40700)
        with self.assertRaisesRegex(prepare.PreparationError, "CA/state"):
            prepare.identity(self.fake)
        self.assertFalse(any(command[0].endswith("chown") for command in self.fake.commands))

    def test_web_port_conflict_fails_before_mutation(self):
        self.fake.rows = 'LISTEN 0 128 [::]:7173 [::]:* users:(("other",pid=5,fd=3))'
        with self.assertRaisesRegex(prepare.PreparationError, "occupied"):
            prepare.web_port_check(self.fake, "127.0.0.1:7173")
        self.assertFalse(mutations(self.fake))

    def test_upgrade_reuses_only_verified_own_web_listener(self):
        self.fake.units["pageway-ssh.service"] = {"ActiveState": "active", "MainPID": "55"}
        self.fake.executables[55] = "/usr/bin/pageway-ssh"
        self.fake.rows = 'LISTEN 0 128 0.0.0.0:7173 0.0.0.0:* users:(("pageway-ssh",pid=55,fd=3))'
        prepare.web_port_check(self.fake, "0.0.0.0:7173")
        self.fake.executables[55] = "/tmp/pageway-ssh"
        with self.assertRaises(prepare.PreparationError):
            prepare.web_port_check(self.fake, "0.0.0.0:7173")

    def test_replaced_gateway_is_recognized_during_upgrade_only(self):
        system = prepare.System()
        with patch.object(prepare.os, "readlink", return_value="/usr/bin/pageway-ssh (deleted)"):
            self.assertEqual(system.executable(55), "/usr/bin/pageway-ssh")
        with patch.object(prepare.os, "readlink", return_value="/usr/sbin/sshd (deleted)"):
            self.assertNotEqual(system.executable(55), "/usr/sbin/sshd")

    def test_masked_pageway_is_not_unmasked(self):
        self.fake.units["pageway-ssh.service"]["LoadState"] = "masked"
        with self.assertRaisesRegex(prepare.PreparationError, "masked"):
            prepare.web_port_check(self.fake, "0.0.0.0:7173")

    def test_openssh_started_by_dependency_during_checks_is_reused(self):
        inactive = native("ssh.service")
        inactive["ControlGroup"] = ""
        self.fake.units["ssh.service"] = inactive
        self.fake.start_during_configuration = True
        self.assertEqual(prepare.ensure_ssh(self.fake)["port"], 22)
        self.assertEqual(mutations(self.fake), [])

    def test_running_openssh_is_not_started_enabled_or_restarted(self):
        self.fake.process_rows = [(120, "sshd", "0::/system.slice/ssh.service\n")]
        self.fake.executables[120] = "/usr/sbin/sshd"
        self.assertEqual(prepare.ensure_ssh(self.fake)["port"], 22)
        self.assertEqual(mutations(self.fake), [])

    def test_running_openssh_does_not_require_stock_units_or_exclusive_installation(self):
        self.fake.units["ssh.service"] = native("ssh.service", "active", "enabled") | {
            "FragmentPath": "/etc/systemd/system/ssh.service",
            "DropInPaths": "/etc/systemd/system/ssh.service.d/custom.conf",
            "ExecStart": "{ path=/opt/sshd-wrapper ; argv[]=/opt/sshd-wrapper ; }",
        }
        self.fake.files["/etc/default/ssh"] = 'SSHD_OPTS="-o PermitRootLogin=no"'
        self.fake.packages.add("dropbear-bin")
        self.fake.ownership = False
        self.assertEqual(prepare.ensure_ssh(self.fake)["port"], 22)
        self.assertEqual(mutations(self.fake), [])

    def test_running_openssh_under_custom_service_is_reused(self):
        self.fake.units["ssh.service"] = {"LoadState": "not-found"}
        self.fake.process_rows = [(7, "sshd", "0::/system.slice/custom-ssh.service\n")]
        self.fake.executables[7] = "/usr/sbin/sshd"
        self.fake.rows = 'LISTEN 0 128 127.0.0.1:22 0.0.0.0:* users:(("sshd",pid=7,fd=3))'
        self.assertEqual(prepare.ensure_ssh(self.fake)["port"], 22)
        self.assertEqual(mutations(self.fake), [])

    def test_authenticated_ssh_children_in_user_session_are_not_custom_daemons(self):
        self.fake.process_rows = [(120, "sshd", "0::/system.slice/ssh.service\n"),
                                  (121, "sshd", "0::/user.slice/user-1000.slice/session-621.scope\n")]
        self.fake.executables = {120: "/usr/sbin/sshd", 121: "/usr/sbin/sshd"}
        self.fake.rows = 'LISTEN 0 128 0.0.0.0:22 0.0.0.0:* users:(("sshd",pid=120,fd=3))'
        service = self.fake.units["ssh.service"]
        prepare.reject_other_ssh(self.fake, service)
        self.fake.rows += '\nLISTEN 0 128 127.0.0.1:2222 0.0.0.0:* users:(("sshd",pid=121,fd=3))'
        with self.assertRaises(prepare.PreparationError):
            prepare.reject_other_ssh(self.fake, service)

    def test_socket_activation_reused_without_service_start(self):
        self.fake.units["ssh.service"] = native("ssh.service")
        self.fake.units["ssh.socket"] = native("ssh.socket", "active", "enabled")
        prepare.ensure_ssh(self.fake, allow_start=True)
        self.assertEqual(mutations(self.fake), [])
        self.assertEqual(self.fake.detected, [None])

    def test_valid_stopped_disabled_service_started_verified_then_enabled(self):
        self.fake.units["ssh.service"] = native("ssh.service")
        prepare.ensure_ssh(self.fake, allow_start=True)
        self.assertEqual(mutations(self.fake), [["/usr/bin/systemctl", "start", "ssh.service"],
                                               ["/usr/bin/systemctl", "enable", "ssh.service"]])

    def test_valid_stopped_enabled_service_only_started(self):
        self.fake.units["ssh.service"] = native("ssh.service", enabled="enabled")
        prepare.ensure_ssh(self.fake, allow_start=True)
        self.assertEqual(len(mutations(self.fake)), 1)
        self.assertEqual(mutations(self.fake)[0][0], "/usr/bin/systemctl")

    def test_maintainer_check_never_starts_stopped_ssh(self):
        self.fake.units["ssh.service"] = native("ssh.service")
        with self.assertRaisesRegex(prepare.PreparationError, "confirmation"):
            prepare.ensure_ssh(self.fake)
        self.assertFalse(mutations(self.fake))

    def test_masked_failed_custom_and_unowned_ssh_fail_closed(self):
        cases = ({"LoadState": "masked"}, {"UnitFileState": "masked"},
                 {"ActiveState": "failed", "SubState": "failed"}, {"UnitFileState": "static"},
                 {"FragmentPath": "/etc/systemd/system/ssh.service"},
                 {"DropInPaths": "/etc/systemd/system/ssh.service.d/custom.conf"},
                 {"ExecStart": "{ path=/opt/sshd ; argv[]=/opt/sshd -D ; }"})
        for change in cases:
            self.fake.units["ssh.service"] = native("ssh.service") | change
            with self.assertRaises(prepare.PreparationError):
                prepare.ensure_ssh(self.fake, allow_start=True)
        self.fake.units["ssh.service"] = native("ssh.service")
        self.fake.ownership = False
        with self.assertRaises(prepare.PreparationError):
            prepare.ensure_ssh(self.fake, allow_start=True)
        self.assertFalse(mutations(self.fake))

    def test_masked_socket_is_not_bypassed(self):
        self.fake.units["ssh.service"] = native("ssh.service")
        self.fake.units["ssh.socket"] = native("ssh.socket") | {"UnitFileState": "masked"}
        with self.assertRaises(prepare.PreparationError):
            prepare.ensure_ssh(self.fake, allow_start=True)
        self.assertFalse(mutations(self.fake))

    def test_enabled_inactive_socket_is_not_competed_with(self):
        self.fake.units["ssh.service"] = native("ssh.service")
        self.fake.units["ssh.socket"] = native("ssh.socket", enabled="enabled")
        with self.assertRaisesRegex(prepare.PreparationError, "competing"):
            prepare.ensure_ssh(self.fake, allow_start=True)
        self.assertFalse(mutations(self.fake))

    def test_bad_ssh_config_disabled_marker_and_options_fail(self):
        self.fake.units["ssh.service"] = native("ssh.service")
        self.fake.config_ok = False
        with self.assertRaises(prepare.PreparationError):
            prepare.ensure_ssh(self.fake, allow_start=True)
        self.fake.config_ok = True
        for path, content in (("/etc/ssh/sshd_not_to_be_run", ""), ("/etc/default/ssh", 'SSHD_OPTS="-p 3333"')):
            self.fake.files[path] = content
            with self.assertRaises(prepare.PreparationError):
                prepare.ensure_ssh(self.fake, allow_start=True)
            del self.fake.files[path]
        self.assertFalse(mutations(self.fake))

    def test_policy_denial_prevents_enable_and_start(self):
        self.fake.units["ssh.service"] = native("ssh.service")
        self.fake.files["/usr/sbin/policy-rc.d"] = ""
        for code in (100, 101, 102, 104, 106):
            self.fake.policy = code
            with self.assertRaisesRegex(prepare.PreparationError, "policy-rc.d"):
                prepare.ensure_ssh(self.fake, allow_start=True)
        self.assertFalse(mutations(self.fake))

    def test_policy_permitted_native_start(self):
        self.fake.units["ssh.service"] = native("ssh.service")
        self.fake.files["/usr/sbin/policy-rc.d"] = ""
        prepare.ensure_ssh(self.fake, allow_start=True)
        self.assertEqual(len(mutations(self.fake)), 2)

    def test_occupied_ssh_port_does_not_start(self):
        self.fake.units["ssh.service"] = native("ssh.service")
        self.fake.rows = "LISTEN 0 128 127.0.0.1:22 0.0.0.0:*"
        with self.assertRaisesRegex(prepare.PreparationError, "occupied"):
            prepare.ensure_ssh(self.fake, allow_start=True)
        self.assertFalse(mutations(self.fake))

    def test_other_ssh_implementation_or_custom_service_fails(self):
        self.fake.units["ssh.service"] = native("ssh.service")
        self.fake.detect_error = True
        for name, executable, cgroup in (("dropbear", "/usr/sbin/dropbear", "/system.slice/dropbear.service"),
                                        ("sshd", "/usr/sbin/sshd", "/system.slice/custom.service"),
                                        ("sshd", "/tmp/sshd", "/system.slice/ssh.service")):
            self.fake.process_rows = [(7, name, "0::" + cgroup)]
            self.fake.executables[7] = executable
            with self.assertRaises(prepare.PreparationError):
                prepare.ensure_ssh(self.fake, allow_start=True)
        self.fake.process_rows = []
        self.fake.packages.add("dropbear-bin")
        with self.assertRaises(prepare.PreparationError):
            prepare.ensure_ssh(self.fake, allow_start=True)
        self.assertFalse(mutations(self.fake))

    def test_external_only_and_ambiguous_config_do_not_get_rewritten(self):
        self.fake.config = "listenaddress 192.0.2.10:22\n"
        with self.assertRaisesRegex(prepare.PreparationError, "loopback"):
            prepare.ssh_configuration(self.fake, None)
        self.fake.config = "listenaddress 0.0.0.0:22\nlistenaddress 0.0.0.0:22022\n"
        with self.assertRaises(prepare.PreparationError) as error:
            prepare.ssh_configuration(self.fake, None)
        self.assertIn("Multiple", str(error.exception))
        self.assertIn("/etc/pageway-ssh/environment", str(error.exception))
        self.assertEqual(prepare.ssh_configuration(self.fake, 22022), {22, 22022})
        with self.assertRaises(prepare.PreparationError):
            prepare.ssh_configuration(self.fake, 2222)
        self.assertFalse(mutations(self.fake))

    def test_detection_failure_never_restarts_sshd(self):
        self.fake.detect_error = True
        with self.assertRaises(prepare.PreparationError):
            prepare.ensure_ssh(self.fake, allow_start=True)
        self.assertFalse(mutations(self.fake))
        self.fake.units["ssh.service"] = native("ssh.service")
        with self.assertRaises(prepare.PreparationError):
            prepare.ensure_ssh(self.fake, allow_start=True)
        self.assertEqual(mutations(self.fake), [["/usr/bin/systemctl", "start", "ssh.service"]])
        self.assertFalse(any("restart" in " ".join(command) for command in self.fake.commands))

    def test_start_approval_cancellation_has_no_mutation(self):
        self.fake.units["ssh.service"] = native("ssh.service")
        def deny():
            raise prepare.PreparationError("cancelled")
        with self.assertRaises(prepare.PreparationError):
            prepare.ensure_ssh(self.fake, allow_start=True, approve_start=deny)
        self.assertFalse(mutations(self.fake))

    def test_missing_ssh_conflicts_config_policy_or_custom_unit_fail(self):
        self.fake.packages.remove("openssh-server")
        self.fake.units["ssh.service"] = {"LoadState": "not-found"}
        prepare.missing_ssh_check(self.fake)
        for path in ("/etc/ssh/sshd_config", "/etc/ssh/sshd_not_to_be_run", "/etc/default/ssh", "/etc/ssh/sshd_config.d/custom.conf"):
            self.fake.files[path] = ""
            with self.assertRaises(prepare.PreparationError):
                prepare.missing_ssh_check(self.fake)
            del self.fake.files[path]
        self.fake.rows = "LISTEN 0 128 [::]:22 [::]:*"
        with self.assertRaises(prepare.PreparationError):
            prepare.missing_ssh_check(self.fake)
        self.fake.rows = ""
        self.fake.units["ssh.service"] = {"LoadState": "masked"}
        with self.assertRaises(prepare.PreparationError):
            prepare.missing_ssh_check(self.fake)
        self.assertFalse(mutations(self.fake))

    def test_generated_native_socket_dropin_is_verified(self):
        unit = native("ssh.socket", "active", "enabled") | {
            "DropInPaths": "/run/systemd/generator/ssh.socket.d/addresses.conf"}
        self.assertTrue(prepare.native_unit(self.fake, "ssh.socket", unit))
        self.fake.unsafe.add("/run/systemd/generator/ssh.socket.d/addresses.conf")
        with self.assertRaises(prepare.PreparationError):
            prepare.native_unit(self.fake, "ssh.socket", unit)

    def test_proc_port_fallback_without_ss(self):
        system = prepare.System()
        fixture = "header\n0: 00000000:0016 00000000:0000 0A\n1: 00000000:1C05 00000000:0000 01\n"
        with patch.object(system, "exists", return_value=False), patch.object(system, "read", return_value=fixture), patch.object(system, "run") as run:
            self.assertIn("*:22", system.listeners())
            self.assertNotIn("*:7173", system.listeners())
            run.assert_not_called()


class ConfigurationTests(FakeHostTests):
    def configure(self, confirmed=None):
        if confirmed is not None:
            self.fake.units["ssh.service"] = native("ssh.service")
        with patch.object(prepare, "create_environment") as create:
            prepare.configure(self.fake, debconf_start=confirmed is False, start_approved=confirmed is True)
            return create

    def test_running_ssh_configure_creates_default_environment_without_ssh_mutation(self):
        create = self.configure()
        create.assert_called_once_with("0.0.0.0:7173")
        self.assertEqual([command[0] for command in mutations(self.fake)], ["/usr/sbin/addgroup", "/usr/sbin/adduser"])
        self.assertFalse(any(command[0] == "/usr/bin/apt-get" for command in self.fake.commands))

    def test_stopped_ssh_requires_debconf_confirmation(self):
        self.fake.units["ssh.service"] = native("ssh.service")
        with patch.object(prepare, "create_environment") as create:
            with self.assertRaisesRegex(prepare.PreparationError, "confirmation"):
                prepare.configure(self.fake)
            create.assert_not_called()
        self.assertFalse(mutations(self.fake))

    def test_stopped_ssh_approved_start_is_verified_then_enabled(self):
        create = self.configure(confirmed=True)
        create.assert_called_once_with("0.0.0.0:7173")
        self.assertEqual(mutations(self.fake)[:2], [["/usr/bin/systemctl", "start", "ssh.service"],
                                                    ["/usr/bin/systemctl", "enable", "ssh.service"]])

    def test_stopped_ssh_rejection_has_no_service_account_or_config_mutation(self):
        self.fake.units["ssh.service"] = native("ssh.service")
        with patch.object(prepare, "create_environment") as create:
            with self.assertRaises(prepare.StartConfirmationRequired):
                prepare.configure(self.fake, debconf_start=True)
            create.assert_not_called()
        self.assertFalse(mutations(self.fake))

    def test_main_returns_confirmation_status_to_postinst(self):
        with patch.object(prepare, "configure", side_effect=prepare.StartConfirmationRequired), \
                patch.object(sys, "argv", ["prepare_ssh.py", "--configure", "--debconf-start"]):
            self.assertEqual(prepare.main(), 42)

    def test_print_listen_reads_retained_configuration_without_mutations(self):
        self.fake.files["/etc/pageway-ssh/environment"] = "PAGEWAY_LISTEN=127.0.0.1:8181\n"
        output = io.StringIO()
        with patch.object(prepare, "System", return_value=self.fake), \
                patch.object(sys, "argv", ["prepare_ssh.py", "--print-listen"]), contextlib.redirect_stdout(output):
            self.assertEqual(prepare.main(), 0)
        self.assertEqual(output.getvalue(), "127.0.0.1:8181\n")
        self.assertFalse(mutations(self.fake))

    def test_web_port_conflict_prevents_ssh_start_account_and_config(self):
        self.fake.units["ssh.service"] = native("ssh.service")
        self.fake.rows = "LISTEN 0 128 *:7173 *:*"
        with patch.object(prepare, "create_environment") as create:
            with self.assertRaisesRegex(prepare.PreparationError, "occupied"):
                prepare.configure(self.fake, debconf_start=True)
            create.assert_not_called()
        self.assertFalse(mutations(self.fake))

    def test_maintainer_policy_denial_prevents_account_or_config_writes(self):
        self.fake.files["/usr/sbin/policy-rc.d"] = ""
        self.fake.policy = 101
        with patch.object(prepare, "create_environment") as create:
            with self.assertRaisesRegex(prepare.PreparationError, "policy-rc.d"):
                prepare.configure(self.fake, debconf_start=True)
            create.assert_not_called()
        self.assertFalse(mutations(self.fake))

    def test_environment_creation_uses_exclusive_open_and_preserves_existing(self):
        with patch.object(prepare.Path, "mkdir"), patch.object(prepare.System, "trusted"), patch.object(prepare.os, "O_NOFOLLOW", 0x20000, create=True), patch.object(prepare.os, "open", side_effect=FileExistsError) as opened:
            prepare.create_environment("0.0.0.0:7173")
        flags = opened.call_args.args[1]
        self.assertTrue(flags & prepare.os.O_EXCL)
        self.assertFalse(flags & prepare.os.O_TRUNC)

    def test_new_environment_explains_loopback_and_reverse_proxy(self):
        stream = MagicMock()
        opened_file = MagicMock()
        opened_file.return_value.__enter__.return_value = stream
        with patch.object(prepare.Path, "mkdir"), patch.object(prepare.System, "trusted"), patch.object(prepare.os, "O_NOFOLLOW", 0x20000, create=True), patch.object(prepare.os, "open", return_value=7), patch.object(prepare.os, "fdopen", opened_file):
            prepare.create_environment("0.0.0.0:7173")
        content = stream.write.call_args.args[0]
        self.assertIn("PAGEWAY_LISTEN=0.0.0.0:7173", content)
        self.assertIn("use 127.0.0.1 for same-host Nginx or local-only access", content)
        self.assertIn("/usr/share/doc/pageway-ssh/examples/nginx.conf", content)
        self.assertIn("Preserve Host and forward WebSocket Upgrade/Connection for /ssh", content)


class PackagingTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.project = self.root / "project"
        (self.project / "packaging").mkdir(parents=True)
        for name in ("detect_ssh.py", "prepare_ssh.py", "pageway-ssh.service", "nginx.conf", "config", "templates", "preinst", "postinst", "prerm", "postrm"):
            (self.project / "packaging" / name).write_bytes((PACKAGING / name).read_bytes())
        (self.project / "LICENSE").write_text("MIT License\nTest fixture attribution\n")
        (self.project / "VERSION").write_text("0.1.0\n", encoding="utf-8")
        for relative in ("gateway", "crates/browser-ssh"):
            directory = self.project / relative
            directory.mkdir(parents=True)
            (directory / "Cargo.lock").write_text('version = 4\n[[package]]\nname = "fixture"\nversion = "1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n')
        self.registry = self.root / "registry"
        source = self.registry / "index" / "fixture-1.0.0"
        source.mkdir(parents=True)
        (source / "Cargo.toml").write_text('[package]\nname="fixture"\nversion="1.0.0"\nlicense="MIT"\n')
        (source / "LICENSE").write_text("Test fixture third-party MIT license\n")
        self.frontend = self.root / "frontend" / "dist"
        self.frontend.mkdir(parents=True)
        (self.frontend / "assets").mkdir()
        for name in ("index.html", "trust.html", "assets/ssh.wasm", "assets/app.js", "assets/app.css"):
            (self.frontend / name).write_text("complete fixture content")
        (self.frontend.parent / "package-lock.json").write_text(json.dumps({"lockfileVersion": 3, "packages": {"": {}, "node_modules/browser-library": {"version": "1.0.0"}}}))
        npm = self.frontend.parent / "node_modules/browser-library"
        npm.mkdir(parents=True)
        (npm / "package.json").write_text('{"name":"browser-library","version":"1.0.0","license":"MIT"}')
        (npm / "LICENSE").write_text("Browser fixture attribution and license\n")
        self.libc = self.root / "musl-COPYRIGHT"
        self.libc.write_text("musl fixture attribution and license\n")
        self.binary = self.root / "gateway"
        self.elf()
        self.stage = self.root / "stage"
        self.stage.mkdir()

    def elf(self, machine=62, interpreter=False):
        identity = b"\x7fELF\x02\x01\x01\x00" + b"\x00" * 8
        header = struct.pack("<16sHHIQQQIHHHHHH", identity, 2, machine, 1, 0, 64, 0, 0, 64, 56, 1, 0, 0, 0)
        segment = struct.pack("<IIQQQQQQ", 3 if interpreter else 1, 5, 0, 0, 0, 120, 120, 4096)
        self.binary.write_bytes(header + segment)

    def stage_package(self):
        builder.stage_package(self.stage, self.project, self.binary, self.frontend, "0.1.0-1", self.registry, self.libc, maintainer="Test maintainer <test@example.test>")

    def test_release_delivers_unarchived_deb_only(self):
        project = PACKAGING.parent
        workflow = (project / ".github/workflows/build.yml").read_text(encoding="utf-8")
        upload = workflow.split("uses: actions/upload-artifact@v7", 1)[1].split("  release:", 1)[0]
        self.assertIn("path: dist/pageway-ssh_", upload)
        self.assertIn("archive: false", upload)
        self.assertNotIn("SHA256SUMS", upload)
        self.assertNotIn("release-notes.md", upload)
        release = workflow.split("  release:", 1)[1]
        self.assertIn("uses: actions/checkout@v7", release)
        self.assertIn("python3 packaging/release_notes.py release-notes.md", release)
        self.assertIn('gh release create "$GITHUB_REF_NAME" dist/*.deb \\', release)
        self.assertIn("--notes-file release-notes.md", release)
        self.assertNotIn("SHA256SUMS", release)
        self.assertNotIn("dist/release-notes.md", release)
        self.assertNotIn("SHA256SUMS", (PACKAGING / "build.sh").read_text(encoding="utf-8"))

    def test_complete_payload_permissions_and_licenses(self):
        self.stage_package()
        for path in ("usr/bin/pageway-ssh", "usr/share/pageway-ssh/web/assets/ssh.wasm", "usr/share/pageway-ssh/web/assets/app.css",
                     "usr/share/pageway-ssh/web/trust.html", "usr/lib/pageway-ssh/detect_ssh.py", "usr/lib/pageway-ssh/prepare_ssh.py",
                     "lib/systemd/system/pageway-ssh.service", "usr/share/doc/pageway-ssh/examples/nginx.conf",
                     "usr/share/doc/pageway-ssh/copyright",
                     "usr/share/doc/pageway-ssh/licenses/rust/fixture-1.0.0/LICENSE",
                     "usr/share/doc/pageway-ssh/licenses/npm/browser-library/LICENSE", "usr/share/doc/pageway-ssh/licenses/musl/COPYRIGHT"):
            self.assertTrue((self.stage / path).is_file(), path)
        self.assertFalse((self.stage / "etc").exists())
        self.assertFalse((self.stage / "var").exists())
        control = (self.stage / "DEBIAN/control").read_text()
        self.assertIn("Architecture: amd64", control)
        self.assertIn("openssh-server", control)
        self.assertIn("Pre-Depends: debconf (>= 1.5)", control)
        self.assertEqual((self.stage / "usr/bin/pageway-ssh").read_bytes(), self.binary.read_bytes())
        self.assertFalse((self.stage / "usr/lib/pageway-ssh/install_deb.py").exists())
        for script in ("config", "preinst", "postinst", "prerm", "postrm"):
            self.assertTrue((self.stage / "DEBIAN" / script).is_file())
        self.assertTrue((self.stage / "DEBIAN/templates").is_file())

    def test_embedded_third_party_notices_are_preserved(self):
        (self.frontend.parent / "node_modules/browser-library/THIRD-PARTY-LICENSE").write_text("Embedded dependency notices")
        self.stage_package()
        self.assertEqual((self.stage / "usr/share/doc/pageway-ssh/licenses/npm/browser-library/THIRD-PARTY-LICENSE").read_text(), "Embedded dependency notices")

    def test_git_dependency_notices_and_provenance_are_collected(self):
        revision = "a" * 40
        source_id = f"git+https://github.com/pageway/russh?rev={revision}#{revision}"
        checkout = self.root / "git-checkout"
        source = checkout / "crates/fixture"
        source.mkdir(parents=True)
        (checkout / ".git").mkdir()
        (checkout / ".cargo-ok").write_text("")
        (source / "Cargo.toml").write_text('[package]\nname="fixture-git"\nversion="2.0.0"\nlicense="Apache-2.0"\n')
        (checkout / "LICENSE-APACHE").write_text("Git fixture attribution and license\n")
        (source / "LICENSE-APACHE").symlink_to(Path("..") / ".." / "LICENSE-APACHE")
        lock = self.project / "crates/browser-ssh/Cargo.lock"
        lock.write_text(lock.read_text() + f'[[package]]\nname = "fixture-git"\nversion = "2.0.0"\nsource = "{source_id}"\n')
        metadata = {"packages": [{"name": "fixture-git", "version": "2.0.0", "source": source_id,
                                  "manifest_path": str(source / "Cargo.toml")}]}
        with patch.object(builder.subprocess, "run", return_value=SimpleNamespace(stdout=json.dumps(metadata))) as run:
            self.stage_package()
        self.assertEqual(run.call_count, 2)
        self.assertIn("--locked", run.call_args.args[0])
        copied = self.stage / "usr/share/doc/pageway-ssh/licenses/rust/fixture-git-2.0.0/LICENSE-APACHE"
        self.assertEqual(copied.read_text(), "Git fixture attribution and license\n")
        self.assertFalse(copied.is_symlink())
        index = json.loads((self.stage / "usr/share/doc/pageway-ssh/licenses/index.json").read_text())
        git_entry = next(item for item in index if item["name"] == "fixture-git")
        self.assertEqual(git_entry["source"], source_id)

    def test_notice_symlink_cannot_escape_cargo_git_checkout(self):
        checkout = self.root / "git-checkout"
        checkout.mkdir()
        (checkout / ".git").mkdir()
        (checkout / ".cargo-ok").write_text("")
        outside = self.root / "outside-LICENSE"
        outside.write_text("Outside the trusted checkout")
        (checkout / "LICENSE").symlink_to(outside)
        with self.assertRaisesRegex(builder.BuildError, "inside its Cargo Git checkout"):
            builder.notice_files(checkout, checkout)
        with self.assertRaisesRegex(builder.BuildError, "not allowed outside"):
            builder.notice_files(checkout)

    def test_dpkg_deb_invocation_is_build_only_with_root_ownership(self):
        output = self.root / "pageway-ssh.deb"
        argv = ["build_deb.py", "--binary", str(self.binary), "--frontend-dist", str(self.frontend),
                "--cargo-registry", str(self.registry), "--libc-license", str(self.libc), "--output", str(output),
                "--maintainer", "Test maintainer <test@example.test>"]
        def inspect_package(command, **kwargs):
            control = Path(command[-2]) / "DEBIAN/control"
            self.assertIn("Version: 0.1.0", control.read_text().splitlines())
        with patch.object(builder, "ROOT", self.project), patch.object(builder.shutil, "which", return_value="dpkg-deb"), patch.object(builder.sys, "argv", argv), patch.object(builder.subprocess, "run", side_effect=inspect_package) as run, contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(builder.main(), 0)
        self.assertEqual(run.call_count, 1)
        self.assertEqual(run.call_args.args[0][:3], ["dpkg-deb", "--root-owner-group", "--build"])
        self.assertNotIn("--install", run.call_args.args[0])
        self.assertFalse(output.exists(), "The mocked packager must not claim a real generated deb")

    def test_project_upstream_notices_are_used_by_default(self):
        (self.registry / "index/fixture-1.0.0/LICENSE").unlink()
        fallback = self.project / "packaging/licenses/rust/fixture-1.0.0"
        fallback.mkdir(parents=True)
        (fallback / "LICENSE").write_text("Complete upstream fixture notice")
        additional = self.project / "packaging/licenses/additional"
        additional.mkdir()
        (additional / "source-provenance.json").write_text('{"revision":"fixture"}')
        argv = ["build_deb.py", "--binary", str(self.binary), "--frontend-dist", str(self.frontend),
                "--cargo-registry", str(self.registry), "--libc-license", str(self.libc),
                "--output", str(self.root / "pageway-ssh.deb"), "--maintainer", "Test maintainer <test@example.test>"]
        def inspect_package(command, **kwargs):
            licenses = Path(command[-2]) / "usr/share/doc/pageway-ssh/licenses"
            self.assertEqual((licenses / "rust/fixture-1.0.0/LICENSE").read_text(), "Complete upstream fixture notice")
            self.assertTrue((licenses / "additional/source-provenance.json").is_file())
        with patch.object(builder, "ROOT", self.project), patch.object(builder.shutil, "which", return_value="dpkg-deb"), patch.object(builder.sys, "argv", argv), patch.object(builder.subprocess, "run", side_effect=inspect_package), contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(builder.main(), 0)

    def test_non_amd64_and_dynamic_elf_are_rejected(self):
        for machine, interpreter in ((183, False), (62, True)):
            self.elf(machine, interpreter)
            with self.assertRaises(builder.BuildError):
                builder.static_amd64(self.binary)

    def test_incomplete_frontend_is_rejected(self):
        (self.frontend / "assets/ssh.wasm").unlink()
        with self.assertRaisesRegex(builder.BuildError, "WASM"):
            self.stage_package()

    def test_missing_third_party_license_fails_instead_of_omitting(self):
        (self.registry / "index/fixture-1.0.0/LICENSE").unlink()
        with self.assertRaisesRegex(builder.BuildError, "license"):
            self.stage_package()

    def test_explicit_upstream_notice_fallback_for_missing_sources(self):
        extra = self.root / "extra-licenses"
        source = self.registry / "index/fixture-1.0.0"
        (source / "LICENSE").unlink()
        (source / "Cargo.toml").unlink()
        source.rmdir()
        rust = extra / "rust/fixture-1.0.0"
        rust.mkdir(parents=True)
        (rust / "LICENSE").write_text("Complete upstream fixture notice text")
        (self.frontend.parent / "node_modules/browser-library/LICENSE").unlink()
        npm = extra / "npm/browser-library/1.0.0"
        npm.mkdir(parents=True)
        (npm / "LICENSE").write_text("Complete upstream browser fixture notice text")
        builder.stage_package(self.stage, self.project, self.binary, self.frontend, "0.1.0-1", self.registry, self.libc, extra, maintainer="Test maintainer <test@example.test>")
        self.assertEqual((self.stage / "usr/share/doc/pageway-ssh/licenses/rust/fixture-1.0.0/LICENSE").read_text(), "Complete upstream fixture notice text")
        self.assertTrue((self.stage / "usr/share/doc/pageway-ssh/licenses/npm/browser-library/LICENSE").is_file())

    def test_npm_locked_version_mismatch_fails(self):
        (self.frontend.parent / "node_modules/browser-library/package.json").write_text('{"version":"2.0.0"}')
        with self.assertRaisesRegex(builder.BuildError, "version"):
            self.stage_package()

    def test_invalid_version_or_nonempty_stage_is_rejected(self):
        with self.assertRaises(builder.BuildError):
            builder.stage_package(self.stage, self.project, self.binary, self.frontend, "1.0\nInjected: yes", self.registry, self.libc, maintainer="Test maintainer <test@example.test>")
        (self.stage / "existing").write_text("do not overwrite")
        with self.assertRaisesRegex(builder.BuildError, "empty"):
            self.stage_package()

    def test_maintainer_scripts_manage_confirmation_and_purge_boundaries(self):
        scripts = {name: (PACKAGING / name).read_text() for name in ("config", "preinst", "postinst", "prerm", "postrm")}
        for name in ("config", "preinst"):
            self.assertNotIn("/etc/os-release", scripts[name])
            self.assertNotIn("VERSION_ID", scripts[name])
        for text in scripts.values():
            commands = "\n".join(line for line in text.splitlines() if not line.lstrip().startswith("#"))
            self.assertNotIn("apt-get", commands)
            self.assertNotIn("systemctl restart ssh", commands)
            self.assertNotIn("systemctl start ssh", commands)
            self.assertNotIn("ufw", commands)
            self.assertNotIn("userdel", commands)
        self.assertIn("--configure --debconf-start", scripts["postinst"])
        self.assertIn(". /usr/share/debconf/confmodule", scripts["postinst"])
        self.assertIn("--configure --start-approved", scripts["postinst"])
        self.assertIn('if [ "$status" = 42 ]', scripts["postinst"])
        self.assertIn("db_input critical pageway-ssh/allow-openssh-start", scripts["postinst"])
        self.assertIn("db_get pageway-ssh/allow-openssh-start", scripts["postinst"])
        self.assertIn("allow-openssh-install", scripts["config"])
        self.assertIn('"${0%/*}/config" configure', scripts["preinst"])
        self.assertIn("db_fget pageway-ssh/allow-openssh-install seen", scripts["config"])
        self.assertNotIn("db_fget", scripts["preinst"])
        self.assertIn("rm -f /run/pageway-ssh-endpoint.json", scripts["prerm"])
        self.assertIn("rm -f /etc/pageway-ssh/environment", scripts["postrm"])
        self.assertIn("if [ -d /etc/pageway-ssh ]", scripts["postrm"])
        self.assertNotIn("/var/lib/pageway-ssh", scripts["postrm"].split("# Preserve")[0])
        templates = (PACKAGING / "templates").read_text()
        self.assertEqual(templates.count("Type: boolean"), 2)
        self.assertEqual(templates.count("Default: false"), 2)
        self.assertEqual(templates.count("Description:"), 2)
        self.assertNotIn("_Description:", templates)
        self.assertIn("allow-openssh-install", templates)
        self.assertIn("allow-openssh-start", templates)

    def test_install_hints_and_nginx_example_cover_reverse_proxy_requirements(self):
        postinst = (PACKAGING / "postinst").read_text(encoding="utf-8")
        self.assertIn("prepare_ssh.py --print-listen", postinst)
        self.assertIn("Configured listener: %s", postinst)
        self.assertIn("Local-only browser URL: http://%s/", postinst)
        self.assertIn("Direct browser URL: http://SERVER_ADDRESS:%s/", postinst)
        self.assertNotIn("Default listener:", postinst)
        self.assertIn("/etc/pageway-ssh/environment", postinst)
        self.assertIn("PAGEWAY_LISTEN=127.0.0.1:7173", postinst)
        self.assertIn("systemctl restart pageway-ssh.service", postinst)
        self.assertIn("/usr/share/doc/pageway-ssh/examples/nginx.conf", postinst)
        self.assertIn("WebSocket Upgrade/Connection for /ssh", postinst)
        nginx = (PACKAGING / "nginx.conf").read_text(encoding="utf-8")
        self.assertIn("map $http_upgrade $connection_upgrade", nginx)
        self.assertIn("proxy_pass http://127.0.0.1:7173;", nginx)
        self.assertIn("proxy_http_version 1.1;", nginx)
        self.assertIn("proxy_set_header Host $http_host;", nginx)
        self.assertIn("proxy_set_header Upgrade $http_upgrade;", nginx)
        self.assertIn("proxy_set_header Connection $connection_upgrade;", nginx)
        self.assertIn("proxy_read_timeout 3600s;", nginx)
        self.assertNotIn("proxy_set_header Origin", nginx)


if __name__ == "__main__":
    unittest.main()
