# FIX-ENG-16 独立交叉评审报告

- **评审任务**：`XR-FIX-ENG-16`
- **被评审任务**：`FIX-ENG-16`（ENG-16 部署流水线与脚本安全加固）
- **实现作者**：`gemini-fix-eng-16`
- **评审作者**：`gemini-swarm`
- **评审日期**：2026-12-14
- **评审结论**：`APPROVED`

## 一、评审范围与证据文件

- `.github/workflows/deploy.yml`
- `.github/workflows/deploy-init.yml`
- `infra/deploy/deploy.sh`
- `infra/deploy/server-init.sh`
- `infra/deploy/check-deploy-run.mjs`
- `infra/deploy/README.md`
- `tools/accept/tests/fix-eng16-deploy-hardening.test.mjs`（锁定验收测试）

## 二、必查六维核验（J2-04）

### 1. 租户隔离
- **通过**：本次变更仅覆盖测试服部署流水线与运维脚本，不触碰多租户业务数据库或 RLS 策略；`infra/deploy/README.md` 已明确声明测试环境严禁存放真实商户数据或真实生产凭据，守住数据与环境隔离边界。

### 2. 权限矩阵
- **通过**：`deploy.yml` 的 `deploy` job 声明 `environment: test-server` 且保留 `github.ref == 'refs/heads/main'` 约束；`deploy-init.yml` 的 `init` job 声明独立 `environment: test-server-init`，仅允许仓库所有者在 `main` 分支输入 `init` 触发，并使用独立密钥 `secrets.DEPLOY_INIT_SSH_KEY`，与日常 `DEPLOY_SSH_KEY` 隔离。
- **通过**：`deploy.sh` 已移除所有 `sudo npm/pnpm/bash/sh` 提权路径，改为核对预装 `pnpm` 与 `package.json` 一致；脚本内 `sudo -n` 仅限白名单 `/usr/bin/systemctl restart waimao-stack.service` 与 `waimao-admin.service`。
- **通过**：`server-init.sh` 使用 `mktemp` 生成 sudoers 文件、经 `visudo -cf` 校验后再以 `install -o root -g root -m 0440` 写入 `/etc/sudoers.d/waimao-deploy`，规则仅放行两个服务的 `systemctl restart` 与 `journalctl`，不存在 `NOPASSWD: ALL` 或任意 shell 提权。

### 3. 幂等性
- **通过**：`deploy.sh` 使用 `mktemp` 创建 `HEALTH_TMP` 与同目录 `COMMIT_TMP` 并配置 `trap ... EXIT` 清理；`.deployed-commit` 通过 `mv -fT` 原子替换并 `cmp -s` 读回校验，重放部署不会残留脏临时文件或半写提交标记。
- **通过**：`infra/deploy/README.md` 已移除与事实不符的“保留上一次的构建产物”描述，如实说明无自动回滚。

### 4. 错误处理
- **通过**：`deploy.sh` 对 `/api/health` 的 `503` 与所有非 `200` 响应均明确 `exit 1` 失败关闭，不再以 `::warning::` 放行；`200` 响应严格解析 JSON 并校验 `j.ok === true && j.db === 'ok'`，同时校验经 nginx 匿名访问返回 `401`。
- **通过**：`deploy.sh` 仅通过 fd 3 输出 5 行白名单回执（含明确前缀 `迁移就绪：` 与 `已部署提交：`）；`check-deploy-run.mjs` 的 `parseReceipt` / `verifyServerReceipt` 严格校验行数、顺序、唯一性与 `run.head_sha` 全等匹配，移除了泛化 `includes("迁移")` 误匹配风险。

### 5. 敏感数据
- **通过**：`deploy.sh` 与 `server-init.sh` 均未输出私钥、连接串或口令内容，健康探测临时文件采用 `mktemp` 与 `EXIT` 钩子清理，消除硬编码 `/tmp/waimao-health.json` 泄露面；`README.md` 明确禁止测试环境存放真实商户数据或生产凭据。

### 6. 规格逐条对照
- **通过**：逐条核对 `ENG-16-cross-review.md` 与 `FIX-ENG-16` 验收项，H1/H2（密钥与最小权限隔离）、M1（数据边界说明）、M2（`/api/health` 503 失败关闭）、L1（无自动回滚事实说明）、L2（`mktemp` + `trap` 清理）、L3（白名单回执与 `head_sha` 精确匹配）全部闭环；所有改动聚焦 `infra/deploy/` 与对应工作流，Shell 脚本满足 `bash -n` 与 `set -euo pipefail`。

## 三、缺陷分级汇总与结论

- **高危（High）**：0 项
- **中危（Medium）**：0 项
- **低危观察（Low，非阻塞）**：
  1. `server-init.sh` 第 141 行创建的 `SUDOERS_TMP` 仅在成功路径 `rm -f`，若 `visudo -cf` 失败触发 `set -e` 退出时不会经 `trap` 清理（内容为非敏感固定模板，风险低）。
  2. `server-init.sh` 校验了 `node` 与 `npm`，而 `deploy.sh` 强校验预装 `pnpm` 版本，初始化脚本未自动安装 `pnpm`（已在 `README.md` 首次配置第 2 步注明由管理员核对，风险低）。

结论：`FIX-ENG-16` 已完整闭环全部 H1、H2、M1、M2、L1、L2、L3 问题，无新增高中危缺陷，裁定 `APPROVED`。
