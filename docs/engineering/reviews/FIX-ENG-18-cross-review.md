# 交叉评审报告：FIX-ENG-18 · eng-claims 坏文档失败关闭、坏记录容错与自有属性查找

- 任务编号：`FIX-ENG-18`
- 交叉评审任务：`XR-FIX-ENG-18`
- 实现作者（actor）：`claude`（实现分支 `claude/project-thread-du7ewm-q`，PR `#69`）
- 评审作者（actor）：`gemini`（评审分支 `agent/gemini-xr-fix-eng-18-1209`）
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：本修复属于工程协作 CLI 工具（`tools/eng/` 的 `eng-claims` 分支领取锁），不涉及业务数据库表与租户数据访问。
- [x] **权限矩阵**：跨分支领取锁在 `claims.json` 解析失败时返回 `claims_corrupt` 并拒绝一切写入（不退回本地认领），防止损坏状态覆盖或双写撞车（M1）；按任务 ID 查询严格检查 `Object.hasOwn`，避免原型链键名（如 `toString`、`constructor`）误命中（L2）。
- [x] **幂等性**：`task claim`、`claims renew`、`task release` 在正常文档下保持幂等与并发 CAS 原子语义；坏记录不再导致 `next` 命令崩溃，并顺带修复 L3（`next` 透传 `agent`）。
- [x] **错误处理**：`claims.json` 损坏、非对象、非法 JSON 时明确抛出/返回确定性 `claims_corrupt` 错误码，不静默清空既有领取记录。
- [x] **敏感数据**：工具层无密钥或 PII 存储，所有测试均在临时 git 仓库运行并清理，无真实商户数据（J2-08）。
- [x] **规格逐条对照**：对照 `docs/engineering/reviews/ENG-18-cross-review.md` 的 M1、L1、L2（及顺带 L3）逐条核验全部落实；锁定清单 `.eng/test-locks/FIX-ENG-18.json` 指纹一致，`pnpm test:eng` 全量通过。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | - | 未发现 High / Medium 级缺陷（原预审记录的 2 条极低级观察项 `claims list` 坏文档提示与 `renew` 回写键名不阻塞通过）。 | 实测（`pnpm test:eng` 全绿）+ 读代码核验 | - |

## 核验命令记录

- 测试文件指纹核验：
  - `node tools/eng/collab.mjs verify-tests .eng/test-locks/FIX-ENG-18.json` → `{"ok": true, "checked": 1, "mismatches": []}`
- 工程工具全量测试：
  - `pnpm test:eng` → 全量通过（0 失败）
- 评审报告结构校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/FIX-ENG-18-cross-review.md`
