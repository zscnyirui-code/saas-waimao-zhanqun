# 交叉评审报告：ENG-19 · agents-policy 领取即授权（会话自开 PR、自合并）

- 任务编号：`ENG-19`
- 实现作者（actor）：`claude.project-thread-mgyoit`
- 评审作者（actor）：`claude.project-thread-du7ewm-xr`
- 评审结论：`CHANGES_REQUESTED`（高 2 条、中 2 条、低 4 条）

评审范围：PR #40 合入的改动（`git diff 4cae97d^1...4cae97d^2`：`tools/eng/github/plan.mjs` 的 `claimedPrProblems`、`isProtectedPath`、`titleTaskIds`，`tools/eng/github/cli.mjs` 的策略接线，`.github/` 工作流与 CODEOWNERS，`infra/deploy/deploy.sh`，测试与 `locks-eng19-tests.json`），对照 `docs/engineering/AGENTS-ON-GITHUB.md` §3.13、§3.16。评审方是另一个 Claude 云端会话（分支 `claude/project-thread-du7ewm-xr`，非实现分支），加一个独立的只读安全审查子代理。实测都在临时目录的本地仓库里做，没有调用任何写 GitHub 的接口，也没有改动实现与测试。

## 必查六维清单（J2-04）

- [x] **租户隔离**：不适用（仓库门禁，不涉及租户数据）。
- [ ] **权限矩阵**：受保护路径判断可被绕过（高 H1、H2）；交叉评审独立性只比分支名，领取记录谁都能写，不构成授权（中 M2）。
- [x] **幂等性**：`head_sha` 对不上判失败；改标题、改标签都会重跑。
- [x] **错误处理**：权限、领取记录、标签事件读不到一律按 null 处理，不放行；`AGENTS_STOP=1` 时 `claude/`、`agent/` 分支全部拒绝；fork PR 被拒。
- [ ] **敏感数据**：agents-ci 不带密钥、令牌只读；但合并即自动部署，H2 能在测试服务器以部署用户身份执行任意代码。
- [ ] **规格逐条对照**：§3.16 的函数行为与锁定测试一致（87/87）；但规格本身的威胁模型漏了交叉合并历史、包管理器配置和子包测试脚本（见下）。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 高 | `tools/eng/github/cli.mjs:444-445`（流水线路径的 `policyProblems` 同样） | H1：改动列表按单个 `git merge-base HEAD head` 到 head 的 diff 计算。PR 的 head 做成交叉合并（两个父提交是 main 历史里互不为祖先的两点）时有多个 merge-base，git 只取其一，diff 里看不到对受保护文件的回滚；而 GitHub 实际合并（ort）会把受保护文件改回旧版。实测：策略看到的改动只有一个普通文件，`git merge-tree --write-tree main H` 的结果里 `tools/` 下文件被回滚。能在不贴 `agents:manual` 的情况下回滚或删除受保护文件、锁定测试与锁定清单 | 实测（本地仓库） | 待修（FIX-ENG-19：用 `git merge-tree --write-tree HEAD head` 得到真实合并树，以 `HEAD..合并树` 判路径；有冲突或 `merge-base --all` 多于一个一律拒绝） |
| 高 | `tools/eng/github/plan.mjs:627-640` | H2：`.npmrc`、`pnpm-workspace.yaml`（以及 `pnpm-lock.yaml`、`.pnpmfile.cjs`）不受保护。pnpm 11.21.0 下用其中的 `script-shell`/`scriptShell` 把脚本解释器换成仓库内的脚本，`pnpm accept --with-audit` 在测试失败时仍返回 0，agents-ci 的全量验收（测试、lint、许可、密钥扫描、工作流检查、eng verify、audit）全部假绿，只剩 `verify-tests`（只比哈希）和 Semgrep 真实生效。合并后 `deploy.yml` 自动运行，`deploy.sh` 的 `pnpm install`、`build` 经同一解释器以部署用户身份执行；部署初始化用 `sudo -n`，说明部署用户可免密 sudo | 实测（本地 pnpm 11.21.0） | 待修（FIX-ENG-19：把这几类包管理器配置加进受保护列表与 CODEOWNERS） |
| 中 | `tools/accept/run.mjs:141` | M1：各包测试执行的是该包 `package.json` 的 `scripts.test`；子包 `package.json` 与 `vitest.config.*` 都不受保护，PR 可以把锁定测试排除在外或把脚本改成恒真，`verify-tests` 只比哈希、不检查测试是否被执行。“实现者不许改测试”可被绕过 | 读代码确认 | 待修（FIX-ENG-19：验收按锁定清单逐文件确认被执行并通过，或把测试配置纳入保护） |
| 中 | `tools/eng/github/plan.mjs:679-686` | M2：交叉评审独立性只比分支名。同一会话另开分支、在 `eng-claims` 推一条 `XR-<自己的任务>` 领取即可评审并合并自己的实现；`eng-claims` 谁都能推，标题写 `.eng` 里不存在的编号也能通过；XR PR 不限于评审报告，可以夹带业务代码（流水线路径限制为单文件，这里没有） | 实测（策略函数直调返回空） | 待修（FIX-ENG-19：XR PR 只允许改 `docs/engineering/reviews/<T>-cross-review.md`；标题编号须在 `.eng` 中存在且未完成；实现者身份同时核对 PR 作者与推送账号） |
| 低 | `plan.mjs:640` | L1：`.env*` 只认 `.env` 与 `.env.` 开头，`.envrc`、`.env-local` 不受保护，与 CODEOWNERS、CLAUDE.md 写法不一致 | 读代码 | 建议 |
| 低 | `plan.mjs:664` | L2：所有者贴标签即跳过全部检查，包括锁定测试与锁定清单；规格 §3.16 第 0 条有意如此，但 CLAUDE.md 写的是“锁定的测试谁都不能改”，应在规则里写明例外 | 读代码 | 建议（文档对齐） |
| 低 | `cli.mjs`（标签新鲜度） | L3：标签只按 `labeledAt >= pushedAt` 判新鲜，精度到秒；同一秒内的新推送会被算作已认领 | 读代码推断（plausible） | 建议 |
| 低 | 工作流 | L4：main 上的锁定清单或保护列表变化后，已通过的 PR 检查不会重跑 | 读代码推断（plausible） | 建议 |

