# 交叉评审报告：XR-D5-CHAT-INCREMENTAL · 按客服开关刷新增量页面与资源

- 评审任务：`XR-D5-CHAT-INCREMENTAL`
- 任务编号：`D5-CHAT-INCREMENTAL`（Wave 4 P1，PR #1156，合并提交 `8123f44c8667ea31d460be157f33ef42358bc0f4`，实现分支 `agent/agy1-d5-chat-incremental`）
- 实现作者（actor）：`gemini-agy1`
- 评审作者（actor）：`gemini-agy2`
- 评审结论：`APPROVED`
- 评审日期：`2026-12-19`

## 一、评审范围与证据基线

本次独立交叉评审由非实现分支、非 `agy1` 异体工位（`gemini:agy2`，工作分支 `agent/agy2-xr-d5-chat-incremental`）执行，逐行核查 PR #1156（合并提交 `8123f44c`）的全部代码与锁测变更：

1. `apps/renderer/src/incremental.ts`（`+52 / -2` 行）：新增 `findChatLauncherBlockProps`、`hasExplicitChatFacts`、`usableChatFactsSnapshot`，在增量脏页判定中纳入客服开关有效注入态变化与可用事实快照变化，并在整站开关切换导致零页面可复用时切换 `mode` 为 `FULL_REBUILD`；
2. `apps/renderer/tests/d5-chat-incremental.test.ts`（231 行，4 组增量/全量等价性验收测试）与 `.eng/test-locks/d5-chat-incremental-tests.json`。

## 二、必查六维清单（J2-04）

- [x] **租户隔离**：纯无状态静态站点增量编译器逻辑，仅消费单站点当版 `previousInput`/`nextInput` 与 `previousArtifact`，不涉及跨租户共享缓存或外部网络读取。
- [x] **权限矩阵**：不涉及后端鉴权角色变更；客服浮窗是否注入严格依据当版 `enableStorefrontChat === true` 或页面显式配置 `ChatLauncher` 区块，关闭后彻底清除页面浮窗与依赖脚本，避免残留未授权入口。
- [x] **幂等性**：`usableChatFactsSnapshot` 按 `f.id` 稳定字典序排序、取前 12 条并经 `canonicalJson` 序列化，保证相同输入下脏页判定完全确定；锁测验证开→关、关→开与引用事实变更后的增量产物与全量编译产物逐字节一致。
- [x] **错误处理**：`findChatLauncherBlockProps` 对非对象区块、非数组 `props` 槽位与非数组 `publishedFactsSummary` 均安全防御跳过，不抛出运行期异常；若上一版缺失期望页面文件路径仍保守标记脏页（fail-closed 重编）。
- [x] **敏感数据**：仅对 `isFactUsable(..., today)` 过滤后的已确认未过期公开事实生成对比快照，不引入未确认或过期事实；锁测使用合成数据，`secret-scan` 0 命中。
- [x] **规格逐条对照**：完整满足 D5 客服浮窗开关切换时刷新增量页面与脚本资源的验收目标；测试锁 `.eng/test-locks/d5-chat-incremental-tests.json` SHA-256 校验通过且 4/4 用例实测全绿。

## 三、发现清单

未发现任何高危（High）或中危（Medium）缺陷；记录 2 项低危观察：

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低（观察 O-01） | `apps/renderer/src/incremental.ts:214-228` | `findChatLauncherBlockProps` 在发现首个 `ChatLauncher` 区块后立即返回；若单页极少数情况下存在多个 `ChatLauncher` 区块且首个显式指定了 `publishedFactsSummary` 而第二个未指定，可能跳过全局事实快照对比。 | 读代码核验 | 非阻塞 |
| 低（观察 O-02） | `apps/renderer/src/incremental.ts:239` | `usableChatFactsSnapshot` 硬编码 `.slice(0, 12)` 与主编译器一致，后续可将上限抽取为渲染包内共享常量以防两处漂移。 | 读代码核验 | 非阻塞 |

## 四、核验命令记录

- 合并提交核查：`git show --stat 8123f44c` → 4 个文件变更（`+309 / -2`）
- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/d5-chat-incremental-tests.json` → `{ "ok": true, "checked": 1, "mismatches": [] }`
- 锁定验收测试（主仓实跑）：`pnpm --filter @platform/renderer exec vitest run tests/d5-chat-incremental.test.ts` → `Test Files 1 passed (1)`，`Tests 4 passed (4)`（`272ms`）
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/D5-CHAT-INCREMENTAL-cross-review.md` → `ok: true`
- 密钥与敏感信息扫描：`node tools/accept/secret-scan.mjs` → `0` 处疑似密钥
