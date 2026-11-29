# ADR-0008 多模型协作走 GitHub 原生：Issue 分派、PR 门禁、合并后写回 .eng，各家模型用官方现成接入

- 状态：已采纳（2026-11-29 15:36Z，所有者在决策卡选“改用 GitHub 原生加开源 Action”）
- 对应：CLAUDE.md 第 3 节第 6 条（有高星开源就用，没有再自己写）、J2（多模型研发规程）、ENG-15；取代 ENG-14（自写的各自分支传输）
- 规格：[AGENTS-ON-GITHUB.md](../engineering/AGENTS-ON-GITHUB.md)

## 背景

所有者的团队是 5 到 10 个人、各自的 Claude（Pro、Max、Team）、Codex、Gemini 账号，每人在自己的 Claude Code 云端会话里工作。
云端会话只能推平台分配给它的那一个分支。ENG-13/14 为此自写了一套分布式协调（看板、认领、续约、结果、总控顶替），
安全复查找出 9 个要修的问题（C1–C9），而且这套东西是在重造 GitHub 已有的机制。所有者问“为什么不拿开源的改”。

调研（2026-11-29）：
- 高星的多 Agent 编排器（Orca、Vibe Kanban、T3 Code、Emdash 等）都是一台机器上开多个 Agent 或 SSH 到一台开发机，管不了多人多账号各自云端会话。
- Claude Code agent teams 只在一个会话里。
- 能对上的是 GitHub 原生：Issue 是任务、PR 是结果、规则集与必需检查是门禁；各家模型有官方接入：Claude Code 定时任务（能按 GitHub 事件触发、跑在云端、用各人自己的额度、推 `claude/` 分支并开 PR）、`openai/codex-action`、`google-github-actions/run-gemini-cli`。GitHub Agentic Workflows（gh-aw）还在技术预览，先不用，但照它的“模型只读、写操作由单独步骤做”的思路设计。

## 决定

1. 任务、认领、结果、门禁、合并交给 GitHub；不再维护自写的分布式协调。ENG-14 停用、不合入（代码在提交 fecf032 备查），ENG-13 只留作单机备用。
2. 我们只写三层确定性的薄代码（`tools/eng/github/`，不跑模型）：就绪任务同步成 Issue 并分派；PR 策略检查；合并后写回 `.eng`。判断全在纯函数里，有独立锁定测试。
3. 策略检查用 `pull_request_target` 跑基线分支的代码，只把 PR 当数据读；PR 的 CI 用 `pull_request`，不带密钥。改流水线本身的 PR 要 CODEOWNERS（所有者）批准。
4. `.eng` 只由合并后的写回任务写（串行），事件日志保持单写入方。
5. 全部 workflow 默认关闭，由仓库变量 `AGENTS_ENABLED` 打开、`AGENTS_STOP` 急停（策略检查例外：始终把关，急停时拒绝流水线的 PR）。
6. 安全审查（2026-11-29）之后：开 PR 的机器人身份与写回推 main 的身份分开，只有后者在规则集放行名单里；密钥放进只允许 `main` 的 Environment `agents`；
   写回时合并进来的代码只在单独一台机器（`verify` 作业）上跑，写 `.eng` 的机器不装依赖、不跑业务代码；策略检查与写回只认流水线自己建、自己分派的 Issue，
   以及合并前过了检查、之后没被改过的 PR 说明。细则见规格第 3.9 到 3.12 节与第 4 节。

## 后果

- 好处：多人多账号的协作、权限、合并、审计都用 GitHub 现成的；交叉评审可以由 Codex、Gemini 在 Action 里自动做；每人用自己账号额度，额度用完等重置。
- 代价：需要所有者配置规则集、机器人令牌、模型 API 密钥（Codex、Gemini 的 Action 按 API 用量计费）；GitHub 托管运行器消耗 Actions 分钟（可用自托管运行器替代）。
- 风险与未验证：见规格与方案文档。试点前未在真实仓库里跑过。
