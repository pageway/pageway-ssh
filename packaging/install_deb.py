#!/usr/bin/python3
"""Explicit installation entry point; never run this from a maintainer script."""
import argparse
from pathlib import Path
import re
import subprocess
import sys

from prepare_ssh import (PreparationError, System, create_environment, ensure_ssh, identity,
                         missing_ssh_check, policy_check, preflight_platform, settings, web_port_check)

DEPENDENCIES = ("python3", "openssh-server", "iproute2", "adduser", "init-system-helpers")


def apt_install(system, targets, assume_yes):
    simulation = system.run(["/usr/bin/apt-get", "--simulate", "--no-remove", "install", *targets], timeout=120).stdout
    print(simulation)
    if re.search(r"^Remv\s", simulation, re.MULTILINE):
        raise PreparationError("The package plan removes packages; refusing it.")
    if not assume_yes and input("Proceed with the displayed apt installation plan? [y/N] ").strip().lower() != "y":
        raise PreparationError("Installation cancelled before apt changes.")
    # Existing locks, sources, package-manager policy and interactive conffile decisions are untouched.
    system.run(["/usr/bin/apt-get", "--no-remove", "install", *(["--yes"] if assume_yes else []), *targets], timeout=1800, interactive=True)


def install(system, package, listen=None, assume_yes=False):
    package = Path(package).resolve(strict=True)
    preflight_platform(system)
    fields = system.run(["/usr/bin/dpkg-deb", "--field", str(package), "Package", "Architecture"]).stdout
    metadata = dict(line.split(": ", 1) for line in fields.splitlines() if ": " in line)
    if metadata != {"Package": "pageway-ssh", "Architecture": "amd64"}:
        raise PreparationError("Expected a pageway-ssh amd64 Debian package.")
    def approve_start():
        if not assume_yes and input("Allow enabling/starting native OpenSSH with a new network listener? [y/N] ").strip().lower() != "y":
            raise PreparationError("OpenSSH start cancelled before changing service state.")

    selected_listen, ssh_port = settings(system, listen)
    identity(system)
    web_port_check(system, selected_listen)
    policy_check(system, "pageway-ssh")
    print(f"Pageway web listener: {selected_listen}. UFW and all other firewall rules are left unchanged; no port is automatically opened.")
    missing = [package for package in DEPENDENCIES if not system.installed(package)]
    if "openssh-server" in missing:
        missing_ssh_check(system)
        print("Installing openssh-server may immediately add a native SSH network listener (normally TCP 22). It may create native default configuration/host keys. Existing authentication, PAM, root-login, shell and firewall policies are not rewritten by Pageway.")
        if not assume_yes and input("Allow installation of native OpenSSH and its new network listener? [y/N] ").strip().lower() != "y":
            raise PreparationError("Native OpenSSH installation cancelled.")
        apt_install(system, missing, assume_yes)
    else:
        # Validate and prepare SSH before installing dependencies or the Pageway package.
        ensure_ssh(system, ssh_port, allow_start=True, approve_start=approve_start)
        if missing:
            apt_install(system, missing, assume_yes)
    ensure_ssh(system, ssh_port, allow_start=True, approve_start=approve_start)
    # Recheck after native packages changed listeners, before writing product configuration.
    web_port_check(system, selected_listen)
    create_environment(selected_listen)
    apt_install(system, [str(package)], assume_yes)
    system.run(["/usr/bin/systemctl", "is-active", "--quiet", "pageway-ssh.service"])
    print("Pageway service is active. Unit tests are not real-machine installation acceptance.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("package", type=Path)
    parser.add_argument("--listen", help="Initial PAGEWAY_LISTEN; an existing environment file is never overwritten")
    parser.add_argument("--yes", action="store_true", help="Approve the printed apt plans and any new native SSH listener")
    args = parser.parse_args()
    try:
        install(System(), args.package, args.listen, args.yes)
    except (PreparationError, OSError, ValueError, EOFError, subprocess.TimeoutExpired) as error:
        print(str(error), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
