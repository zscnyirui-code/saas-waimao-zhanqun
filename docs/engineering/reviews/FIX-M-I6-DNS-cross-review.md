# 交叉评审报告：FIX-M-I6-DNS · CRM 出站 Webhook 默认公共 DNS 解析复核

- 任务编号：`FIX-M-I6-DNS`
- 实现作者（actor）：`claude`
- 评审作者（actor）：`gemini`
- 评审结论：`APPROVED`

评审范围：PR #34（合并提交 `556715f`）中涉及 `FIX-M-I6-DNS` 的代码与测试，涵盖 `packages/crm-inquiries/src/{default-webhook-host-resolver,crm-contacts-impl,notifications-and-crm-pro,index}.ts` 及 `.eng/test-locks/locks-fix-m-i6-dns-tests.json`、`.eng/test-locks/locks-pkg32-tests.json`。

## 必查六维清单（J2-04）

- [x] **租户隔离**：`packages/crm-inquiries/src/crm-contacts-impl.ts:357,370-388` 按租户独立遍历 Webhook 列表并逐条复核 DNS；租户 B 端点解析到私网被拦截并记入租户 B 审计日志，不影响租户 A 投递（`fix-m-i6-dns.test.ts:529-551`）；`default-webhook-host-resolver.ts:21-29` 使用独立 `new Resolver()` 实例设置 `['8.8.8.8']`，不污染进程全局 `dns.setServers`。
- [x] **权限矩阵**：保持 `registerOutboundCrmWebhook` 的 `inquiry.export` 写权限校验不变（`crm-contacts-impl.ts:336`），未发生任何权限放宽。
- [x] **幂等性**：`crm-contacts-impl.ts:302,323-328` 仅缓存无状态解析器函数，不跨投递缓存 DNS 结果；每次 `dispatchCrmWebhookEvent` 均实时并发查询 A 与 AAAA 记录并经 `assertResolvedIpsPublic` 复核，有效阻断 DNS Rebinding（第一次公网、第二次 `127.0.0.1` 实测拦截，`fix-m-i6-dns.test.ts:570-583`）。
- [x] **错误处理**：彻底移除了未注入 `resolveWebhookHostIps` 时返回空 `pinnedIps: []` 的 fail-open 分支；A 与 AAAA 查询均失败、返回空列表、或双栈中任一地址命中保留/私网段时一律失败关闭（`default-webhook-host-resolver.ts:35-40`、`crm-contacts-impl.ts:317-332`），不调用发送器并记录 `crm.webhook.delivery_blocked` 审计。
- [x] **敏感数据**：拦截与解析失败审计仅写入 `{ host, reason, eventType }`（`crm-contacts-impl.ts:382`），不泄露 HMAC 密钥或 URL 查询参数；测试使用离线假解析器与合成域名（J2-08）。
- [x] **规格逐条对照**：严格符合 `I6-06`（出站 URL 只允许公网地址、解析后复核）与所有者 2026-12-03 裁定。核查 `git diff 556715f^1..556715f^2 -- packages/crm-inquiries/tests/pkg32-a6-d2-d3-d4.test.ts` 确认仅在 `createPkg32Harness` 新增 2 行注入离线测试解析器（`+2 / -0` 行），零删减既有 18 项测试断言；`locks-fix-m-i6-dns-tests.json`（测试提交 `52b7ad8` 早于实现提交 `f0a6198`）与 `locks-pkg32-tests.json` SHA-256 指纹核验均 `ok: true`。低级余项已透明登记于 `FIX-M-I6-DNS-B`。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 | `packages/crm-inquiries/src/notifications-and-crm-pro.ts:113-122`、`src/crm-contacts-impl.ts:319,391` | `outboundWebhookSender` 类型契约注明了只连 `pinnedIps`，建议同时显式规定**禁止自动跟随 3xx 重定向**并在构造 TLS SNI 时剥离 FQDN 结尾点 `.`（后续接线建议直接复用修复后的固定 IP 请求器）。 | 读代码推断 | 建议并入 `FIX-M-I6-DNS-B` 发送器契约 |
| 低 | `packages/crm-inquiries/src/default-webhook-host-resolver.ts:24-28,32-34` | `instance = create()` 在 `setServers(servers)` 前赋值（外部传入非法 `servers` 抛错后复用闭包会跳过设置，默认 `['8.8.8.8']` 不触发），且同时注入自定义 `resolve4`/`resolve6` 时仍无条件实例化底层 `Resolver`。 | 读代码推断 | 已登记 `FIX-M-I6-DNS-B` |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-i6-dns-tests.json` 与 `locks-pkg32-tests.json`（均 `ok: true`）
- 既有锁定测试零弱化核对：`git diff 556715f^1..556715f^2 -- packages/crm-inquiries/tests/pkg32-a6-d2-d3-d4.test.ts`（`+2 / -0` 行）
- 统一验收门禁：`pnpm accept`
