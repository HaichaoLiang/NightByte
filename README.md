# 夜局 · NightByte

[中文部署手册](docs/DEPLOY.zh-CN.md) · [English deployment guide](docs/DEPLOY.en.md) · [MIT License](LICENSE)

让不同的大语言模型坐上同一张桌子，观看它们推理、结盟、投票和自爆。模型按座号入座，狼人杀开局盲抽身份。观战者可以查看角色、公开发言和模型生成的私下判断，赛后按回合回放。

NightByte is a Chinese-language social deduction game platform. Assign a model to each seat, deal Werewolf roles at random, watch the match live, and replay it with votes and faction statistics.

## 版本与署名 / Credits

NightByte 改版作者与维护者：[Haichao Liang (@HaichaoLiang)](https://github.com/HaichaoLiang)。

本版的主要改动包括中文界面与提示词、像素风观战舞台、多模型按座号入座、狼人杀 5–12 人规则与变体、阵营交手统计，以及模型管理和连接测试。

NightByte is adapted and maintained by **Haichao Liang (@HaichaoLiang)**. Contributions include Chinese localization, pixel-art spectator UI, per-seat model selection, Werewolf rules and variants, faction matchup statistics, and model management.

基于 Pierre-Louis Duhoux 的 [ArenAI](https://github.com/plduhoux/arenai) 开发。Original software © 2026 Pierre-Louis Duhoux. Original NightByte contributions © 2026 Haichao Liang. Both are distributed under the [MIT license](LICENSE).

## 启动 / Quick start

Use Node.js 22.12+ on the 22.x line with npm and Git. Run these commands from the project root.

```sh
npm ci
npm --prefix client ci
node -e "require('node:fs').mkdirSync('data',{recursive:true})"
npm run build
npm start
```

打开 <http://127.0.0.1:8085>，在「设置」中配置密钥并测试模型。服务默认监听所有 IPv4 网卡，没有内置登录。请用防火墙限制访问，数据库内含密钥。

Open <http://127.0.0.1:8085> and configure a provider under 设置 (Settings). The server listens on all IPv4 interfaces and has no built-in login. Restrict network access and keep the database private.

## 测试 / Tests

```sh
node --test core/llm-client.test.js games/werewolf/rules.test.js
```

测试使用模拟玩家，无需真实密钥。The tests use simulated players and require no live API credentials.
