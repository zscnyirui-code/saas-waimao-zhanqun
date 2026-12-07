# 交叉评审报告：ENG-16 · 测试服务器自动部署（合并到 main 后经 GitHub Actions SSH 部署）

- 任务编号：`ENG-16`
- 实现作者（actor）：`claude.project-thread-kp5q7t`
- 评审作者（actor）：`claude.project-thread-du7ewm-xr`
- 评审结论：`CHANGES_REQUESTED`（高 2 条、中 2 条、低 4 条）

评审范围：提交 `3b27a37`、`6232951`、`39b1e31` 与证据检查点 `7f983d4`（TR-000179）：`.github/workflows/deploy.yml`、`deploy-init.yml`，`infra/deploy/{deploy.sh,server-init.sh,README.md,check-deploy-run.mjs}`，`tools/dev/app-env.mjs`。评审方是另一个 Claude 云端会话（分支 `claude/project-thread-du7ewm-xr`，非实现分支），加一个独立的只读安全审查子代理。没有连接服务器，没有调用任何 GitHub 写接口，未改动实现。

## 必查六维清单（J2-04）

- [ ] **租户隔离**：测试服跑 `APP_PROFILE=local`，任意邮箱可登录并拿到 `devCode`，应用层租户隔离在测试服上不成立（中 M1，目前只有合成数据）。
- [ ] **权限矩阵**：部署密钥等同服务器 root，且是仓库级 secret（高 H1）；合并进 main 的任何代码都会在服务器上执行（高 H2）。
- [x] **幂等性**：两个工作流共用 concurrency 组、不取消进行中运行；每次部署触发运行的 `GITHUB_SHA` 并写入 `.deployed-commit`。
- [ ] **错误处理**：后台健康 503 被当成部署成功（中 M2）；README 写“失败保留上次构建产物”与实际不符（低 L1）。
- [x] **敏感数据**：私钥在 umask 077 下写入、不回显、最后清理；Actions 日志不打印口令；`secrets.json` 0600、htpasswd 0640；nginx 转发时清掉 `Authorization`；PostgreSQL、状态页、后台只监听 127.0.0.1。
- [x] **规格逐条对照**：合并到 main 自动部署、健康检查、nginx 口令保护均已实现；证据 TR-000179（运行 47055697063，head `53fbf1a`）与 Actions 日志一致（`ok:true`、`db:ok`、不带密码 401）。

## 查过、没有问题的

- 触发只在推送 main 或手动运行，带 `github.ref == main` 条件；`permissions: contents: read`；`persist-credentials: false`。
- 无脚本注入：`${{ }}` 只出现在 `env:`、`if:`，`inputs.confirm` 只用于比较。
- SSH 主机校验：ssh-keyscan 结果先与登记指纹比对再写 known_hosts，`StrictHostKeyChecking yes`、`BatchMode yes`。
- rsync 排除 `.env`、`.data/`、`.tools/`。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 高 | `.github/workflows/deploy-init.yml:27、42`；`infra/deploy/deploy.sh:19` | H1：初始化执行 `ssh deploy-target 'sudo -n bash -s'`，说明部署用户可免密 `sudo bash`（等同 root），仓库里没有收窄 sudoers 的配置；日常部署还 `sudo -n npm install -g`（生命周期脚本以 root 运行）。`DEPLOY_SSH_KEY` 是仓库级 secret，没有放进只允许 main 的 GitHub Environment；`github.actor == repository_owner` 只约束 deploy-init 这一个 job，另一个工作流（例如推送分支时触发）可以引用同一 secret。能否以 Agent 令牌推送工作流文件未核实 | 读代码确认（利用链 plausible） | 待修（FIX-ENG-16：建只允许 main 的 `test-server` Environment 并挂到部署工作流；初始化与日常部署分账号或分密钥，日常部署用户只放行 `systemctl restart waimao-*`、`journalctl`，pnpm 预装不经 sudo；初始化密钥不存进 Actions） |
| 高 | `infra/deploy/deploy.sh:24-28` | H2：部署依次执行 `tools/dev/setup.sh`、`pnpm install`、`pnpm --filter @platform/admin run build`；子包 `package.json` 的 `postinstall`、`apps/admin` 的 `build` 脚本、`next.config.*` 都不受保护，按 ENG-19 规则“检查全绿即可自合并”，合并后即以可免密 sudo 的用户在服务器执行（可按主机名只在服务器上触发，CI 看不出来）。范围比 B-018 记的 `.npmrc` 路径更大 | 读代码确认 | 待修（并入 B-018；FIX-ENG-16 收窄部署用户权限后风险降到非特权用户） |
| 中 | `tools/dev/app-env.mjs:36`；`apps/admin/src/server/auth.ts:50-77`；`infra/deploy/server-init.sh:107-131` | M1：测试服 `APP_PROFILE=local`，过了 nginx Basic Auth 的人可用任意邮箱登录（页面直接给 `devCode`），冒充任何用户；Basic Auth 是共用账号且走明文 HTTP | 读代码确认 | 待修（README 写明测试服禁放真实商户数据；随 B-017 裁定调整测试服档位；上 HTTPS） |
| 中 | `infra/deploy/deploy.sh:63、67-70` | M2：后台健康 503 只给警告、部署仍标绿，连库角色、RLS、迁移权限的回归会被掩盖；`check-deploy-run.mjs` 的验收证据仍严格要求 `ok:true`、`db:ok` | 读代码确认 | 待修（改为带到期时间的临时豁免，或 503 时把 job 标失败） |
| 低 | `infra/deploy/README.md:21` | L1：rsync 先覆盖源码、`pnpm install` 改 `node_modules`、`next build` 一开始就清 `.next`，build 失败后 `Restart=always` 让后台在半新半旧状态下反复重启，与“保留上次产物”不符 | 读代码推断（plausible） | 建议 |
| 低 | `infra/deploy/deploy.sh:62` | L2：健康检查结果写固定路径 `/tmp/waimao-health.json`，可被符号链接抢占 | 读代码 | 建议（`mktemp`） |
| 低 | `infra/deploy/check-deploy-run.mjs:49` | L3：本该抽出迁移结果行，实际抽到章节标题“== 重启数据库服务并等待迁移完成”，TR-000179 里这一行不能证明迁移成功（其余三项核对真实）；也不核对服务器 `.deployed-commit` 是否等于运行的 head | 读代码与证据比对 | 建议 |
| 低 | `infra/deploy/server-init.sh:46-50`；工作流 | L4：Node、micromamba 校验和与安装包同源，只防传输损坏；Actions 按 tag 引用未钉 SHA（与仓库其他工作流一致） | 读代码 | 建议 |

## 核验命令记录

- 证据核对：`.eng/evidence/TR-000179.log` 与 `infra/deploy/check-deploy-run.mjs` 对照（运行 47055697063）
- 本次只读评审，没有可单独执行的锁定测试清单（ENG-16 的验证是部署运行本身）；未重跑 `pnpm accept`
- 未连接服务器，sudoers 实际内容未核实；读 GitHub environments 被代理拒绝、rulesets 返回 403，无法确认是否已有补救配置

## 结论与给所有者的提醒

- ENG-16 重开，修复走 `FIX-ENG-16`。修复改 `.github/` 与 `infra/deploy/`（受保护路径），PR 需所有者贴 `agents:manual`；sudoers、GitHub Environment 需所有者在服务器与仓库设置里操作。
- 与 XR-ENG-19 合起来看：在部署用户权限收窄之前，任何被合并进 main 的代码都等于在测试服务器上拿到 root。请所有者暂停会话自合并（B-018），并尽快按 B-016 轮换服务器口令。
