# 交叉评审报告：ENG-17 · 工位自驱 PR 策略检查（agents-auto 标记）

- 任务编号：`ENG-17`
- 实现作者（actor）：`claude.project-thread-6vmrd6`
- 评审作者（actor）：`claude.project-thread-mt6ura`
- 评审结论：`APPROVED`（1 条高级为历史问题、已由 ENG-19 修复；4 条低级、1 条信息，登记为 `FU-ENG-17-DOCS`）

评审范围：实现提交 `fe3f377`（经 PR #17 合并为 `55bda0f`），在含 ENG-19（PR #40，3.16 领取即授权）的当前 `main` 上核对。覆盖 `tools/eng/github/plan.mjs` 的 `parseAutoMarker`、`formatAutoMarker`、`autoProblems`，`tools/eng/github/cli.mjs` 的 `policy` 分流，规格 `docs/engineering/AGENTS-ON-GITHUB.md` 3.15，成员接入文档 `docs/engineering/agents/claude-auto-routine.md`，锁定测试 `tools/eng/tests/eng17-auto-pr.test.mjs`。评审由主会话与一个独立只读安全审查子代理完成，没有改动任何实现或测试。

实测方法：在仓库副本里构造 PR 提交，起本地假 GitHub API（`GITHUB_API_URL` 指向本机），分别在 `55bda0f` 与当前 `main` 上运行 `node tools/eng/github/cli.mjs policy`，共 14 个场景；不联网、不碰真实仓库。

## 必查六维清单（J2-04）

- [x] **租户隔离**：不适用。工程工具，无新表，不碰租户数据。
- [x] **权限矩阵**：当前 `main` 通过。`cli.mjs:432-433` 的分流已不再调用 `autoProblems`，PR 说明里的 `agents-auto` 标记被忽略，一律走 3.16 的 `claimedPrProblems`（`cli.mjs:451-484`）。实测带标记的 PR 改 `.github/workflows/`、`tools/eng/`、`.claude/settings.json`、根 `package.json` 时被拒（4 条受保护路径），锁定测试与锁定清单改、删被拒，fork、非所有者贴的 `agents:manual`、大小写变体路径均被拒。ENG-17 合入时期的宽松路径见发现 1。
- [x] **幂等性**：三个函数是纯函数，同样输入同样输出、不改入参，有测试覆盖；`policy` 只读，无对外副作用。
- [x] **错误处理**：失败关闭。标记解析失败返回 `null` 并报问题；名单缺失视为不在名单；API 读不到按 `null` 处理、不放行；正文含 `agents-pr` 子串而误入流水线分支时同样因缺合法标记被拒。
- [x] **敏感数据**：不涉及密钥。输出先经 `scrubModelText` 清洗；测试使用虚构登录名。
- [x] **规格逐条对照**：3.15 第 1 至 8 条与 `plan.mjs:583-614` 逐条一致，第 7 条问题排在第 8 条之前，去重与顺序正确。3.15 中 `cli` 接法一段已被 3.16 取代（规格第 283 行有说明）。锁定测试未被改动，SHA-256 核验一致。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 高（历史） | `fe3f377` 的 `plan.mjs` `autoProblems`、`cli.mjs` policy；规格 3.15“除此之外不限制路径” | ENG-17 合入时，名单内 claude-routine 工位可不经所有者自动合并对 `.github/workflows`、`.github/agents/workers.json`（可往名单加人）、`tools/`（含策略检查与门禁本身）、`.claude/settings.json`、根 `package.json` 的改动，相当于拿到改规则的权力。核对这段时间 residential-agent 合入的 #19、#24–#33，均未触及受保护路径。 | 实测：`55bda0f` 上该场景 exit=0；当前 `main` 上 exit=1（`plan.mjs:699`，3.16 第 11 条） | 已由 ENG-19 修复 |
| 低 | `cli.mjs:434`；`AGENTS-ON-GITHUB.md:275`、`:334` | 急停语义改变：ENG-19 去掉了 `looksAuto` 的急停条件。非 `claude/`、`agent/` 分支带标记且所有者在当前 head 贴了 `agents:manual` 时，`AGENTS_STOP=1` 期间也放行。需所有者亲手贴标签，Agent 无法利用；但 275 行“自驱 PR 一律不通过”已与实际不符，334 行“带标记的 PR”有歧义。 | 实测 | 待改文档（FU-ENG-17-DOCS） |
| 低 | `plan.mjs:583-614` | `autoProblems` 等三个函数仍导出但无调用方；若日后被接回 `policy` 会重开发现 1 的宽松路径。 | 读代码 | 建议加“已废弃，不得接入 policy”注释或不变量测试（FU-ENG-17-DOCS） |
| 低 | `AGENTS-ON-GITHUB.md:359`；`claude-auto-routine.md:37` | 359 行仍写“没有标记的再过 3.14”（现为 3.16）；接入文档列出的受保护路径漏了 `.gemini/`、`.codex/`、`GEMINI.md`、`.gitattributes`、`.gitmodules`、`.lfsconfig` 与任意层级 `.claude/`。以 `isProtectedPath` 为准，非安全漏洞。 | 读代码 | 待改文档（FU-ENG-17-DOCS） |
| 低（流程） | `fe3f377`；`.eng/events.jsonl` ENG-17 备注 | 测试、锁定清单与实现在同一提交，无法证实测试由非实现方编写（CLAUDE.md 第 4 节）。锁定后测试未再改动，哈希一致。 | 读提交与事件推断 | 记录在案，无需返工 |
| 信息 | `.github/agents/workers.json:7-8` | 两个 claude-routine 条目现在只对 Issue 流水线的 `trustProblems` 有意义；免费套餐下无规则集时 policy 只是建议；`agents:stop` 只靠工位自查；合并进 `main` 会经 `deploy.yml` 部署到测试服务器。均已写入接入文档风险一节。 | 读代码 | — |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-eng17-tests.json`（ok，1 个文件，哈希与 `fe3f377` 一致）；另核验 eng19、eng15、eng15-paths、eng15-trust 四份清单，均 ok
- `node --test tools/eng/tests/eng17-auto-pr.test.mjs`：48/48 通过
- `node --test tools/eng/tests/eng17-auto-pr.test.mjs tools/eng/tests/eng19*.test.mjs tools/eng/tests/eng15-github-*.test.mjs`：334/334 通过
- 本地假 GitHub API 上的 `cli.mjs policy` 场景实测：当前 `main` 与 `55bda0f` 各一轮（14 个场景）
- 评审报告结构：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/ENG-17-cross-review.md`
