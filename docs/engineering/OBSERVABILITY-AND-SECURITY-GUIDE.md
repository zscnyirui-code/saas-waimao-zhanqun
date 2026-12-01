# 可观测性、备份演练与安全工程手册（M-I6 · I6-01 至 I6-11）

本手册对应模块规格 [I6 可观测性、备份与安全工程](../spec/modules/I6-可观测性-备份与安全工程.md)、数据库迁移 `packages/db/migrations/0940_i6_drill_record.sql`、应急手册目录 [runbooks/](runbooks/README.md) 以及实现包 `@platform/growth-ops`。

## 1. 结构化脱敏日志、SLO 与告警分级（I6-01 / I6-02 / I6-03）
- **日志与追踪（I6-01）**：每条结构化日志绑定 `tenantId`、`requestId`、`traceId`，落盘与上报前由 `redactSensitivePayload` 自动递归脱敏邮箱、手机号、令牌、密钥、Cookie 与疑似卡号。
- **服务目标（I6-02）**：买家站点可用性 `>= 99.9%`、询盘入库成功率 `>= 99.95%`、站点发布成功率 `>= 99.0%`、后台接口 P95 `<= 500ms`。
- **告警分级（I6-03）**：严格仅对 `BUYER_SITE_MASS_OUTAGE`（买家站点大面积不可用）、`INQUIRY_LOSS`（询盘丢失）、`PAYMENT_WEBHOOK_BACKLOG`（支付回调积压）、`SUSPECTED_DATA_BREACH`（疑似数据泄露）四类触发 24×7 夜间寻呼，其余全部进入工作时间运维队列。

## 2. 备份恢复与泄露响应演练账本（I6-04）
- 时间点恢复（PITR）保留不少于 7 天，每日快照跨区域存储；
- 每季度备份恢复演练与每半年泄露响应演练均经 `recordBackupRestoreDrill` / `recordBreachResponseDrill` 写入只增不改平台表 `drill_record`，由数据库自动计算 `duration` 用时，通过的恢复演练必须完成数据行数与校验和核对（`data_verified = true`），并同步记录 `audit_log`。

## 3. 信封加密、应用安全基线与应急响应（I6-05..I6-11）
- **信封加密与轮换（I6-05）**：高敏凭据采用 `AES-256-GCM` 每字段独立 DEK + 主密钥 KEK 包裹，并将 `tenantId:fieldName` 绑定为 GCM `AAD` 阻断跨租户密文移植；支持主密钥无停机轮换与密文重包裹（`rewrapCiphertext`）。
- **SSRF 与沙箱基线（I6-06）**：外部抓取与 Webhook 地址经 `assertSafePublicWebhookOrFetchUrl` 做协议校验及 DNS 解析后全量 IP 二次复核，阻断一切环回、私网、链路本地与云元数据（`169.254.169.254`）地址；上传文件经沙箱魔数、扩展名与恶意脚本检测。
- **供应链、披露与手册（I6-07..11）**：CI 统一执行 `dep-audit`、`license-gate`、`secret-scan`；对外通过 `/.well-known/security.txt` 发布安全联系方式；五类故障按 [runbooks/](runbooks/README.md) 标准步骤处置（R2 收款上线前补充外部独立渗透测试 `I6-09`）。
