# 测试服务器自动部署

PR 合并到 `main` 后，GitHub Actions 经 SSH 把代码同步到所有者的云主机并重启服务，组员不需要登录服务器。
这是一套**测试环境**（`APP_PROFILE=local`，外部系统全部走内置或沙盒适配器，后台/官网/运营台走 HTTP Basic Auth）：**严禁存放真实商户数据或真实生产凭据**，仅用于合成数据验证。

各服务均使用生产构建/在线边缘模式（`NODE_ENV=production`），但测试服只允许 systemd 服务段显式指定的 `APP_PROFILE=local`。按 B-017，启动器在读密钥前拒绝未设、带空白或其他档位，不会把 `staging` 或 `production` 改成本机档位。预发须另行准备域名与 HTTPS，不能只改这个变量。

> 本版回执仅做了隔离环境验收。指定提交是否真正完成测试服部署，按下方命令核验，不以 Actions 列表里一个绿色图标为准。

## 部署了什么

| 部件 | 怎么跑 | 监听 |
|---|---|---|
| PostgreSQL 18 + pgvector | systemd `waimao-stack`：`tools/dev/stack.mjs` 只起数据库并在启动时跑全部迁移；二进制由 `tools/dev/setup.sh --with-pg` 装在项目目录 `.tools/pg` | `127.0.0.1:54329`，状态页 `127.0.0.1:4000` |
| 商户后台 `apps/admin` | systemd `waimao-admin`：`infra/deploy/run-admin.mjs`（`app_login_admin` 最小权限，`next build` 后 `next start`） | `127.0.0.1:3100`（`admin.residential-agent.com`） |
| 平台官网 `apps/www` | systemd `waimao-www`：`infra/deploy/run-www.mjs`（`next build` 后 `next start`，`PartOf=waimao-admin.service`） | `127.0.0.1:3200`（`residential-agent.com` / `www.residential-agent.com`） |
| 平台运营台 `apps/ops` | systemd `waimao-ops`：`infra/deploy/run-ops.mjs`（`next build` 后 `next start`，`PartOf=waimao-admin.service`） | `127.0.0.1:3300`（`ops.residential-agent.com`） |
| 买家站边缘服务 `apps/storefront-worker` | systemd `waimao-storefront`：`infra/deploy/run-storefront.mjs` → `storefront-entry.mjs`（`app_login_edge` 最小权限，托管 `/srv/waimao/storefront-static`，通过 `PartOf=waimao-admin.service` 随后台联动重启） | `127.0.0.1:3400`（`storefront.local` / `*.sites.neutral-host.test` / `storefront.residential-agent.com`） |
| nginx（80 三段式分流 + 443 多端反代） | 1) 后台域（服务器地址 `DEPLOY_HOST`、`127.0.0.1`、`localhost`、`admin.neutral-host.test`、`admin.local`）→ `127.0.0.1:3100`，要求 Basic Auth 访问密码（共用账号 `team`）；2) 买家域（`*.sites.neutral-host.test`、`*.site.local`、`*.preview.local`、`storefront.local`、`storefront.residential-agent.com`、`*.sites.residential-agent.com`）→ `127.0.0.1:3400`，显式 `auth_basic off` 免后台登录；3) 其余未配置未知域（`default_server`）→ 在 nginx 边缘直接返回 `421`，不进后台也不进买家应用；4) `residential-agent.com` 官网/后台/运营台反代（模板见 `infra/deploy/nginx-residential-agent.conf`；官网 `residential-agent.com`、`www.` 对公众开放 `auth_basic off`，运营台 `ops.` 仍由应用内访问密码网页 `/__access` 把关；商户后台 `admin.` 的登录与注册对公众开放，其余页面要求商户会话，验证码只发邮件；团队在 `/__access` 输入访问密码后才会在页面上看到验证码。`@platform/access-gate` 的密码取自 `/srv/waimao/site-password.txt`，由 `run-admin.mjs` / `run-ops.mjs` 注入 `ACCESS_GATE_PASSWORD`；发信用的 Resend 密钥写进服务器 `/srv/waimao/app/.data/secrets.json` 的 `resend_api_key`，不入库） | `0.0.0.0:80`（已签发 Certbot 证书的域名启用 `443`） |

