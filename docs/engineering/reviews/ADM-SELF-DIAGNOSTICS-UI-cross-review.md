# 独立交叉评审报告：ADM-SELF-DIAGNOSTICS-UI

- **评审任务 ID**：`XR-ADM-SELF-DIAGNOSTICS-UI`
- **原任务 ID**：`ADM-SELF-DIAGNOSTICS-UI`（PR #1331，合并提交 `eb84bca2b09637257dc5a443c72605aecc4f8465`，锁测清单 `.eng/test-locks/adm-self-diagnostics-ui-tests.json`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `apps/admin/src/app/help/diagnostics/page.tsx`
- `apps/admin/src/app/help/diagnostics/loading.tsx`
- `apps/admin/src/app/help/diagnostics/error.tsx`
- `apps/admin/src/app/help/diagnostics/self-diagnostics-model.ts`
- `apps/admin/src/app/help/diagnostics/self-diagnostics-workbench.tsx`
- `apps/admin/src/app/help/diagnostics/diagnostics-checks-section.tsx`
- `apps/admin/src/app/help/diagnostics/diagnostics-bundle-ticket-section.tsx`
- `apps/admin/src/app/help/diagnostics/messages.en.json`
- `apps/admin/src/app/help/diagnostics/messages.zh-CN.json`
- `apps/admin/tests/adm-self-diagnostics-ui.test.ts`
- `.eng/test-locks/adm-self-diagnostics-ui-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-self-diagnostics-ui-tests.json`
   - 结果：`ok: true, checked: 1, mismatches: []`（退出码 `0`）
2. `(cd apps/admin && ./node_modules/.bin/vitest run tests/adm-self-diagnostics-ui.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - vitest：`1 passed (1)`，`5 passed (5)`（退出码 `0`）
   - tsc：`tsconfig.json --noEmit` 零报错（退出码 `0`）
3. `node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-SELF-DIAGNOSTICS-UI-cross-review.md`
   - 结果：通过（`APPROVED`）
4. `node tools/accept/secret-scan.mjs`
   - 结果：零命中通过
5. 源码静态扫描（`apps/admin/src/app/help/diagnostics/*.ts*`）
   - 危险 DOM/脚本调用与硬编码十六进制色值：零命中（`static_hits=0`）
   - 双语消息对称性：`messages.en.json` 与 `messages.zh-CN.json` 均为 135 键，差集为 0（100% 对称）

## 3. J2-04 六维清单

### 租户隔离
- `page.tsx` 强制执行 `requireSession()` 并通过 `isUnprovisionedLocalDemoSession` 拦截未开通演示会话，确保自检与工单提交仅面向已鉴权租户会话开放。
- 诊断包脱敏器（`redactDiagnosticText`）清除全部内部 UUID、Bearer Token、邮箱、手机号与凭据片段，防止跨租户或敏感元数据外泄。

### 权限矩阵
- 工单提交载荷采用 Zod `z.strictObject`（`strictSupportTicketPayloadSchema`）严格限定 5 个白名单字段，拒绝多余注入属性；响应解析同样受 `rawDomainsPayloadSchema`、`rawReleasesPayloadSchema` 与 `rawTicketReceiptSchema` 严格约束。

### 幂等性
- `self-diagnostics-workbench.tsx` 对 3 路并发探测均配置 `cache: 'no-store'` 与独立探针序列号引用（per-probe sequence refs），防止乱序回包覆盖最新检测结果。
- 诊断工单按载荷指纹复用紧凑非 UUID 幂等键（`diag_tkt_*`），防止重试或连点产生重复工单，并将回执规范化格式化为 `DIAG-TKT-XXXXXX`。

### 错误处理
- 对外部探针（`EXTERNAL_PROBES`）诚实标记 `UNAVAILABLE`，不伪造绿色健康态；路由目录配备完整的 `loading.tsx` 与 `error.tsx` 降级边界。
- 非法或畸形后端探测响应经 Zod 校验安全捕获，避免运行时未捕获异常。

### 敏感数据
- `redactDiagnosticText` 全面覆写 Bearer Token、UUID、邮箱、手机号与凭据字段，导出/提交诊断包不含未脱敏敏感信息；`secret-scan.mjs` 扫描零命中。

### 规格逐条对照（含 Tokens v2 / 无障碍 / 触控尺寸）
- **导航与触控规范**：`page.tsx` 提供 `/help`、`/site/domains`、`/site/releases` 关联导航链接且均满足 `min-h-11`（>=44px）触控高度。
- **Tokens v2 与双语对称**：全目录零硬编码十六进制色值、零危险 DOM 调用；`messages.en.json` 与 `messages.zh-CN.json` 共 135 键 100% 对称。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| OBS-1 | Info（非阻塞） | `apps/admin/src/app/help/diagnostics/page.tsx` (L27) | 工作台组件 React `key` 直接拼接为 `` `${session.tenantId}:${session.userId}:${locale}` ``；React `key` 不会渲染至 DOM 属性，无信息泄漏风险，但后续可统一复用类似 `buildScopeHashKey` 的哈希策略以与其他页面保持一致。 | 后续演进建议 |

## 5. 结论

经独立源码审阅与本地门禁实测，任务 `ADM-SELF-DIAGNOSTICS-UI`（PR #1331）在 Zod 严格载荷约束、敏感信息脱敏、幂等工单键复用、探针竞态隔离与外部探测诚实降级方面实现扎实，5 项锁测与 `tsc --noEmit` 全部通过（记录 1 条非阻塞一致性建议），评审结论为 `APPROVED`。
