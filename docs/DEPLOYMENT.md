# 运行与部署

本文件分两部分：**本机怎么跑**（已验证，每一步都实际做过），和**生产怎么部署**（目标形态，来自方案 §4.3 与 J4；本机没有云账号和容器运行时，**没有验证过**，不要当成操作手册照做）。

## 1. 本机（已验证）

### 1.1 前提

| 需要 | 说明 |
|---|---|
| macOS（Apple 芯片），Node.js 22.12 及以上，pnpm 11 | 见 `docs/ENVIRONMENT.md` 的实测环境 |
| 项目内的工具链 `.tools/` | PostgreSQL 18.7 加 pgvector，经 micromamba 装在项目目录里。没有就按 `environment-recovery` 技能重装 |
| 不需要 | Docker、Homebrew、管理员权限、任何系统级安装 |

### 1.2 启动

本机的全部服务由一个监管进程托管：`tools/dev/stack.mjs`。它经 Claude Desktop 的 Preview 通道启动（`.claude/launch.json` 里名为 `stack` 的配置），因为 Bash 沙盒里不能监听端口，PostgreSQL 也拿不到共享内存。

启动后它依次做：

1. 读 `.data/secrets.json`（首次启动自动生成本机用的口令与密钥，权限 0600）。
2. 启动 PostgreSQL（只监听 `127.0.0.1:54329`；首次启动先初始化 `.data/pg`）。
3. 建库所有者 `app_owner`（不是超级用户）、数据库 `platform`、pgvector 扩展。
4. 以 `app_owner` 跑全部迁移，并给各登录角色设口令（发给数据库的是 SCRAM 摘要）。
5. 按 `tools/dev/stack.config.json` 启动各应用，每个应用拿到自己那类进程的数据库连接串。
6. 每 5 秒把状态写到 `.eng/runtime/services.json`；状态页在 `http://localhost:4000`（只读，没有任何写操作接口）。

子进程崩溃会自动重启，最多 5 次。停止时先停应用，再让 PostgreSQL 正常关闭。

### 1.3 常用操作

```bash
node tools/eng/cli.mjs recover                              # 看服务心跳、迁移版本、状态是否一致
node tools/dev/with-db-env.mjs --real -- <命令>             # 带上本机数据库的连接信息执行一条命令（需脱离沙盒）
node tools/dev/db-reset.mjs --yes-drop-local-dev-db         # 重建本机开发库（需脱离沙盒）
node tools/dev/db-backup.mjs dump --out <文件>              # 导出（需脱离沙盒）
node tools/dev/db-backup.mjs verify-restore <导出文件>      # 恢复到临时库逐表核对后删除（需脱离沙盒）
node tools/eng/cli.mjs backup create                        # 整个项目的本地版本化备份（代码、工程状态、数据库导出）
```

### 1.4 档位

`APP_PROFILE=local`：九个开源系统的能力由内置实现承担（方案自己给出的退路），需要外部账号的服务用沙盒假实现——确定性的、界面和数据里都有标记的假实现，**不算真实集成**。见 `docs/ADR/0003`。

### 1.5 已经实际验证过的

| 事项 | 结果 |
|---|---|
| 全新数据目录上从零初始化、建角色、跑迁移 | 通过 |
| 数据库进程被强杀后自动重启，数据完好 | 通过（一次演练） |
| 数据库导出后恢复到临时库，逐表行数、策略数、触发器数、强制行级安全的表数一致 | 通过 |
| 项目备份后在别处恢复，工程状态校验通过、Git 历史与标签完整 | 通过 |
| 数据层测试在真实 PostgreSQL 18.7 上 | 通过 |

## 2. 生产（目标形态，未验证）

以下来自方案，写在这里是为了让代码结构朝它对齐；每一项在真正做之前都要重新核对。

| 事项 | 目标 | 现状 |
|---|---|---|
| 区域 | 新加坡：应用、数据库、私有存储、自托管的开源系统同一个私有网络 | 没有云账号（`BLOCKERS.md`） |
| 应用 | 托管容器；不自建 Kubernetes；不拆微服务 | 未开始 |
| 数据库 | 托管 PostgreSQL 16 及以上，开启时间点恢复，每日快照复制到第二个区域；目标最多丢 5 分钟数据、4 小时内恢复 | 未开始 |
| 边缘 | Cloudflare：域名解析与证书、站点路由 Worker、静态快照存储、键值存储、人机验证、自定义域名 | 没有账号 |
| 九个自托管开源系统 | Logto、LiteLLM、Lago、Novu、Chatwoot、Trigger.dev、Umami、Langfuse、Hyperswitch：镜像按摘要锁定，出网白名单，每个系统只拿到自己的密钥 | 本机无法拉起（没有容器运行时，内存也不够），见 `docs/ADR/0003` 与 `BLOCKERS.md` |
| 域名 | 官网、后台、登录页、运营台、回调接口、发信子域各用各的；买家站点用另外注册的中性域名并登记公共后缀 | 没有域名 |
| 数据库身份 | 迁移用不带超级权限的所有者；每类进程一个登录角色；`app_login`（全功能）不设口令：`APP_PROFILE` 不是 `local` 时迁移脚本拒绝给它设口令，并执行 `ALTER ROLE app_login NOLOGIN` | 机制已实现并在本机验证 |
| 托管数据库的角色 | 若三个行级安全角色与登录角色由平台预先建好（不是由 `app_owner` 的迁移创建），必须先给 `app_owner` 授予这些角色的 ADMIN 选项，否则 0004 的授权会报 permission denied；数据库建议由 `app_owner` 拥有 | 本机按全新集群验证；托管库未验证 |
| 连接池 | 应用进程的池上限 `PG_POOL_MAX` 不小于 2（迁移器持锁时独占一条连接） | — |
| 发布 | 每个合并请求一套预览环境；先预发再生产；失败自动回滚 | 未开始 |
| 上线前 | 渗透测试；兼职评审逐行看钱包、隔离、守卫（方案决策 56） | 要所有者安排 |

**生产部署、真实域名与证书、真实的第三方账号，都要所有者批准后才做**（`CLAUDE.md` 第 7 节）。

## 3. 环境变量

模板见 `.env.example`。要点：

- `DATABASE_URL`（应用登录角色）与 `DATABASE_OWNER_URL`（迁移）是两个身份，不混用；应用启动时会核对。
- 没有填密钥的模型端点和外部服务不会被启用；`local` 档位用沙盒假实现。
- `production` 档位下沙盒假实现拒绝启动。（随适配器实现，FRZ-06）
