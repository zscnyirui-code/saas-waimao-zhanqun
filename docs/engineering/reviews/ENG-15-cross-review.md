# 交叉评审报告：ENG-15 · 多模型协作改走 GitHub 原生

- 任务编号：`ENG-15`
- 实现作者（actor）：`claude`
- 评审作者（actor）：`gemini`
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：本模块为 GitHub Actions 原生研发协作流水线，核心隔离面是仓库外部不可信输入与受控工位之间的信任边界（`docs/engineering/AGENTS-ON-GITHUB.md` §4）。`sync`、`dispatch` 与 `policy` 强制核验 Issue 作者及 `lane:*` 标签粘贴者必须为 `github-actions[bot]`（`tools/eng/github/cli.mjs:150-154,201-206`、`plan.mjs:464-470`）；模型提示词仅由 `.eng` 受控任务结构拼装（`buildTaskPrompt`，`cli.mjs:716`），不读取外部 Issue 评论自由文本；`agents-policy.yml` 虽使用 `pull_request_target`，但顶层 `permissions: {}`、仅授予只读权限、检出 `main` 并禁用 git hooks/textconv/ext-diff（`cli.mjs:346-354,422`），绝不在特权上下文中执行 PR 代码。
- [x] **权限矩阵**：5 个工作流文件顶层均为 `permissions: {}` 或只读，按最小权限拆分作业：`agents-ci.yml` 纯只读无密钥；`agents-writeback.yml` 将运行不可信代码的 `verify` 作业（`contents: read`、`persist-credentials: false`）与持 GitHub App 一小时短期令牌的 `push` 作业（`environment: agents`、仅 `contents: write`）物理隔离（`agents-writeback.yml:57-65,131-149`）；`push` 应用补丁前强制校验 `record` 产出的 SHA-256 与文件模式/路径白名单（禁止触碰 `.github/`、`tools/`、`.eng/test-locks/` 且 `events.jsonl` 仅允许前缀一致的纯追加，`agents-writeback.yml:158-199`）。
- [x] **幂等性**：写回经 `.eng/github-writeback.json` 记录已处理 PR 编号防重放（`cli.mjs:442-451,480-481`），若单笔写回抛错则 `failures > 0` 置 `process.exitCode = 1`（`cli.mjs:485`），阻断后续 `push` 作业写回 `main`，保证主线状态原子性；`concurrency` 组防并发写回冲突，并由定时 `scan` 兜底被取消的运行。
- [x] **错误处理**：全面失败关闭（fail-closed）；`AGENTS_STOP=1` 一键熔断除只读 `policy` 外的全部自动动作并对流水线 PR 拒止（`cli.mjs:392-395,737-740`）；`agents-work.yml` 的 `release` 作业在失败或取消时按安全顺序先贴 `agents:hold` 再摘 `lane:<worker>`（`agents-work.yml:179-200`），防止异常任务无限重派；`reviewHistory` 查不到原实现家族时直接抛错拦截（`cli.mjs:497-498`）。
- [x] **敏感数据**：`record` 子进程经 `cleanEnv()` 剥离 `TOKEN|SECRET|PASSWORD|_KEY$|^ACTIONS_|^GH_` 环境变量（`cli.mjs:210-211,545`）；`publish` 发布前对变更文件与模型说明执行 `redact` 密钥扫描，命中即拒绝推送（`cli.mjs:582-594`）；模型说明注入 PR 正文前剥离 HTML 注释与代码围栏，日志全程经 `scrubModelText` 清洗；`workers.json` 默认未启用会将密钥暴露给模型环境的 `gemini` Action，符合规格安全说明。
- [x] **规格逐条对照**：逐条对照 `docs/engineering/AGENTS-ON-GITHUB.md` §3.5、§3.10–3.14、§4 与 `docs/ADR/0008-多模型协作走GitHub原生.md`：流水线 PR 严禁触碰 `FORBIDDEN_PREFIXES`（含 `.github/`、`tools/accept/`、`tools/eng/github/`、`.eng/` 及历史只读目录，`plan.mjs:212-218`），非新增操作严禁触碰基线锁定测试路径（从基线提交读取锁清单而非 PR 工作区，`cli.mjs:251-273`、`plan.mjs:253`）；3 份锁定测试清单（`locks-eng15-tests.json`、`locks-eng15-trust-tests.json`、`locks-eng15-paths-tests.json`）SHA-256 全部核验通过，实测 199 项测试全绿（审查过程对受保护目录零修改）。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 低 | `.github/workflows/agents-*.yml` | 第三方 GitHub Actions 尚未钉死到 40 位 commit SHA（规格 §4 与 `owner-setup.md` 已注明待试点确认后钉死，且当前 `AGENTS_ENABLED` 默认关闭不自动触发） | 读代码推断 | 按规格试点前处理，不阻塞 |
| 低 | `tools/eng/github/cli.mjs:703-709` | `work-prompt` 仅校验标记与 `lane` 标签，未提前复核 `issue.author`（即使被有写权限者手工触发，后续 `agents-policy` 仍会按 §3.11 拦截合并，提前检查可省一次推理开销） | 读代码推断 | 建议后续优化，不阻塞 |
| 低 | `tools/eng/github/cli.mjs:447` | `pendingPrs` 单次拉取最近更新的 100 条已合并 PR，极端高并发积压超 100 条时需分页翻取 | 读代码推断 | 建议后续优化，不阻塞 |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng15-*.json`（3 份全部 `ok: true`）
- 独立安全与策略测试：`node --test tools/eng/tests/eng15-*.test.mjs`（199/199 通过）
- 统一验收门禁：`pnpm accept`
