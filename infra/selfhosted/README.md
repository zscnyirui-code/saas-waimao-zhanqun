# 自托管 R1 九大有状态开源系统治理清单（J5 / FRZ-07）

本目录保存平台在 `APP_PROFILE=production`（及预发环境）部署的 9 个 R1 有状态自托管开源系统静态治理基线与加固编排文件：

1. **logto** (`MPL-2.0`) — 统一认证与多租户组织映射，退路：`@platform/adapters/builtin-auth`
2. **litellm** (`MIT`) — 统一模型网关与多模型路由（构建排除 `enterprise` 目录），退路：`@platform/ai-gateway/builtin-router`
3. **lago** (`AGPL-3.0-only`) — 租户钱包计量与按量计费（仅经网络接口边界调用），退路：`@platform/adapters/builtin-wallet-ledger`
4. **novu** (`MIT`) — 跨渠道通知编排，退路：`@platform/adapters/builtin-mail-sms`
5. **chatwoot** (`MIT`) — 多渠道买家客服收件箱（构建排除 `enterprise` 目录），退路：`@platform/adapters/builtin-inbox`
6. **trigger_dev** (`Apache-2.0`) — 长时持久化工作流执行，退路：`@platform/workflows/builtin-executor`
7. **umami** (`MIT`) — 无 Cookie 买家访问统计，退路：`@platform/analytics/builtin-events`
8. **langfuse** (`MIT`) — 脱敏后模型调用追踪与离线评估，退路：`@platform/ai-gateway/builtin-telemetry`
9. **hyperswitch** (`Apache-2.0`) — 托管收款路由编排（严禁接触卡号），退路：`@platform/adapters/builtin-payment`

## 核心治理红线（J5-01..15）

- **镜像摘要锁定（J5-05）**：所有镜像必须使用 `@sha256:<64位十六进制摘要>`，严禁使用 `:latest` 或裸版本标签，且发布满 14 天并无未修复高危通告。
- **专有目录排除（J5-04）**：`litellm` 与 `chatwoot` 显式排除上游专有 `enterprise` 目录。
- **出网白名单（J5-06）**：禁止 `*`、`*.domain` 或 `0.0.0.0/0`，无外网需求的服务仅挂载内部隔离网络 `selfhosted_internal`。
- **密钥最小化隔离（J5-07）**：模型供应商凭证引用仅允许挂载到 `litellm`，所有密钥在编排文件中均以 Docker Compose 外部 `secrets` 引用名声明，绝不写入明文。
- **统一备份与退出（J5-10 / J5-14）**：全量纳入统一备份策略，并可随时通过 `@platform/oss-governance` 生成 CycloneDX 1.5 SBOM 审计。

## 文件说明

- [selfhosted-stack.json](./selfhosted-stack.json)：9 个自托管系统的权威声明清单（供 `@platform/oss-governance` 加载与审计，全部锁定上游官方真实可解析 OCI `@sha256` 摘要）。
- [docker-compose.selfhosted.yml](./docker-compose.selfhosted.yml)：由 `renderSelfHostedComposeYaml()` 导出的容器加固 Compose 定义（启用 `read_only: true`、`cap_drop: [ALL]`、`no-new-privileges:true`）。
- [verification-report.json](./verification-report.json)：在 31 GiB Linux 云主机（`Docker 29.10.1` + `Compose v5.8.1`）上拉起全部 9 个 `@sha256` 容器并执行“建租户 A/B → 做业务动作 → 按租户删除并核验零残留且对照租户 B 零受影响”的脱敏实测报告（`FRZ-07`）。
- [verify-stack.sh](./verify-stack.sh) 与 [drill-selfhosted.mjs](../../tools/accept/drill-selfhosted.mjs)：一键拉起复跑脚本与离线/在线双向验收器。

## 真实容器启动适配要点（实测沉淀）

1. **Logto (`1.22.0`)**：内置管理凭证应用 `m-default` 位于 `admin` 租户（端口 `3002`），需将容器内 `ENDPOINT` 与 `ADMIN_ENDPOINT` 分别对齐至 `3001`/`3002`，先向 `:3002/oidc/token` 申请 `https://default.logto.app/api` 的 M2M Token，再调 `:3001/api/organizations`。
2. **Langfuse (`2.90.0`)**：默认入口脚本会尝试连接 ClickHouse；纯 PostgreSQL 档位需先运行 `prisma migrate deploy --schema=./packages/shared/prisma/schema.prisma`，再设 `LANGFUSE_AUTO_POSTGRES_MIGRATION_DISABLED=true` 启动，租户级联删除后同步清理 Redis API Key 缓存。
3. **Chatwoot (`3.15.0`)**：官方镜像默认 `Cmd` 为 `["irb"]`，Web 服务需显式指定 `bundle exec rails s -p 3000 -b 0.0.0.0`，并通过 `PlatformApp` 令牌调用 `/platform/api/v1/accounts` 管理租户账户。
4. **Hyperswitch (`1.110.0`)**：官方 `v1.110.0` 路由镜像默认编译开启 `keymanager_create` 与 `keymanager_mtls`；上游模板 `docker_compose.toml` 中存在货币枚举笔误（`NOR` 需修正为 `NOK`），且需挂载本地 mTLS KeyManager sidecar 响应 `/key/transfer`（设 `key_manager.enabled = false` 后数据加解密仍由本地 `master_key` 完成）。
