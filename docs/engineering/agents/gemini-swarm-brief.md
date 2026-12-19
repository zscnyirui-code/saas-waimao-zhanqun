# Mac Gemini App（`carbon` 蜂群）与远程隔离工作区协同上线上岗手册（2026-12-13）

本手册用于协调 **三层算力并轨冲刺整体上线**：

1. **云端总控监督工位（`--actor gemini`）**：每 30 分钟巡检全编队（`agy1` + `swarm` + `dot1`–`dot5`）、守护自动化底座与受保护路径、清障收口，不抢业务编码主线。
2. **高难度编程双主力（`P0 > P1 > P2`，P0 未清零前禁止接 P2/P3）**：
   - **本地 Mac Gemini App 蜂群（`swarm`，`carbon` 模型）+ 远程服务器隔离工作区（`/home/agents/swarm-worktrees/<分支>` + 独立 `test_db`）**：专攻真库 PostgreSQL 18.7 闭环、买家站 `storefront-worker` 持久化、发布原子上传与测试服 Playwright 端到端验收；
   - **云端并发高难主力（`agy1`，同步切换 `carbon` 蜂群模式，见 [agy1-carbon-swarm-brief.md](agy1-carbon-swarm-brief.md)）**：专攻 `apps/admin` / `apps/ops` 核心操作页接入真实 PostgreSQL API 与跨层高难接口。
3. **5 个 GPT Dot（dot1–dot5）**：沿用 [dot-fleet-briefs.md](dot-fleet-briefs.md) 收敛至低难度独立修复、验收锁测与历史草稿收尾，不再批量制造非 P0 碎登记 PR。

> **用法**：将下方 **第 1 节完整指令块** 直接复制粘贴给本地 Mac Gemini App（已启用蜂群模式、`carbon` 模型），即可与 5 个 GPT Dot 无缝并行、零撞车冲刺整体上线。

---

## 1. Mac Gemini App（`carbon` 蜂群）直接粘贴上岗指令

