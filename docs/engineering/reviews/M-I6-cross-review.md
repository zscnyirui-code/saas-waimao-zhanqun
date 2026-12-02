# 交叉评审报告：M-I6 · 可观测性、演练账本真库与安全工程

- 任务编号：`M-I6`
- 实现作者（actor）：`gemini`
- 评审作者（actor）：`claude`
- 评审结论：`CHANGES_REQUESTED`（5 条中级、5 条低级发现）

评审范围：提交 `838aac2`（CP-000228：`packages/growth-ops/src/i6-security-observability.ts`、`packages/growth-ops/tests/m-i6-security-observability.test.ts`、i18n）；前序 `2fcd4c8`（`packages/db/migrations/0940_i6_drill_record.sql`）、`d6a116b`（`docs/engineering/runbooks/01..05`）。证据 TR-000147。反例用独立脚本复现，未改项目文件。以下行号无前缀者均指 `i6-security-observability.ts`。

## 1. 租户隔离

- 通过。`drill_record` 是平台表，按设计不带 tenant_id，经 `app_secure_platform_table` 开 ENABLE + FORCE RLS，只授权 app_platform（`0005` 第 38-52 行），商户角色查询被拒（测试 327-329 行）。
- 信封加密把租户与字段写入 GCM 附加认证数据，跨租户解密返回 forbidden（236-243 行，测试 355-378 行）；限速按租户分桶（686 行）。

## 2. 权限矩阵

- `app_make_append_only` 收回 UPDATE/DELETE/TRUNCATE 并加触发器（`0005` 第 60-67 行），测试 321-325 行验证改删被拒；审计员工身份由触发器绑定当前会话（`0900` 第 76-94 行）。
- 缺口（低）：`performed_by = input.performedBy ?? ctx.staffId`（498、547 行），调用方可冒填演练执行人。

## 3. 幂等性

- 演练记录没有幂等键，重复提交产生无法删除的重复凭证（低）。无对外副作用。

## 4. 错误处理

- 整体失败关闭：DNS 失败拒绝（652 行）、无法识别的 IP 拒绝（392 行）、手册目录缺失判不合规（763 行），事务内错误直接抛出。
- 例外（低）：告警种类拼错会落进白天队列、不叫人（462-467 行）。

## 5. 敏感数据

- 日志脱敏有缺口（F1）：键名 `api_token`、`aws_secret_access_key`、`sessionId`，字符串中的 `Bearer xxx`、URL 查询串 `?token=`，`buyerName`、`address`，不带 + 的手机号及带空格的国际号码，`event` 字段里的邮箱都原样入日志，不满足 I6-01“日志不含个人数据”。`findings` 自由文本未脱敏（低）。

## 6. 规格逐条对照

| 功能点 | 结论 |
|---|---|
| I6-01 日志与追踪 | 部分：脱敏有缺口（F1）；追踪与错误上报未接入（F5） |
| I6-02 服务目标 | 通过：阈值判定正确 |
| I6-03 告警分级 | 只有路由纯函数，没有告警配置（F5） |
| I6-04 备份与恢复 | 演练账本真库扎实；时间点恢复与跨区域快照无配置（F5） |
| I6-05 密钥与加密 | 加密库可用；未接云密钥服务；主密钥版本可被覆盖（F6） |
| I6-06 应用安全基线 | 输出编码、CSRF、限速可用；SSRF 与上传检查可绕过（F2、F3） |
| I6-07 供应链 | 不达标（F4） |
| I6-08 隔离测试 | 本次未覆盖“每个接口”的跨租户测试，req 也未标 |
| I6-09 渗透测试 | R2，不在本轮 |
| I6-10 漏洞披露 | 只生成 security.txt 文本，无发布路由；字段可注入换行（F7） |
| I6-11 事件响应手册 | 五份手册齐全 |

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 中 | `i6-security-observability.ts:129-149,177-180,426` | F1：多类密钥与个人数据原样进日志（见第 5 节） | 实测 | 待修复 |
| 中 | `i6-security-observability.ts:377-391,666-669` | F2：SSRF 防护放行 `[::7f00:1]`、NAT64 `[64:ff9b::a9fe:a9fe]`、6to4 `[2002:a9fe:a9fe::]`、`[fec0::1]`；只返回 verifiedIps，不钉住连接、不复核重定向；除自测外全仓无调用方 | 实测 + grep | 待修复 |
| 中 | `i6-security-observability.ts:153-175,704-747` | F3：`a.txt`+`text/html` 带 `<script>`、`.xhtml`、`image/svg+xml; charset=utf-8`、实体编码的 `javascript:` 均判 safe；无 MIME/扩展名白名单 | 实测 | 待修复 |
| 中 | `tools/accept/run.mjs:162`；`.github/workflows/agents-ci.yml:35-36`；`i6-security-observability.ts:771-781` | F4：依赖漏洞扫描仅 `--with-audit` 时运行，CI 未带；无静态分析与镜像扫描；`auditIncidentRunbooksAndSupplyChain` 只看脚本文件存在就返回 compliant，但 I6-07 已标 implemented | 读代码 | 待修复 |
| 中 | `infra/` 全目录；`i6-security-observability.ts:406` | F5：找不到时间点恢复 ≥7 天、跨区域每日快照、告警路由配置、追踪与错误上报接入；I6-01/03/04 只有进程内纯函数，req 却标 implemented | grep | 待修复 |
| 低 | `i6-security-observability.ts:318-325` | F6：`addMasterKeyAndActivate` 可用同一版本号覆盖主密钥，旧密文永久不可解 | 实测 | 建议 |
| 低 | `i6-security-observability.ts:749-757` | F7：security.txt 字段不过滤换行，可注入额外字段 | 实测 | 建议 |
| 低 | `i6-security-observability.ts:407,687` | F8：限速表单进程内存、不回收、多实例不共享 | 读代码推断 | 建议 |
| 低 | `838aac2` | F9：验收测试与实现同一 gemini 提交，无独立测试作者记录（J2-03，存疑） | 读事件日志 | 建议 |
| 低 | `packages/growth-ops/src/audit-ledger.ts:97-170` | F10（I3 范围）：哈希链只在内存、无密钥；真库 audit_log 无哈希链 | 读代码推断 | 建议 |

修复建议：扩充敏感键名与个人数据字段过滤并清洗 `event`；补齐 IPv6 过渡地址段、请求时钉住已核验 IP 并复核重定向、接入真实外呼路径；上传改 MIME 与扩展名白名单；CI 默认依赖扫描并补静态分析与镜像扫描；I6-01/03/04/07 未落地部分把 req 改回未实现。

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-i6-tests.json`（ok，0 处不一致）
- `pnpm --filter @platform/growth-ops run test`（4 个文件 72/72 通过，与 TR-000147 一致）
- 反例复现：独立脚本（`node --experimental-strip-types`）
- 评审报告结构：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/M-I6-cross-review.md`
