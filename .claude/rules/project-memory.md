# 项目记忆（Claude 会话自动加载，补充 CLAUDE.md）

只记 CLAUDE.md 没写、而每个新会话都要知道的事实；进度数字不写在这里，一律以 `node tools/eng/cli.mjs status` 为准。
2026-12-02 首次整理，内容由会话实测核对。

## 项目是什么

- 多租户外贸 SaaS：商户交资料 → 事实账本 → 生成可追溯的外贸官网 → 询盘、报价、收款、社媒自动发布。需求基线 V4.4（60 模块、596 功能点）。
- 三个模型协同开发：Claude（前端与 FRZ-09 设计实现，持有 `apps/admin` 与 Figma）、Gemini（后端与容器基础设施）、Codex（评审）。协作规程见 `AGENTS.md`、`docs/engineering/MULTI-MODEL-COLLAB.md`、`docs/engineering/AGENTS-ON-GITHUB.md`。
- 代码布局：`apps/`（admin 为 Next.js 商户后台，另有 parser、renderer、storefront-worker）；`packages/`（core、db、adapters、ai-gateway、sitespec 等约 30 个包）。`@platform/core`、`@platform/sitespec` 对外接口已冻结；已应用的迁移不许改。

## 当前方向（所有者指示，撤销前一直有效）

- 暂停新开 `PKG-*` 批次，先打通关键路径；任务只从 `eng next` 认领。
- Claude 的主线是 `FRZ-09`（商户后台外壳与首页的 Figma 设计和 `apps/admin` 实现），它解锁下游 50 多个 `M-*` 模块任务。Figma 文件 key `7mr9fvY1SlHWP3QUu2ndvK`，续做断点见 `docs/engineering/FIGMA-RESUME-PROMPT.md`；动手前先按 `figma-state-recovery` 技能回到真实 Figma 核对。
- 标题写明“实现 gemini → 评审须为 claude 或 codex”的 `XR-*` 任务，Claude 可以认领；Claude 自己实现的任务（如 ENG-17）的 XR 不能自己审。

## 云端容器里的已知现象（属正常，不要误修）

- `recover` 会报“工具版本与上次记录不同（darwin → linux 等）”：上次快照来自所有者原来的 Mac，云容器本来就不同，不需要处理。
- `recover` 会报最新检查点 `checkpoint_tag_missing`：`checkpoint save --commit` 打的 `cp/` 标签只在本地，`git push -u origin <分支>` 不推标签，全新克隆里就没有。先 `git fetch --tags origin` 取回已推送的标签；新标签是否推送随所有者安排，不要擅自推标签或改远端设置。
- 服务栈没有心跳、`B-002`/`B-003` 这类本机沙盒阻塞，在云端容器里不适用；真库与九容器验证只在所有者云主机上做。
- 全新克隆后依次：`pnpm install --frozen-lockfile`、`mkdir -p .eng/runtime`。

## 提交与 PR

- `.claude/`、`tools/`、`.eng/`、`CLAUDE.md`、`AGENTS.md`、依赖清单等路径由 `.github/CODEOWNERS` 规定所有者批准；实际上每个 PR 都要所有者批准。
- 不主动开 PR，除非所有者在本轮明确要求；`agents:manual` 标签由所有者贴，Agent 不贴。
