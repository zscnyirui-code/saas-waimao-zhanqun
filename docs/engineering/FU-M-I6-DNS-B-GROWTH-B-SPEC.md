# FU-M-I6-DNS-B-GROWTH-B：拒绝网段余项（2026-12-04）

依据：FIX-M-I6-DNS-B、FU-M-I6-DNS-B-GROWTH 的安全审查余项；模块规格 I6-06（出站 SSRF 防护）、A6（CRM Webhook）。

## 1. 嵌入写法的拒绝网段规约成 IPv4 段（`packages/core/src/net-safety.ts`）

新增导出 `normalizeDeniedCidrs(cidrs: readonly string[]): string[]`，`assertStaticallyPublicUrl`、`assertResolvedIpsPublic` 内部解析拒绝网段时也走同一规约。

- 每条先去首尾空白，格式与现在一样（`地址/前缀`，IPv6 可带方括号）；不合法抛 `AppError('invalid_input', '拒绝网段配置不合法，请联系平台运营方')`，消息不回显原文。
- 规约规则（只对下列嵌入写法）：
  - IPv4 映射 `::ffff:0:0/96` 内、前缀 ≥ 96：规约成 `a.b.c.d/(n-96)`；
  - NAT64 `64:ff9b::/96` 内、前缀 ≥ 96：同上；
  - 6to4 `2002::/16` 内、前缀 16–48：取第 3–6 字节，规约成 `a.b.c.d/(n-16)`。
  - ~~规约后的 IPv4 前缀小于 8：按不合法处理，抛同样的 `invalid_input`。~~ **更正（2026-12-04）**：这条与已合并的锁定测试冲突（`packages/core/tests/fix-m-i6-dns-b-cross-family.test.ts`、`packages/crm-inquiries/tests/fix-m-i6-dns-b-review.test.ts` 要求 `64:ff9b::/96`、`2002::/16` 是合法配置、只按 IPv6 匹配、不误拦纯 IPv4）。改为：规约后前缀小于 8 的条目**不规约**，照旧只按 IPv6 匹配。本任务新锁定测试里按原写法断言 `invalid_input` 的 8 条用例需测试作者按更正改写，改锁定测试须所有者批准。
- 输出：IPv4（含规约结果）写成点分十进制 `a.b.c.d/n`，主机位清零；其余 IPv6 条目输出为去方括号、小写的原文。顺序与输入一致，不去重。
- 效果：`::ffff:10.0.0.0/104`、`64:ff9b::10.0.0.0/104`、`2002:0a00::/24` 都等价于 `10.0.0.0/8`，既拦 `10.1.2.3`，也拦这三种 IPv6 写法里嵌入的 `10.1.2.3`（嵌入匹配已有）。
- 不在上述规则内的条目（如 6to4 前缀 > 48、映射段前缀 < 96）照旧只按 IPv6 匹配。

## 2. 运营配置读取（生产接线用）

新增导出 `deniedCidrsFromEnv(env: Readonly<Record<string, string | undefined>>, name = 'PLATFORM_OUTBOUND_DENIED_CIDRS'): string[]`：

- 变量未设置或全为空白：返回 `[]`。
- 按逗号和空白切分，丢弃空片段，结果经 `normalizeDeniedCidrs`；不合法抛同上 `invalid_input`，消息不回显原文。
- 同一份结果既传给 growth-ops 的 `createSecurityAndObservabilityService({ deniedCidrs })`，也传给 CRM 的 `webhookDeniedCidrs`。目前仓库里还没有组装这两个服务的进程入口（只在测试里创建），入口出现时按此接线；本任务只交付读取函数与文档。

## 3. CRM Webhook 投递事件 ID（`packages/crm-inquiries`）

- `dispatchCrmWebhookEvent` 每次调用生成一个事件 ID（`crypto.randomUUID()`），写进请求体 JSON 的 `eventId` 字段（与 `eventType`、`tenantId`、`occurredAtIso`、`payload` 并列），签名覆盖含 `eventId` 的请求体。
- 同一次 dispatch 发给所有 Webhook 的 `eventId` 相同；不同次 dispatch 不同。
- 发送器第 5 个参数变成 `{ signal, eventId }`，`eventId` 与请求体里的一致，供发送器设请求头（如 `Webhook-Id`）让接收方去重。

## 4. 审计写入失败计数

- `dispatchCrmWebhookEvent` 的返回值增加 `auditWriteFailures: number`：本次 dispatch 里投递审计（`crm.webhook.delivery_blocked` / `delivery_failed`）写入抛错、被拒或在整体 deadline 前没写完的次数。成功写入不计。
- 没有 Webhook 或没有发送器时返回 `{ delivered: 0, auditWriteFailures: 0 }`。
- 审计写入失败仍不阻断其余 Webhook（行为不变）。
