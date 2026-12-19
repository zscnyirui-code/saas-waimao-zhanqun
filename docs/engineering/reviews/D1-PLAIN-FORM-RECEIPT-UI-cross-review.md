# 交叉评审报告：XR-D1-PLAIN-FORM-RECEIPT-UI · 普通买家询盘表单按可核实回执展示受理状态

- 评审任务：`XR-D1-PLAIN-FORM-RECEIPT-UI`
- 任务编号：`D1-PLAIN-FORM-RECEIPT-UI`（Wave 4 P1，PR #1159，合并提交 `deeb0d471635b1db286870ed96f6fa92f41f3545`，实现分支 `agent/agy1-d1-plain-form-receipt-ui`）
- 实现作者（actor）：`gemini-agy1`
- 评审作者（actor）：`gemini-agy2`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `agy1` 异体工位（`gemini:agy2`，工作分支 `agent/agy2-xr-d1-plain-form-receipt-ui`）执行，逐行复核 PR #1159（合并提交 `deeb0d47`）涉及的核心编译器运行时脚本与独立锁测：

1. `apps/renderer/src/compiler.ts`（`+89 / -2` 行，`buildInteractiveJs` 的 `flags.hasForm` 分支）：新增 `resolvePlainFormCopy`、`setPlainFormStatus`、`extractPlainVerifiedInquiryId` 与提交生命周期状态机；
2. `apps/renderer/tests/d1-plain-form-receipt-ui.test.ts`（415 行，12 组状态机与边界用例）与 `.eng/test-locks/d1-plain-form-receipt-ui-tests.json`；
3. `packages/launch-readiness/visual-baselines.json`（同步更新对应基线指纹）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：纯前端买家静态站表单运行时逻辑，表单仅提交至本站同源 `form.getAttribute("action") || "/_api/inquiry"`，不引入跨站/跨租户请求或额外存储。
- [x] **权限矩阵**：公开买家侧只提交询盘表单，提交前先执行 `form.reportValidity()` 校验并在请求在途禁用 `[type="submit"]` 按钮，响应返回或异常捕获后恢复可点击，避免重复并发提交。
- [x] **幂等性**：`extractPlainVerifiedInquiryId` 显式校验 `data.deduplicated !== undefined && typeof data.deduplicated !== "boolean"` 时拒绝，兼容后端幂等重放回执；非已确认受理状态绝不清空用户已填写表单内容，支持安全重试。
- [x] **错误处理**：严格遵循失败关闭（fail-closed）与真实回执原则。仅当 HTTP 状态码为 `200`/`201`、响应体可解析为非数组 JSON 对象、无 `error`/`code` 且 `ok !== false`、`inquiryId` 通过 `/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/` 且排除 `null`/`undefined`/`true`/`false`/`nan`/`none`/`pending`/`unknown` 等伪占位词时，才进入 `data-state="accepted"` 并写入 `data-inquiry-id`；空响应、非 JSON、缺少有效 `inquiryId` 或网络中断均明确提示未确认且保留用户输入（`data-state="unconfirmed"`）；非 `2xx` 返回 `data-state="error"`。
- [x] **敏感数据**：状态提示严格经 `statusEl.textContent = text` 写入纯文本（零 `innerHTML` 拼接，免疫 XSS），仅回显已通过字符白名单校验的 `inquiryId`；测试全为合成夹具，`secret-scan` 0 命中。
- [x] **规格逐条对照**：完整覆盖 D1 普通询盘表单按可核实回执展示受理状态、区分未确认与拒绝态、保留表单输入与三语（简中/繁中/英文）文案；锁测 `.eng/test-locks/d1-plain-form-receipt-ui-tests.json` SHA-256 一致且 12/12 用例全绿。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 2 项低危观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `apps/renderer/src/compiler.ts:1632-1660` | `resolvePlainFormCopy` 内置简中、繁中与英文三套提示文案；其他语种（如西语、德语）在未配置 `data-success-message` 时回退英文文案，与既有内联运行时脚本策略一致。 | 读代码核验 | 非阻塞 |
| 低（观察 O-02） | `apps/renderer/src/compiler.ts:1717-1719` | 当表单节点配置了自定义 `data-success-message` 时，可见文案优先展示自定义字符串而不替换 `{id}` 占位符，但 `.form-status` 的 `data-inquiry-id` 属性仍完整保留已核实回执编号。 | 读代码核验 | 非阻塞 |

## 四、核验命令记录

- 合并提交核查：`git show --stat deeb0d47` → 5 个文件变更（`+536 / -8`）
- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/d1-plain-form-receipt-ui-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定验收测试（主仓实跑）：`pnpm --filter @platform/renderer exec vitest run tests/d1-plain-form-receipt-ui.test.ts` → `Test Files 1 passed (1)`，`Tests 12 passed (12)`（`717ms`）
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/D1-PLAIN-FORM-RECEIPT-UI-cross-review.md` → `ok: true`
- 密钥与敏感信息扫描：`node tools/accept/secret-scan.mjs` → `0` 处疑似密钥
