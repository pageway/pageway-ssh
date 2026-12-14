# Pageway SSH

**English** | [简体中文](README.zh-CN.md)

Open this Linux computer's shell in your browser. The gateway runs on the computer you connect to and uses its existing SSH accounts. No central service, web account system, or separate remote client is required.

**Everything is a page away.**

[![Release](https://img.shields.io/github/v/release/pageway/pageway-ssh)](https://github.com/pageway/pageway-ssh/releases)
[![Build workflow](https://github.com/pageway/pageway-ssh/actions/workflows/build.yml/badge.svg)](https://github.com/pageway/pageway-ssh/actions/workflows/build.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

<img src="docs/images/terminal.dark.png" alt="Pageway SSH dark terminal" width="920">

## Features

- Connects only to this computer's native OpenSSH, not arbitrary remote hosts or jump servers.
- Rust / russh WASM handles SSH and authentication in a dedicated Web Worker; xterm.js renders the terminal.
- Password, private-key, encrypted-key, and server-provided keyboard-interactive authentication, subject to native OpenSSH policy.
- Permanent or one-time SSH host-key trust. Changed fingerprints pause the connection until explicitly verified and updated.
- Scrollback, font size, full screen, copy and paste, Esc and Tab accessory keys, disconnect, and explicit reconnect. Paste requires confirmation when it contains two or more non-empty lines.
- English and Simplified Chinese; light, dark, and system themes for the interface. The terminal has a fixed dark default palette.
- Standard `.deb` package. The gateway runs as a dedicated unprivileged account and detects the actual local SSH listener at every service start.

## Interface preview

<table>
  <tr>
    <th>Light sign-in</th>
    <th>Dark sign-in</th>
  </tr>
  <tr>
    <td><img src="docs/images/login.png" alt="Light English sign-in page" width="440"></td>
    <td><img src="docs/images/login.dark.png" alt="Dark English sign-in page" width="440"></td>
  </tr>
  <tr>
    <th>Terminal settings</th>
    <th>Multiline paste confirmation</th>
  </tr>
  <tr>
    <td><img src="docs/images/settings.dark.png" alt="Dark English settings dialog" width="440"></td>
    <td><img src="docs/images/paste.dark.png" alt="Dark English multiline paste confirmation" width="440"></td>
  </tr>
</table>

A disconnected session keeps its read-only history and shows an explicit reconnect action on the same page:

<img src="docs/images/disconnected.dark.png" alt="Dark English disconnected read-only terminal" width="920">

## Requirements

Designed for **amd64 Debian-family Linux hosts using dpkg/apt, systemd, and native OpenSSH**. Installation checks these technical requirements rather than an OS-version allowlist. Installation, upgrade, and removal have been tested on a real Debian 12 host; other versions, including Debian 13 and Ubuntu 24.04, have not each received real-machine acceptance. Windows support is planned for a later release.

The host needs Python 3.11 or newer. If native OpenSSH is missing, apt installs it after confirmation. Rust, Node.js, Zig, and build tools are not needed at runtime.

Use a recent browser supporting WebAssembly, Web Workers, and WebSockets. System clipboard access requires a secure context and browser permission. Full screen and input methods depend on the browser and device. Mobile keyboards and permanent certificate trust on platforms other than Windows still need real-device acceptance; uniform behavior across all devices is not promised.

## Install

Download the amd64 `.deb` from [Releases](https://github.com/pageway/pageway-ssh/releases). Use the filename you downloaded; for example:

```bash
sudo apt install ./pageway-ssh_1.0.2_amd64.deb
```

apt displays and confirms the dependency plan. An already reachable local OpenSSH listener is reused after endpoint and SSH-banner verification, without requiring stock unit paths or fixed startup arguments, and without starting, restarting, or enabling it. If native OpenSSH is missing, the DEB uses debconf to confirm its installation separately; an installed but inactive OpenSSH service also requires confirmation before it can be started. Strict native-unit, configuration, and service-policy checks remain in that automatic-preparation path. Installing or starting OpenSSH may introduce a native SSH network listener, normally on TCP port 22. Masked services, custom administrator disabling mechanisms, port conflicts, and invalid configuration block automatic preparation rather than being forcibly overridden; they do not prevent reuse of a separately running, verified OpenSSH listener. A noninteractive environment without the required preseeded confirmations fails safely instead of silently installing or starting OpenSSH.

Pageway **does not change existing OpenSSH authentication, PAM, root-login policy, host keys, or firewall rules**. It does not open the web port automatically. Allow the connecting devices to reach the default web port, `7173`, according to your network policy.

First installation creates `/etc/pageway-ssh/environment` with the default web listener `0.0.0.0:7173`; the installer does not ask for a web port. After the service action, the installer reads the current environment and prints the configured listener, a corresponding direct or local-only browser URL, the configuration path, restart command, and Nginx example location. For a loopback listener, use your Nginx HTTPS address from other devices. To customize the listener, edit the configuration below after installation and restart the service. Upgrades never overwrite administrator changes, and the completion output reflects the retained configuration rather than the first-install default.

When multiple valid SSH listeners exist, the installer does not guess which one to use. You can create `/etc/pageway-ssh/environment` before installation, replacing `2222` in this example with a port actually configured for OpenSSH:

```ini
PAGEWAY_LISTEN=0.0.0.0:7173
PAGEWAY_SSH_PORT=2222
```

An existing file is retained rather than overwritten with defaults. If installation has already stopped during configuration, add the file and run `sudo dpkg --configure -a` to continue.

## Connect

Open the host's LAN IP address or hostname with port `7173` in another device's browser. HTTP and HTTPS share this port. Initial remote HTTP access asks how to trust the local certificate. You can also stay on HTTP in limited mode; the independent SSH host-key confirmation is still required before authentication.

> Do not expose the Pageway SSH port directly to the public Internet. Use a trusted LAN or private network and restrict which devices may reach it. The web page has no separate login protection; native OpenSSH protects Linux accounts.

### Nginx reverse proxy with your own certificate

The package installs an example at `/usr/share/doc/pageway-ssh/examples/nginx.conf`. It is not enabled automatically and does not change or reload your Nginx configuration. For Nginx on the same host, first restrict Pageway to loopback:

```ini
PAGEWAY_LISTEN=127.0.0.1:7173
```

Restart Pageway, then copy the example into your Nginx site configuration, replace every `ssh.example.com` and the certificate paths, enable the site link, validate the complete configuration, and only then reload:

```bash
sudo systemctl restart pageway-ssh.service
sudo cp /usr/share/doc/pageway-ssh/examples/nginx.conf /etc/nginx/sites-available/pageway-ssh
sudoedit /etc/nginx/sites-available/pageway-ssh
sudo ln -s /etc/nginx/sites-available/pageway-ssh /etc/nginx/sites-enabled/pageway-ssh
sudo nginx -t
sudo systemctl reload nginx
```

The example terminates external HTTPS/WSS at Nginx and uses HTTP/WS on the loopback hop to Pageway. Keep these proxy properties when adapting it:

- Forward the original `Host`, including a non-default external port, and do not rewrite `Origin`. Pageway compares the WebSocket Origin host and effective port with `Host`; the backend HTTP hop does not imply that the browser used HTTP.
- Forward `/ssh` as a WebSocket with HTTP/1.1 and the `Upgrade` and `Connection` headers. The example also covers `/`, static assets, and `/pageway/*`.
- Serve a dedicated domain or subdomain at its root. Absolute frontend paths do not support mounting Pageway below a subpath such as `/tools/ssh/`.
- Increase proxy idle timeouts for terminal sessions. CDNs and other load balancers have separate WebSocket support, timeout, and request-size limits.
- Overwrite client-supplied forwarding headers as shown in the example. Pageway does not currently trust `Forwarded` or `X-Forwarded-Proto` to bypass Origin checks.

Restrict direct access to TCP `7173` with your firewall or loopback listener. Nginx HTTPS protects transport but does not add a separate Pageway web login; add network ACLs or an appropriate access-control layer when required, without weakening native SSH authentication. The optional HTTP-to-HTTPS redirect in the example is commented out because port 80 may be needed by certificate renewal tooling.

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

### Terminal colors

The terminal displays ANSI 16-color, 256-color, and RGB output from the remote shell and its programs. Programs can also change the terminal's default colors for the current session. Page appearance settings leave those colors intact; a new shell restores the default palette, foreground, background, and cursor color.

## Settings, upgrade, and uninstall

Service configuration is stored in `/etc/pageway-ssh/environment`:

```ini
PAGEWAY_LISTEN=0.0.0.0:7173
# Select explicitly when there are multiple valid SSH listeners; still local only
# PAGEWAY_SSH_PORT=22
```

`0.0.0.0:7173` is the default and listens on all IPv4 interfaces for trusted LAN/private-network access. `127.0.0.1:7173` accepts connections only from the same computer and is appropriate when Nginx runs there. Existing files, including a previously selected address or port, are never replaced during installation or upgrade.

After editing it:

```bash
sudo systemctl restart pageway-ssh.service
sudo systemctl status pageway-ssh.service
sudo journalctl -u pageway-ssh.service -n 50 --no-pager
```

Every gateway start detects the actual local SSH listener; port `22` is not assumed. Ambiguous listeners require an explicit selection. An unavailable selected port never silently falls back to `22`. After making a native SSH port change effective, restart Pageway to detect it.

To upgrade, download the new version and repeat the same `apt install` command. Existing environment configuration, HTTPS certificates, and the dedicated system account are retained.

Ordinary removal preserves the environment configuration:

```bash
sudo apt remove pageway-ssh
```

To remove `/etc/pageway-ssh/environment` as well:

```bash
sudo apt purge pageway-ssh
```

Both forms retain certificates and state in `/var/lib/pageway-ssh` and the dedicated system account for reinstallation. Removal does not stop native OpenSSH or undo existing firewall rules. Remove installed certificates on connecting devices yourself if no longer needed.

## Roadmap

- Windows native OpenSSH support.
- Real-device improvements for Android and iOS / iPadOS keyboards, CJK input, and touch interaction.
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

User-facing changes are recorded in [CHANGELOG.md](CHANGELOG.md).

This project is [MIT licensed](LICENSE). Dependencies such as russh, xterm.js, and musl retain their upstream licenses. The package includes full third-party notices and provenance in `/usr/share/doc/pageway-ssh/licenses`.
