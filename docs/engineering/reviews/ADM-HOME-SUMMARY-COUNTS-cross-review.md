# 独立交叉评审报告：ADM-HOME-SUMMARY-COUNTS

- **评审任务 ID**：`XR-ADM-HOME-SUMMARY-COUNTS`
- **原任务 ID**：`ADM-HOME-SUMMARY-COUNTS`（PR #1430，合并提交 `1f5f3ab09af329e932d61f5d13a323044a131edc`，锁测清单 `.eng/test-locks/adm-home-summary-counts-tests.json`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `apps/admin/src/app/dashboard-summary/page.tsx`
- `apps/admin/src/app/dashboard-summary/loading.tsx`
- `apps/admin/src/app/dashboard-summary/error.tsx`
- `apps/admin/src/app/dashboard-summary/home-summary-model.ts`
- `apps/admin/src/app/dashboard-summary/home-summary-workbench.tsx`
- `apps/admin/src/app/dashboard-summary/messages.en.json`
- `apps/admin/src/app/dashboard-summary/messages.zh-CN.json`
- `apps/admin/tests/adm-home-summary-counts.test.ts`
- `.eng/test-locks/adm-home-summary-counts-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-home-summary-counts-tests.json`
   - 结果：`ok: true, checked: 1, mismatches: []`（退出码 `0`）
2. `(cd apps/admin && ./node_modules/.bin/vitest run tests/adm-home-summary-counts.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - vitest：`1 passed (1)`，`12 passed (12)`（退出码 `0`）
   - tsc：`tsconfig.json --noEmit` 零报错（退出码 `0`）
3. `node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-HOME-SUMMARY-COUNTS-cross-review.md`
   - 结果：通过（`APPROVED`）
4. `node tools/accept/secret-scan.mjs`
   - 结果：零命中通过
5. 源码静态扫描（`apps/admin/src/app/dashboard-summary/*.ts*`）
   - 危险 DOM/脚本调用与硬编码十六进制色值：零命中（`static_hits=0`）
   - 双语消息对称性：`messages.en.json` 与 `messages.zh-CN.json` 均为 61 键，差集为 0（100% 对称）

## 3. J2-04 六维清单

### 租户隔离
- `page.tsx` 强制执行 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session) -> LocalDemoNotice` 隔离守卫，并经 `buildHomeWorkspaceScope` 将租户与成员 36 位 UUID 脱敏为 `WS-*`/`USR-*` 短码及 `scopeKey` 绑定组件 `key`，避免跨租户状态残留。

### 权限矩阵
- `SummaryOverallStatus` 完整区分 `ready`、`degraded`、`failed`、`unauthenticated` 与 `forbidden` 五态，所有快捷跳转路径均为受控站内路由（`/inquiries?status=unreplied`、`/facts?status=candidate`、`/marketing?status=pending`、`/site/releases?status=qa_failed`、`/settings?filter=expiring`、`/analytics`）。

### 幂等性
- `home-summary-model.ts` 为纯同构领域模型（无客户端指令与 Node 专属依赖），主摘要接口（`/api/merchant/home/summary`）与分卡回退端点映射完全确定，单卡刷新重试互不干扰。

### 错误处理
- 严格落实诚实未接入态：当接口返回 `null` 或 `undefined` 字段时渲染为 `unconnected`（“待接入”），绝不将缺失值伪造为 `0`；单卡异常时进入独立 `error` 态并支持单卡重试；目录具备完整 `loading.tsx` 与 `error.tsx`。

### 敏感数据
- `containsRawUuid` 与 `toShortSummaryRef` 拦截并脱敏全部 36 位原始 UUID；`secret-scan.mjs` 扫描零命中。

### 规格逐条对照（含 Tokens v2 / 触控尺寸 / 双语对称）
- **导航与触控规范**：顶栏 `/inquiries?status=unreplied`、`/analytics`、`/` 入口全部满足 `min-h-11`（>=44px）触控高度。
- **Tokens v2 与双语对称**：零硬编码十六进制色值与危险 DOM 调用；`messages.en.json` 与 `messages.zh-CN.json` 共 61 键 100% 对称。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| — | Info | 全量评审范围 | 逐行代码审阅、12 项锁测、类型检查与静态扫描均未发现阻塞性或功能性缺陷。 | 无阻塞项 |

## 5. 结论

经独立源码审阅与本地门禁实测，任务 `ADM-HOME-SUMMARY-COUNTS`（PR #1430）完整实现了五类实时待办计数、近七天经营统计诚实未接入态（严禁 `null -> 0`）与单卡故障隔离重试，12 项锁测与 `tsc --noEmit` 全部通过，评审结论为 `APPROVED`。
