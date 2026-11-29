# 多工位上手：让另一个账号或本地机器加入调度器

> **已被取代（2026-11-29）**：多人多账号协作改走 GitHub 原生，见 [AGENTS-ON-GITHUB.md](AGENTS-ON-GITHUB.md)、[ADR-0008](../ADR/0008-多模型协作走GitHub原生.md)、成员接入 [agents/claude-routine.md](agents/claude-routine.md)。下面第 16 节“各自分支”的方式停用（ENG-14），只留作记录。

调度器规格见 [CONDUCTOR-SPEC.md](CONDUCTOR-SPEC.md) 第 14–16 节。这里只写操作步骤。**现在用的是第 16 节的“各自分支”方式**（所有者 2026-11-29 选定）：Claude Code 云端会话只能推平台分配给它的那一个分支，推 `refs/eng/*` 会被会话代理拒绝（HTTP 403，实测）。

## 谁做什么

- **总控（integrator）**：同一时间只有一个在做主。它把任务看板写进目标分支的 `.eng/board.json`，收工位交回的结果，跑门禁、合并，写 `.eng` 工程记录。现在跑在所有者线程的云端容器里，只推目标分支 `claude/project-thread-8qwfrx`。
- **待命总控**：所有者的 Mac（以后还有云主机）也可以跑一个总控，平时只看不动。做主的总控停了，并且有工位等结论超过 30 分钟，它就接手；云端回来后不抢，等本地让位。
- **工位（worker）**：每人每账号一个，跑在各自的 Claude Code 云端会话里，或者跑在本地机器上。工位只推自己的一个分支：云端会话是会话分支（`claude/…`），本地机器是 `worker/<工位名>`。认领、续约、交结果都是往这个分支上追加提交，从不强推。工位不写 `.eng`，也不推目标分支。

## 所有者先做

1. 在 GitHub 把对方账号加为本仓库的协作者（Write 权限）。对方在 claude.ai 连接自己的 GitHub 后，才能在 Claude Code 里打开这个私有仓库。
2. 想更稳妥时，在 `.eng/runtime/conductor.local.json`（总控那台机器上）的 `integration.sessionWorkers` 里登记 `{ "<工位名>": "<分支>" }`。登记后只认这些工位；不登记时，总控第一次见到某个工位名就把它和分支绑定，别的分支再冒用会被忽略。

## 云端会话当工位（另一个 Claude 账号）

1. 打开 claude.ai/code，选仓库 `zscnyirui-code/saas-waimao-zhanqun`。
2. 新建云端环境（项目设置 → Cloud environment → Add cloud environment）：
   - **环境变量**：
     - `CONDUCTOR_MODE=worker`
     - `CONDUCTOR_LEASES=branch`
     - `CONDUCTOR_WORKER=<名字>-cloud-1`，例如 `li-cloud-1`。全局唯一，同一个账号开第二个会话就用 `-2`。
     - `CONDUCTOR_PLAN=pro`、`max` 或 `team`，按本账号档位填。
     - `CONDUCTOR_WALL_MIN=45`：单个任务最长 45 分钟，适配云端会话里后台命令的时长上限。
     - 有 Codex 或 Gemini 的：再填 `OPENAI_API_KEY` 或 `GEMINI_API_KEY`，并填 `CONDUCTOR_FAMILIES=claude,codex`（或 `claude,gemini`）。
     - 环境变量对用这个环境的所有会话都可见，环境不要共享给别人。
   - **网络**：保留包管理器。用 Codex 的放行 `api.openai.com`，用 Gemini 的放行 `generativelanguage.googleapis.com`。
   - **安装脚本**：`pnpm install --frozen-lockfile`。用 Codex 或 Gemini 的再加一行 `npm i -g @openai/codex @google/gemini-cli`。
