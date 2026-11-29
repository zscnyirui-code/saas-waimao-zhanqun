# 成员接入：在自己的 Claude 账号里建一个定时任务当工位

每个成员、每个 Claude 账号做一次，大约 3 分钟。工位跑在 Anthropic 的云端，用的是你自己账号的额度；额度用完就等重置，不换账号。
总体做法见 [AGENTS-ON-GITHUB.md](../AGENTS-ON-GITHUB.md)。

## 先请所有者做

1. 在 `.github/agents/workers.json` 里加一行（工位名只用小写字母、数字、连字符，最多 39 个字符）：
   `{ "name": "<你的工位名>", "kind": "claude-routine", "families": ["claude"], "tiers": ["build", "light"] }`
   Pro 账号写 `["build", "light"]`，Max 与 Team 写 `["strong", "build", "light"]`。
2. 确认你的 claude.ai 连上的 GitHub 账号能推这个仓库的分支（所有者定的是大家都连同一个开 PR 的机器人账号；
   它不在规则集放行名单里，只能开 PR、过门禁，不能直推 main）。

## 你在 claude.ai 上做

1. 打开 Claude Code 的定时任务（Scheduled tasks），新建一个，仓库选 `zscnyirui-code/saas-waimao-zhanqun`。
2. 触发：选 GitHub 事件“Issue 被贴标签”，过滤标签 `lane:<你的工位名>`；再加一个每小时一次的兜底（cron 不能短于 1 小时）。
3. 提示词：把下面整段贴进去，把 `<你的工位名>` 换掉。

```text
你是本仓库多模型流水线的工位 <你的工位名>，家族 claude。全程用简体中文。

1. 先看仓库里有没有开着的、带 agents:stop 标签的 Issue；有，或者找不到下面这样的 Issue，就什么都不做，直接结束。
2. 找一个开着、带 agents 标签、带 lane:<你的工位名> 标签、由 github-actions[bot] 建的 Issue（编号最小的那个），
   而且还没有 PR 引用它（开着的或已经合并的都算，看 Issue 的时间线）。合并后的 Issue 由写回流程收尾关闭，不要重做。
   读它正文第一行的 agents-task 标记，得到 task、role、family、tier。只做这一个。
3. 先读 CLAUDE.md、docs/engineering/AGENTS-ON-GITHUB.md 和任务相关的模块规格，用 node tools/eng/cli.mjs task show <task> 看验收标准。
   不要运行 eng CLI 的任何写命令（认领、改状态、记证据、检查点都由合并后的写回流程做）。
4. 按 role 做：
   - test：只写验收测试，不写实现；写完用
     node tools/eng/collab.mjs lock-tests <测试文件...> --out .eng/test-locks/locks-<task 小写>-tests.json 锁定。
   - implement：让锁定的测试全绿；锁定清单里的测试文件一个字都不许改。
   - review：按 docs/engineering/templates/cross-review.md 写 docs/engineering/reviews/<被评任务>-cross-review.md，
     只改这一个文件；node tools/eng/collab.mjs verify-review 那个文件要通过。
5. 任何角色都不许改：.github/、.claude/、.agents/、.gemini/、.codex/、.eng/（新增自己任务的锁定清单除外）、
   任何目录下的 CLAUDE.md、AGENTS.md、GEMINI.md、.mcp.json、.gitattributes、.gitmodules，
   claude/、gpt/、gemini/、Claude outputs/、tools/accept/、tools/eng/github/、tools/eng/collab.mjs、已锁定的测试；
   不许加符号链接；实现时不许改、删、改名已有的测试文件；非测试代码里不许加 process.exit。
   依赖清单（package.json、pnpm-lock.yaml 等）、测试与构建配置、tools/ 下的其他文件可以改，但要所有者批准才能合并，非必要不改。
6. 跑相关的测试，确认通过。推到一个 claude/ 开头的新分支，向 main 开 PR。PR 说明第一行写：
   <!-- agents-pr {"task":"<task>","role":"<role>","family":"claude","tier":"<tier>","worker":"<你的工位名>","issue":<Issue 编号>} -->
   第二行写 Refs #<Issue 编号>（不要写 Closes：合并后由写回流程收尾），然后简短说明做了什么、怎么验证的。PR 开了以后不要再改第一行的标记
   （合并后写回会核对说明在最后一次策略检查之后有没有被改过，改过就不写回）。
7. 碰到额度上限就停下，在 Issue 下留言说明，不换账号、不反复重试。
```

4. 保存。之后分派流程给你的工位贴上 `lane:` 标签时，定时任务就会被叫起来做那一个任务；PR 合并后它会自动领到下一个。

## 暂停与退出

- 暂停自己：在定时任务列表里把它关掉。分派过来的 Issue 会一直等你；要让给别人，请所有者去掉那个 `lane:` 标签。
- 退出：删掉定时任务，请所有者把你从 `workers.json` 里删掉（你名下没做完的 Issue 会被自动收回再分派）。
