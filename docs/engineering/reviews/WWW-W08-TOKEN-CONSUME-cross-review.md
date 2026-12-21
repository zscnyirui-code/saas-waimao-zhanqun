# 独立交叉评审报告：WWW-W08-TOKEN-CONSUME

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `WWW-W08-TOKEN-CONSUME`（模块 `I7` / 优先级 `P0`）
- **目标 PR / 合并提交**: PR #1296 / `f4fad639`（`2026-12-15T16:48:35Z`，分支 `agent/agy2-www-w08-token-consume`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-21

## 1. 租户隔离

- `apps/www/src/app/action/[token]/page.tsx` 与 `apps/www/src/lib/quick-action-token.ts` 严格依据 HMAC 签名令牌内嵌的受签动作与目标上下文校验合法性，不依赖客户端伪造参数；生产环境（`NODE_ENV=production`）严格忽略 `?state=` 与 `?action=` 查询覆盖，未配置签名密钥时执行 fail-closed。
- 页面元数据配置 `robots: { index: false, follow: false }`，防止一次性动作短链被搜索引擎收录。

## 2. 权限矩阵

- 严格落实 A6-08 与 UI-WW-01 约束：GET 访问仅校验 HMAC 签名与 15 分钟时效、绝不消费 nonce（防邮件安全扫描器预取误触发）；真正执行仅通过 POST `/api/quick-actions/consume` 触发。
- `consume/route.ts` 强制校验同源 `Origin` 与 `Sec-Fetch-Site`（防 CSRF）、`application/json` 媒体类型、32 KB 上限流式 UTF-8 请求体及顶层字段白名单（`token`、`confirm`、`idempotencyKey`、`locale`）。

## 3. 幂等性

- POST 消费接口对 `idempotencyKey` 执行正则白名单校验（`/^[A-Za-z0-9._:-]{1,128}$/`）并落实一次性 nonce 消费回执，重复消费同一签名短链不会二次执行目标动作。

## 4. 错误处理

- 响应头统一设置 `Cache-Control: no-store`、`X-Content-Type-Options: nosniff`、`Vary: Origin, Sec-Fetch-Site`，错误返回结构化 `code` 且恒定 `executed: false`，无内部堆栈或密钥状态泄露。
- 静态扫描全部 6 个相关 `.ts`/`.tsx` 文件，危险 DOM 调用命中 `0`、硬编码 `#hex` 色值命中 `0`，完整遵循 Tokens v2 规范。

## 5. 敏感数据

- HMAC 签名密钥仅在服务端使用，未向客户端暴露任何密钥或原始敏感凭据；密钥扫描全仓 0 处疑似密钥泄露。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/www/src/app/action/[token]/{page.tsx,action-link-state.ts,confirm-client.tsx,quick-action-submit.ts}`、`apps/www/src/app/api/quick-actions/consume/route.ts` 与 `apps/www/src/lib/quick-action-token.ts`（UI-WW-01）。
- 锁测清单 `.eng/test-locks/www-w08-token-consume-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），`apps/www` 单测 **10/10 全部通过**，`tsc -p tsconfig.json --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
