# 交叉评审报告：ENG-11 多 Agent 交接一致性

- 任务编号：`ENG-11`
- 实现作者：`claude`
- 评审作者：`gemini`
- 评审结论：`APPROVED`（首轮 5 项发现已全部修复并经 15 项锁定回归测试与 78/78 统一门禁复核通过）

## 1. 租户隔离

不适用产品多租户数据库表（本次仅改动本地工程工具 `tools/eng`、`tools/dev/check-snapshots.mjs` 与会话钩子）。所有测试均在 `os.tmpdir()` 独立临时仓库中执行，零污染真实仓库 `.eng/` 与 `.git/`。

## 2. 权限矩阵

不涉及产品 `packages/core/src/authz.ts` 角色权限。工程写路径边界已加固：`tools/eng/collab.mjs` 新增 `realpathSync` 真实路径防逃逸校验，拦截指向 `.eng/runtime/`、`.eng/locks/`、`.eng/quarantine/` 或仓库外的符号链接，并通过 `git check-ignore` 拦截一切被忽略的测试锁输出路径。

## 3. 幂等性

`stateSummary`、`handoff-context.mjs` 与 `check-snapshots.mjs` 均为纯只读确定性查询；`agy-relay.mjs` 状态落盘走原子写；`checkpoint save --if-changed` 行为保持幂等。

## 4. 错误处理

- `collab.mjs lock-tests` 缺失 `--out` 参数值时显式抛错并以非 0 退出码返回（`--json` 返回 `ok: false`）。
- `check-snapshots.mjs` 统一强制 `-c core.quotepath=false`、静默 `tryGit` 错误流，并兼容无父根提交的 `refs/eng/wip/*` 快照与异常时间戳。
- `handoff-summary.mjs` 将多行检查点备注折叠为单行，异常或缺失状态文件时返回空串不抛错。

## 5. 敏感数据

- `util.mjs` 的 `actorId` 与 `checkpoint.mjs` 已剥离 `--actor`、`ENG_ACTOR` 中的回车换行与控制字符，并对 `ENG_COMMIT_TRAILER` 做空白裁剪，彻底阻断伪造 Git trailer 注入与空白尾注行。
- 全仓 `pnpm gate:secrets` 扫描 0 命中。

## 6. 规格逐条对照

- 两侧会话注入均包含 `.eng/state.json` 自动生成的五维全员进度摘要；
- `agy-relay.mjs` 改读真实 `.eng/state.json`；
- Antigravity 终端与钩子自动署名 `gemini`，检查点提交带 `Eng-Actor` 且非 Claude 提交不带 Claude 尾注；
- [ENG-STATE-SPEC.md](../ENG-STATE-SPEC.md) 第 1 节与第 9 节契约已同步；
- 两份测试锁（[locks-eng11-tests.json](../../../.eng/test-locks/locks-eng11-tests.json) 4 文件 + [locks-eng11-r2-tests.json](../../../.eng/test-locks/locks-eng11-r2-tests.json) 1 文件）校验 `ok: true`，`test:eng` 501/501（`TR-000108`）与 `pnpm accept` 78/78（`TR-000109`）全绿。