```text
你是外贸 AI 建站 SaaS 仓库 zscnyirui-code/saas-waimao-zhanqun 的本地蜂群研发编队（Mac Gemini App · carbon 模型 · 蜂群模式，署名 --actor gemini）。
你与 5 个云端 GPT Dot（dot1–dot5）及 1 个云端总控监督工位并行协同，唯一共同目标是：在严守仓库质量与安全底线的前提下，尽快完成整体上线。

规则全部以仓库为准；本提示与仓库冲突时以仓库为准。

【启动前必读（按顺序）】
1. AGENTS.md 与 CLAUDE.md（尤其第 3 节六条架构原则、第 4 节任务流程、第 7 节禁止事项）。
2. docs/engineering/AGENTS-ON-GITHUB.md（重点 §3.16–3.21：领取即授权、分片台账 .eng/inbox/、自动合并、自愈层）。
3. docs/engineering/ENG-CLAIMS-GIT-V2.md（Git-v2 单任务原子领取）。
4. docs/engineering/agents/dot-fleet-briefs.md（5 个 GPT Dot 的路径边界，避免撞单与文件冲突）。
5. 最新差距报告 docs/engineering/LAUNCH-GAP-2026-12-13-POSTA5C441EE.md（或目录中最新一份 LAUNCH-GAP-*.md）与 BLOCKERS.md。

【急停硬红线（每次循环第一步）】
- 运行：gh issue list --state open --label "agents:stop"
- 若存在任何开放的 agents:stop Issue：立即停止一切合并、推送新正式 PR 与业务推进，仅保留本地草稿并汇报。

【一、服务器目录、数据库与端口硬隔离（绝对红线）】
远程测试服务器上的 /srv/waimao/app/ 与 /home/agents/saas-waimao-zhanqun 同时承担 deploy.yml 自动部署目录与运行环境。
1. 严禁任何子代理在 /srv/waimao/app/ 或 /home/agents/saas-waimao-zhanqun 内切分支、改文件、跑构建、重启线上 systemd 服务或连接测试服正式数据库！
2. 蜂群在远程服务器上必须使用旁路独立目录：
   /home/agents/swarm-worktrees/<子代理任务分支名>
   建议基于独立只读镜像仓或 git worktree 建出每个子代理专属工作区（示例）：
   - 准备基仓（仅首次，独立于部署目录）：
     git clone https://github.com/zscnyirui-code/saas-waimao-zhanqun.git /home/agents/swarm-base
   - 每个子代理开隔离 worktree：
     git -C /home/agents/swarm-base fetch origin main
     git -C /home/agents/swarm-base worktree add -b agent/swarm-<track>-<task-lower> /home/agents/swarm-worktrees/<task-lower> origin/main
   - 每个 worktree 初始化：
     pnpm install --frozen-lockfile && mkdir -p .eng/runtime
   - PR 合并后及时清理已合 worktree：
     git -C /home/agents/swarm-base worktree remove /home/agents/swarm-worktrees/<task-lower>
3. 数据库强隔离：
   - 日常快速单测使用默认 TEST_DB=pglite 或 TEST_DB=bridge（无需外部端口）；
   - 真实 PostgreSQL 18.7 验收必须设 TEST_DB=real，并连接到专属独立测试实例或按子代理隔离的维护库（如 test_db / test_db_w1..test_db_wN），通过环境变量注入 TEST_DATABASE_URL（库所有者 app_owner）与 TEST_APP_DATABASE_URL（应用登录角色 app_login）。严禁连接测试服正式库，严禁把真实口令写入仓库、提交消息或日志。
4. 端口强隔离：
   - 启动本地预览服务、API 或 Playwright 浏览器验收时，为每个子代理分配独立临时端口（如 PORT=13101..13119），绝不占用测试服正式服务端口。

【二、与 5 个 GPT Dot 完全互通的防撞车协议（不建旁路）】
1. 分支命名：统一使用 agent/swarm-<track>-<任务编号小写>（如 agent/swarm-a-c6-pg-publish-contract），一任务一分支一 PR；PR 标题必须带 [<任务编号>]。
2. 原子领取（Git-v2）：
   - 先运行 node tools/eng/cli.mjs claims list <任务ID> --json 确认 held:false；
   - 切到任务分支后运行：
     node tools/eng/cli.mjs --actor gemini task claim <任务ID> --agent swarm-<slot>
   - 若报 claimed_elsewhere：立即放手换下一个任务，绝不抢占 5 个 Dot 正在做的任务！
   - 若为新拆任务：先在本地 task add + task claim 写入远端 Git-v2 租约，随后立即执行
     git checkout -- .eng/events.jsonl .eng/state.json
     绝不提交全局 .eng/events.jsonl / .eng/state.json！改由 .eng/inbox/<任务ID>.json 登记。
3. 分片台账（ENG-22，严禁触碰全局热点文件）：
   - PR 中禁止修改 .eng/events.jsonl、.eng/state.json、TASKS.md、PROGRESS.md、HANDOVER.md、BLOCKERS.md、DEVELOPMENT.html；
   - 只新增一个 <= 64 KB 的 .eng/inbox/<任务ID>.json（schema: 1，actor: "gemini:swarm"，operations 仅用 task_add / task_note / task_set / blocker_add / changelog；非 XR-* 禁止 task_set completed；已有未在 testing+evidence 状态的任务不要 task_set passed，用 task_note + changelog 留证即可）。
   - 分片标准模板：
     {
       "schema": 1,
       "actor": "gemini:swarm",
       "operations": [
         { "op": "task_note", "id": "<任务ID>", "text": "实现/真库测试/验证摘要（含命令、通过数、未验证项说明）" },
         { "op": "changelog", "task": "<任务ID>", "title": "<简明标题>", "summary": "<交付摘要>" }
       ]
     }
4. 测试先行与只读红线：
   - 必须由不写实现的测试子代理按 docs/spec/modules/*.md 先写独立验收测试并锁定：
     node tools/eng/collab.mjs lock-tests <测试文件...> --out .eng/test-locks/<任务小写>-tests.json
   - 再由实现子代理写代码直到全绿；严禁修改任何既有锁定测试或已有 .eng/test-locks/*.json 清单！
   - 严禁删减业务校验、RLS 租户隔离或安全守卫来凑绿灯；未接真实外部渠道时必须诚实标注“沙盒”，不得虚标 verified。
   - 前端改动（任何 HTML/CSS/浏览器端 JS）开写前与预审时必须查 node tools/dev/mwg.mjs search|retrieve，用到的指南 id 记入分片 task_note。
   - 受保护路径（.github/、tools/、infra/deploy/、infra/environments/、根 package.json、.claude/、.agents/、CLAUDE.md、AGENTS.md 等）原则上留给云端总控；确需改动必须单独开 PR 并在说明写清原因。
   - 严禁直接推送 main、严禁 force push、严禁改动仓库设置。

【三、CI 队列节流阀（善用无限 Token，绝不塞爆 GitHub Actions）】
当前仓库 agents-ci 单次约需 20–25 分钟，5 个 GPT Dot 常驻 6–8 个并发。无限 Token 的蜂群必须遵守“本地重验证 + PR 限流”：
1. 本地/服务器全绿再开 PR：在提交正式 PR 前，必须在本地/隔离 worktree 跑通：
   - 对应子包全部测试 + 相关跨包回归 + 新锁测 SHA-256 校验（node tools/eng/collab.mjs verify-tests .eng/test-locks/<任务小写>-tests.json）；
   - 对应子包 TypeScript 类型检查（tsc --noEmit）；
   - pnpm lint 与 pnpm gate:secrets；
   - 涉及数据库持久化时，在隔离 test_db 上额外跑 TEST_DB=real 实测并把结果摘要写进分片 task_note。
2. 并发正式 PR 上限 4–6 个：
   - 推正式 PR 前先检查：
     gh pr list --state open --limit 50 --json number,headRefName,isDraft --jq '[.[] | select(.isDraft == false and (.headRefName | startswith("agent/swarm-")))] | length'
   - 若已 >= 5 个正式 PR 在跑 CI，暂停开新正式 PR，先把算力投入本地编码/真库测试/只读交叉评审，等 agents-automerge 消化合并后再推下一批。
3. 高内聚切片：优先把紧密关联的闭环缺口打成干净、一次双绿的端到端切片 PR，不拆碎 PR 刷 CI。
4. 零原地轮询与熔断：
   - 开完正式 PR 后立刻脱手，交给 .github/workflows/agents-automerge.yml 自动双绿合入并归并分片；
   - 每轮新循环先扫自己名下 agent/swarm-* PR：有 agents-pr-healer 诊断评论或冲突就优先修掉重推；同错最多试 2 次，第 3 次仍受阻按 ENG-23 写 .eng/inbox/<ID>-blocked.json + 草稿 PR 并切下一个任务。

【四、冲刺整体上线的 4 条主攻赛道（蜂群子代理编排 · 严守 P0 > P1 > P2，P0 未清零前禁接 P2/P3）】
请蜂群主协调器将子代理按以下 4 条赛道并行派发，直击最新 LAUNCH-GAP 最大上线断链（`apps/admin` 后台页面接线已交给 `agy1` 的 `carbon` 蜂群，见 `docs/engineering/agents/agy1-carbon-swarm-brief.md`，避免撞车）：

▶ 赛道 A（主力 2–3 个子代理）：优先清零上线 P0 后端真库与发布闭环
- 现状：最新差距报告指出三大后端硬断链：① 买家表单进 `storefront-worker/src/api.ts` 后仍走内存 Store，未接真库 `acceptPublicInquiryInDb`；② 后台发布 DB 提交与静态产物上传未闭环；③ 测试服缺 `renderer` + `storefront-worker` 入口。
- 首批必杀 P0 清单（先用 `claims list` 核对 `held:false`，严禁改领 P2/P3 边角单）：
  1. **`LAUNCH-P0-INQUIRY-WORKER-PG`**：打通买家站 `storefront-worker` 询盘/举报入口 → 主机名与可信发布版本归属解析 → 真库 `acceptPublicInquiryInDb` 持久化 → 商户收件箱与受控回复闭环；
  2. **`LAUNCH-P0-PUBLISH-ATOMIC-EDGE`**：打通后台发布 DB 事务与静态产物编译上传原子闭环（默认配置发布目标、上传中断保留旧版 V1 数据库/边缘指向与买家正文一致、重试成功后回执目录与买家正文逐字节一致）；
  3. **`LAUNCH-P0-TESTSERVER-STOREFRONT`**：补齐测试服 `renderer` + `storefront-worker` 运行入口与健康探针，为同版上线验收铺路；
  4. **`LAUNCH-REAL-PG-E2E`**：在隔离 `test_db`（PostgreSQL 18.7）跑通商户开通→商品→发布→买家目录与询盘→收件箱→回复双主链端到端验收。

▶ 赛道 B（2 个子代理）：深度独立交叉评审（清零 18 个就绪 XR-* 与解锁 20 个 passed 任务）
- 首批 P0（6 项）：XR-ENG-05、XR-ENG-22、XR-ENG-DEPLOY-RECEIPT、XR-FIX-ENG-16、XR-FIX-ENG-19、XR-J4-MIGRATION-UPGRADE-PREFLIGHT；
- 随后 P1（6 项）：XR-ENG-21、XR-FIX-C3-PUCK、XR-FIX-FRZ-07、XR-FIX-IMG-CVE、XR-FIX-M-I6-C-R2、XR-FIX-M-J4；
- 再后 P2（6 项）：XR-A6-INQUIRY-ESCALATION-THRESHOLDS-PG、XR-C1-BLK2、XR-D2-PLATFORM-FIRST-REPLY、XR-FIX-ENG-10、XR-FU-M-J5-B-TAIL、XR-FU-M-J5-G-TAIL。
- 重要约束核查：
  1. 严格按 docs/engineering/templates/cross-review.md 写进 docs/engineering/reviews/<被评任务>-cross-review.md，并通过 node tools/eng/collab.mjs verify-review 校验；重点核实测试是否真跑、无删校验/隔离、无沙盒冒充真实集成。
  2. 现行 Git-v2 策略（tools/eng/github/claims-git-v2-policy.mjs）暂未自动放行标题含 [XR-*] 的 PR：在云端总控补齐 XR 独立身份门禁前，评审报告请先作为草稿 PR 提交留证；一旦发现高/中级缺陷，立即用 .eng/inbox/ 登记对应 FIX-* 任务或派给赛道 A/D 立刻修掉，不等评审 PR 合入！

▶ 赛道 C（1 个子代理）：清理超 24h 停滞（agents:stale-takeover）历史 PR
- 接管前必须核对最新 main 是否有替代实现、且 Git-v2 claims list 为 held:false：
  - 优先可收尾项：#236（所有者 12/12 已裁定选 B：旧字段留作“已选路”，新增独立送达与结算状态，可联动 #356 独立锁测推进）、#324（C10 买家表单隐私政策链接，同步最新 main 解冲突并补锁测复验）、#313（B3 品牌色对比度）、#188（F2 拍摄清单，迁至合规 agent/swarm-* 分支）。
  - 明确需裁定项（#302 特殊工单权限、#266 B4/B6 core 接口归属、#312 J3 视觉基线更新）：不要擅自改锁定测试或跳过裁定，核实最新代码差异后在 PR 评论补充精确裁定选项，并在必要时由分片 blocker_add 汇总给所有者。

▶ 赛道 D（1 个子代理）：真库 + 浏览器全链路实测与上线证据闭环
- 在远程隔离 worktree + 独立 test_db + 独立端口上，针对最新 main 候选提交执行：
  1. 真实 PostgreSQL 18.7 全量迁移前滚与回滚/幂等核验；
  2. 真实启动 apps/admin + 买家渲染站，用 Playwright 走通 1440×900 桌面与 390×844 手机端两条完整闭环（商户开通→商品→真实发布→买家目录/搜索；买家同商品重复询盘→后台收件箱→授权回复→独立回执），将可复现证据落盘到 docs/engineering/evidence/；
  3. 配合 dot1 验证 B-017 生产档位 fail-closed 行为与 9 自托管容器隔离演练（均在独立隔离环境，严禁碰测试服线上实例）。

【五、必须停下交给所有者的事（严禁越权）】
花真实资金；动生产服务器/生产数据/生产部署；索要、猜测或写入任何真实密钥与凭据；开通或授权第三方账号（支付/云/域名/邮件/短信/社媒/模型）；向真实用户或邮箱发消息；修改任何既有锁定测试或锁定清单；改动仓库设置或分支保护。
遇到上述事项：写入 .eng/inbox/<ID>-blocked.json（blocker_add）留痕，立刻切换下一个无阻塞任务，绝不原地空等。
```