### 域名接入与 HTTPS（`residential-agent.com`）
1. 在域名商处新增 `A` 记录：`@`、`www`、`admin`、`ops`、`storefront`（及按需 `*.sites`）指向测试服公网 IP。
2. 合并后在 GitHub Actions 运行一次 `deploy-init`（初始化版本 `6`，安装 `waimao-www`/`waimao-ops`/`waimao-storefront` 服务与 nginx 域名分流配置，保留已签发的 443 配置），再运行一次 `deploy`。
3. 在服务器上执行 Certbot 自动签发 HTTPS 证书：
   `sudo apt-get install -y certbot python3-certbot-nginx && sudo certbot --nginx -d residential-agent.com -d www.residential-agent.com -d admin.residential-agent.com -d ops.residential-agent.com`

4. 商户站点的公开地址是 `<商户标识>.residential-agent.com`（一级子域，由 `run-admin.mjs` 的 `PLATFORM_SITE_ROOT_DOMAIN` 决定）。Cloudflare 的边缘证书覆盖 `*.residential-agent.com`，只管一级，所以 `*.sites.` 和 `*.storefront.` 这类两级子域没有证书、打不开；不需要另买证书或加 DNS 记录。改过 nginx 域名后要重新运行一次 `deploy-init`。

`parser` 目前没有独立常驻入口，等有了再加。代码在 `/srv/waimao/app`，静态发布产物在 `/srv/waimao/storefront-static`，数据库与密钥在 `/srv/waimao/app/.data`（同步代码时不动它）。

## 商户自有域名的证书（所有者在服务器上做一次）

没做以下步骤时部署照常通过，定时任务不启用，后台如实显示域名还没有签发证书。

1. 在 DNS 服务商处为 `edge.residential-agent.com` 建一条 `A` 记录指向本服务器公网 IP，并设为 **DNS only**（Cloudflare 灰色云朵）。商户的 `CNAME` 指向它；走代理会被拒绝，HTTP-01 验证也过不了。
2. 放行服务器 80 和 443 端口。
3. 从审过的代码检出运行一次：`sudo bash infra/deploy/install-certificates.sh`（装 certbot、`/usr/local/sbin/waimao-cert`，并写入唯一一行 sudoers `/etc/sudoers.d/waimao-cert`：`deploy ALL=(root) NOPASSWD: /usr/local/sbin/waimao-cert`）。`infra/deploy/waimao-cert.cjs` 以后改了要重新运行。
4. 本机还没有 Let's Encrypt 账号时注册一次：`sudo certbot register --agree-tos -m <邮箱>`。
5. 以 `deploy` 用户启用定时任务（或再部署一次，`install-timers.sh` 会启用）：`bash /srv/waimao/app/infra/deploy/install-timers.sh`。
6. 核对：`systemctl --user start waimao-site-certificates.service && journalctl --user -u waimao-site-certificates -n 20`；续期由 certbot 自带的定时器完成，`sudo certbot renew --dry-run` 可试跑。

停用：`systemctl --user disable --now waimao-site-certificates.timer`，再删除 `/etc/sudoers.d/waimao-cert` 与 `/usr/local/sbin/waimao-cert`。已签发域名的 nginx 配置是 `/etc/nginx/conf.d/waimao-cert-<域名>.conf`。

## 流程

