# Pageway SSH

**English** | [简体中文](README.zh-CN.md)

Bring this Linux computer's terminal into your browser. The gateway runs on the computer you connect to and uses its existing SSH accounts. No central service, web account system, or separate remote client is required.

**Everything is a page away.**

## Features

- Connects only to this computer's native OpenSSH, not arbitrary remote hosts or jump servers.
- Rust / russh WASM handles SSH and authentication in a dedicated Web Worker; xterm.js renders the terminal.
- Password, private-key, encrypted-key, and server-provided keyboard-interactive authentication, subject to native OpenSSH policy.
- Permanent or one-time SSH host-key trust. Changed fingerprints pause the connection until explicitly verified and updated.
- Scrollback, font size, full screen, copy and paste, Esc and Tab accessory keys, disconnect, and explicit reconnect. Paste requires confirmation when it contains two or more non-empty lines.
- English and Simplified Chinese; light, dark, and system themes.
- Standard `.deb` package. The gateway runs as a dedicated unprivileged account and detects the actual local SSH listener at every service start.

## Requirements

The first release targets **Debian 12 / Ubuntu 24.04, amd64, systemd**. Installation, upgrade, and removal have been tested on a real Debian 12 host; real-machine installation acceptance on Ubuntu 24.04 is still pending. Windows support is planned for a later release.

The host needs Python 3.11 or newer and native OpenSSH. The installation entry point handles dependencies through the system package manager. Rust, Node.js, Zig, and build tools are not needed at runtime.

Use a recent browser supporting WebAssembly, Web Workers, and WebSockets. System clipboard access requires a secure context and browser permission. Full screen and input methods depend on the browser and device. Mobile keyboards and permanent certificate trust on platforms other than Windows still need real-device acceptance; uniform behavior across all devices is not promised.

## Install

Download `pageway-ssh_<version>_amd64.tar.gz` and `SHA256SUMS` from this repository's Releases. Before the first release is published, build artifacts are available from successful GitHub Actions runs.

Place the files together, verify, and extract them. This example uses `1.0.0`; replace the filenames for another version:

```bash
sha256sum --check SHA256SUMS
tar -xzf pageway-ssh_1.0.0_amd64.tar.gz
cd pageway-ssh_1.0.0_amd64
sha256sum --check SHA256SUMS
sudo python3 install_deb.py ./pageway-ssh_1.0.0_amd64.deb
```

The entry point checks the platform, service policy, account ownership, and port conflicts before displaying an apt plan for approval. Installing missing OpenSSH may introduce a native SSH network listener; starting an existing inactive SSH service also requires explicit approval. Masked services, custom administrator disabling mechanisms, and invalid configuration block installation rather than being forcibly overridden.

Pageway **does not change existing OpenSSH authentication, PAM, root-login policy, host keys, or firewall rules**. It does not open the web port automatically. Allow the connecting devices to reach the default web port, `7173`, according to your network policy.

A different web listener can be selected on first installation:

```bash
sudo python3 install_deb.py ./pageway-ssh_1.0.0_amd64.deb --listen 0.0.0.0:7174
```

Existing environment configuration is never overwritten by the installation entry point.

## Connect

Open the host's LAN IP address or hostname with port `7173` in another device's browser. HTTP and HTTPS share this port. Initial remote HTTP access asks how to trust the local certificate. You can also stay on HTTP in limited mode; the independent SSH host-key confirmation is still required before authentication.

> Do not expose the Pageway SSH port directly to the public Internet. Use a trusted LAN or private network and restrict which devices may reach it. The web page has no separate login protection; native OpenSSH protects Linux accounts.

### First HTTPS trust

Verify the displayed host and certificate fingerprint, then choose:

- **Trust permanently and connect**: download the trust file and follow the platform instructions to install the certificate in your OS or browser. This changes the connecting device's trust settings and requires your confirmation.
- **Continue this time only**: use Advanced → Proceed on the browser warning page. The browser may ask again. If organizational policy prevents bypassing the warning, follow your administrator's requirements.
- **Limited mode**: stay on HTTP without trusting the certificate. SSH traffic remains encrypted, but HTTP cannot authenticate the HTML and JavaScript delivered by the gateway. Manual clipboard panels are available when the browser blocks system clipboard access.

The local root certificate is restricted to the local hostname and private addresses. The root is retained; at startup the gateway checks current addresses and updates the website certificate as needed. HTTPS trust and SSH host-key trust are separate decisions.

### SSH login

Enter an existing username on this Linux computer and select password, private-key, or interactive authentication. Private-key files are limited to 1 MiB; encrypted keys also require their passphrase. Pageway does not enable authentication methods disabled by the server.

