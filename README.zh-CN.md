# Pageway SSH

[English](README.md) | **简体中文**

在浏览器里使用这台 Linux 电脑的 Shell。网关直接运行在要连接的电脑上，使用已有的 Linux SSH 账户，不需要中心服务、网页账号或另一套远程客户端。

**Everything is a page away.**

[![Release](https://img.shields.io/github/v/release/pageway/pageway-ssh)](https://github.com/pageway/pageway-ssh/releases)
[![构建工作流](https://github.com/pageway/pageway-ssh/actions/workflows/build.yml/badge.svg)](https://github.com/pageway/pageway-ssh/actions/workflows/build.yml)
[![许可证：MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)

<img src="docs/images/terminal.dark.zh-CN.png" alt="Pageway SSH 深色终端" width="920">

## 功能

- 只连接这台电脑自己的 OpenSSH，不提供任意远端目标或跳板管理。
- 浏览器通过 Rust / russh WASM 完成 SSH 协议与认证，独立 Web Worker 处理协议，xterm.js 渲染终端。
- 支持密码、私钥、加密私钥和服务器提供的交互式认证；认证能力仍受原生 OpenSSH 策略约束。
- SSH 主机密钥支持永久信任或仅本次信任；指纹变化时暂停连接，核对后才能显式更新。
- 提供滚动历史、字号、全屏、复制粘贴、Esc 和 Tab 辅助键、断开及显式重连；粘贴包含两个及以上非空行时先确认。
- 支持简体中文和英文，网页界面可用浅色、深色或跟随系统主题。终端默认使用固定深色配色。
- 标准 `.deb` 安装包；网关以专用非 root 账户运行，每次服务启动时检测实际本机 SSH 监听端口。

## 界面预览

<table>
  <tr>
    <th>浅色登录</th>
    <th>深色登录</th>
  </tr>
  <tr>
    <td><img src="docs/images/login.zh-CN.png" alt="浅色中文登录页" width="440"></td>
    <td><img src="docs/images/login.dark.zh-CN.png" alt="深色中文登录页" width="440"></td>
  </tr>
  <tr>
    <th>终端设置</th>
    <th>多行粘贴确认</th>
  </tr>
  <tr>
    <td><img src="docs/images/settings.dark.zh-CN.png" alt="深色中文设置弹窗" width="440"></td>
    <td><img src="docs/images/paste.dark.zh-CN.png" alt="深色中文多行粘贴确认" width="440"></td>
  </tr>
</table>

断线后保留只读历史，并在原页面明确显示重连入口：

<img src="docs/images/disconnected.dark.zh-CN.png" alt="深色中文断线只读终端" width="920">

## 环境要求

面向采用 **dpkg/apt、systemd 和原生 OpenSSH 的 amd64 Debian 系 Linux**。安装按这些技术条件检查，不按发行版版本号设置白名单。Debian 12 已做真实安装、升级和卸载测试；包括 Debian 13、Ubuntu 24.04 在内的其他版本尚未逐一实机验收。Windows 支持放在后续版本。

被控机需要 Python 3.11 或更高版本；缺少原生 OpenSSH 时，apt 会在确认后安装。运行时不需要 Rust、Node.js、Zig 或编译工具。

连接设备请使用支持 WebAssembly、Web Worker 和 WebSocket 的较新浏览器。系统剪贴板需要安全上下文和浏览器权限，全屏及输入法行为也取决于浏览器与设备。手机软键盘及 Windows 以外平台的永久证书信任仍需实机验收，不承诺所有设备体验一致。

## 安装

从[发布页](https://github.com/pageway/pageway-ssh/releases)下载 amd64 的 `.deb` 安装包。按实际下载的文件名安装，例如：

```bash
sudo apt install ./pageway-ssh_1.0.1_amd64.deb
```

apt 会显示并确认依赖安装计划。已经可连接的本地 OpenSSH 会经过端点和 SSH banner 验证后直接复用，不要求发行版原始 unit 路径或固定启动参数，也不会启动、重启或启用它。缺少原生 OpenSSH 时，DEB 会通过 debconf 单独确认安装；已有但尚未启动的 OpenSSH 也需要确认后才能启动，此时保留严格的原生 unit、配置和服务策略检查。安装或启动它可能新增原生 SSH 网络监听，通常为 TCP 22。已被屏蔽的服务、管理员自定义停用方式、端口冲突或异常配置会阻止自动准备，不会被强制覆盖；这不影响复用一个独立运行且验证通过的 OpenSSH。非交互环境没有预置所需确认时会安全失败，不会静默安装或启动 OpenSSH。

Pageway **不修改已有 OpenSSH 的认证、PAM、root 登录、主机密钥或防火墙策略**，也不会自动开放网页端口。请按你的网络规则允许连接设备访问默认网页端口 `7173`。

首次安装自动创建 `/etc/pageway-ssh/environment`，默认网页监听为 `0.0.0.0:7173`，安装过程不询问网页端口。服务操作完成后，安装器会重新读取当前环境配置，显示实际配置的监听地址、对应的直连或仅本机访问 URL、配置文件位置、重启命令和 Nginx 示例位置。使用回环监听时，其他设备应通过你的 Nginx HTTPS 地址访问。需要自定义监听时，在安装后编辑下方配置并重启服务；升级不会覆盖管理员修改，完成提示也会反映保留的现有配置，而不是首次安装默认值。

有多个有效 SSH 监听端口时，安装器不会猜测使用哪个端口。可在安装前自行创建 `/etc/pageway-ssh/environment`，将示例中的 `2222` 替换为 OpenSSH 实际配置的端口：

```ini
PAGEWAY_LISTEN=0.0.0.0:7173
PAGEWAY_SSH_PORT=2222
```

已有文件会原样保留，不会被默认配置覆盖。如果安装已停在配置阶段，补齐文件后运行 `sudo dpkg --configure -a` 继续。

## 连接

在另一台设备的浏览器中打开被控机的局域网 IP 或主机名，加端口 `7173`。HTTP 和 HTTPS 共用这个端口；首次远程 HTTP 访问会询问如何信任本机证书，也可以选择继续使用 HTTP 受限模式。认证前仍需独立确认 SSH 主机密钥。

> 不要把 Pageway SSH 端口直接暴露到公网。请在可信局域网或私网组网中使用，并限制可访问设备。网页没有独立登录保护，Linux 账户安全由原生 OpenSSH 负责。

### 使用自有证书的 Nginx 反向代理

安装包附带 `/usr/share/doc/pageway-ssh/examples/nginx.conf` 示例，不会自动启用，也不会修改或重载你的 Nginx。Nginx 与 Pageway 在同一台机器时，先让 Pageway 只监听回环地址：

```ini
PAGEWAY_LISTEN=127.0.0.1:7173
```

重启 Pageway，再把示例复制到 Nginx 站点配置，替换所有 `ssh.example.com` 和证书路径，建立站点软链接，验证完整配置通过后再重载：

```bash
sudo systemctl restart pageway-ssh.service
sudo cp /usr/share/doc/pageway-ssh/examples/nginx.conf /etc/nginx/sites-available/pageway-ssh
sudoedit /etc/nginx/sites-available/pageway-ssh
sudo ln -s /etc/nginx/sites-available/pageway-ssh /etc/nginx/sites-enabled/pageway-ssh
sudo nginx -t
sudo systemctl reload nginx
```

示例由 Nginx 终止外部 HTTPS/WSS，再通过回环 HTTP/WS 连接 Pageway。按实际情况调整时，必须保留以下代理行为：

- 转发原始 `Host`，包括非默认外部端口，不要改写 `Origin`。Pageway 比较 WebSocket Origin 与 `Host` 的主机名和有效端口；内部使用 HTTP 回源不代表浏览器使用 HTTP。
- `/ssh` 按 WebSocket 转发，使用 HTTP/1.1 以及 `Upgrade`、`Connection` 请求头。示例同时覆盖 `/`、静态资源和 `/pageway/*`。
- 使用独立域名或子域名的根路径。前端采用绝对路径，不支持挂载到 `/tools/ssh/` 之类的子路径。
- 调大代理空闲超时，避免终端被中间层按时断开。CDN 和其他负载均衡器还有各自的 WebSocket 支持、超时和请求大小限制。
- 按示例覆盖客户端提供的转发头。Pageway 当前不会信任 `Forwarded` 或 `X-Forwarded-Proto` 来绕过 Origin 校验。

通过防火墙或回环监听限制对 TCP `7173` 的直接访问。Nginx HTTPS 只保护传输，不会增加独立的 Pageway 网页登录；如有需要，应增加网络 ACL 或合适的访问控制层，同时不要削弱原生 SSH 认证。示例中的 HTTP 到 HTTPS 跳转默认注释，因为 80 端口可能需要留给证书续期工具。

### HTTPS 首次授信

核对页面显示的主机与证书指纹，再选择：

- **永久信任并连接**：下载信任文件，按页面的平台指引在系统或浏览器中安装证书。此操作影响连接设备的信任设置，需要本人确认。
- **仅本次继续**：进入浏览器安全警告页，选择“高级 → 继续前往”。浏览器可能再次询问；若组织策略禁止绕过，请按管理员要求处理。
- **受限模式**：不信任证书并继续使用 HTTP。SSH 流量本身仍然加密，但 HTTP 无法验证网关发放的 HTML 和 JavaScript 是否遭到篡改。浏览器不允许访问系统剪贴板时，可用手动面板复制和粘贴。

本机根证书限制为本机名及私网地址。已有根证书会保留，网关启动时按当前地址检查并更新网站证书。HTTPS 信任与 SSH 主机密钥信任是两件事。

### SSH 登录

输入这台 Linux 电脑已有的用户名，选择密码、私钥或交互式认证。私钥文件上限为 1 MiB；加密私钥另填口令。服务器禁用的认证方式不会被 Pageway 开启。

首次连接还需通过可信渠道核对 **SSH 主机密钥指纹**，再选择永久信任或仅本次信任。指纹改变或已保存记录损坏时，连接暂停，不会自动忽略旧记录。

Pageway 不会把密码、私钥或私钥口令写入 Web Storage。它们仅在当前页面的专用 Worker 内存中保留用于重连；主动断开、认证失效或刷新页面都会销毁这份状态，刷新后需要重新认证。浏览器本地只保存显示设置、快捷键和你明确选择保存的 SSH 信任记录；更换浏览器或访问地址可能需要重新确认。设置中可撤销当前主机的永久 SSH 信任，这不会删除系统中安装的 HTTPS 根证书。

### 会话操作

| 操作 | 默认方式 |
| --- | --- |
| 复制 | 选中文字后按 `Ctrl+C` 或 `Ctrl+Insert` |
| 中断远程程序 | 没有选区时按 `Ctrl+C` |
| 粘贴 | `Ctrl+V` 或 `Shift+Insert`；两个及以上非空行先确认 |
| 手动复制或粘贴 | 浏览器不允许访问系统剪贴板时，点击“剪贴板” |
| 滚动历史 | 滚轮、纵向滚动条，或 `Shift+PageUp` / `Shift+PageDown` |
| 字号、外观与语言 | 点击“设置” |
| 全屏 | 点击“全屏”，再次点击或按浏览器退出键退出 |
| 结束会话 | 点击“断开” |

浏览器不允许访问系统剪贴板时，工具栏会显示“剪贴板”，可在同一面板中发送本地文本或复制终端选区。复制会先尝试系统剪贴板和兼容复制，两者都失败才打开面板；读取剪贴板失败时也会打开面板供手动粘贴。不会通过远程 OSC 52 指令自动写入系统剪贴板。

快捷键可自定义或清空，但会拒绝已知浏览器、系统保留键及重复组合，不使用 Keyboard Lock。浏览器扩展或自定义系统快捷键仍可能冲突。

断线后需点击“重新连接”。远程 Shell 已结束或网络断线时，终端会追加醒目的断线分隔标记并保持只读，键盘输入和粘贴发送都会被阻止，但仍可选择并复制历史内容。可在当前页面内复用密码或私钥重新建立连接并认证，认证失效或交互式认证需要新答案时回到登录页。未离开终端页的重连会保留旧输出、追加分隔标记并创建新 Shell；返回登录页后重新登录或整页刷新则会清空旧输出。新 Shell 不恢复上一个进程；需要保留长任务时，请在远程系统中自行使用 `tmux` 或 `screen`。

### 终端颜色

终端显示远端 Shell 和程序输出的 ANSI 16 色、256 色和 RGB 真彩色。程序也可以临时修改当前终端的默认颜色。切换网页外观不会覆盖这些颜色；连接新 Shell 时会恢复默认调色板、前景、背景和光标颜色。

## 设置、升级与卸载

服务配置在 `/etc/pageway-ssh/environment`：

```ini
PAGEWAY_LISTEN=0.0.0.0:7173
# 多个有效 SSH 监听端口时显式选择；仍只连接本机
# PAGEWAY_SSH_PORT=22
```

`0.0.0.0:7173` 是默认值，监听所有 IPv4 接口，供可信局域网或私网组网访问。`127.0.0.1:7173` 只接受同一台电脑发起的连接，适合 Nginx 同机反代。安装或升级不会替换已有文件，包括此前选择的地址或端口。

修改后运行：

```bash
sudo systemctl restart pageway-ssh.service
sudo systemctl status pageway-ssh.service
sudo journalctl -u pageway-ssh.service -n 50 --no-pager
```

每次网关启动都会重新检测真实 SSH 监听，默认不假定是 `22`。有多个候选端口且无法唯一确定时会报错，需显式选择；选定端口失效时不会偷偷退回 `22`。修改 SSH 端口并使原生服务生效后，重启 Pageway 服务即可。

升级时下载新版本并重复同一条 `apt install` 命令。已有环境配置、HTTPS 证书和专用系统账户会保留。

普通卸载保留环境配置：

```bash
sudo apt remove pageway-ssh
```

需要同时删除 `/etc/pageway-ssh/environment` 时使用：

```bash
sudo apt purge pageway-ssh
```

两种卸载都会保留 `/var/lib/pageway-ssh` 中的证书与状态及专用系统账户，便于重装。不关闭原生 OpenSSH，不撤销已有防火墙规则；连接设备上已安装的证书需要自行移除。

## 后续路线

- Windows 原生 OpenSSH 支持。
- Android、iOS / iPadOS 的软键盘、中文输入法与触摸体验实机完善。
- 跨协议共享组件在各项目独立跑通后再评估抽离。

当前不提供 SFTP、任意远端 SSH 目标、跳板管理、中心端、网页账户体系或自动会话恢复。

## 架构与许可

```text
浏览器：xterm.js + Rust / russh WASM（Web Worker）
    │ 同源 HTTP / WS 或 HTTPS / WSS，隧道内运行 SSH
本机非 root Rust 网关：仅转发固定本机端点的字节
    │ 本机 TCP
原生 OpenSSH：Linux 账户认证、PTY 与 Shell
```

面向用户的变更记录在 [CHANGELOG.zh-CN.md](CHANGELOG.zh-CN.md)。

本项目采用 [MIT 许可证](LICENSE)。russh、xterm.js、musl 等依赖各自遵循上游许可证；安装包的 `/usr/share/doc/pageway-ssh/licenses` 保留完整第三方许可及来源信息。