- `deploy-init`（`.github/workflows/deploy-init.yml`，绑定 `test-server-init` Environment 与独立 `DEPLOY_INIT_SSH_KEY`）：所有者手动运行一次，输入 `init`。执行 `server-init.sh`：装 Node 22、nginx、rsync，建目录（含 `/srv/waimao/storefront-static`）、systemd 服务（`waimao-stack`、`waimao-admin`、`waimao-www`、`waimao-ops`、`waimao-storefront`）、三段式 nginx 域名分流与 `residential-agent.com` 多端反代、最小权限 `/etc/sudoers.d/waimao-deploy`（仅允许 `systemctl restart waimao-*` 与 `journalctl -u waimao-* *`），生成后台访问密码。可重复运行。
- `deploy`（`.github/workflows/deploy.yml`，绑定只允许 `main` 分支的 `test-server` Environment 与 `DEPLOY_SSH_KEY`）：每次推送到 `main` 自动运行，也可手动运行。同步代码与 `.release-commit` 后执行 `deploy.sh`（构建后台/官网/运营台、跑迁移、重启 `waimao-admin` 并经 `PartOf` 级联重启 `waimao-www`/`waimao-ops`/`waimao-storefront`、校验后台 `/api/health` 与后台匿名 `401`），随后执行 `verify-storefront.sh`（经 nginx 实测测试买家域免后台登录访问 `/_api/health` 与同版页面 SHA-256、从页面响应实际提取进程启动时写入的运行版本 `commit:<sha>` 与 `$GITHUB_SHA` 核对一致、确认后台域匿名仍为 `401`、未知域在边缘返回 `421`）。注意：rsync 会覆盖工作区；`deploy.sh` 把三个应用建到各自的 `.next.build`，迁移通过后、重启前换成 `.next`；构建或迁移失败时旧版照常运行，修复后重新合并部署。
- 非主线的手动触发、未配密钥、服务器未初始化或初始化版本不符时，`deploy` 明确报“未部署”并失败，不发布新标记。失败后也会执行密钥清理。

## `INIT_VERSION` 提升（5 → 6）的自动部署暂停窗口、恢复与回滚

- **自动部署暂停窗口**：初始化版本 `6` 在 V5（`admin:3100` + `www:3200` + `ops:3300`）基础上新增了 `waimao-storefront.service`（`127.0.0.1:3400`）、`/srv/waimao/storefront-static` 与三段式 nginx 域名分流。在挂载 PR 合入 `main` 后、运行一次 `deploy-init` 之前，服务器上的 `/srv/waimao/.initialized` 仍为 `5`，`ci-ssh-setup.sh` 检测到 `have(5) != want(6)` 会输出 `ready=false`，普通 `deploy` 自动运行会在同步代码前显式停在“部署前提不满足”（不会改动测试服现有运行中的 V5 服务或 `.deployed-commit`，也不会影响 PR 门禁 `agents-ci` / `agents-policy`）。
- **恢复办法（2 步）**：
  1. 在 GitHub Actions 运行 `deploy-init`（分支 `main`，输入框填 `init`），将测试服升级到 `INIT_VERSION=6`；
  2. 在 GitHub Actions 运行 `deploy` 对 `main` 手动触发一次部署（或等下一个 PR 合入自动触发），双回执（`verifyServerReceipt` + `verifyStorefrontReceipt`）与运行版本核验通过后，日常自动部署即恢复正常。
- **回滚办法**：若需回退买家站挂载，在主线回滚该挂载提交（恢复 `INIT_VERSION=5`），重跑一次 `deploy-init`（填 `init`）并在服务器执行 `sudo systemctl disable --now waimao-storefront.service` 即可回到 V5 状态。

## 核对指定提交的部署回执

在已具备仓库 Actions 读取权限的环境运行（依赖 Node.js 与 GitHub CLI，不需要登录服务器）：

```bash
node infra/deploy/check-deploy-run.mjs --sha <完整的40位小写提交SHA> [--run <运行编号>] [--repo <owner/name>]
```

不指定 `--run` 时只取该 SHA 在 `main` 上最新的 `deploy.yml` 运行；排队中或失败不回退到较早的绿灯。指定编号也只认可同一仓库、工作流、分支和提交的推送或手动运行。只核对当前尝试中唯一的 `deploy` 作业，要求 SSH 准备、同步及远端部署步骤都成功。

