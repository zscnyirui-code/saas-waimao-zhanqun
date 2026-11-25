---
name: figma-state-recovery
description: 恢复与核对 Figma 设计状态。会话中断后要继续设计工作、要把设计转成代码、要新建页面或组件之前、Figma 服务异常或额度受限之后使用。
---

# Figma 设计状态恢复

原则：**记录只是线索，真实的 Figma 文件才是事实。** 中断后先回到 Figma 核对，再动手；不重复创建已有的页面、组件、设计资产，不因为中断而重做整个设计体系。只访问本项目登记过的 Figma 文件。

## 1. 读记录

```bash
node tools/eng/cli.mjs figma show --json
```

里面有四类：`files`（文件标识、名称、链接、设计版本）、`pages`、`components`（状态与对应的代码路径）、`token_sets`（Design Tokens 的版本）。记录为空说明还没有建过项目的 Figma 文件。

## 2. 回到真实的 Figma 核对

用官方 Figma MCP（工具名以 `mcp__eba20cc6…__` 开头，按需用 ToolSearch 加载）：

1. `whoami`：确认登录的账号和席位。连不上或没授权时，设计任务记为阻塞，继续做不依赖 Figma 的开发。
2. 对记录里的每个文件：`create_session`（传文件标识和一句任务说明）→ `get_metadata` 列出页面与顶层节点 → 与记录逐项对照。
3. 对“进行中”的组件：`get_screenshot` 或 `get_design_context` 看它现在的样子，判断上次做到哪。
4. 写入 Figma（`use_figma`）之前，必须先加载 `/figma-use` 技能。

## 3. 修正记录

| 对照结果 | 做法 |
|---|---|
| 记录里有，Figma 里也有 | 不动；状态有出入的按真实情况更新 |
| Figma 里有，记录里没有（上次没来得及登记） | 补登记，不要再建一个同名的 |
| 记录里有，Figma 里没有（被删了或建失败了） | 把记录改为 `missing`，需要的话重建这一个，不动别的 |
| 同名的有两个 | 上次重复创建了。保留内容完整的那个，另一个的处理问所有者，不要自己删 |

```bash
node tools/eng/cli.mjs figma upsert --kind component --id <节点ID> --json '{"name":"Button","file":"<文件标识>","status":"designed","code":"packages/ui/src/button.tsx","tokens_version":"1"}'
```

状态取值：`todo`、`wip`、`designed`、`in_code`、`verified`、`missing`。

## 4. 设计与代码的对应

Design Tokens 以代码仓库为准（`packages/ui` 里的令牌文件），再同步成 Figma 变量；每次同步后把 `token_sets` 的版本加一。组件转成代码后，在记录里填 `code` 路径并把状态改为 `in_code`；用内置 Browser 截图与 Figma 截图对比过之后改为 `verified`，并记下对比的日期。

## 5. 服务异常或额度受限

Figma 调用报限流或服务错误时：不要连续重试；把当前做到的节点登记下来，设计任务标 `blocked` 并写明原因，转去做代码侧的任务。恢复后从登记的节点接着做。
