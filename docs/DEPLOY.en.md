# Deploying NightByte

[中文版](DEPLOY.zh-CN.md) · [Project home](../README.md)

This guide runs the full application. Express serves the compiled Vue frontend from the root `public/` directory, handles API calls and streams game events. SQLite stores configuration and games. A static host such as GitHub Pages can only serve exported content.

## 1. Before you start

- Install Git, Node.js 22 (22.12 or later in the 22.x series), and npm. Check with `git --version`, `node -v` and `npm -v`. Run the commands below from the repository root.
- Get an API key for at least one chat model. You can build the interface and run simulated tests without a key.
- The backend binds to `0.0.0.0:8085`. Anyone who can reach the management API can start paid calls, change settings and view match data. Block external access to port 8085 before starting. For remote access, use an SSH tunnel or an authenticated reverse proxy.
- Authenticate Git with GitHub before cloning a private repository. If using a downloaded archive, extract it, enter the folder containing both `package.json` and `client/`, and skip the clone step.

## 2. Windows desktop

In PowerShell, run each line in order. Both the root and client directories have separate lockfiles.

```powershell
git clone https://github.com/HaichaoLiang/NightByte.git
cd NightByte
npm.cmd ci
npm.cmd --prefix client ci
New-Item -ItemType Directory -Force data | Out-Null
npm.cmd run build
npm.cmd start
```

Keep the terminal open and visit <http://127.0.0.1:8085>. In another PowerShell window, verify that the following returns JSON containing `running` and `games`.

```powershell
Invoke-RestMethod http://127.0.0.1:8085/api/status
```

Stop with Ctrl+C. To start again, run `npm.cmd start` from the project directory. To change the port for this shell, run `$env:PORT = "8090"` before starting. The server does not automatically load a root `.env` file.

## 3. Linux server (Ubuntu example)

Use an unprivileged account with Node.js 22, npm and Git installed. Restrict SSH to trusted sources and block public access to port 8085 in both the cloud firewall and host firewall.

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

In another server terminal, check `curl -fsS http://127.0.0.1:8085/api/status`. On your **local computer**, replace the username and hostname below and keep this tunnel open. Visit <http://127.0.0.1:18085> locally.

```bash
ssh -N -L 127.0.0.1:18085:127.0.0.1:8085 user@your-server
```

### Run in the background with systemd

Stop the foreground server with Ctrl+C. Run `whoami`, `pwd` and `command -v node`. Substitute their outputs for User, WorkingDirectory and the Node executable below. Open `sudoedit /etc/systemd/system/nightbyte.service` and save this unit:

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

Read recent logs with `sudo journalctl -u nightbyte -n 60 --no-pager`. If using a reverse proxy, require authentication and HTTPS for both the site and all of `/api/`. Disable proxy buffering for server-sent events, allow long read timeouts, and restrict direct access to the backend.

## 4. Configure models and verify a game

1. Open 设置 (Settings), choose your provider, enter its API key and save. For a custom OpenAI-compatible endpoint, include the version path, e.g. `https://example.com/v1`. The client appends `/chat/completions`. Match the key to the endpoint.
2. Enable a model and click 测试 (Test). This sends a real request that may incur charges. Removing a model leaves the provider credentials and saved matches intact.
3. Choose 新建对局 (New game) → 狼人杀 (Werewolf). Start with a single five-player match. Assign a model per seat. Enable model reuse if you have fewer models than seats. Roles are randomly assigned at the start of each match.
4. Verify the spectator page progresses through night actions and public speeches. After the match, open 对局 (Games), replay it and check the votes and result. Concurrent matches can share the same quota.

## 5. Development, backups and updates

For live development use `npm run dev` (Windows: `npm.cmd run dev`) and open <http://localhost:5173>. Vite forwards API calls to port 8085. If you change the backend port, adjust the proxy in `client/vite.config.js` for development. Run offline tests with:

```sh
node --test core/llm-client.test.js games/werewolf/rules.test.js
```

**Back up.** Finish running games and stop the backend with Ctrl+C or `sudo systemctl stop nightbyte`. Copy the entire `data/` directory to a private location outside the repository. Include any remaining SQLite WAL and SHM files. The database holds API keys and match content. Keep backups out of Git and `public/`. If containerizing, mount persistent storage at the project’s `data/` directory and run a single application instance per database.

**Update.** Record `git rev-parse HEAD` and check for local edits with `git status`. Stop the server and back up before running:

```sh
git pull --ff-only
npm ci
npm --prefix client ci
npm run build
npm start
```

With systemd, replace the last command with `sudo systemctl start nightbyte`. Verify the status endpoint and an old replay. **Restore** by stopping the server, keeping the current directory separately, restoring the entire snapshot to `data/` and checking ownership. For a rollback, check out the recorded commit in a separate working directory, reinstall dependencies, rebuild and use its matching backup.

## 6. Troubleshooting

| Symptom | Action |
| --- | --- |
| Database cannot open or is read-only | Create `data/` at the root. Give the service account write access to both the directory and database. |
| SQLite native binding or ABI error | Match the installer and runtime Node versions. Run `npm ci` again under Node 22. Native compilation may require Python and a C++ toolchain. |
| Missing index.html or blank screen | Install client dependencies and run `npm run build` from the root. The build replaces `public/`. Store your own data elsewhere. |
| Address in use or failed proxy | Check for a second instance. Verify PORT, the development proxy and SSH forwarding destination. |
| 401, 403 or 404 | Check provider region, key project, model permissions, exact model ID and activation. |
| 429 | Pause batch runs and check quota, balance and request limits. Pacing is per match. Concurrent games share provider limits. |
| Stalled stream | Check `/api/status`, server logs and proxy buffering. Use replay for completed matches. |

[Back to project home](../README.md)