同步时排除 `.deployed-commit`。服务端 `deploy.sh` 接收候选 SHA；构建与迁移完成、后台 `/api/health` 返回 HTTP 200 且 `ok:true`、`db:ok`、nginx 匿名访问后台域返回 401 后，才原子替换标记并核对读回结果。回执只包含迁移版本、健康摘要、匿名检查状态和完整 SHA。脚本核验通过退出 0；运行被跳过、日志缺失或重复、提交不符及 API 不可用等均非零退出。

回执证明**该次运行**通过上述检查，不代表当前在线版本。标记记录最近通过服务端检查的提交；标记更新后连接中断仍可能导致回执缺失。保留旧标记不是保留旧文件，也不是自动回滚。

## 所有者要做的（首次配置或初始化版本升级）

初始化版本 `6` 新增买家站边缘服务（`127.0.0.1:3400`）与三段式 nginx 域名分流。旧主机（版本 3、4 或 5）须先按第 2 步重新运行 `deploy-init`，再运行 `deploy`；版本不符时不会同步代码。

1. 在 GitHub Settings → Environments 建立只允许 `main` 分支部署的 `test-server` Environment，将日常部署私钥存入该 Environment secret `DEPLOY_SSH_KEY`；另建 `test-server-init` Environment 存放初始化私钥 `DEPLOY_INIT_SSH_KEY`。
2. 核对服务器已预装符合 `package.json` 的 pnpm，确认初始化与日常部署权限隔离、已有数据库能按顺序前滚；在 Actions 页面选 `deploy-init` → Run workflow，输入 `init`。
3. 再运行一次 `deploy`（或等下一次合并）。
4. 取后台访问密码（在自己电脑的终端里）：`ssh waimao cat /srv/waimao/site-password.txt`，然后用浏览器打开 `https://admin.residential-agent.com/` 或 `http://<服务器地址>/`（后台/官网/运营台受 Basic Auth 保护；买家域名按 Host 分流直达 `127.0.0.1:3400`，不套后台登录）。

服务器地址、登录用户、主机指纹写在两个流程文件的 `env` 里，服务器换了或重装了就设置仓库变量 `DEPLOY_HOST`、`DEPLOY_USER`、`DEPLOY_HOST_FINGERPRINT` 覆盖。

## 询盘表单的人机验证（Turnstile）

`.data/secrets.json` 里的 `turnstile_site_key` 写进买家页面，`turnstile_secret_key` 供买家站和官网邀请码页向 Cloudflare 核验。大写的 `TURNSTILE_SITE_KEY`、`TURNSTILE_SECRET_KEY`（以及 `NEXT_PUBLIC_TURNSTILE_SITE_KEY`、`turnstile_secret`）同样认。启动脚本不读 `.env` 文件，也不从 GitHub Actions 的 secrets 下发。填好后重启 `waimao-admin.service`（官网与买家站随之重启）；`journalctl -u waimao-storefront | grep Turnstile` 只列出读到的名字，缺一半时会写明缺哪个。此前发布的站点不用重新发布，买家站出页面时会给询盘表单补上验证组件。

## 备份与恢复

`deploy.sh` 装一个每日定时任务（`waimao-backup.timer`，18:47 UTC，deploy 用户级 systemd），运行 `backup.sh`：导出数据库、打包 `/srv/waimao/storefront-static`，默认在 `/srv/waimao/backups` 保留最近 7 份。设置写在 `/srv/waimao/backup.env`：`BACKUP_KEEP`、`BACKUP_DIR`、`BACKUP_REMOTE`（rsync 目标；**不设的话备份只在本机这块盘上**，远端的旧备份要自己清理）。`.data/secrets.json` 不进备份，须离线另存。

恢复：放回原来的 `secrets.json` 并部署一次，停掉应用服务，然后 `bash infra/deploy/restore.sh /srv/waimao/backups/<时间>`；库里已有商户时加 `--replace`（整库换掉）。

## 第一位平台员工

