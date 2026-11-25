---
name: project-bootstrap
description: 在一台新机器上、从备份恢复出来的新目录里、或一份全新的克隆里，把本项目从零装到可以开发的状态。换机器、开发环境迁移、.tools 与 node_modules 都不存在时使用。
---

# 项目初始化

只在环境是空的时候用。日常的新会话用 `project-recovery`。

## 前提

| 需要 | 说明 |
|---|---|
| macOS（Apple 芯片） | 其他平台要把 micromamba 的下载文件名和 conda 平台名换掉 |
| Git、Node.js 22 及以上、pnpm 11 | 系统里要有；没有就请所有者安装，这属于系统级安装 |
| 项目目录可写 | 所有工具链都装在项目内的 `.tools/` |

## 步骤

1. **确认拿到的是完整的项目。**

   ```bash
   git log --oneline -3 && git tag -l 'cp/*' | tail -3
   node tools/eng/cli.mjs verify
   ```

   是从备份恢复的：先 `node tools/eng/cli.mjs backup verify <备份目录>`，再 `backup restore <备份目录> --to <新目录>`，然后在新目录里继续。

2. **Git 身份**（只设仓库级，不动全局）：`git config user.name` 和 `git config user.email` 为空时，问所有者用什么；默认 `shao <shao@users.noreply.local>`。

3. **装依赖和工具链**：按 `environment-recovery` 技能的第 2、3 节。

4. **环境变量**：`cp .env.example .env`。本机开发不需要填任何密钥；数据库密码和应用密钥由服务栈首次启动时生成在 `.data/secrets.json`。

5. **启动服务栈**：`environment-recovery` 第 4 节。首次启动会初始化数据库并应用全部迁移。

6. **验证**：

   ```bash
   pnpm test                               # 沙盒内全部测试（PGlite）
   node --test "tools/eng/tests/*.test.mjs"   # 工程状态系统自身的验收测试（目录要写成通配符）
   node tools/eng/cli.mjs env snapshot     # 记录这台机器的环境
   node tools/eng/cli.mjs recover          # 给出当前状态与下一步
   ```

7. **恢复数据**（可选）：有数据库备份时按 `database-recovery` 第 2 节恢复；没有就用种子脚本。

8. 记一个检查点（`checkpoint` 技能），说明环境已在新位置就绪，然后按 `task-continuation` 继续开发。

## 换机器时带不走的东西

| 内容 | 怎么办 |
|---|---|
| `.data/pg`（本机数据库） | 用备份里的数据库导出恢复 |
| `.data/secrets.json`、`.env` | 不进备份。新机器上重新生成；外部服务的密钥由所有者重新提供 |
| `.tools/`、`node_modules` | 重新安装 |
| Claude Desktop 的会话记录 | 不需要：项目状态都在 `.eng/` 与 Git 里 |
| Preview 服务、Figma 的登录状态 | 重新启动、重新授权 |