3. 新开会话，把下面这段话发给会话里的 Claude：

   > 按 docs/engineering/CONDUCTOR-WORKERS.md 当调度器工位。先 `git fetch origin claude/project-thread-8qwfrx && git checkout --detach FETCH_HEAD` 取调度器代码。然后把环境变量 `CONDUCTOR_SESSION_BRANCH` 设成本会话被分配的开发分支，在后台运行 `node tools/eng/conductor.mjs run --mode worker --for 110`。它退出后（时长到了会自己退）立刻再启动，一直循环，直到我说停。调度器只会往本会话的开发分支追加提交，不推别的分支，也不改 `.eng`。

4. 看状态：`node tools/eng/conductor.mjs status --mode worker`。日志在 `.eng/runtime/conductor.log`，每次运行的记录在 `.eng/runtime/runs/`。

## 本地 Mac 当工位或待命总控

Mac 上 Claude Code 的沙盒里推不出去，所以调度器由 LaunchAgent 在沙盒外跑，推送沿用本仓库已经配好的部署密钥（`tools/dev/setup-deploy-key.sh`）。所有者在终端里运行：

```sh
sh tools/dev/conductor-local.sh install worker shaoyi-mac-claude1 max claude   # 本机当工位，推 worker/shaoyi-mac-claude1
sh tools/dev/conductor-local.sh install integrator                              # 本机待命顶替总控，只推目标分支
sh tools/dev/conductor-local.sh status worker shaoyi-mac-claude1
sh tools/dev/conductor-local.sh uninstall worker shaoyi-mac-claude1
```

- 每个角色在 `~/conductor/` 下有自己的一份克隆，检出目标分支，不碰你平时用的 `main` 工作区：事件日志只能有一个写入方，总控在别处做主时，本地会话不在 `main` 上写 `eng`。
- 工位里的模型在沙盒外、以你的用户身份运行，读得到你主目录下的文件。只装 integrator 时本机不跑模型。
- 要让云端重新做主：在 Mac 的总控克隆里运行 `node tools/eng/conductor.mjs halt`，等它退出后运行 `node tools/eng/conductor.mjs yield`，云端总控下一轮接手。

## 档位怎么分活

| 档位 | 并发 | 能接的模型档 | 说明 |
|---|---|---|---|
| `pro` | 1 | build、light（Sonnet、Haiku） | 安全类实现（Opus 档）不会派给它 |
| `max`、`team` | 2 | 全部 | |

另外有两条硬规则：
- Claude 实现的任务，交叉评审必须由 Codex 或 Gemini 做。有这两家账号的人，请把它们加进 `CONDUCTOR_FAMILIES`。
- 额度用完时，工位自己冷却到重置时间，任务回到看板给别的工位。不换账号。

## 停

- **停一个工位**：在那个会话里说“停”，或者运行 `node tools/eng/conductor.mjs halt`。本地工位在它的克隆里运行同一条命令。
- **全部停**：在做主的总控所在的仓库里运行 `node tools/eng/conductor.mjs halt`。总控会把看板的就绪列表清空，所有工位做完手上的任务后就闲着。恢复用 `resume`。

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

- **云端会话推自己的会话分支**：本线程的会话推自己的分支可以，推别的引用被拒（403）。别的会话、尤其是后台命令推送，在它们自己的会话里还没实测。工位第一轮申请认领就会推；日志里出现“推自己的工位分支 … 失败”就说明不行，那时把这个工位搬到本地 Mac 或云主机上跑。
- **时长**：按云端会话后台命令最长约 2 小时来设计（`--for 110` 加上单任务 45 分钟）。
- **计费**：工位里每次调用 `claude` 都计入本账号的额度，花费记在 `.eng/runtime/pools.json`。

## 旧方式（第 14 节，`refs/eng/*`）

总控和工位都能推任意引用时（例如云主机上用机器人令牌），也可以不设 `CONDUCTOR_LEASES=branch`，沿用第 14 节：看板 `refs/eng/board`、认领 `refs/eng/leases/<任务>`、心跳 `refs/eng/workers/<工位>`、结果分支 `agent/<工位>/<任务>`。Claude Code 云端会话里用不了。
