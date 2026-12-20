# 独立交叉评审报告：B7-GLOSSARY-RPC-VALIDATION

- **评审任务 ID**：`XR-B7-GLOSSARY-RPC-VALIDATION`
- **原任务 ID**：`B7-GLOSSARY-RPC-VALIDATION`（锁测清单 `.eng/test-locks/B7-GLOSSARY-RPC-VALIDATION-tests.json`）
- **实现作者**：`codex`
- **评审作者**：`gemini-agy2`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 核查范围与本地门禁实跑结果

已完整审阅术语表 RPC `glossary.upsertTerm` 入参校验实现与锁定验收测试：
- `packages/rpc-client/tests/b7-glossary-rpc-validation.test.ts`
- `.eng/test-locks/B7-GLOSSARY-RPC-VALIDATION-tests.json`
- `packages/rpc-client/src/index.ts`（`mountExtendedDomainProcedures`）

本地实跑证据：
- `node tools/eng/collab.mjs verify-tests .eng/test-locks/B7-GLOSSARY-RPC-VALIDATION-tests.json` → `ok: true, checked: 1, mismatches: []`
- `pnpm --filter @platform/rpc-client exec vitest run tests/b7-glossary-rpc-validation.test.ts` → `1 passed (1)`、`1 passed (1)`（2.35s）

## 2. 六维必查项核验

### 租户隔离
`glossary.upsertTerm` 经由 `resolveAdminSession` 解析 Bearer 会话并绑定目标 `tenant.id`，所有写入与 `applyGlossaryLocks` 均隔离在该租户上下文内。

### 权限矩阵
RPC 仅通过已认证后台管理会话受理调用，未认证请求无法进入扩展领域过程。

### 幂等性
合法覆盖（`{ en: 'diagram', de: 'Skizze' }`）与切换为无译文字典的禁译词（`{ lockedDoNotTranslate: true }`）均可稳定落库生效；连续 9 类非法入参均不覆盖已保存的合法术语译法（仍保持 `'drawing'`）。

### 错误处理
空白译文、非字符串值、未知语言键（`xx`）、数组/字符串/空对象 `translations`、缺失字段、非布尔 `lockedDoNotTranslate` 及禁译与译文互斥组合均统一返回 `RpcClientError`（`code: 'invalid_input'`、`httpStatus: 400`）。

### 敏感数据
校验失败仅返回结构化 400 错误码，不回显会话令牌或内部堆栈。

### 规格逐条对照
逐条核对 B7-01 9 类非法译法 400 拦截且不污染既有术语、合法更新与纯禁译词保存要求，锁定集成测试通过且锁测零篡改。结论 `APPROVED`。
