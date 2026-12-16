# 测试服务器自动部署

PR 合并到 `main` 后，GitHub Actions 经 SSH 把代码同步到所有者的云主机并重启服务，组员不需要登录服务器。
这是一套**测试环境**（`APP_PROFILE=local`，外部系统全部走内置或沙盒适配器，走明文 HTTP Basic Auth）：**严禁存放真实商户数据或真实生产凭据**，仅用于合成数据验证。

后台使用生产构建（`NODE_ENV=production`），但测试服只允许 `waimao-admin.service` 显式指定的 `APP_PROFILE=local`。按 B-017，启动器在读密钥前拒绝未设、带空白或其他档位，不会把 `staging` 或 `production` 改成本机档位。预发须另行准备域名与 HTTPS，不能只改这个变量。

> 本版回执仅做了隔离环境验收。指定提交是否真正完成测试服部署，按下方命令核验，不以 Actions 列表里一个绿色图标为准。

## 部署了什么

| 部件 | 怎么跑 | 监听 |
|---|---|---|
| PostgreSQL 18 + pgvector | systemd `waimao-stack`：`tools/dev/stack.mjs` 只起数据库并在启动时跑全部迁移；二进制由 `tools/dev/setup.sh --with-pg` 装在项目目录 `.tools/pg` | `127.0.0.1:54329`，状态页 `127.0.0.1:4000` |
| 商户后台 `apps/admin` | systemd `waimao-admin`：`infra/deploy/run-admin.mjs`（`next build` 后 `next start`） | `127.0.0.1:3100`（`admin.residential-agent.com`） |
| 平台官网 `apps/www` | systemd `waimao-www`：`infra/deploy/run-www.mjs`（`next build` 后 `next start`） | `127.0.0.1:3200`（`residential-agent.com` / `www.residential-agent.com`） |
| 平台运营台 `apps/ops` | systemd `waimao-ops`：`infra/deploy/run-ops.mjs`（`next build` 后 `next start`） | `127.0.0.1:3300`（`ops.residential-agent.com`） |
| nginx | 保留 80 默认块（供 `127.0.0.1` 匿名 401 检查）+ `residential-agent.com` 三端反代（模板见 `infra/deploy/nginx-residential-agent.conf`，要求访问密码 `team`） | `0.0.0.0:80`（签发 Certbot 证书后启用 443） |

### 域名接入与 HTTPS（`residential-agent.com`）
1. 在域名商处新增 `A` 记录：`@`、`www`、`admin`、`ops` 指向测试服公网 IP。
2. 合并后在 GitHub Actions 运行一次 `deploy-init`（初始化版本 5，安装 `waimao-www`/`waimao-ops` 服务与 nginx 域名配置，不会覆盖已签发的 443 配置），再运行一次 `deploy`。
3. 在服务器上执行一次 Certbot 自动签发 HTTPS 证书：
   `sudo apt-get install -y certbot python3-certbot-nginx && sudo certbot --nginx -d residential-agent.com -d www.residential-agent.com -d admin.residential-agent.com -d ops.residential-agent.com`

`renderer`、`storefront-worker`、`parser` 目前没有可运行的入口，等有了再加。代码在 `/srv/waimao/app`，数据库与密钥在 `/srv/waimao/app/.data`（同步代码时不动它）。

## 流程

- `deploy-init`（`.github/workflows/deploy-init.yml`，绑定 `test-server-init` Environment 与独立 `DEPLOY_INIT_SSH_KEY`）：所有者手动运行一次，输入 `init`。执行 `server-init.sh`：装 Node 22、nginx、rsync，建目录、systemd 服务、最小权限 `/etc/sudoers.d/waimao-deploy`（仅允许 `systemctl restart waimao-*` 与 `journalctl`），生成后台访问密码。可重复运行。
- `deploy`（`.github/workflows/deploy.yml`，绑定只允许 `main` 分支的 `test-server` Environment 与 `DEPLOY_SSH_KEY`）：每次推送到 `main` 自动运行，也可手动运行。同步代码后执行 `deploy.sh`：核对预装 pnpm（禁止 `sudo npm`）、装依赖、构建后台、重启数据库服务（自动迁移）、重启后台、强校验 `/api/health` 返回 200 且 `ok:true` / `db:ok`（503 一律判失败）。注意：rsync 与 `next build` 会覆盖工作区与 `.next`，构建失败后需修复并重新合并部署。
- 非主线的手动触发、未配密钥、服务器未初始化或初始化版本不符时，`deploy` 明确报“未部署”并失败，不发布新标记。失败后也会执行密钥清理。

## 核对指定提交的部署回执

在已具备仓库 Actions 读取权限的环境运行（依赖 Node.js 与 GitHub CLI，不需要登录服务器）：

```bash
node infra/deploy/check-deploy-run.mjs --sha <完整的40位小写提交SHA> [--run <运行编号>] [--repo <owner/name>]
```

不指定 `--run` 时只取该 SHA 在 `main` 上最新的 `deploy.yml` 运行；排队中或失败不回退到较早的绿灯。指定编号也只认可同一仓库、工作流、分支和提交的推送或手动运行。只核对当前尝试中唯一的 `deploy` 作业，要求 SSH 准备、同步及远端部署步骤都成功。

同步时排除 `.deployed-commit`。服务端 `deploy.sh` 接收候选 SHA；构建与迁移完成、后台 `/api/health` 返回 HTTP 200 且 `ok:true`、`db:ok`、nginx 匿名访问返回 401 后，才原子替换标记并核对读回结果。回执只包含迁移版本、健康摘要、匿名检查状态和完整 SHA。脚本核验通过退出 0；运行被跳过、日志缺失或重复、提交不符及 API 不可用等均非零退出。

回执证明**该次运行**通过上述检查，不代表当前在线版本。标记记录最近通过服务端检查的提交；标记更新后连接中断仍可能导致回执缺失。保留旧标记不是保留旧文件，也不是自动回滚。

## 所有者要做的（首次配置或初始化版本升级）

初始化版本 4 新增后台服务的显式档位。旧主机（包括版本 3）须先按第 2 步重新运行 `deploy-init`，再运行 `deploy`；版本不符时不会同步代码。

1. 在 GitHub Settings → Environments 建立只允许 `main` 分支部署的 `test-server` Environment，将日常部署私钥存入该 Environment secret `DEPLOY_SSH_KEY`；另建 `test-server-init` Environment（要求所有者手工审批）存放初始化私钥 `DEPLOY_INIT_SSH_KEY`（初始化完毕后可移除）。
2. 核对服务器已预装符合 `package.json` 的 pnpm，确认初始化与日常部署权限隔离、已有数据库能按顺序前滚；在 Actions 页面选 `deploy-init` → Run workflow，输入 `init`。
3. 再运行一次 `deploy`（或等下一次合并）。
4. 取后台访问密码（在自己电脑的终端里）：`ssh waimao cat /srv/waimao/site-password.txt`，然后用浏览器打开 `http://<服务器地址>/`。

服务器地址、登录用户、主机指纹写在两个流程文件的 `env` 里，服务器换了或重装了就设置仓库变量 `DEPLOY_HOST`、`DEPLOY_USER`、`DEPLOY_HOST_FINGERPRINT` 覆盖。

## 已知限制

- 访问走明文 HTTP 加基本认证，只适合测试；有域名后应换成 HTTPS。
- 每次部署都会跑迁移。已应用文件缺失、改写或补入低号迁移都会阻断前滚。应先核对保留库迁移清单和哈希，不能用空库安装证明升级成功。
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
cat /srv/waimao/app/.deployed-commit        # 最近通过服务端检查的提交
```
