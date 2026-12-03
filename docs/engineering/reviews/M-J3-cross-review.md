# 交叉评审报告：M-J3 · 测试与质量门禁（九层金字塔、六十模块覆盖、跨系统隔离）

- 任务编号：`M-J3`
- 实现作者（actor）：`gemini`
- 评审作者（actor）：`claude`
- 评审结论：`CHANGES_REQUESTED`（中 4 条、低 2 条；M-J3 重开，修复任务 `FIX-M-J3`）

评审范围：`main` 上的 `packages/launch-readiness/src/quality-gate-matrix.ts`（最后改动 `da426ef`），锁定测试 `packages/launch-readiness/tests/m-j3-quality-gates.test.ts`（`locks-m-j3-tests.json`），对照规格 `docs/spec/modules/J3-测试与质量门禁.md` 与 `docs/TESTING.md`。评审由 Claude 主会话与一个独立只读审查子代理完成，没有改动任何实现或测试。

复现脚本：
- [m-j3/cov.mjs](m-j3/cov.mjs)：模块覆盖对账。
- [m-j3/inj.mjs](m-j3/inj.mjs)：注入层计数。

运行方式：`node --experimental-strip-types docs/engineering/reviews/m-j3/<脚本>`。

**总体判断：** 门禁能跑，也真的接进了 CI（`agents-ci.yml` 跑 `pnpm accept`，`tools/accept/run.mjs` 跑各包 test 脚本），失败时 CI 会变红。问题在九层里有四层的核心判定是恒真或自报的：视觉回归、模型评估、提示注入、模块覆盖。

## 1. 租户隔离

- 自建库部分在 PGlite 上实测了 RLS，但只覆盖 `brand` 一张表和 `ext_tenant_map` 的拒读（`quality-gate-matrix.ts:492-518`）。
- “跨九系统隔离”断言的对象是 `createAdapterSuite()` 的 builtin 内存实现（`:521-579`），按租户分键的 Map 天然隔离，没有触达任何真实系统。
- **中**：变更日志（`DEVELOPMENT.html` 中 M-J3 条目）、测试标题（`m-j3-quality-gates.test.ts:100`）、源码注释（`:520`）都写成九大开源系统隔离“实测”。这违反 CLAUDE.md“假实现不许写成真实集成”。真实系统的隔离验证应如实记为未做。

## 2. 权限矩阵

- 基本不适用。唯一相关的是 holdout 拒绝 `developer_debug` 读取，已实测（`:706-713`）。

## 3. 幂等性

- 不适用。门禁只做核验，每次运行用随机后缀新建租户，不产生对外副作用。

## 4. 错误处理

- 低（读代码推断，plausible）：`catch {}` 把任何异常都当成“已拦截”（`:501-503`、`:513-515`、`:772-774`）。SQL 写错、连接断开也会让 `crossInsertBlocked` 为真。应只把权限拒绝类错误（SQLSTATE `42501` 或 RLS 违规）计为拦截，其余错误判门禁失败。

## 5. 敏感数据

- 不适用。没有密钥，只用了 example 域名的邮箱。

## 6. 规格逐条对照

- 锁定测试未被改动：`verify-tests` 结果 ok，0 处不一致。`@platform/launch-readiness` 23/23 通过。
- **中 · 视觉回归没有基线**（`:617-659`）：同一进程把同一份代码渲染两次，比较两次的哈希；全仓找不到入库的快照基线，改了主题 CSS 门禁照样是绿的。规格要求“组件×主题截图对比”。
- **中 · 模型评估与注入层恒真**：
  - 模型评估：`:722` 的 scorer 固定返回 `passed: true`，不调用任何模型或回放输出。
  - 注入层：`:733-741` 只检查包裹格式，不检查是否检测到注入。实测语料 96 条全部计为“已隔离”，但真正检测到注入的只有 9 条；拿 90 条正常文本去跑，同样 90/90 计为“已隔离”。
- **中 · 60 模块覆盖靠手写清单**：
  - 清单硬编码在 `:169-230`；`:433-439` 只要文件存在、且有任一文件被锁定就算覆盖，不对照规格“验收”一栏的条目。
  - 实测：A7、C5、G2、G3、J1、J4 映射到的测试文件里根本没出现模块代号。
  - 多处一个文件同时顶 4 到 5 个模块，例如 `pkg33-calendar-analytics-economics.test.ts` 对应 F2/G2/G3/G4/I4。
  - J3 自己映射到自己的测试文件。
  - 因此报出的“60/60 覆盖”是自报。
- 低 · 性能预算层名不副实：
  - `:816-818` 计时的是 `runCheck06DeterministicGuards`，不是规格要求的后台关键接口响应时间。
  - 没有测任何 Core Web Vitals，变更日志却写了“CWV 性能预算”。
  - 九层样板只用 `existsSync` 检查文件是否存在（`:407`）。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 中 | `packages/launch-readiness/src/quality-gate-matrix.ts:617-659` | 视觉回归无入库基线，检测不到回归 | 读代码 + 全仓检索 | 待修（FIX-M-J3） |
| 中 | `quality-gate-matrix.ts:722、733-741` | 模型评估 scorer 恒真；注入层只验包裹格式，正常文本也计为隔离 | 实测 `m-j3/inj.mjs` | 待修 |
| 中 | `quality-gate-matrix.ts:169-230、433-439` | 60 模块覆盖靠手写清单与文件存在，不对账验收条目 | 实测 `m-j3/cov.mjs` | 待修 |
| 中 | `DEVELOPMENT.html` M-J3 条目、`m-j3-quality-gates.test.ts:100`、`quality-gate-matrix.ts:520` | 内存假实现写成“九大开源系统隔离实测” | 读代码 | 待修（改表述，记未验证） |
| 低 | `quality-gate-matrix.ts:501-503、513-515、772-774` | 任意异常都计为“已拦截” | 读代码推断 | 建议 |
| 低 | `quality-gate-matrix.ts:407、816-818` | 性能预算不测接口与 CWV；样板只验文件存在 | 读代码 | 建议 |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j3-tests.json`（ok，0 处不一致）
- 包测试：`pnpm --filter @platform/launch-readiness run test`（23/23）
- 复现：`node --experimental-strip-types docs/engineering/reviews/m-j3/cov.mjs`、`node --experimental-strip-types docs/engineering/reviews/m-j3/inj.mjs`
- 统一验收门禁：`pnpm accept`（见本次任务收尾记录）
