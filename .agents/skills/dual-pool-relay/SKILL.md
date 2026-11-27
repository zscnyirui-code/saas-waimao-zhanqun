---
name: dual-pool-relay
description: Google Gemini 池与 Claude 池双池额度自动切换、自动接力及跨账号无感恢复开发技能。当模型额度逼近上限、子智能体报限流/配额不足、或切换到新账号继续开发时使用。
---

# 双池额度自动切换与跨账号任务接力（Dual-Pool & Cross-Account Relay）

本仓库已在 `.agents/hooks.json` 与 `tools/eng/agy-relay.mjs` 内置**全自动双池切换 + 跨账号无感接力机制**，所有进度、测试锁与待办批次均落盘在仓库本地 `.eng/` 与 `HANDOVER.md`，不绑定任何单一会话或单一账号。

## 1. 本账号双池自动切换（Google Gemini 池 ↔ Claude 池，零人工介入）

1. **自动被动兜底（`Stop` 钩子）**：
   - 每回合结束自动执行 `checkpoint save --if-changed`，确保无进度丢失。
   - 一旦因当前模型池额度耗尽、429 限流或 Token 预算触顶导致回合终止，`.agents/hooks.json` 的 `Stop` 钩子会自动把当前池标记冷却（默认 30 分钟），并通过 `ConversationService/CreateConversation`（回退 `agentapi new-conversation`）在**另一模型池**自动拉起新会话继续执行剩余批次（Google 池 ⇄ Claude 池 `claude-sonnet-5-5-high` / `claude-opus-4-6-thinking`）。
2. **主动预警切换（`PreInvocation` 钩子 + Agent 主动移交）**：
   - 当会话累计消耗达到预警阈值，或子智能体（`invoke_subagent`）返回额度不足错误时，**切勿在同一枯竭池反复重试**，直接执行：
     ```sh
     node tools/eng/agy-relay.mjs switch --reason quota_low
     ```
     即可立即保存检查点并自动在另一可用模型池创建接力会话继续执行。

## 2. 双池均耗尽 → 切换到新账号后的自动化继续开发

当本账号的 Google 池与 Claude 池在窗口期内均耗尽时，熔断器会将 `.eng/runtime/relay-state.json` 置为 `AWAITING_ACCOUNT_SWITCH`（绝不死循环空转）。

所有者切换到新 Antigravity 账号后，有两种零成本恢复方式（任选其一，无需解释任何项目背景）：
1. **在聊天框直接输入 `继续`（推荐）**：
   - `.agents/hooks.json` 的 `SessionStart` 钩子会在新账号会话启动第 0 秒自动清除旧账号冷却标记，并把 `HANDOVER.md` 顶部现场、`.eng/tasks.json` 状态及待办批次队列完整注入系统消息，新账号 Agent 自动接棒。
2. **或在终端一键执行**：
   ```sh
   pnpm relay:continue
   ```
   自动在新账号下携带完整交接指令拉起新开发会话。

## 3. 常用命令

```sh
# 查看当前双池配置、冷却状态与待接力批次队列
node tools/eng/agy-relay.mjs status

# 更新自动接力批次队列
node tools/eng/agy-relay.mjs set-queue --goal "后端核心包持续开发" --batches '[{"id":"PKG-04","title":"下一批模块","status":"pending"}]'

# 手动/主动触发切池接力（Google <-> Claude）
node tools/eng/agy-relay.mjs switch --reason quota_low

# 切换新账号后一键拉起接力会话
node tools/eng/agy-relay.mjs kickoff
```
