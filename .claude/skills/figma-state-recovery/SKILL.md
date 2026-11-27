---
name: figma-state-recovery
description: 恢复与核对 Figma 设计状态。会话中断后要继续设计工作、要把设计转成代码、要新建页面或组件之前、Figma 服务异常或额度受限之后使用。
---

# Figma 设计状态恢复

原则：**记录只是线索，真实的 Figma 文件才是事实。** 中断后先回到 Figma 核对，再动手。只在本项目授权范围内查找和编辑文件，复用已有页面、组件和设计资产；仅在核实项目没有文件时创建并登记项目专用文件。

## 1. 读记录

```bash
node tools/eng/cli.mjs figma show --json
```

里面有四类：`files`（文件标识、名称、链接、设计版本）、`pages`（页面与 Frame 标识）、`components`（状态与对应的代码路径）、`token_sets`（设计令牌版本）。记录为空时先核对当前任务提供的链接和本项目已授权的 Figma 范围，找到了就补登记。

## 2. 回到真实的 Figma 核对

用官方 Figma MCP（工具名以 `mcp__eba20cc6…__` 开头，按需用 ToolSearch 加载）：

1. `whoami`：确认登录的账号和席位。连不上或没授权时，设计任务记为阻塞，继续做不依赖 Figma 的开发。
2. 核对本次任务关联的文件，用官方 MCP 可用的读取工具（如 `get_metadata`）列出页面与顶层节点，与记录逐项对照。连接器要求创建设计会话时，按其工具说明操作。
3. 对“进行中”的组件：`get_screenshot` 或 `get_design_context` 看它现在的样子，判断上次做到哪。
4. 写入 Figma 之前先加载 `/figma-use` 技能，按其指引使用连接器提供的创建与编辑工具。FRZ-09 需要在真实文件里自动创建可编辑的商户后台桌面和移动端 Frame、共用组件和变量。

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

每次完成一个 Frame 或一批组件，立即用 `figma upsert` 合并登记真实标识。文件、页面与组件记录应能定位到 Figma 链接和节点，保留设计版本、状态、关联任务及代码路径。设计令牌记录同时标识代码来源与同步版本。用 `task note` 记下当前阶段、最近验证结果和下一步，供新会话恢复。

## 4. 设计与代码的对应

设计令牌以代码仓库为准，记录实际令牌文件路径，再同步成 Figma 变量；每次同步递增 `token_sets` 里记录的版本。组件转成代码后，在记录里填 `code` 路径并把状态改为 `in_code`。按同一视口对比桌面、移动端的浏览器截图和 Figma 截图，记录 Frame 链接、对照日期、截图或证据位置和差异。通过后才标 `verified`。

## 5. 服务异常或额度受限

Figma 权限、限流或服务错误出现时，登记已写入的节点、最后完成的步骤、具体阻塞原因和下一项待做工作。恢复后先读工程账本，再回 Figma 核实实际节点并补登记，然后从首个未完成步骤继续。
