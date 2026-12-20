# 独立交叉评审报告：SEC-CSP-HEADERS

- **评审任务 ID**：`XR-SEC-CSP-HEADERS`
- **原任务 ID**：`SEC-CSP-HEADERS`（实现提交 `022d46b6`，锁测清单 `.eng/test-locks/sec-csp-headers-tests.json`）
- **实现作者**：`claude-swarm`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅三端 Next.js 应用安全响应头配置与锁定验收测试：
- `apps/admin/next.config.ts`、`apps/www/next.config.ts`、`apps/ops/next.config.ts`
- `apps/ops/tests/sec-csp-headers.test.ts` 与 `.eng/test-locks/sec-csp-headers-tests.json`

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/sec-csp-headers-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/ops exec vitest run tests/sec-csp-headers.test.ts` → `1 passed (1)`、`3 passed (3)`（203ms）

## 2. 六维必查项核验

### 租户隔离
安全响应头在 Next.js 全局配置层统一注入，覆盖三端所有路由，不依赖客户端输入或租户上下文，防止跨站嵌入与跨租户会话劫持。

### 权限矩阵
三端均强制 `frame-ancestors 'none'`、`object-src 'none'`、`base-uri 'self'` 与 `form-action 'self'`；仅商户后台（`apps/admin`）因 PDF/预览弹窗需要允许 `frame-src 'self' blob:`，官网（`apps/www`）与运营台（`apps/ops`）均严格收紧为 `frame-src 'none'`，遵循最小权限原则。

### 幂等性
响应头属于声明式静态配置，在构建与运行时对所有匹配响应确定性生效，无状态副作用。

### 错误处理
缺失或弱化任一核心指令（如引入 `'unsafe-eval'` 或放宽 `www`/`ops` 的 `frame-src`）均会被锁定测试即时拦截失败关闭。

### 敏感数据
CSP 头仅声明内容来源策略，不包含任何环境变量、密钥、内网域名或商户敏感信息。

### 规格逐条对照
三端配置均满足 `default-src 'self'`、禁用 `'unsafe-eval'` 及按端细化 `frame-src` 策略，3 项锁定测试全部通过且锁测零篡改。未发现阻塞缺陷，结论 `APPROVED`。
