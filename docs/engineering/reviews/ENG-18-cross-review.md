# 交叉评审报告：ENG-18 · 跨分支领取锁（eng-claims）

- 任务编号：`ENG-18`
- 实现作者（actor）：`claude.project-thread-yjd87e`
- 评审作者（actor）：`claude.project-thread-du7ewm-xr`
- 评审结论：`CHANGES_REQUESTED`（中 1 条、低 4 条；核心语义符合规格）

评审范围：PR #37 合入的改动（`git diff 369506e^1...369506e^2`：`tools/eng/lib/claims.mjs`、`tools/eng/cli.mjs` 接线、`tools/eng/tests/eng18-remote-claims.test.mjs`、锁定清单 `.eng/test-locks/ENG-18-tests.json`），对照 `docs/engineering/ENG-STATE-SPEC.md` §5.1。评审方是另一个 Claude 云端会话（分支 `claude/project-thread-du7ewm-xr`，非实现分支），加一个独立的只读审查子代理；实测在临时目录里用本地 bare 远端加 6 个工作区直接调 `claims.mjs`，没有推送真实远端。未改动任何实现与测试。

## 必查六维清单（J2-04）

- [x] **租户隔离**：不适用（工程工具，不涉及租户数据）。
- [x] **权限矩阵**：`release`、`renew` 只按分支判定，别的分支即使用同名 Agent 也改不了、撤不掉（测试 1b、11）；`release` 允许清掉别人已过期的记录，无害。
- [x] **幂等性**：6 个工作区并发领同一任务，恰好 1 个写入成功；推送不带 `+`、要求快进；同分支重领为续期，`claimed_at` 不变；本地认领失败只撤销本次新写的领取（测试 6、6b、6c）。
- [ ] **错误处理**：远端不可达、钩子拒绝都返回 `claims_unreachable` 且不做本地认领；但 **`claims.json` 解析失败时被当成空文档，下一个写入者会清空所有人的领取**（中 M1），与 §5.1“宁可不领”相反；单条坏记录让 `next` 抛错（低 L1）。
- [x] **敏感数据**：不涉及；git 调用用 `spawnSync` 参数数组，任务 ID 与分支名不经 shell。
- [ ] **规格逐条对照**：§1 第 29 行要求按 ID 取状态只看对象自己的属性，`claims.mjs` 未遵守（低 L2）；其余条款符合（见下）。

## 规格逐条核对（符合的部分）

- 原子性：fetch → commit-tree → 快进推送；non-ff、fetch first、cannot lock ref 算争用并重试，最多 6 次后 `claims_contended`；pre-receive、update 钩子拒绝直接 `claims_unreachable` 不重试（实测）。
- 失败即不领：路径不存在、端口拒连都返回 `claims_unreachable`，CLI 在本地认领之前就抛错（`cli.mjs:458-464`，测试 9）；任务不存在先报 `not_found`，不去远端占位。
- 过期：恰好 6 小时不算过期，超过才算，与 `now - hb > ttl` 一致；接手时写 `prev`。
- PR 标题过滤：`XR-FIX-A` 不命中 `FIX-A`，`FIX-A-B` 也不命中。
- 不碰工作区：hash-object、mktree、commit-tree 加私有引用 `refs/eng/claims`（测试 12）。
- `ENG_CLAIMS=off` 已在 `conductor.mjs:265`、`github/cli.mjs:219` 生效；检查点后的自动续期失败被吞掉，不影响检查点。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 中 | `tools/eng/lib/claims.mjs:68-74`（`parseDoc`）、`:124-133`（`update`） | M1：远端 `claims.json` 解析失败时当作空文档，下一个写入者在空文档上提交，所有未过期领取被清空。实测：手工推一个截断的 `claims.json`（brX 持有 T-1，心跳 2099 年），br1 `acquire T-1` 返回 `ok:true, written:true`，brX 的领取被覆盖。触发需有人绕过 eng 命令写该分支 | 实测（本地 bare 远端） | 待修（FIX-ENG-18：解析失败返回 `claims_corrupt` 并拒绝写入，只有分支不存在时才当空文档） |
| 低 | `claims.mjs:288-289`、`:196-197` | L1：`claims` 里一条值为 `null` 时 `takenElsewhere` 抛 TypeError，违反“`next` 联网失败只警告”；`release` 清理循环同样 | 实测 | 建议（FIX-ENG-18） |
| 低 | `claims.mjs:157`、`:191` | L2：`doc.claims[task]` 不只看自有属性。领取 `constructor`、`toString` 时 `took_over` 是函数、记录多出 `prev: {}`；对从未领取的 `valueOf` 执行 `release` 推了一个空提交并提示“已撤销”。`__proto__` 已被 `assertId` 挡住 | 实测 | 建议（FIX-ENG-18：`Object.hasOwn` 或 `Object.create(null)`） |
| 低 | `tools/eng/cli.mjs:498` | L3：游离 HEAD 时 `next` 调 `takenElsewhere` 没传 `agent`，自己的无分支记录也会被当成别人的过滤掉 | 读代码推断（plausible） | 建议 |
| 低 | `claims.mjs:12`、`:262`、`:297` | L4：只设 `GIT_TERMINAL_PROMPT=0`，没给 ssh 设 `BatchMode`（遇口令提示要等满 30 秒）；推送超时被杀但远端已收下时，本地报不可达而远端留下领取；REST 兜底只取第一页 100 个 PR；同名 `head.ref` 的 fork PR 会被当成本分支的 PR | 读代码推断（plausible） | 建议 |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/ENG-18-tests.json`（ok，0 处不一致；注意锁定清单文件名是 `ENG-18-tests.json`）
- 锁定测试：`node --test tools/eng/tests/eng18-remote-claims.test.mjs`（26/26）
- 实测脚本（并发 6 工作区、坏文档、原型属性 ID）放在评审会话临时目录，未入库
- 统一验收门禁：未重跑 `pnpm accept`（只读评审）

## 结论

- ENG-18 重开，修复走 `FIX-ENG-18`（先由非实现方补锁定测试）。修复要改 `tools/`，按 ENG-19 属受保护路径，PR 需所有者贴 `agents:manual`。
- 核心互斥与失败即不领的语义成立，现网可继续使用；M1 只在有人绕过 eng 命令写 `eng-claims` 时触发。