空库上在服务器仓库根目录跑一次：`APP_PROFILE=local node infra/deploy/create-first-staff.ts <邮箱> <姓名>`，把打印的 `otpauth://` 行加进验证器应用（只显示一次）。库里已有员工时拒绝。验证器密钥用从 `secrets.json` 的 `session_secret` 派生的钥匙加密：请保留 `.data/secrets.json` 的离线副本，不要单独更换 `session_secret`；文件丢失或该值改变后，员工登录会被告知“未绑定验证器”，本脚本也不会重新绑定。

## 已知限制

- 测试买家域默认走 HTTP（模拟公开买家访问），`residential-agent.com` 三端启用 Certbot HTTPS；测试环境严禁存放真实商户数据。
- 每次部署都会跑迁移。已应用文件缺失、改写或补入低号迁移都会阻断前滚。应先核对保留库迁移清单和哈希，不能用空库安装证明升级成功。
- 没有代码与数据库回滚（构建或迁移失败时保留上一版构建产物）：部署失败时修好后再合并一次。
- 健康检查严格要求后台 `/api/health` 与买家站 `/_api/health` 均返回 `200` 且 JSON 为 `ok:true`、`db:ok`，同时从买家域页面实测读回运行版本；返回 `503` 或版本不符一律判部署失败。
- GitHub 的机器出口地址不固定，服务器 22 端口要对公网开放；建议关闭 root 登录和密码登录，只留密钥。
- `.data/secrets.json` 不在任何备份里（见 `docs/SECURITY.md` 第 3 节）。

## 排查（在服务器上）

```bash
systemctl status waimao-stack waimao-admin waimao-www waimao-ops waimao-storefront nginx
journalctl -u waimao-admin -u waimao-www -u waimao-ops -u waimao-storefront -n 100 --no-pager
curl -s http://127.0.0.1:4000/health                                    # 数据库与迁移
curl -s http://127.0.0.1:3100/api/health                                # 后台连库
curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3200/         # 平台官网
curl -s http://127.0.0.1:3300/api/health                                # 平台运营台
curl -s -H 'Host: storefront.local' http://127.0.0.1/_api/health        # 经 nginx 测试买家域连库（直达 3400）
curl -s -o /dev/null -w '%{http_code}\n' -H 'Host: unknown.invalid' http://127.0.0.1/ # 未知域应为 421
cat /srv/waimao/app/.deployed-commit                                    # 最近通过服务端检查的提交
```

## 发布法律文本版本

法律文本和版本号都在 `apps/www/src/components/messages/{en,zh-CN}.json` 的 `pages.legal.docs`。部署完成后在服务器上以 `deploy` 用户运行一次 `cd /srv/waimao/app && node infra/deploy/publish-legal-versions.mjs`，把四份文档（条款、隐私、DPA、AUP）的版本登记进数据库；没登记前注册返回 `legal_versions_unavailable`。可重复运行；改了文本要同时改版本号再运行。

## Upload virus scan (ClamAV)

`deploy.sh` runs `install-clamav.sh` as the `deploy` user (no root: deploy has no apt rights). It unpacks the official ClamAV package into `.tools/clamav` and runs `waimao-clamd` and `waimao-freshclam` as user units; clamd listens only on a unix socket. It is skipped with a warning (the deploy still succeeds) below 3.5 GB of memory. While no scanner answers, uploads are accepted and stay "not virus-scanned". Check on the server:

```bash
systemctl --user status waimao-clamd waimao-freshclam
journalctl --user -u waimao-clamd -u waimao-freshclam -n 50 --no-pager
```

## Timers that wait for their application code

`install-timers.sh` also installs `waimao-scheduled-publish.timer` (every minute), `waimao-kyb-retention.timer` (daily deletion of expired business verification files; periods come from `kyb_file_retention_days` in `.data/secrets.json`, for example `{"default": 1825}`) and, once the certificate helper is installed, `waimao-site-certificates.timer`. A unit whose script is not in the checkout is skipped by systemd.