## 查过、没有问题的

- `pull_request_target` 只检出 main，PR 提交只 `fetch` 进来当数据读；`diff --raw` 不走 textconv 与 ext-diff，不执行 PR 代码。
- 标题解析：全角括号、Unicode 连字符、零宽字符、小写编号都不被认成任务编号，结果是拒绝。
- git 输出的路径是规范形式；改名会把原路径也算进去；软链接与 gitlink 改不了受保护路径。
- 只读 `claims` 自己的属性，`__proto__` 类编号蒙混不过去。

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng19-tests.json`（ok，0 处不一致）
- 锁定测试：`node --test tools/eng/tests/eng19-claimed-pr.test.mjs`（87/87）
- H1、H2、M2 的复现（本地交叉合并仓库、pnpm 配置探针、策略函数直调）放在评审会话临时目录，未入库
- 统一验收门禁：未重跑 `pnpm accept`（只读评审）

## 结论与给所有者的提醒

- ENG-19 重开，修复走 `FIX-ENG-19`（先由非实现方补锁定测试）。修复要改 `tools/` 与 `.github/`，PR 需所有者贴 `agents:manual`。
- 在修复合并前，“检查全绿即自合并”的前提不成立：H1、H2 都能让一个看起来无害的 PR 通过门禁。建议所有者在此期间对自合并保持人工把关，或临时开 `agents:stop`。
- 测试服务器会执行任何被合并进 main 的代码（`deploy.yml` 自动部署），且部署用户可免密 sudo；这一点应当记入环境文档与 BLOCKERS。
