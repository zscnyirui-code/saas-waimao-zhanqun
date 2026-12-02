# 交叉评审报告：ENG-10 · Figma 项目文件、设计令牌同步与页状态账本登记

- 任务编号：`ENG-10`
- 实现作者（actor）：`gemini`
- 评审作者（actor）：`claude`
- 评审结论：`CHANGES_REQUESTED`（2 条中级、3 条低级发现）

评审范围：Gemini 提交 `9dc43fe`（CP-000203，`apps/admin/src/app/globals.css` +3 行、`docs/engineering/FIGMA-MISSING-PAGES-AND-PROMPTS.md`、`.eng`）；账本从 158 页扩到 190、200 页的后续提交 `f5ba314`、`14917fe`、`230d7b3`；令牌值后续变化的对照提交 `3fce585`。证据 TR-000138（`git_head=dbbf7a1`，`dirty=true`）。评审方没有 Figma 访问，只核对仓库内记录。

## 1. 租户隔离

- 不适用：改动只涉及工程账本、文档和 CSS 令牌，没有数据表、路由或租户数据。

## 2. 权限矩阵

- 不适用：不涉及 `packages/core/src/authz.ts` 与角色授权格。

## 3. 幂等性

- `figma upsert` 按 id 覆盖写入（`tools/eng/lib/records.mjs:709-722`），重复登记不会产生重复条目。无发现。

## 4. 错误处理

- 不适用：没有新增运行时代码。

## 5. 敏感数据

- 全仓（不含 `node_modules`、`.git`）检索 `figd_`、`FIGMA_TOKEN`、`X-Figma-Token` 无命中，只有文件 key 与 URL。无发现。

## 6. 规格逐条对照

验收原文：“Figma 文件已建并登记；令牌以代码为准同步；恢复流程能重新识别”。

- “Figma 文件已建并登记”：成立。`figma show` 显示 1 个文件、200 页、7 个组件、1 个令牌集。
- “恢复流程能重新识别”：对文件成立（`recover` 输出已登记 1 个文件）；对令牌不成立，见发现 1。
- “令牌以代码为准同步”：不成立，见发现 1、2。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 中 | `.eng/state.json` 令牌集 `tokens-v1`；`apps/admin/src/app/globals.css:16-36`；`docs/engineering/FIGMA-MISSING-PAGES-AND-PROMPTS.md:27-29` | 令牌账本与代码已不一致：账本与文档记 ink `#161B22`、brand `#0B57D0`、sidebar `#0f1b2d`，当前代码是 ink `#0f172a`、brand `#4f46e5`、sidebar `#090d16`，另有 info、scrim、shadow 等新增变量；令牌集仍是 v1 `verified`，200 页的 `tokens_version` 仍为 1。漂移来自后续 `3fce585`，但 ENG-10 没有留下检测漂移的手段：账本不记 globals.css 哈希，`tools/eng/lib/recover.mjs:162` 只计数。 | 实测（`git show`、grep、读 state.json） | 待修复 |
| 中 | 令牌集记录；TR-000138 | “双向同步”说法夸大：仓库里没有 Figma 与代码间的同步代码，只有手工 `figma upsert`。TR-000138 只检查 CSS 里有 3 个字符串、页数不少于 158，不比对令牌值，等于拿自己写的账本验证自己。 | 读代码与 `.eng/evidence/TR-000138.log` | 待修复 |
| 低 | `.eng/state.json` `figma.pages` | 200 页全部为 `designed`，无截图或核对证据；158→200 页的扩充发生在证据运行之后。账本本身注明“只是线索”。 | 实测（统计字段） | 建议，不阻塞 |
| 低 | 令牌集变量数 28 | `9dc43fe` 时 globals.css 颜色加圆角 21 个、加字体 22 个，与账本 28 对不上（可能含 Figma 侧额外变量，未核实）。 | 读代码推断 | 建议，不阻塞 |
| 低 | `FIGMA-MISSING-PAGES-AND-PROMPTS.md:1`；页账本 viewport | 标题写 v3，正文已到 v5 / 200 页；viewport 取值 `mobile` 与 `mobile-390` 混用。 | 实测 | 建议，不阻塞 |

修复建议：按当前 globals.css 升级令牌集版本并记录源文件 SHA-256；在 `recover` 中比对哈希报告令牌漂移，并补一条测试；把“双向同步”改为如实描述；修复后重新留证据。

## 核验命令记录

- `pnpm --filter @platform/admin run typecheck`：通过
- `pnpm --filter @platform/admin run test`：1 个文件 4/4 通过（只有 `health.test.ts`，与令牌、Figma 无关）
- `node tools/eng/cli.mjs figma show`：文件 1、页面 200、组件 7、令牌集 1
- `node tools/eng/cli.mjs recover`：Figma 段已登记 1 个文件，`token_sets.verified` 1
- 测试文件指纹核验：ENG-10 没有锁定清单（无独立验收测试），不适用
- 评审报告结构：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ENG-10-cross-review.md`