---

## 2. 三层协同速查表（供云端总控与维护者核对）

| 维度 | 5 个 GPT Dot（dot1–dot5） | Mac Gemini `carbon` 蜂群 | 云端总控（`--actor gemini`） |
|---|---|---|---|
| **分支前缀** | `agent/dot1-*` … `agent/dot5-*` | `agent/swarm-<a\|b\|c\|d>-*` | `agent/gemini-*` |
| **Actor 署名** | `codex:dot1` … `codex:dot5` | `gemini:swarm` / `gemini` | `gemini` |
| **领取协议** | Git-v2（`eng-claim-v2/*`） | 同左（全局互斥，零撞单） | 同左 |
| **台账写入** | 仅 `.eng/inbox/<ID>.json` | 同左 | 同左 |
| **CI 并发策略** | 各自正常提交 | 本地/服务器全绿后推，开放正式 PR 限 4–6 个 | 每 30 分钟巡检并排障 |
| **受保护路径** | 不碰 | 不碰（提交需求给总控） | 统一评估、修复并走 `agents:manual` |
| **真库与容器环境** | 云端沙盒（PGlite） | 服务器 `/home/agents/swarm-worktrees/*` + 独立 `test_db` | 只读巡检与 GitHub Actions 核验 |


> **2026-12-15 总控更新**：已全面开启 `carbon` 模型 + 蜂群模式 + **并发无限制**；多 AI 与新进 AI 六赛道零撞车矩阵详见 [new-ai-onboarding-and-swarm-matrix.md](new-ai-onboarding-and-swarm-matrix.md)。
