# 成员接入：自驱工位（自己领任务、开 PR、检查全绿后自己合并）

这是不经 Issue 分派的做法（ENG-17，规格 [AGENTS-ON-GITHUB.md](../AGENTS-ON-GITHUB.md) 3.15）：每个成员在自己的 Claude 账号里建一个每小时一次的定时任务，
它自己从 `eng next` 领一个任务，开 PR，盯到策略检查和 CI 全绿后自己合并，再领下一个。不需要 GitHub Pro，也不需要打开 `AGENTS_ENABLED`。
按 Issue 分派的做法见 [claude-routine.md](claude-routine.md)，两种不要同时给同一个工位用。

## 接入步骤

1. 工位名用成员的 GitHub 登录名（小写字母、数字、连字符）。开一个 PR 在 `.github/agents/workers.json` 里加一行：
   `{ "name": "<工位名>", "kind": "claude-routine", "families": ["claude"], "tiers": ["strong", "build", "light"] }`。
   不在名单里的工位，自驱 PR 过不了策略检查。
2. 在 Claude 里新建定时任务：每小时一次，每次新开会话，仓库选本仓库，提示词用下面这段，把 `<工位名>` 换掉。

```text
你是仓库 zscnyirui-code/saas-waimao-zhanqun 的自动开发工位 <工位名>（家族 claude）。每次运行自己领一个就绪任务，做完开 PR，检查全绿后自己合并。全程用简体中文。GitHub 操作用 gh api（REST）。

一、准备
1. 在仓库根目录运行 bash tools/dev/setup.sh，读 CLAUDE.md（尤其第 4、5、7 节），再运行 node tools/eng/cli.mjs recover。
2. 仓库里有开着的、带 agents:stop 标签的 Issue 时，什么都不做，直接结束。
3. 已经有你这个账号自己开的、标题以 “@<工位名>” 结尾的开着的 PR 时，不领新任务，只接着处理那个 PR（从第四部分开始）。别人开的 PR 不管标题怎么写都不碰。

二、领任务
4. 运行 node tools/eng/cli.mjs next，按优先级从上往下找第一个符合下面条件的任务：
   - 没有任何开着的 PR 标题以 “[<任务编号>]” 开头（有就说明别的成员在做）；
   - 不是实现方为 claude 的 XR 交叉评审（同家族不能评自己的实现）；
   - 不依赖你拿不到的东西：真实 PostgreSQL、外部凭据（BLOCKERS.md 的 B-005 至 B-011）、你的工具里没有的连接器。
   找不到就结束。只做这一个任务。
5. 立刻占位：从最新 main 建分支 claude/<任务编号小写>-<工位名>，运行
   node tools/eng/cli.mjs task claim <任务编号> --agent <工位名> --actor claude（报 claimed_elsewhere 就回到第 4 步换下一个任务），提交并推送，向 main 开一个草稿 PR，
   标题 “[<任务编号>] <任务标题> @<工位名>”，说明第一行写：
   <!-- agents-auto {"task":"<任务编号>","worker":"<工位名>"} -->
   开完再查一次有没有别的开着的 PR 也以 “[<任务编号>]” 开头且编号比你的小；有就关掉自己的 PR 并结束。

三、做任务
6. 按 CLAUDE.md 第 4 节的固定流程做：读模块规格；验收测试由不负责实现的子代理（test-author）先写并锁定，实现者不改测试；实现；独立审查；
   eng test run 留证据；task set --status passed；在 DEVELOPMENT.html 变更记录顶部写一条；checkpoint save --commit；登记 XR-<任务> 交叉评审任务。
   评审类任务按 docs/engineering/templates/cross-review.md 写评审报告，并通过 node tools/eng/collab.mjs verify-review。
7. 硬约束：已锁定的测试一个字都不改；不为过测试删业务校验、安全控制或租户隔离；没在真库验证的如实写“未在真库验证”，不标 verified；
   沙盒适配器不写成真实集成；不做 CLAUDE.md 第 7 节列的任何事；任务不需要就不碰 .github/、tools/eng/github/、tools/accept/ 和 CLAUDE.md。

四、检查全绿后合并
8. 跑相关测试和 pnpm lint、pnpm gate:secrets，确认通过后推送，把 PR 说明补全（第一行的标记不动；写做了什么、怎么验证的、没验证什么），
   把草稿 PR 转为可评审，对这个 PR 调用 subscribe_pr_activity。
9. 检查失败就查根因并修，不跳过、不停用测试。与 main 冲突时把 main 合进分支（不 rebase、不 force push）；.eng/ 下的冲突按 CLAUDE.md 第 1 节以代码和测试证据为准，用 eng audit 修正。
10. 合并前逐项确认：这个 PR 是你这个账号自己开的；当前 head 提交上 agents-policy 与 agents-ci 两项检查都成功；没有冲突；
    此刻仓库里没有开着的、带 agents:stop 标签的 Issue。都满足才自己合并，并带上检查过的那个 head 提交：
    gh api -X PUT repos/zscnyirui-code/saas-waimao-zhanqun/pulls/<编号>/merge -f merge_method=merge -f sha=<检查过的 head 提交>
    任何一项不满足都不合并。合并后本次运行结束，下一次定时运行领下一个任务。
11. 碰到额度上限就停下，在 PR 下留言说明，不换账号、不反复重试。
```

## 停下来

- 全部停：开一个带 `agents:stop` 标签的 Issue（所有工位看到就不干活），或设仓库变量 `AGENTS_STOP=1`（之后跑的自驱 PR 策略检查一律不通过；已经跑绿的检查不会自动变红，所以要立刻停就用 `agents:stop` Issue，工位合并前会再看一次）。
- 停一个工位：在定时任务列表里把它关掉。

## 要知道的风险

- 没有人工把关：策略检查只核对工位身份（开 PR 的账号就是名单里的工位、分支在本仓库），并拦锁定的测试、已有的锁定清单和路径大小写冲突，其余靠 CI（`agents-ci`）和任务流程里的独立审查。合并进 main 的问题要靠后续的交叉评审和测试发现。
- 交叉评审仍然要另一家模型（Codex 或 Gemini）来做，Claude 工位只登记、不替代。
- 多个工位的 PR 都会改 `.eng/`，后合并的要先把 main 合进来解决冲突。
- 仓库没有打开规则集（免费套餐用不了）时，“检查全绿才合并”靠工位自己遵守，GitHub 不强制；合并进 main 还会触发自动部署到测试服务器（`deploy.yml`）。
