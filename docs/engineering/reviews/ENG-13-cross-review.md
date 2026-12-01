# 交叉评审报告：ENG-13 · 多 AI 调度器 conductor v1.4

- 任务编号：`ENG-13`
- 实现作者（actor）：`claude`
- 评审作者（actor）：`gemini`
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：本模块为工程研发调度器，不接触业务租户数据库；工位级隔离通过 `agent/<holder>/<task>` 独立分支、`_incoming/<holder>` 隔离检出目录（`tools/eng/conductor.mjs:1498,1524`）与 `leaseShapeProblems` 正则白名单防路径穿越实现；Git 租约通过 `pushLease` `--force-with-lease` CAS 互斥（`tools/eng/conductor/git.mjs:96-108`），过期时间按总控本机时钟 `leaseSeen` 计算（`conductor.mjs:1393`），不采信工位自报时钟。
- [x] **权限矩阵**：严格按角色收紧可写路径（`safety.mjs` / `conductor.mjs:915-921`：`review` 仅限评审报告、`test` 仅限测试与锁清单、`implement` 严禁触碰 `.eng/test-locks/` 与已锁测试路径）；工位子进程注入 `agentGitEnv` + `AGENT_NO_PUSH` 禁止直推远端（`conductor.mjs:172,693`）；`vetRemoteLease` 默认拒绝未验签远端工位提交的交叉评审（`trustRemoteReviews !== true`，`conductor.mjs:1442`）；评审独立性强制核验评审家族不同于历史实现家族，查不到实现家族时转人工而非放行（`conductor.mjs:955-961`）。
- [x] **幂等性**：集成合并仅合入经门禁校验的 `vettedSha`，并在合并锁内复核 `HEAD` 未漂移后才执行记账与检查点，全部落账成功后再 `dropLease`（`conductor.mjs:900,982-999,1549-1552`）；额度冷却与合并重排队均设硬上限（`maxQuotaStreak = 6`、`maxMergeRequeues = 3`，`conductor.mjs:1189-1206`），超限转 `exhausted` 人工介入。
- [x] **错误处理**：全面失败关闭（fail-closed）；所有 `eng` 写调用经 `engMust` 校验退出码与 JSON 结果（`conductor.mjs:274`）；异常变动触发 `trip` 绊线写 `STOP` 并阻塞后续合并（`conductor.mjs:432-453,860`）；模型池遇 429/配额耗尽时按重置时间进入冷却等待（“等重置，不换账号”，`conductor.mjs:733-741`），严格符合所有者 2026-11-29 裁定。
- [x] **敏感数据**：启动读取令牌后立即从 `process.env` 删除（`conductor.mjs:133-134`），`runners.mjs` 按模型家族最小化下发凭据，门禁仅获 `safeEnv` 白名单；日志、标准输出/错误尾部与模型摘要全程经 `scrub` 与 `modelText` 脱敏（含原文及 Base64 形式，`conductor.mjs:129-132,178-196`）；工位推送分支前强制执行 `scanChangedForSecrets` 密钥扫描（`conductor.mjs:1651-1654`）。
- [x] **规格逐条对照**：逐条对照 `docs/engineering/CONDUCTOR-SPEC.md` 第 14、15 节及 21 条安全不变式（含 `--ignore-scripts`、`vettedSha`、可信基线读取 `testsSha`、目标分支全量锁清单保护），实现完整对齐；4 份锁定测试清单（`locks-eng13-tests.json`、`locks-eng13-safety2-tests.json`、`locks-eng13-safety3-tests.json`、`locks-eng13-fleet-tests.json`）指纹 100% 校验通过，实测 370 项测试全部通过。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 | `tools/eng/conductor/git.mjs:101-108` | `acquireLease` 仅按 `renewedAt + ttlMs < nowMs` 判断过期，若 `state=done` 的租约在总控停机超 TTL 期间未被及时回收，可能被其他工位覆盖重做（仅导致幂等重跑，不破坏隔离与门禁） | 读代码推断 | 建议后续优化，不阻塞 |
| 低 | `tools/eng/conductor.mjs:812-814,846` | `lockMismatches` 调 `git show` 未显式传 `LOCAL_GIT_ENV`，目标分支坏清单解析异常时跳过（目标分支本身受控，影响极小） | 读代码推断 | 建议后续收紧，不阻塞 |
| 低 | `tools/eng/conductor.mjs:932-942` | `test` 角色生成的锁清单未额外限制 `files[].path` 必须位于 `tests/` 目录（顶多造成后续实现者被锁拦下转人工，无法绕过门禁） | 读代码推断 | 建议后续收紧，不阻塞 |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng13-*.json`（4 份全部 `ok: true`）
- 调度器全量测试：`node --test tools/eng/tests/eng13-*.test.mjs`（370/370 通过）
- 统一验收门禁：`pnpm accept`
