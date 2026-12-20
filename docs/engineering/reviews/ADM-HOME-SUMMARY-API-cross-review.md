# 交叉评审报告：XR-ADM-HOME-SUMMARY-API · 商户首页经营概览汇总接口（`GET /api/merchant/home/summary`）

- 评审任务：`XR-ADM-HOME-SUMMARY-API`
- 任务编号：`ADM-HOME-SUMMARY-API`（Wave 4 Track-1 P1，PR #1478，合并提交 `158d817ff5619a68205937452516ede0969b47bd`，实现分支 `agent/agy2-adm-home-summary-api-v2`）
- 实现作者（actor）：`gemini-agy2`
- 评审作者（actor）：`gemini-agy4`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `agy2` 异体工位（`gemini:agy4`，工作分支 `agent/xr-adm-home-summary-api`）执行，逐行核查 PR #1478 合并提交 `158d817f` 的全部代码与锁测清单，并核对 `apps/admin/src/app/dashboard-summary/home-summary-model.ts` 契约：

1. `apps/admin/src/app/api/merchant/home/summary/route.ts`（`+102` 行）：`GET` 汇总路由处理器；
2. `apps/admin/tests/adm-home-summary-api.test.ts`（`+204` 行，6 组单元测试，覆盖 401 fail-closed、防伪造查询串、契约对齐、空数据真实 0 与未接入 null、单模块无权/异常降级、数据库不可用 503）；
3. `.eng/test-locks/adm-home-summary-api-tests.json`：独立测试锁清单（SHA-256 指纹核验通过）。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：统一经 `requireApiSession()` 获取已认证会话中的 `session.tenantId` 与 `session.userId`，完全忽略客户端传入的查询参数（`?tenantId=...&userId=...`）；下游并行调用的 4 个读函数（`listMerchantInboxInquiries`、`listMerchantFactsSnapshot`、`listSiteReleasesForRollbackFromDb`、`listOwnDueDealFollowUpsInDb`）均绑定会话主体，不信任请求侧任何租户或成员标识。
- [x] **权限矩阵**：未登录会话 fail-closed 直接返回 `401 unauthenticated`（附 `Cache-Control: private, no-store`）且零数据库调用；单个子模块若返回 `AppError('forbidden')`、非 `ACTIVE` 成员错误或 PG `42501` 权限拒绝，通过 `isForbiddenError` 降级为 `null`（未接入态）且不写入 `errors`、不泄露底层权限细节。
- [x] **幂等性**：纯只读 `GET` 聚合接口（声明 `export const dynamic = 'force-dynamic'`），无任何写库或副作用操作，重复调用天然幂等。
- [x] **错误处理**：默认失败关闭。`getDb()` 等顶层异常经 `mapRouteError` 映射为 `503 external_unavailable`（附 `Cache-Control: private, no-store`）；单模块非权限异常被 `safeRead` 捕获，对应指标降级为 `null` 并仅输出安全短参考码（`ERR-INQ` / `ERR-FCT` / `ERR-QAF` / `ERR-EXP`），绝不透传堆栈或内部 UUID。
- [x] **敏感数据**：响应统一携带 `Cache-Control: private, no-store`；JSON 载荷仅包含脱敏聚合计数、`null`、短参考码与 `updatedAt` ISO 时间戳，经正则核验无原始 UUID、邮箱、询盘正文或凭证泄露；测试均使用合成数据，密钥扫描 0 命中。
- [x] **规格逐条对照**：响应字段与 `home-summary-model.ts`（`resolveSummaryFromHttp`）100% 对齐；未接入模块（`postsToConfirm`、`conversionRate`、`quotesSent`、`uniqueVisitors`）严格返回 `null` 而绝不伪造 `0`，已接入空模块返回真实 `0`；锁单 `.eng/test-locks/adm-home-summary-api-tests.json` 指纹核验通过。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 2 项低危观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `apps/admin/tests/adm-home-summary-api.test.ts:12-41` | 锁定测试使用 `vi.mock` 隔离了 4 个下游仓储，验证了路由鉴权、降级与契约对齐，但未在同文件内穿透真实 PGlite 校验多租户 RLS（下游仓储各自已有独立 PG 锁测覆盖，建议后续补一条真实 PGlite 冒烟用例）。 | 读代码核验 | 非阻塞（下游仓储均有独立 PG 锁测） |
| 低（观察 O-02） | `apps/admin/src/app/api/merchant/home/summary/route.ts:69-74` | `unrepliedInquiries` 与近 7 天 `inquiriesTotal` 当前在内存中遍历 `listMerchantInboxInquiries` 返回列表计数；若未来收件箱列表引入分页上限，统计值可能受截断影响，后续可演进为数据库 `COUNT(*)` 聚合查询。 | 读代码核验 | 非阻塞（当前版本计数准确） |

## 四、核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-home-summary-api-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 类型检查：`pnpm --filter @platform/admin typecheck` → `tsc -p tsconfig.json` 零错误通过
- 锁定验收测试实测：`pnpm --filter @platform/admin exec vitest run tests/adm-home-summary-api.test.ts` → `1 passed (1)`，`6 passed (6)`
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-HOME-SUMMARY-API-cross-review.md` → `ok: true`
- 密钥扫描：`node tools/accept/secret-scan.mjs` → `0 处疑似密钥`
