# 交叉评审报告：M-J3 · 九层测试金字塔、六十模块覆盖与跨九系统隔离质量门禁

- 任务编号：`M-J3`
- 实现作者（actor）：`gemini`
- 评审作者（actor）：`claude`
- 评审结论：`CHANGES_REQUESTED`（6 条中级、3 条低级发现，无高级）

评审范围：提交 `da426ef`（CP-000235）引入的 `packages/launch-readiness/src/quality-gate-matrix.ts`（新增 891 行）、`tests/m-j3-quality-gates.test.ts`、`src/index.ts`、`package.json`、`docs/engineering/QUALITY-GATES-GUIDE.md`；`checks-core.ts` 只改格式。证据 TR-000148。以下行号无前缀者均指 `quality-gate-matrix.ts`。

## 1. 租户隔离

- 基本成立：492-518 行的“只见本租户 SELECT”“越租户 UPDATE 0 行”“`ext_tenant_map` 被拒”都是真实执行的查询。
- 不足：只测 brand 一张表；越租户 INSERT 子项（496-503 行）因 brand 以 `tenant_id` 为主键、乙的行已存在，没有 RLS 也会主键冲突失败，测不出 RLS（低）；九系统隔离（521-579 行）测的是进程内 builtin/sandbox 实现（中，见发现 4）。

## 2. 权限矩阵

- 预置数据与登记审计走 `asPlatform` 并带 staffId 与原因（464、581 行），无越权路径。无发现。

## 3. 幂等性

- 每次运行用随机 suffix 新建租户（455-462 行），runId 互不相同，重复运行不冲突；审计每跑一次插一条，可接受。无发现。

## 4. 错误处理

- 大体失败关闭：锁文件 JSON 损坏直接抛错（242 行），规格目录缺失抛错，未登记的新模块计为未覆盖（432 行）。
- 例外：501、513 行空 catch 吞掉任何异常一律当作“被拦截”（低）。

## 5. 敏感数据

- 只用 example.com 邮箱与随机 UUID，无密钥。无发现。

## 6. 规格逐条对照

- “每层至少一个在跑的样例”：只做 `existsSync`（407 行），不核对 CI 是否执行。
- “60 模块验收栏测试已写好”：靠硬编码映射（169-230 行），不解析规格“验收”栏。
- “跨租户覆盖九个开源系统”：实测 `createAdapterSuite()` 返回的 9 个适配器中 8 个 `builtin`、1 个 `sandbox`，无真实系统。
- 七条主链路、九项检查：调用既有执行器，成立。
- 锁定测试 9 个用例全为正向路径，门禁坏掉时多数不会失败。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 中 | `quality-gate-matrix.ts:169-230,429-440` | “覆盖”= 映射文件存在且至少一个在锁里；不读各模块验收条目，B3/B4/B5、G2-G4 等共用同一文件，部分映射到 SQL 断言脚本；删掉某模块全部用例只留文件，门禁照样通过 | 实测 + 读代码 | 待修复 |
| 中 | `quality-gate-matrix.ts:407`；测试 55-73 行 | 金字塔只查样板文件存在，不核对 CI 执行；TYPE_AND_STATIC 层“样例”是 `tools/accept/run.mjs` 脚本；空文件或整体跳过的测试也能过 | 读代码推断 | 待修复 |
| 中 | `quality-gate-matrix.ts:722` | 模型评估 `scorer` 恒返回 `passed:true`，expected 从不比较，`modelEvalPassed` 不可能为假 | 读代码 | 待修复 |
| 中 | `quality-gate-matrix.ts:521,550-560`；测试 29、34 行；`QUALITY-GATES-GUIDE.md` §2 | 九系统隔离测的是进程内实现，测试强制 `engine:'pglite'`、`TEST_DB=real` 不起作用，但标题与指南写“真库”“九大开源系统”，违反“假实现不许写成真实集成” | 实测 + 读代码 | 待修复 |
| 中 | 测试 1-233 行；事件 seq 3259-3265；`DEVELOPMENT.html` 条目 | 实现、锁定测试、证据均由 gemini 同一提交完成，无独立测试作者记录，但变更日志写“按 J2-03 测试先行锁定” | 读事件日志推断 | 待修复 |
| 中 | 测试 55-202 行 | 全是正向用例，无缺文件、未锁定、RLS 关闭、残留大于 0 等负向用例；把服务方法换成返回常量，除审计计数与文件存在性外断言都能过 | 读代码推断 | 待修复 |
| 低 | `quality-gate-matrix.ts:496-503` | 越租户 INSERT 子项测不出 RLS（见第 1 节） | 读 `0001_init.sql:132-133` 推断 | 建议 |
| 低 | `quality-gate-matrix.ts:604-669` | 视觉回归只比较同一进程两次渲染的摘要，无持久基线与截图 | 读代码推断 | 建议 |
| 低 | `quality-gate-matrix.ts:816-818` | “后台关键接口响应时间”测的是 `runCheck06` 本地耗时，不是接口 | 读代码推断 | 建议 |

修复建议：覆盖判定改为解析规格验收条目或接 TRACEABILITY 的功能点到测试映射；金字塔核对 CI 实际执行清单；模型评估用真实评分；文案如实改为“进程内 builtin/sandbox 适配器、PGlite，未在真库与真实开源系统验证”；补负向用例；由非实现方补写或复核验收测试。

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-m-j3-tests.json`（ok，1 个文件，0 处不一致）
- `pnpm --filter @platform/launch-readiness run test`（2 个文件 23/23 通过）
- 独立脚本调用 `auditSixtyModulesAcceptanceCoverage()`（60/60，锁定文件 123 个）与 `createAdapterSuite()`（8 builtin + 1 sandbox）
- 评审报告结构：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/M-J3-cross-review.md`
