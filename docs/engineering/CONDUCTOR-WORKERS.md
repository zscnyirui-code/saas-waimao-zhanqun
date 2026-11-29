# 多工位上手：让另一个账号加入调度器

调度器规格见 [CONDUCTOR-SPEC.md](CONDUCTOR-SPEC.md) 第 14 节。这里只写操作步骤。

## 谁做什么

- **总控（integrator）**：全局只有一个。它发布任务看板、收工位交回的结果、跑门禁、合并、写 `.eng` 工程记录。现在跑在所有者线程的云端容器里，以后搬到云主机（[CLOUD-HOST-SPEC.md](CLOUD-HOST-SPEC.md)、`tools/dev/conductor-host-setup.sh`）。
- **工位（worker）**：每人每账号一个，跑在各自的 Claude Code 云端会话里。工位只做三件事：从看板认领任务，用本账号的额度干活，把结果推到 `agent/<工位>/<任务>` 分支。工位不写 `.eng`，也不推目标分支。
- **交接都放在 GitHub 上**：看板是 `refs/eng/board`，认领记录是 `refs/eng/leases/<任务>`，工位心跳是 `refs/eng/workers/<工位>`，工位分支是 `agent/*`。

## 所有者先做

1. 在 GitHub 把对方账号加为本仓库的协作者（Write 权限）。对方在 claude.ai 连接自己的 GitHub 后，才能在 Claude Code 里打开这个私有仓库。
2. 如果对方的会话推不上分支，再给对方机器人令牌（只授权本仓库的 fine-grained PAT，Contents 读写）。私下给，不要贴进任何聊天。

## 工位一方做（另一个 Claude 账号）

1. 打开 claude.ai/code，选仓库 `zscnyirui-code/saas-waimao-zhanqun`。
2. 新建云端环境（项目设置 → Cloud environment → Add cloud environment）：
   - **环境变量**：
     - `CONDUCTOR_MODE=worker`
     - `CONDUCTOR_WORKER=<名字>-cloud-1`，例如 `li-cloud-1`。全局唯一，同一个账号开第二个会话就用 `-2`。
     - `CONDUCTOR_PLAN=pro`、`max` 或 `team`，按本账号档位填。
     - `CONDUCTOR_WALL_MIN=45`：单个任务最长 45 分钟，适配云端会话里后台命令的时长上限。
     - 有 Codex 或 Gemini 的：再填 `OPENAI_API_KEY` 或 `GEMINI_API_KEY`，并填 `CONDUCTOR_FAMILIES=claude,codex`（或 `claude,gemini`）。
     - 需要时：`CONDUCTOR_GITHUB_TOKEN=<机器人令牌>`。
     - 环境变量对用这个环境的所有会话都可见，环境不要共享给别人。
   - **网络**：保留包管理器。用 Codex 的放行 `api.openai.com`，用 Gemini 的放行 `generativelanguage.googleapis.com`。
   - **安装脚本**：`pnpm install --frozen-lockfile`。用 Codex 或 Gemini 的再加一行 `npm i -g @openai/codex @google/gemini-cli`。
3. 新开会话，切到调度器所在的分支：合进 main 之前是 `claude/project-thread-8qwfrx`。
4. 把下面这段话发给会话里的 Claude：

   > 按 docs/engineering/CONDUCTOR-WORKERS.md 当调度器工位：在后台运行 `node tools/eng/conductor.mjs run --mode worker --for 110`。它退出后（时长到了会自己退）立刻再启动，一直循环，直到我说停。我允许它推 `agent/<本工位>/*` 分支和 `refs/eng/leases/*`、`refs/eng/workers/<本工位>` 引用。不要推别的分支，也不要改 `.eng`。

5. 看状态：`node tools/eng/conductor.mjs status --mode worker`。日志在 `.eng/runtime/conductor.log`，每次运行的记录在 `.eng/runtime/runs/`。

## 档位怎么分活

| 档位 | 并发 | 能接的模型档 | 说明 |
|---|---|---|---|
| `pro` | 1 | build、light（Sonnet、Haiku） | 安全类实现（Opus 档）不会派给它 |
| `max`、`team` | 2 | 全部 | |

另外有两条硬规则：
- Claude 实现的任务，交叉评审必须由 Codex 或 Gemini 做。有这两家账号的人，请把它们加进 `CONDUCTOR_FAMILIES`。
- 额度用完时，工位自己冷却到重置时间，任务回到看板给别的工位。不换账号。

## 停

- **停一个工位**：在那个会话里说“停”，或者运行 `node tools/eng/conductor.mjs halt`。
- **全部停**：在总控所在的仓库里运行 `node tools/eng/conductor.mjs halt`。总控会发出空看板，所有工位做完手上的任务后就闲着。恢复用 `resume`。

## 总控替大家把关的事（v1.3，第二轮安全复审之后）

- 工位交回的结果，总控只认这几种：任务在它发过的看板上；租约里的任务编号、工位名、家族、档位、角色都对得上。角色由总控按自己的记录重算，家族与档位要过路由硬规则。分支名必须是 `agent/<工位>/<任务>`，提交必须就是租约里报的那个。对不上的租约直接丢掉，任务放回看板。
- 合并的是检查过的那一个提交。实现必须从锁定测试那次的提交长出来，锁定测试一个字节都不能改。
- 改了依赖（`package.json`、`pnpm-lock.yaml` 等）、测试配置（vitest、jest、playwright 的配置，`tsconfig*.json` 等）、门禁或调度规则的分支不自动合并，转人工：任务变 blocked，`BLOCKERS.md` 里多一条。
- 门禁或工位改了总控所在的主工作区（调度配置、`.git/config`、`.git/hooks`、已入库的文件），总控立刻写 `.eng/STOP`（内容以“绊线”开头）并登记阻塞，之后连在跑任务的结果也不合并。人工核对后删掉 `.eng/STOP`，再重启总控。所以总控运行期间，不要在它的主工作区里改文件。
- 有人直接往目标分支推了提交，总控只记日志、不跟进（`integration.syncFromRemote` 默认关）。

## 还要靠部署来防的

- 所有工位共用一个机器人令牌时，任何一个工位都能改看板和别人的租约。总控会核对，伪造的结果合不进去，但能制造干扰。每人用自己的 GitHub 账号（加为协作者）在云端会话里推，就用不着机器人令牌。
- 在云主机上，调度器和工位里的模型是同一个系统用户时，模型理论上读得到令牌、改得到主工作区，绊线只能事后发现。真正的隔离要给工位单独的系统用户或沙盒，见 [CLOUD-HOST-SPEC.md](CLOUD-HOST-SPEC.md)。

## 还没验证的（猜测）

- **推送**：云端会话经平台代理推送。目前只验证过 dry-run 能通过，真推 `agent/*` 分支和 `refs/eng/*` 还没试。工位第一轮就会推心跳；日志里出现“心跳推不上去”就说明不行。那时退路是把这个工位搬到云主机上跑：`conductor-host-setup.sh add-worker <名字>`。
- **时长**：按云端会话后台命令最长约 2 小时来设计（`--for 110` 加上单任务 45 分钟）。
- **计费**：工位里每次调用 `claude` 都计入本账号的额度，花费记在 `.eng/runtime/pools.json`。
