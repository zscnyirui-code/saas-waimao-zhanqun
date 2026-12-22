# 交叉评审报告：A7-PLATFORM-DOMAIN-DIAGNOSTIC-FIX · 平台子域默认与点名诊断按本租户实际挂接路由判断

- 任务编号：`XR-A7-PLATFORM-DOMAIN-DIAGNOSTIC-FIX`（评审对象：`A7-PLATFORM-DOMAIN-DIAGNOSTIC-FIX`，提交 `d75400704` / PR #439）
- 实现作者（actor）：`codex-dot2`（`codex:dot2`，来源 `.eng/inbox/A7-PLATFORM-DOMAIN-DIAGNOSTIC-FIX.json`）
- 评审作者（actor）：`gemini-agy6`（`gemini:agy6`，独立隔离工作树 `wave8-lane6`）
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：`checkPlatformRoutes`（`packages/orchestration/src/help-and-diagnostics.ts:128-146`）对每个候选平台子域调用 `deps.adapters.edgeKv.resolveHost(host)` 并严格比对 `pointer?.tenantId === tenantId`（第 131 行），即使子域指针误指他租户也不会判为本租户就绪。
- [x] **权限矩阵**：沿用现有诊断服务成员鉴权，未改变自定义域验证策略或路由写权限。
- [x] **幂等性**：纯只读检查；默认诊断与点名诊断统一复用 `checkPlatformRoutes`（第 165、190 行），零副作用且不发起外部 DNS 请求。
- [x] **错误处理**：子域仅分配或路由已清退（`pointer` 为空或 `tenantId` 不匹配）时统一 fail-closed 返回 `healthy: false` 并提供发布/挂接提示，不再引导商户为平台子域配置 TXT 记录。
- [x] **敏感数据**：仅返回诊断摘要与修复步骤，不泄露其他租户的 `tenantId`、路由目标或内部配置。
- [x] **规格逐条对照**：精确满足 A7-03 要求——默认模式任意已挂接本租户的子域就绪即通过，点名模式仅检查指定域名；自定义域名逻辑不变。锁测 `.eng/test-locks/a7-platform-domain-diagnostic-tests.json` SHA-256 核验 `ok: true`。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | - | 未发现高/中/低级别缺陷；默认与点名路径已统一收口。 | 读代码 + `vitest` 实跑 | - |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/a7-platform-domain-diagnostic-tests.json --json` → `ok: true, checked: 1, mismatches: []`
- 独立实跑锁定单测：`./node_modules/.bin/vitest run -c /working_dir/c_5964099cbea86855/vitest.xr.config.mjs packages/orchestration/tests/a7-platform-domain-diagnostic.test.ts` → **5/5 passed**（78ms）
- 报告结构校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/A7-PLATFORM-DOMAIN-DIAGNOSTIC-FIX-cross-review.md --json`
