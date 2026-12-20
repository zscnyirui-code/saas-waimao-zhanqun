# 交叉评审报告：XR-DEPLOY-B024-STOREFRONT-MOUNT · 测试服买家站边缘服务（waimao-storefront）挂载与三段式 Nginx 域名分流

- 评审任务：`XR-DEPLOY-B024-STOREFRONT-MOUNT`
- 任务编号：`DEPLOY-B024-STOREFRONT-MOUNT`（P0，PR #1263，合并提交 `aa08e16d`）
- 实现作者（actor）：`gemini`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、异体工位（`gemini:agy4`，工作分支 `agent/xr-deploy-b024-storefront-mount`）执行，逐行审查 PR #1263（`aa08e16d`）涉及的部署脚本、工作流与锁单测试文件并在本地实测回归：

1. `.github/workflows/deploy.yml`：部署后调用 `verify-storefront.sh` 与 `verify-storefront-receipt.mjs` 校验买家站域名分流、运行版本与未知域拦截回执；
2. `.github/workflows/deploy-init.yml`：校验 `DEPLOY_HOST` 格式（`^[A-Za-z0-9.-]+$`）并经 `sudo -n env DEPLOY_HOST=$DEPLOY_HOST` 透传给 `server-init.sh`；
3. `infra/deploy/server-init.sh`：`INIT_VERSION=6`，五服务端口零冲突（3100/3200/3300/3400/4000），创建 `/srv/waimao/storefront-static`，挂载 `waimao-storefront.service`（`PartOf=waimao-admin.service`），配置三段式 Nginx `80` 端口分流（`default_server` 421、后台 Basic Auth 401、买家域 `auth_basic off` 直达 `127.0.0.1:3400`）；
4. `infra/deploy/run-admin.mjs`：传递 `STOREFRONT_STATIC_ROOT`（默认 `/srv/waimao/storefront-static`），保留 `APP_PROFILE=local` 启动前守卫与最小权限角色 `app_login_admin`；
5. `infra/deploy/run-storefront.mjs`：强制 `APP_PROFILE=local` 前置守卫，使用最小权限角色 `app_login_edge`（`db: 'edge'`），仅在进程启动时读取一次 `.release-commit` 固化为 `APP_COMMIT`（非法/缺失则删除 `built.env.APP_COMMIT` 防止外部伪造）；
6. `infra/deploy/storefront-entry.mjs`：先执行 `runStorefrontBootGuard`，当存在合法 40 位 `APP_COMMIT` 时原子编译发布带 `commit:<sha>` 水印的 `storefront.local` 探针页，再启动 `startStorefrontServer`；
7. `infra/deploy/verify-storefront.sh` 与 `infra/deploy/verify-storefront-receipt.mjs`：经 Nginx 实测买家域匿名 `/_api/health` 与 `/api/health` 404、从页面实际提取唯一 `commit:<40位SHA>` 与磁盘同版摘要比对、确认后台域匿名 `401`、未知域边缘 `421`，并以严格五行回执契约 fail-closed；
8. `infra/deploy/README.md`：完整说明 `INIT_VERSION` 5 → 6 自动部署暂停窗口、2 步恢复与回滚办法；
9. `.eng/test-locks/b024-storefront-systemd-mount-tests.json` 与 `tools/accept/tests/b024-storefront-systemd-mount.test.mjs`（SHA-256 指纹核验与 3/3 实测通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：Nginx 80 端口采用三段式独立 `server` 块严格按 `Host` 分流：未知域 `default_server` 在边缘直接返回 `421`（无 `proxy_pass`、无 `waimao.htpasswd`）；后台域显式绑定 `__ADMIN_SERVER_NAMES__` 并保留 Basic Auth；买家域仅绑定 `__STOREFRONT_SERVER_NAMES__` 并仅转发 `127.0.0.1:3400`（绝不转发至 3100/3200/3300），同时 `verify-storefront.sh` 实测买家域访问 `/api/health` 必须返回 `404`。
- [x] **权限矩阵**：`run-storefront.mjs` 通过 `buildAppEnv` 指定 `db: 'edge'`（`app_login_edge` 最小权限登录角色），`tools/dev/app-env.mjs` 强制剔除 `DATABASE_OWNER_URL`、`PGPASSWORD` 与继承的 `DATABASE_URL`/`DB_ENTRY`；`server-init.sh` 的 `/etc/sudoers.d/waimao-deploy` 仅授权 `systemctl restart waimao-*` 与 `journalctl -u waimao-* *`；`deploy-init.yml` 仅允许 `github.actor == github.repository_owner` 且输入 `init` 触发。
- [x] **幂等性**：`server-init.sh` 可重复执行（Node 22、pnpm、`/etc/nginx/waimao.htpasswd`、`/srv/waimao/site-password.txt` 均跳过已存在项，systemd 单元与 Nginx 配置原子/覆盖更新后 `nginx -t && reload`）；`storefront-entry.mjs` 按 `boot-${appCommit}` 原子写入 `STOREFRONT_STATIC_ROOT`；`verify-storefront.sh` 使用 `mktemp -d` 并在 `trap EXIT` 清理。
- [x] **错误处理**：`run-storefront.mjs` 与 `run-admin.mjs` 在读取密钥前严格拒绝非 `local` 的 `APP_PROFILE`（B-017）；`verify-storefront.sh` 对 `401`（买家域误套认证）、`503`（pgEdge 断连）、缺失/不唯一 `commit:<sha>`、磁盘 SHA-256 不一致、后台丢失 `401`、未知域非 `421` 均失败关闭并退出非零；`verify-storefront-receipt.mjs` 严格校验五行格式与预期 40 位 SHA；`deploy.yml` 仅在 `steps.ssh.outputs.ready == 'true'` 时执行后续步骤并在 `always()` 清理私钥。
- [x] **敏感数据**：`run-storefront.mjs` / `run-admin.mjs` 在 `secrets.json` 解析失败时仅输出通用提示不泄漏原文；Nginx 三段式反代均清空 `Authorization ""`；买家域响应与未知域 `421` 响应均禁止 `Set-Cookie` 与 `WWW-Authenticate` 泄漏；`server-init.sh` 密码文件权限为 `0640 root:www-data` 与 `umask 077`；密钥扫描 0 命中。
- [x] **规格逐条对照**：完整覆盖 `B024-STOREFRONT-SYSTEMD-MOUNT` 与三段式 Nginx 分流契约——`INIT_VERSION=6`、五服务回环端口零冲突（3100/3200/3300/3400/4000）、`PartOf=waimao-admin.service` 级联重启、`Wants=` 拉起 `waimao-storefront.service`、运行版本经实际页面读回而非入参 SHA 替代、`deploy-init.yml` 透传 `DEPLOY_HOST`、以及 `README.md` 注明 `INIT_VERSION` 5 → 6 自动部署暂停窗口与恢复步骤。

## 三、发现清单

未发现阻断合并的高危（High）或中危（Medium）缺陷；记录 1 条非阻断信息性备注。

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| Info | `infra/deploy/run-storefront.mjs:54` / `tools/dev/app-env.mjs:39-40` | `buildAppEnv` 默认将 `SESSION_SECRET`、`FIELD_ENCRYPTION_KEY` 注入共享环境对象；高权库凭据（`DATABASE_OWNER_URL`、`PGPASSWORD`）已剥离，后续如需进一步收窄可单独开单。 | 读代码与 `tsx --test` 实测 | 非阻断（后续可选加固） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/b024-storefront-systemd-mount-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定测试实测：`pnpm exec tsx --test tools/accept/tests/b024-storefront-systemd-mount.test.mjs` → `tests 3, pass 3, fail 0`（1.84s）
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/DEPLOY-B024-STOREFRONT-MOUNT-cross-review.md` → `ok: true`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `扫了 6113 个文件，0 处疑似密钥`
