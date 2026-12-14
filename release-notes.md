- Remove the Debian 12 / Ubuntu 24.04 installation allowlist that incorrectly blocked Debian 13. Installation now checks the actual amd64, dpkg/apt, systemd, Python 3.11+, and native OpenSSH requirements, while the documentation distinguishes technical support from real-machine acceptance coverage.
- Reuse an already reachable local OpenSSH listener after endpoint and SSH-banner verification, including listeners managed by custom services or socket activation, without starting, restarting, enabling, or reconfiguring it. Strict native-unit and service-policy checks still govern automatic installation or startup, and `PAGEWAY_SSH_PORT` selects the intended listener when several are available.
- Support Nginx terminating external HTTPS/WSS with an HTTP/WS loopback hop to Pageway. WebSocket Origin validation compares hostnames and effective ports independently of the backend TLS scheme, accepts normalized empty or root paths, and continues to reject cross-site authorities, mismatched ports, non-root paths, queries, userinfo, and malformed or repeated headers.
- Ship an Nginx example at `/usr/share/doc/pageway-ssh/examples/nginx.conf`, covering original Host forwarding, WebSocket Upgrade/Connection, forwarding-header replacement, long-lived connection timeouts, optional HTTP-to-HTTPS redirection, and root-path deployment requirements.
- Keep `0.0.0.0:7173` as the default listener. New environment files explain loopback and reverse-proxy settings, and successful installation or upgrade reads the retained configuration and prints the current listener, corresponding direct or local-only browser URL, restart command, and Nginx example location without overwriting administrator changes.

<details>
<summary>简体中文</summary>

- 移除仅允许 Debian 12 / Ubuntu 24.04 的安装白名单，修复 Debian 13 因此被错误阻止安装的问题。现在按 amd64、dpkg/apt、systemd、Python 3.11+ 和原生 OpenSSH 等实际技术条件检查，文档分别说明技术准入与实机验收范围。
- 对已经可连接的本地 OpenSSH，在端点和 SSH banner 验证后直接复用，包括由自定义服务或 socket 激活管理的监听；不会启动、重启、启用或重新配置它。自动安装或启动仍受严格的原生 unit 和服务策略检查，多个候选监听可通过 `PAGEWAY_SSH_PORT` 显式选择。
- 支持由 Nginx 终止外部 HTTPS/WSS，再通过回环 HTTP/WS 连接 Pageway。WebSocket Origin 校验按主机名和有效端口比较，不再受回源 TLS 状态影响；接受规范化空路径或根路径，继续拒绝跨站、端口不符、非根路径、查询、userinfo、非法或重复请求头。
- DEB 内置 `/usr/share/doc/pageway-ssh/examples/nginx.conf` 示例，覆盖原始 Host、WebSocket Upgrade/Connection、转发头覆盖、长连接超时、可选 HTTP 到 HTTPS 跳转及根路径部署要求。
- 默认监听仍为 `0.0.0.0:7173`。新环境文件增加回环和反代配置提示；安装或升级成功后读取保留的现有配置，显示当前监听地址、对应的直连或仅本机访问 URL、重启命令和 Nginx 示例位置，不覆盖管理员修改。

</details>
