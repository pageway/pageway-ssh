# Changelog

**English** | [简体中文](CHANGELOG.zh-CN.md)

## [1.0.2] - 2026-12-14

- Remove the Debian 12 / Ubuntu 24.04 installation allowlist that incorrectly blocked Debian 13. Installation now checks the actual amd64, dpkg/apt, systemd, Python 3.11+, and native OpenSSH requirements, while the documentation distinguishes technical support from real-machine acceptance coverage.
- Reuse an already reachable local OpenSSH listener after endpoint and SSH-banner verification, including listeners managed by custom services or socket activation, without starting, restarting, enabling, or reconfiguring it. Strict native-unit and service-policy checks still govern automatic installation or startup, and `PAGEWAY_SSH_PORT` selects the intended listener when several are available.
- Support Nginx terminating external HTTPS/WSS with an HTTP/WS loopback hop to Pageway. WebSocket Origin validation compares hostnames and effective ports independently of the backend TLS scheme, accepts normalized empty or root paths, and continues to reject cross-site authorities, mismatched ports, non-root paths, queries, userinfo, and malformed or repeated headers.
- Ship an Nginx example at `/usr/share/doc/pageway-ssh/examples/nginx.conf`, covering original Host forwarding, WebSocket Upgrade/Connection, forwarding-header replacement, long-lived connection timeouts, optional HTTP-to-HTTPS redirection, and root-path deployment requirements.
- Keep `0.0.0.0:7173` as the default listener. New environment files explain loopback and reverse-proxy settings, and successful installation or upgrade reads the retained configuration and prints the current listener, corresponding direct or local-only browser URL, restart command, and Nginx example location without overwriting administrator changes.

## [1.0.1] - 2026-12-04

- Keep a fixed dark terminal palette. Light, dark, and system themes affect only the surrounding interface.
- Render ANSI 16-color, 256-color, and RGB output without automatic contrast adjustments. Remote programs can still change terminal colors for the current session, and changing the page theme, language, or font size does not override them.
- Restore the default palette, foreground, background, and cursor color when a new shell connects. Reconnecting on the same page keeps previous output.

## [1.0.0] - 2026-12-03

First stable release.

- Bring this Linux computer's terminal into the browser with xterm.js and Rust / russh WASM in a dedicated Web Worker. The local unprivileged Rust gateway connects only to this computer's native OpenSSH service.
- Support password, private-key, encrypted-key, and server-provided keyboard-interactive authentication, subject to native OpenSSH policy. Detect the actual local SSH listener at every gateway start instead of assuming port 22.
- Verify SSH host keys independently, with permanent or one-time trust. Changed fingerprints and corrupt saved records pause the connection until explicitly reviewed.
- Serve HTTP and HTTPS on one web port with a first-trust prompt, platform certificate downloads, and a local root certificate restricted to the hostname and private addresses.
- Provide scrollback, font sizing, full screen, customizable shortcuts, Esc and Tab accessory keys, and clipboard integration with a manual panel when system clipboard access is unavailable. Review pastes containing two or more non-empty lines before sending them.
- Preserve terminal output after an unexpected disconnect, mark the terminal read-only with a prominent separator, and reconnect explicitly within the page while authentication remains valid.
- Include English and Simplified Chinese interfaces, light, dark, and system themes, and an amd64 Debian package running under a dedicated unprivileged account.
- Publish one DEB and its SHA256 checksum file, with dependencies handled by apt. The DEB retains platform, service-policy, port, and account checks and uses debconf to confirm installing or starting native OpenSSH. First installation creates the default configuration; upgrades and ordinary removal preserve it, while purge removes the Pageway environment file but retains CA/state and the dedicated account.
