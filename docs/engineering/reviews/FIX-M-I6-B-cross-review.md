# 交叉评审报告：FIX-M-I6-B · 保留地址段、多语言文件嗅探、脱敏截断与 Webhook 安全余项

- 任务编号：`FIX-M-I6-B`
- 实现作者（actor）：`claude`
- 评审作者（actor）：`gemini`
- 评审结论：`APPROVED`

评审范围：PR #33（合并提交 `b4c4dca`）涉及的代码与测试，涵盖 `packages/core/src/net-safety.ts`、`packages/growth-ops/src/i6-security-observability.ts`、`packages/crm-inquiries/src/crm-contacts-impl.ts` 及 `.eng/test-locks/locks-fix-m-i6-b-tests.json`（5 个测试文件）。

## 必查六维清单（J2-04）

- [x] **租户隔离**：`packages/crm-inquiries/src/crm-contacts-impl.ts:50,343,357,376` 按 `tenantId` 独立维护 `webhooksByTenant`，拦截审计 `crm.webhook.delivery_blocked` 严格绑定当前租户（`fix-m-i6-b-webhook.test.ts:206-216,266-276`）；`net-safety.ts`、`redactSensitivePayload` 与 `classifyAlertRouting` 均为无跨租户共享可变状态的纯函数。
- [x] **权限矩阵**：`registerOutboundCrmWebhook`（`crm-contacts-impl.ts:336`）强制执行 `assertCan({ role: ctx.role, grants: ctx.grants }, 'inquiry.export', 'write')`，严格对齐 RBAC 授权格。
- [x] **幂等性**：`endpointKey`（`crm-contacts-impl.ts:283-300,342-346`）统一主机名小写、剥离结尾点、消去 `https:` 默认 `:443` 端口、忽略 `#fragment` 并还原百分号编码路径/查询串，同租户等价 Webhook URL 重放注册返回 `409 conflict`，确保单次事件每个逻辑端点至多投递一次。
- [x] **错误处理**：URL 静态校验与 IP 复核均失败关闭（`net-safety.ts:152-177`）；Webhook 投递拦截写审计包裹 `try/catch`（`crm-contacts-impl.ts:371-388`），审计故障不放行被拦端点亦不中断同租户其余健康 Webhook；`KV_SECRET_RE` 移除多级前缀分组消除了长字母数字串上的平方级正则回溯；`classifyAlertRouting` 经 `NFKC` 与剥离 `\p{Default_Ignorable_Code_Point}` 防止零宽/全角字符导致严重告警静默降级。
- [x] **敏感数据**：`WEBHOOK_PROTOCOLS` 收紧为仅 `['https:']`（`crm-contacts-impl.ts:280,317,341`），禁止明文 `http:` 传输买家 PII；拦截审计仅记 `{ host, reason, eventType }`，不含 HMAC 密钥或 URL 查询令牌；日志脱敏修复了带单号标签的 `00` 开头数字误遮、改用 Unicode 私用区 `\uE000`/`\uE001` 防止 UUID 占位符注入、并用 `dropTrailingToken` 缓解截断边界凭据残留；测试无真实商户数据（J2-08）。
- [x] **规格逐条对照**：对照 `docs/spec/modules/I6-可观测性-备份与安全工程.md`（I6-01、I6-03、I6-05、I6-06）逐项核验达标：`net-safety.ts` 补齐 `192.88.99.0/24`、`::ffff:0:0/96`、`2001:2::/48`、`2001:10::/28`、`2001:20::/28`、`3fff::/20`、`5f00::/16` 保留段及 1MB 分块+256B 重叠二进制多语言文件扫描；锁定测试提交 `c085138` 早于实现提交 `bb90d2e`，`locks-fix-m-i6-b-tests.json` SHA-256 核验 `ok: true`（5/5）。PDF 压缩对象流与默认 DNS 复核已按约定分别移交 `FIX-M-I6-C` 与 `FIX-M-I6-DNS`。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 | `packages/core/src/net-safety.ts:187-194,761-771,804-820` | `SNIFF_UNKNOWN_MIMES` 正向枚举 8 个固定类型，未在 `MAGIC_BY_MIME` 内的媒体/自定义 MIME（如 `image/avif`、`video/mp4`、`application/x-custom`）未走 `WHATWG_HTML_SNIFF_RE`（受下载网关 `Content-Disposition: attachment` + `nosniff` + `CSP: sandbox` 保护，无法同源执行）。 | 实测（纯内存调用） | 建议后续对非结构化文本默认开启 WHATWG 嗅探并补 `ftyp` 魔数 |
| 低 | `packages/core/src/net-safety.ts:317-346,816` | `guessBomlessUtf16` 仅检查前 64 字节前导空白，且未知类型 `sniff`（`:816`）仅调用单路 `decodeUploadText` 而未复用 `allTextDecodings`，前置 ≥33 个 UTF-16 空格并填充非零双字节字符时可绕过无 BOM UTF-16 猜测（浏览器在 `nosniff` 下不按无 BOM UTF-16 嗅探）。 | 实测（纯内存调用） | 建议后续让未知类型嗅探同步复用 `allTextDecodings` |
| 低 | `packages/growth-ops/src/i6-security-observability.ts`（`dropTrailingToken`） | `dropTrailingToken` 最大回退 1024 字符且遇到 `,;&'` 停止：URL userinfo 口令含 `;` 且截断点落在 `;` 与 `@` 之间，或 >1024 字符超长 JWT 在第 2 个 `.` 前被截断时，前半截载荷可能残留（注：后续 `FIX-M-I6-E`/`F` 已继续收紧结构化日志白名单）。 | 实测（纯内存调用） | 建议后续在 `limit + 4096` 窗口先脱敏再截断 |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-i6-b-tests.json`（`ok: true, checked: 5`）
- 专项测试套件实测：`node tools/accept/run.mjs --only test:core,test:growth-ops,test:crm-inquiries`（全绿通过）
- 统一验收门禁：`pnpm accept`
