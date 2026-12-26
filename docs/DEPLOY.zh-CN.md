# 夜局部署手册

[English](DEPLOY.en.md) · [返回项目首页](../README.md)

本文部署可创建对局的完整版本。Vue 前端构建到根目录的 `public/`，Express 提供网页、API 和实时事件，SQLite 保存设置和对局。仅把静态文件放在 GitHub Pages 上无法运行比赛。

## 1. 准备环境

- 安装 Git、Node.js 22（22.12 或更高的 22.x 版本）及随附的 npm。运行 `git --version`、`node -v`、`npm -v` 检查。以下命令默认在仓库根目录运行。
- 准备一把能访问对话模型的 API Key。在本机验证界面、构建或跑模拟测试时可暂不填密钥。
- 后端默认监听 `0.0.0.0:8085`，管理接口没有登录验证。启动前用防火墙限制 8085 端口的入站访问。个人使用可在本机打开，远程使用推荐 SSH 隧道。掌握接口访问权的人可以发起付费请求、修改设置和读取对局。
- 私有仓库需要先在本机完成 GitHub 身份验证。若已下载源码压缩包，解压后进入含 `package.json` 和 `client/` 的文件夹，跳过克隆。

## 2. Windows 本地运行

在 PowerShell 中逐行执行。仓库和前端各有自己的锁文件，两次安装都需要执行。

```powershell
git clone https://github.com/HaichaoLiang/NightByte.git
cd NightByte
npm.cmd ci
npm.cmd --prefix client ci
New-Item -ItemType Directory -Force data | Out-Null
npm.cmd run build
npm.cmd start
```

打开 <http://127.0.0.1:8085>，保持终端开启。另开一个 PowerShell 窗口执行下列命令。若返回包含 `running` 和 `games` 的数据，说明服务和数据库已就绪。

```powershell
Invoke-RestMethod http://127.0.0.1:8085/api/status
```

按 Ctrl+C 停止。下次启动只需回到项目目录执行 `npm.cmd start`。临时改端口时，先执行 `$env:PORT = "8090"`，再启动并打开对应端口。服务不会自动读取根目录的 `.env`。

## 3. Linux 服务器（以 Ubuntu 为例）

以下示例使用普通用户安装项目，系统已有 Node.js 22、npm 和 Git。服务器安全组和防火墙仅放行受信任的 SSH 来源，保持 8085 端口对公网关闭。

```bash
mkdir -p ~/apps
cd ~/apps
git clone https://github.com/HaichaoLiang/NightByte.git
cd NightByte
umask 077
mkdir -p data
chmod 700 data
npm ci
npm --prefix client ci
npm run build
npm start
```

先在服务器另一个终端检查 `curl -fsS http://127.0.0.1:8085/api/status`。再从个人电脑执行下列命令，替换用户名和地址。保持 SSH 连接并在电脑浏览器访问 <http://127.0.0.1:18085>。

```bash
ssh -N -L 127.0.0.1:18085:127.0.0.1:8085 user@your-server
```

### 用 systemd 保持后台运行

前台验证成功后，在原终端按 Ctrl+C。执行 `whoami`、`pwd`、`command -v node`，将下文的用户名、目录和 Node 绝对路径替换为实际输出。用 `sudoedit /etc/systemd/system/nightbyte.service` 写入以下内容：

```ini
[Unit]
Description=NightByte
After=network-online.target

[Service]
Type=simple
User=nightbyte
WorkingDirectory=/home/nightbyte/apps/NightByte
ExecStart=/usr/bin/node server/index.js
Environment=PORT=8085
UMask=0077
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now nightbyte
sudo systemctl status nightbyte --no-pager
curl -fsS http://127.0.0.1:8085/api/status
```

日志用 `sudo journalctl -u nightbyte -n 60 --no-pager` 查看。若使用反向代理，给网页和整个 `/api/` 加认证与 HTTPS，关闭事件流的代理缓冲并延长读取超时。保持后端端口仅受信任网络可达。

## 4. 配置模型与验证首局

1. 在「设置」找到服务商，填入密钥并保存。自定义兼容接口的根地址要包含版本路径（例如 `https://example.com/v1`），应用会追加 `/chat/completions`。确认密钥属于该接口。
2. 启用模型并点「测试」。连接测试会发出真实请求，可能计费。删除模型会移除该版本的目录项，保留服务商配置及历史记录。
3. 进入「新建对局」选「狼人杀」。首次建议 5 人、单局。按座位选模型，数量不足时勾选允许复用。座位固定，角色每局随机抽取。
4. 开局后确认观战页出现入夜、夜间行动和发言。结束后从「对局」打开回放，检查终局和票型。批量开局会同时消耗共享额度，请先查看服务商限制。

## 5. 开发、更新和备份

开发时执行 `npm run dev`，在 Windows 可用 `npm.cmd run dev`。浏览器访问 <http://localhost:5173>，Vite 把 API 转发到 8085。开发时若改后端端口，也要同步修改 `client/vite.config.js` 的代理目标。要验证模型调用和狼人杀规则，可执行：

```sh
node --test core/llm-client.test.js games/werewolf/rules.test.js
```

**备份**：先结束对局，再停止服务（systemd 用 `sudo systemctl stop nightbyte`）。将整个 `data/` 复制到仓库以外的安全目录，包括仍存在的 SQLite WAL、SHM 文件。备份中含服务商密钥和对局内容，请限制读取权限。不要提交数据库或将其放在 `public/` 下。容器部署时要持久化挂载项目根目录下的 `data/`，同一数据库只运行一个服务实例。

**更新**：记录 `git rev-parse HEAD`，确认工作区没有待保留的本地改动。停服备份后依次执行：

```sh
git pull --ff-only
npm ci
npm --prefix client ci
npm run build
npm start
```

systemd 用户将最后一行换成 `sudo systemctl start nightbyte`。更新后检查状态接口和旧回放。**恢复**时先停服，单独保留当前数据目录，把同一份快照完整恢复到 `data/`，核对目录权限。若需回退版本，用记录的提交号另建工作目录并重新安装、构建，配合对应版本备份启动。

## 6. 常见故障

| 现象 | 检查方法 |
| --- | --- |
| 找不到数据库目录或只读错误 | 在项目根目录创建 `data/`，确保运行账户可写该目录和库文件。 |
| SQLite 原生模块 ABI 不匹配 | 检查安装与启动所用的 Node 版本是否一致。切换到 Node 22 后重跑根目录的 `npm ci`。源码编译需要 Python 和 C++ 编译工具。 |
| 首页空白或缺少 index.html | 确认已经安装前端依赖并从根目录执行 `npm run build`。构建会清空并重建 `public/`，请勿在其中存放自有资料。 |
| 端口占用或代理失败 | 检查是否同时运行了两份后端，核对 PORT、Vite 代理与 SSH 转发的目标端口。 |
| 401 / 403 / 404 | 核对服务商地区、密钥所属项目、模型权限、版本 ID 和模型开通状态。 |
| 429 | 先暂停批量调用，检查账户配额、余额和限流周期。请求间隔按单局计算，多局共享额度。 |
| 观战卡住 | 检查 `/api/status`、服务端日志和代理对 SSE 的缓冲设置。已结束的对局可从回放进入。 |

[返回项目首页](../README.md)