On first connection, verify the **SSH host-key fingerprint** through a trusted channel before choosing permanent or one-time trust. Changed fingerprints or corrupt saved records pause the connection; old records are not silently ignored.

Pageway never writes passwords, private keys, or passphrases to Web Storage. They remain only in the current page's dedicated Worker memory for reconnects; disconnecting, authentication expiry, or a page refresh destroys this state, so refreshing requires authentication again. Browser-local storage contains appearance settings, shortcuts, and SSH trust records you explicitly chose to save. A different browser or access address may require new verification. Settings can revoke the current host's permanent SSH trust; this does not remove an HTTPS root certificate installed in your OS.

### During a session

| Action | Default behavior |
| --- | --- |
| Copy | Select text and press `Ctrl+C` or `Ctrl+Insert` |
| Interrupt a remote program | Press `Ctrl+C` without a selection |
| Paste | `Ctrl+V` or `Shift+Insert`; content with two or more non-empty lines is reviewed first |
| Manual copy or paste | When system clipboard access is unavailable, click Clipboard |
| Scroll history | Wheel, vertical scrollbar, or `Shift+PageUp` / `Shift+PageDown` |
| Font size, appearance, language | Settings |
| Full screen | Full screen; click again or use the browser's exit key to leave |
| End the session | Disconnect |

When system clipboard access is unavailable, the toolbar shows Clipboard for sending local text or copying the terminal selection in one panel. Copying tries the system clipboard and then compatibility copy; the panel opens only if both fail. Clipboard read failures also open the panel for manual pasting. Remote OSC 52 instructions cannot automatically write to the system clipboard.

Shortcuts can be customized or cleared. Known browser and system reserved combinations and duplicates are rejected; Keyboard Lock is not used. Extensions or customized OS shortcuts may still conflict.

Disconnected sessions require an explicit Reconnect. After a finished remote shell or a network loss, the terminal appends a prominent disconnected separator and becomes read-only: keyboard input and paste sending are blocked, but previous output can still be selected and copied. The current page can reuse its password or private key to establish and authenticate a new connection. Expired authentication or interactive authentication that needs new answers returns to the login page. Reconnecting without leaving the terminal view retains previous output, appends a separator, and creates a new shell; signing in after returning to the login view or reloading the page clears old output. The new shell does not restore the previous process. Use `tmux` or `screen` on the remote system when you need persistent jobs.

## Settings, upgrade, and uninstall

Service configuration is stored in `/etc/pageway-ssh/environment`:

```ini
PAGEWAY_LISTEN=0.0.0.0:7173
# Select explicitly when there are multiple valid SSH listeners; still local only
# PAGEWAY_SSH_PORT=22
```

After editing it:

```bash
sudo systemctl restart pageway-ssh.service
sudo systemctl status pageway-ssh.service
sudo journalctl -u pageway-ssh.service -n 50 --no-pager
```

Every gateway start detects the actual local SSH listener; port `22` is not assumed. Ambiguous listeners require an explicit selection. An unavailable selected port never silently falls back to `22`. After making a native SSH port change effective, restart Pageway to detect it.

To upgrade, download the complete new delivery bundle and repeat installation. Existing environment configuration, HTTPS certificates, and the dedicated system account are retained.

Uninstall with:

```bash
sudo apt remove pageway-ssh
```

Even `apt purge pageway-ssh` retains `/etc/pageway-ssh/environment`, certificates and state in `/var/lib/pageway-ssh`, and the dedicated system account for reinstallation. Removal does not stop native OpenSSH or undo existing firewall rules. Remove installed certificates on connecting devices yourself if no longer needed.

## Roadmap

- Windows native OpenSSH support.
- Real-device improvements for Android and iOS / iPadOS keyboards, CJK input, and touch interaction.
- Optional persistent terminal sessions through `tmux` or `screen`.
- Evaluate cross-protocol shared components after each project works independently.

SFTP, arbitrary remote SSH targets, jump-server management, a central service, a web account system, and automatic session recovery are not currently provided.

## Architecture and license

```text
Browser: xterm.js + Rust / russh WASM (Web Worker)
    | Same-origin HTTP / WS or HTTPS / WSS, with SSH inside the tunnel
Local unprivileged Rust gateway: fixed local endpoint byte forwarding
    | Local TCP
Native OpenSSH: Linux account authentication, PTY, and shell
```

This project is [MIT licensed](LICENSE). Dependencies such as russh, xterm.js, and musl retain their upstream licenses. The package includes full third-party notices and provenance in `/usr/share/doc/pageway-ssh/licenses`.
