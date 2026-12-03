# 交叉评审报告：C1-VAR · 区块实例级样式 `_variant`

- 任务编号：`C1-VAR`
- 实现作者（actor）：`claude.project-thread-swz5xn`
- 评审作者（actor）：`claude.project-thread-du7ewm-xr`
- 评审结论：`APPROVED`（无高、中级发现；低 2 条）

评审范围：提交 `0709780`（经 PR #41 合入，`e3f6af7`；代码原出 PR #14 `claude/project-thread-b4kea0`）：`packages/sitespec/src/{page,validate,migrate,block,json-schema}.ts`、`apps/renderer/src/compiler.ts`（Hero）、`packages/editor-engine/src/engine.ts` 与 `packages/guards/src/c6-release-qa.ts` 的非正文键。规格依据：`docs/spec/modules/C1-站点配置与组件库.md` C1-04 行，`docs/engineering/SITE-BLOCKS-AND-EDITOR-2026-12-01.md`。评审方是另一个 Claude 云端会话（分支 `claude/project-thread-du7ewm-xr`，非实现分支、非原 PR #14 分支），加一个独立的只读审查子代理；探针脚本放在评审会话临时目录，未改动实现与测试。

## 必查六维清单（J2-04）

- [x] **租户隔离**：不适用（站点配置的数据形状与渲染，不涉及表与查询）。
- [x] **权限矩阵**：锁定区块不能改样式：给锁定的 h1 改 `_variant` 报 `validation_failed`、`lockedBlockIds:["h1"]`（整块 canonical 比对，`patch.ts:178-182`）。
- [x] **幂等性**：渲染输出确定；读不到 `_variant` 时退回主题设置，与改动前一致。
- [x] **错误处理**：失败关闭。只认区块声明过的变体（`validate.ts:116-118`），未知值、无变体区块设值、`constructor` 一律 `unknown_variant`；格式 `^[a-z][a-z0-9-]{1,39}$`（`page.ts:56、65`），含引号、空格、`null` 都 `invalid_shape`。
- [x] **敏感数据**：不涉及。渲染时 `_variant` 经 `escapeHtml` 写入 class（`compiler.ts:310、82-84`），且编译前先过 `validateSite`（`compiler.ts:985-990`、`incremental.ts:170`）。
- [x] **规格逐条对照**：C1-04 “每个区块可单独换样式、AI 补丁可改样式”成立；`_` 前缀夹带字段被 strictObject 拒（只剥 `id`、`_v`、`_variant`）；`__proto__` 路径与键被拒；给模型的 JSON Schema 只在声明变体的区块（Hero、ProductGrid）带 `_variant` enum，props `additionalProperties:false`；`defineBlock` 拒区块自声明 `_variant`、非法与重名变体（`block.ts:50-53`）；旧页面迁移保留 `_variant`（`migrate.ts:26、42`）；改样式不把译文标过期、不被当正文扫描。锁定测试未被改动。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 | `packages/sitespec/src/block.ts:50-53`、`migrate.ts:42` | L1：规格写“区块升级时变体只增不删”，代码无强制。将来删变体后旧页面保留旧值，校验报 `unknown_variant` 导致发不出去（失败关闭，不静默），缺迁移期提示或改写路径 | 读代码推断（plausible） | 建议（区块注册或测试加“变体只增”快照断言，随 C1-BLK2） |
| 低 | `migrate.ts:42` | L2：原数据无 `_variant` 时，迁移函数输出里的 `_variant` 会经 `...props` 留下；后续校验兜住 | 读代码推断（plausible） | 建议 |

已知延后项（不计入）：Hero 各变体 CSS 相同、ProductGrid 等区块忽略 `_variant`（C1-BLK2）；编辑器应拒改 `_` 前缀键与 id（C3-PUCK）；Figma 6 种 Hero 样式只声明 3 种。

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-c1-var-tests.json`（ok，2 个文件，0 处不一致）
- 包测试：`@platform/sitespec` 1524、`@platform/renderer` 44、`@platform/editor-engine` 21、`@platform/guards` 125，全部通过
- 统一验收门禁：未重跑 `pnpm accept`（只读评审）

## 结论

APPROVED：C1-VAR 可标 `completed`。L1 建议随 C1-BLK2 补“变体只增”断言。纯单元测试，不涉及数据库。
