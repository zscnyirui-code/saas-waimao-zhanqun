# 交叉评审报告：FIX-M-I6-DNS-B · SSRF/NAT64 自定义前缀、TLS SNI 规范化与固定 IP Webhook 契约

- 任务编号：`XR-FIX-M-I6-DNS-B`（评审对象：`FIX-M-I6-DNS-B`，位于只读参考工作树 `wave7-lane5`：`packages/core/src/net-safety.ts`）
- 实现作者（actor）：`gemini`（来源 `wave7-lane5/.eng/inbox/FIX-M-I6-DNS-B.json`）
- 评审作者（actor）：`gemini-agy6`（`gemini:agy6`，独立隔离工作树 `wave8-lane6`）
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：本模块为平台级出站网络安全原语（`@platform/core`），不访问数据库表；通过 `IpSafetyOptions.nat64Prefixes` 支持 VPC/运营商自定义前缀拦截，防止任一租户借 Webhook/抓取探测内网或 NAT64 映射私网。
- [x] **权限矩阵**：默认仅允许 `['https:']` 协议（`net-safety.ts:273`）；非公网/内部主机名/保留 IP/自定义 NAT64 一律抛 `AppError('forbidden')`。
- [x] **幂等性**：所有新增校验函数（`parseIpv6Prefix`、`matchesIpv6Prefix`、`matchesConfiguredNat64Prefix`、`normalizeTlsServername`、`assertValidOutboundWebhookTarget`）均为纯函数，输入输出确定且无状态副作用；返回副本 `[...target.pinnedIps]`（`net-safety.ts:280`）防止调用方篡改。
- [x] **错误处理**：严格 fail-closed——非法 CIDR 配置（如非 CIDR、`/129`、`/-1`、IPv4 CIDR 混入）在 `matchesConfiguredNat64Prefix`（`net-safety.ts:120-128`）返回 `true` 予以拒绝；空 `pinnedIps` 或任一非公网 IP 均抛 `AppError('forbidden')`；`assertValidOutboundWebhookTarget` 固定返回 `redirect: 'error'`（`net-safety.ts:281`）禁止自动跟随 3xx 重定向。
- [x] **敏感数据**：不包含任何真实 Webhook 目标、凭据或密钥；测试仅使用 `example.com` 与文档/公网测试地址（`93.184.216.34`、`2001:67c:2b0::/96`）。
- [x] **规格逐条对照**：完整补齐自定义 NAT64 IPv6 CIDR 前缀透传（`isDisallowedIpAddress` / `assertStaticallyPublicUrl` / `assertResolvedIpsPublic`）、`normalizeTlsServername` 剥离 FQDN 结尾点与去方括号、`OutboundWebhookSender` 契约与 `assertValidOutboundWebhookTarget` 固定 IP 校验证明。注：`wave7-lane5` 备注中已明确 `packages/crm-inquiries/**` 因隔离规则未修改的每租户 Webhook 数量上限与 JSDoc 注释留待后续 PR 跟进；核心契约与既有 `locks-fix-m-i6-dns-b-resolver-lifecycle-tests.json` 均核验通过。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 建议（非阻断） | `packages/core/src/net-safety.ts:120-128` | `matchesConfiguredNat64Prefix` 在遇到非法 CIDR 配置时返回 `true`（fail-closed 拦截），符合安全原则；后续可在配置启动期增加一次显式校验日志以方便排查误配。 | 读代码推断 | 不阻断合入 |

## 核验命令记录

- 测试文件指纹核验（`wave7-lane5`）：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-i6-dns-b-net-safety-tests.json --json` → `ok: true, checked: 1, mismatches: []`
- 测试文件指纹核验（`wave8-lane6` 既有生命周期锁）：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-fix-m-i6-dns-b-resolver-lifecycle-tests.json --json` → `ok: true, checked: 1, mismatches: []`
- 独立实跑锁定单测（`wave7-lane5/packages/core`）：`../../node_modules/.bin/vitest run tests/fix-m-i6-dns-b-net-safety.test.ts` → **8/8 passed**（9ms）
- 报告结构校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-M-I6-DNS-B-cross-review.md --json`
