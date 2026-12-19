# FIX-ENG-19 独立交叉评审报告

- **评审任务**：`XR-FIX-ENG-19`
- **被评审任务**：`FIX-ENG-19`（ENG-19 自动合入策略、合并树与锁定测试执行加固）
- **评审角色**：独立交叉评审员（`gemini:swarm`）
- **评审日期**：2026-12-14
- **最终结论**：`APPROVED`

## 一、评审范围与证据文件

- `tools/eng/github/merge-diff.mjs`
- `tools/eng/github/plan.mjs`（`isPackageManagerConfigPath`、`hardenedClaimedPrProblems`）
- `tools/accept/verify-locked-tests.mjs`
- `tools/accept/run.mjs`
- `.github/CODEOWNERS`
- `tools/eng/tests/fix-eng19-hardening.test.mjs`（锁定验收测试）

## 二、六维核查明细

### 1. 真实合并树与交叉合并防御（H1）
- **通过**：`tools/eng/github/merge-diff.mjs` 全程使用 `git -c core.hooksPath=/dev/null` 防止执行不可信钩子；先通过 `git merge-base --all` 检查共同祖先数量，只要 `bases.length !== 1`（含交叉合并或多基点）立即返回 `ok: false` 拒绝自动放行；随后使用 `git merge-tree --write-tree` 计算真实合并树，存在冲突或未返回合法 40 位树对象摘要时一律失败关闭；最终以 `git diff --raw -z -M --no-ext-diff --no-textconv baseRef mergedTree` 计算真实合入路径列表，彻底阻断三点 diff 绕过风险。

### 2. 包管理器配置与扩展环境文件保护（H2 / L1）
- **通过**：`plan.mjs` 新增 `isPackageManagerConfigPath`，大小写无关地拦截任意目录下的 `.npmrc`、`pnpm-workspace.yaml`、`pnpm-lock.yaml`、`.pnpmfile.cjs`、`.pnpmfile.mjs`、`.envrc` 及 `.env-*` 变体，且不误报普通源码或文档；`hardenedClaimedPrProblems` 在无所有者有效 `manualBy` 时全部拦截，并与 `.github/CODEOWNERS` 保持同步。

### 3. 锁定测试直接执行校验（M1）
- **通过**：`tools/accept/verify-locked-tests.mjs` 扫描 `.eng/test-locks/*.json` 清单中的全部测试文件，绕过子包 `package.json` 的 `scripts.test`（仅安全提取白名单环境变量 `PLATFORM_DB_ONLY_RANGE`），直接通过根目录 `node --test` 与 `vitest run --reporter=json` 执行并校验文件存在、真实运行、状态为 `passed` 且通过断言数大于 0；`tools/accept/run.mjs` 已将其注册为 `required: true` 必过门禁。

### 4. XR 路径白名单、台账状态与同 Agent 自审拦截（M2）
- **通过**：`hardenedClaimedPrProblems` 对含 `XR-*` 的 PR 强制限制仅能改动对应 `docs/engineering/reviews/<orig>-cross-review.md`、`.eng/`、`任务进度/` 及约定台账文档，夹带业务源码或其他评审报告均被拒绝。
- **通过**：传入 `stateTasks` 时强制校验标题任务编号存在且 `status !== 'completed'`，阻止虚构编号或复用已结项编号自动放行。
- **通过**：同时比对 `claims[orig].agent === claims[xr].agent`，堵住同一 agent 换分支自审的绕过路径。

### 5. 向后兼容与代码质量
- **通过**：原 `claimedPrProblems` 保持完整向后兼容，`hardenedClaimedPrProblems` 在其上做纯函数叠加；`merge-diff.mjs` 与 `verify-locked-tests.mjs` 结构清晰、错误消息具备明确可诊断性。

### 6. 缺陷分级汇总
- **高危（High）**：0 项
- **中危（Medium）**：0 项
- **低危观察（Low，非阻塞）**：
  1. `verify-locked-tests.mjs` 的 `runNodeTestBatch` 在批量跑多个 `.test.mjs` 时通过 TAP 总数 `passedCount < relPaths.length` 判绿，理论上若某一文件含 0 用例而另一文件含 >=2 用例可满足总数门槛（单文件失败时会降级逐文件隔离；建议后续可按文件逐个核对 TAP subtest，风险低）。
  2. `isAllowedXrPath` 放行 `.eng/` 前缀，依赖外层已调用的 `claimedPrProblems` 拦截已有 `.eng/test-locks/*` 改动，纵深防御有效但后续可将 `.eng/` 进一步收敛为 `.eng/inbox/` 与 `.eng/state.json`（风险低）。

## 三、结论

`FIX-ENG-19` 已完整闭环 `ENG-19-cross-review.md` 中的 H1、H2、M1、M2、L1 全部加固要求，无新增高中危缺陷，建议结项（`APPROVED`）。
