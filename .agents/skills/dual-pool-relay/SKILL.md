---
name: dual-pool-relay
description: Google Gemini 池与 Claude 池双池额度自动切换与自动接力技能；双池都耗尽时等额度重置后续跑，不换账号。当模型额度逼近上限、子智能体报限流/配额不足、或额度重置后继续开发时使用。
---

# 双池额度自动切换与跨账号任务接力（Dual-Pool & Cross-Account Relay）

本仓库已在 `.agents/hooks.json` 与 `tools/eng/agy-relay.mjs` 内置**全自动双池切换 + 跨账号无感接力机制**，所有进度、测试锁与待办批次均落盘在仓库本地 `.eng/` 与 `HANDOVER.md`，不绑定任何单一会话或单一账号。

## 0. 已知限制（2026-11-27 实测）

- **钩子不能更换当前会话的模型。** 官方 hooks 只能注入消息、放行或阻止停止，改不了模型。当前会话要换池，得在界面里切换模型（切换后上下文不丢，`PreInvocation` 会继续注入交接）。
- **钩子进程拿不到 `ANTIGRAVITY_LS_ADDRESS`。** 所以 `Stop` 钩子即使识别出额度耗尽，也无法新建接力会话。11/27 21:33 实测：识别出 Gemini 池耗尽并选定 Claude，但拉起失败。现在会如实记为 `RELAY_LAUNCH_FAILED`，不再误报“双池耗尽”。
- **钩子拿不到额度百分比。** 面板上的剩余额度（如 7.9%）不在 hook 载荷里，主动预警只能按本会话 token 估算。
- **真正可靠的自动接力是由 Agent 主动发起**：还有余量时，Agent 在自己的终端运行 `pnpm relay:switch -- --reason quota_low`（终端里有 LS 地址，实测能新建会话）。

## 1. 本账号双池切换（Google Gemini 池 ↔ Claude 池）

1. **自动被动兜底（`Stop` 钩子）**：
   - 每回合结束自动执行 `checkpoint save --if-changed`，确保无进度丢失。
   - 一旦因当前模型池额度耗尽、429 限流或 Token 预算触顶导致回合终止，`.agents/hooks.json` 的 `Stop` 钩子会自动把当前池标记冷却（默认 30 分钟），并通过 `ConversationService/CreateConversation`（回退 `agentapi new-conversation`）在**另一模型池**自动拉起新会话继续执行剩余批次（Google 池 ⇄ Claude 池 `claude-sonnet-5-5-high` / `claude-opus-4-6-thinking`）。
2. **主动预警切换（`PreInvocation` 钩子 + Agent 主动移交）**：
   - 当会话累计消耗达到预警阈值，或子智能体（`invoke_subagent`）返回额度不足错误时，**切勿在同一枯竭池反复重试**，直接执行：
     ```sh
     node tools/eng/agy-relay.mjs switch --reason quota_low
     ```
     即可立即保存检查点并自动在另一可用模型池创建接力会话继续执行。

## 2. 双池均耗尽 → 等额度重置，不换账号

**所有者 2026-11-29 裁定：额度用完一律停在那里等重置，不换账号、不硬重试**（与 CLAUDE.md 第 5 节一致）。下面的状态名 `AWAITING_ACCOUNT_SWITCH` 是旧实现留下的名字，含义按“等待额度重置”理解；不要为了续跑去换账号。云端调度器（[CONDUCTOR-SPEC](../../../docs/engineering/CONDUCTOR-SPEC.md)）会记住各池的重置时间，到点自动续派。

当本账号的 Google 池与 Claude 池在窗口期内均耗尽时，熔断器会将 `.eng/runtime/relay-state.json` 置为 `AWAITING_ACCOUNT_SWITCH`（绝不死循环空转）。

额度重置后，有两种零成本恢复方式（任选其一，无需解释任何项目背景）：
1. **在聊天框直接输入 `继续`（推荐）**：
   - `.agents/hooks.json` 的 `SessionStart` 钩子会在会话启动第 0 秒清除冷却标记，并把 `HANDOVER.md` 顶部现场、从 `.eng/state.json` 自动生成的全员工程状态（ENG-11 起；此前误读不存在的 `.eng/tasks.json`，任务状态一直为空）及待办批次队列注入系统消息，Agent 自动接棒。
2. **或在终端一键执行**：
   ```sh
   pnpm relay:continue
   ```
   携带完整交接指令拉起新开发会话（同一账号，额度重置之后）。

## 3. 常用命令

```sh
# 查看当前双池配置、冷却状态与待接力批次队列
node tools/eng/agy-relay.mjs status

# 更新自动接力批次队列
node tools/eng/agy-relay.mjs set-queue --goal "后端核心包持续开发" --batches '[{"id":"PKG-04","title":"下一批模块","status":"pending"}]'

# 手动/主动触发切池接力（Google <-> Claude）
node tools/eng/agy-relay.mjs switch --reason quota_low

# 额度重置后一键拉起接力会话（不换账号）
node tools/eng/agy-relay.mjs kickoff
```
