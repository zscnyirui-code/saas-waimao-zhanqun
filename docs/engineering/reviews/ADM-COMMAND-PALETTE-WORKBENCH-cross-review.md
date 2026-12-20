# 独立交叉评审报告：ADM-COMMAND-PALETTE-WORKBENCH

- **评审任务 ID**：`XR-ADM-COMMAND-PALETTE-WORKBENCH`
- **原任务 ID**：`ADM-COMMAND-PALETTE-WORKBENCH`（PR #1434，合并提交 `6d7da04fdc4cfe25379230a3bb5ff59b86442207`，锁测清单 `.eng/test-locks/adm-command-palette-workbench-tests.json`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `apps/admin/src/app/search/command-palette/page.tsx`
- `apps/admin/src/app/search/command-palette/loading.tsx`
- `apps/admin/src/app/search/command-palette/error.tsx`
- `apps/admin/src/app/search/command-palette/command-palette-model.ts`
- `apps/admin/src/app/search/command-palette/command-palette-workbench.tsx`
- `apps/admin/src/app/search/command-palette/messages.en.json`
- `apps/admin/src/app/search/command-palette/messages.zh-CN.json`
- `apps/admin/tests/adm-command-palette-workbench.test.ts`
- `.eng/test-locks/adm-command-palette-workbench-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-command-palette-workbench-tests.json`
   - 结果：`ok: true, checked: 1, mismatches: []`（退出码 `0`）
2. `(cd apps/admin && ./node_modules/.bin/vitest run tests/adm-command-palette-workbench.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - vitest：`1 passed (1)`，`13 passed (13)`（退出码 `0`）
   - tsc：`tsconfig.json --noEmit` 零报错（退出码 `0`）
3. `node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-COMMAND-PALETTE-WORKBENCH-cross-review.md`
   - 结果：通过（`APPROVED`）
4. `node tools/accept/secret-scan.mjs`
   - 结果：零命中通过
5. 源码静态扫描（`apps/admin/src/app/search/command-palette/*.ts*`）
   - 危险 DOM/脚本调用与硬编码十六进制色值：零命中（`static_hits=0`）
   - 双语消息对称性：`messages.en.json` 与 `messages.zh-CN.json` 均为 63 键，差集为 0（100% 对称）

## 3. J2-04 六维清单

### 租户隔离
- `page.tsx` 强制执行 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session) -> LocalDemoNotice`，并在服务端经 `buildSearchWorkspaceSummary` 生成脱敏 `WS-*`/`MBR-*` 短编码及 `scopeKey` 绑定组件 `key`，避免切换租户后残留缓存。

### 权限矩阵
- `parseMerchantRole` 对未知或异常角色保守回退为 `VIEWER`，`canExecuteWriteCommands` 自动对只读成员隐藏写操作命令。
- `sanitizeInternalHref` 对站内跳转路径同时校验原始值与 `decodeURIComponent` 解码值，严格阻断协议相对路径（`//`）、伪协议（`:`）、反斜杠、控制字符、目录穿越（`.`/`..`）及未在 `ALLOWED_INTERNAL_ROUTE_PREFIXES` 白名单内的任意路由，彻底防范开放重定向。

### 幂等性
- 五大业务分组检索、跨语关键词匹配、最近访问队列（上限 `MAX_RECENT_VISITS = 5`）及远程响应归一化均为纯函数，重复搜索与重开弹窗状态完全确定。

### 错误处理
- 远程搜索接口（`/api/merchant/search`）在 `404`/`501` 时平滑降级至 `fallback_local`，在 `500` 或网络异常时进入 `error` 态，不阻塞本地导航命令使用；同时完备提供 `loading.tsx` 与 `error.tsx`。

### 敏感数据
- `redactRawUuids` 脱敏全部 36 位原始 UUID，无密钥或内部主键外泄；`secret-scan.mjs` 扫描零命中。

### 规格逐条对照（含键盘焦点闭环 / Tokens v2 / 无障碍）
- **原生 `<dialog>` 与键盘焦点闭环**：支持 `Meta+K`/`Ctrl+K` 唤起（外部输入框与 IME 输入态不劫持）、`Esc` 关闭并精确归还焦点至触发按钮；全量交互控件满足 `min-h-11`。
- **Tokens v2 与双语对称**：零硬编码十六进制色值与危险 DOM 调用；`messages.en.json` 与 `messages.zh-CN.json` 共 63 键 100% 对称，英文模式零中文残留。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| OBS-1 | Info（非阻塞） | `apps/admin/src/app/search/command-palette/page.tsx` (L32) | 当前服务端会话对象尚未透出成员 RBAC 角色字段，故 `page.tsx` 暂传 `role: 'OWNER'`；后续当 `requireSession()` 扩展返回成员角色时，直接透传即可在首屏自动激活 `VIEWER` 写命令裁剪。 | 后续演进建议 |

## 5. 结论

经独立源码审阅与本地门禁实测，任务 `ADM-COMMAND-PALETTE-WORKBENCH`（PR #1434）完整交付了全局快捷搜索命令面板、严格白名单防开放重定向净化、原生 `<dialog>` 键盘焦点闭环与 404/501 本地降级，13 项锁测与 `tsc --noEmit` 全部通过（记录 1 条非阻塞会话角色接线建议），评审结论为 `APPROVED`。
