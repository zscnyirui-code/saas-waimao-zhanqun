# 测试服务器自动部署

PR 合并到 `main` 后，GitHub Actions 经 SSH 把代码同步到所有者的云主机并重启服务，组员不需要登录服务器。
这是一套**测试环境**（`APP_PROFILE=local`，外部系统全部走内置或沙盒适配器，走明文 HTTP Basic Auth）：**严禁存放真实商户数据或真实生产凭据**（仅用于合成数据验证；待按 `B-017` 裁定切换为 `staging` 并启用 HTTPS）。

> 状态：脚本在云端容器里只做过语法检查、后台构建与启动器试跑；**尚未在服务器上实际运行过**，首次初始化与部署的结果以 Actions 日志为准。

## 部署了什么

| 部件 | 怎么跑 | 监听 |
|---|---|---|
| PostgreSQL 18 + pgvector | systemd `waimao-stack`：`tools/dev/stack.mjs` 只起数据库并在启动时跑全部迁移；二进制由 `tools/dev/setup.sh --with-pg` 装在项目目录 `.tools/pg` | `127.0.0.1:54329`，状态页 `127.0.0.1:4000` |
| 商户后台 `apps/admin` | systemd `waimao-admin`：`infra/deploy/run-admin.mjs`（`next build` 后 `next start`） | `127.0.0.1:3100` |
| nginx | 80 端口转发到后台，要求访问密码（共用账号 `team`） | `0.0.0.0:80` |

`renderer`、`storefront-worker`、`parser` 目前没有可运行的入口，等有了再加。代码在 `/srv/waimao/app`，数据库与密钥在 `/srv/waimao/app/.data`（同步代码时不动它）。

## 流程

- `deploy-init`（`.github/workflows/deploy-init.yml`，绑定 `test-server-init` Environment 与独立 `DEPLOY_INIT_SSH_KEY`）：所有者手动运行一次，输入 `init`。执行 `server-init.sh`：装 Node 22、nginx、rsync，建目录、systemd 服务、最小权限 `/etc/sudoers.d/waimao-deploy`（仅允许 `systemctl restart waimao-*` 与 `journalctl`），生成后台访问密码。可重复运行。
- `deploy`（`.github/workflows/deploy.yml`，绑定只允许 `main` 分支的 `test-server` Environment 与 `DEPLOY_SSH_KEY`）：每次推送到 `main` 自动运行，也可手动运行。同步代码后执行 `deploy.sh`：核对预装 pnpm（禁止 `sudo npm`）、装依赖、构建后台、重启数据库服务（自动迁移）、重启后台、强校验 `/api/health` 返回 200 且 `ok:true` / `db:ok`（503 一律判失败）。注意：rsync 与 `next build` 会覆盖工作区与 `.next`，构建失败后需修复并重新合并部署。
- 没配密钥或服务器没初始化时，`deploy` 只给出提示，不算失败。

## 所有者要做的（各一次）

1. 在 GitHub Settings → Environments 建立只允许 `main` 分支部署的 `test-server` Environment，将日常部署私钥存入该 Environment secret `DEPLOY_SSH_KEY`；另建 `test-server-init` Environment（要求所有者手工审批）存放初始化私钥 `DEPLOY_INIT_SSH_KEY`（初始化完毕后可移除）。
2. 合并本目录所在的 PR 后，在 Actions 页面选 `deploy-init` → Run workflow，输入 `init`。
3. 再运行一次 `deploy`（或等下一次合并）。
4. 取后台访问密码（在自己电脑的终端里）：`ssh waimao cat /srv/waimao/site-password.txt`，然后用浏览器打开 `http://<服务器地址>/`。

服务器地址、登录用户、主机指纹写在两个流程文件的 `env` 里，服务器换了或重装了就设置仓库变量 `DEPLOY_HOST`、`DEPLOY_USER`、`DEPLOY_HOST_FINGERPRINT` 覆盖。

## 已知限制

- 访问走明文 HTTP 加基本认证，只适合测试；有域名后应换成 HTTPS。
- 每次部署都会跑迁移。迁移文件被改写（而不是追加）时部署会失败，要所有者决定是否重建测试库。
- 没有回滚：部署失败时修好后再合并一次。
- 健康检查严格要求 `/api/health` 返回 `200` 且 JSON 为 `ok:true`、`db:ok`；返回 `503` 或非预期内容一律判部署失败。
- GitHub 的机器出口地址不固定，服务器 22 端口要对公网开放；建议关闭 root 登录和密码登录，只留密钥。
- `.data/secrets.json` 不在任何备份里（见 `docs/SECURITY.md` 第 3 节）。

## 排查（在服务器上）

```bash
systemctl status waimao-stack waimao-admin nginx
journalctl -u waimao-admin -n 100 --no-pager
curl -s http://127.0.0.1:4000/health        # 数据库与迁移
curl -s http://127.0.0.1:3100/api/health    # 后台连库
cat /srv/waimao/app/.deployed-commit        # 当前部署的提交
```
