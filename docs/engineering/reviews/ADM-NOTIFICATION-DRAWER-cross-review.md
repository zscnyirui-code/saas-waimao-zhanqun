# 独立交叉评审报告：ADM-NOTIFICATION-DRAWER

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `ADM-NOTIFICATION-DRAWER`（模块 `A6` / 优先级 `P1`）
- **目标 PR / 合并提交**: PR #1290 / `5b36152b`（`2026-12-15T13:10:40Z`，分支 `agent/agy2-adm-notification-drawer`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-22

## 1. 租户隔离

- `apps/admin/src/components/ui/notification-drawer.tsx` 挂载于 `AppShell` 顶栏，挂载与首屏阶段严格零主动网络请求、零本地存储写入，打开抽屉时仅携带当前浏览器会话 Cookie 请求 `/api/notifications` 与 `/api/notifications/read`，完整区分 `unauthenticated`（401）与 `forbidden`（403）态，杜绝跨租户或匿名通知泄漏。

## 2. 权限矩阵

- 通知未读计数绝不在未读取前伪造 0 或虚假红点；单条与全部标记已读仅在服务端确认返回后才通过 `reconcileMarkReadOutcome` 扣减计数并回读同步，404/405 未接入或权限拒绝时如实反馈且不伪造已读状态。

## 3. 幂等性

- 抽屉内部通过 `requestSeqRef` 与 `AbortController` 消解并发拉取竞态，`isMutatingRead` 锁防止连点重复提交标记已读请求。

## 4. 错误处理

- 完整覆盖加载骨架（`aria-busy`）、空态引导、401/403 权限态、服务不可用 `role="alert"` 可重试态与未接入写反馈态；分类 `role="tablist"` 支持左右方向键与 Home/End 焦点跟随切换，原生 `<dialog>` 抽屉在 Esc/遮罩关闭后精准归焦顶栏铃铛按钮。
- 静态扫描 `notification-drawer-model.ts` 与 `notification-drawer.tsx` 全部 2 个 `.ts`/`.tsx` 文件，危险 DOM 调用命中 `0`、硬编码 `#hex` 色值命中 `0`，完整遵循 Tokens v2 规范。

## 5. 敏感数据

- 零 `localStorage` 持久化、零密钥或内部凭据暴露；全仓密钥扫描 0 处疑似密钥泄露。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/admin/src/components/ui/{notification-drawer.tsx,notification-drawer-model.ts,notification-drawer-messages.en.json,notification-drawer-messages.zh-CN.json}` 及 `apps/admin/src/components/app-shell.tsx` 无损挂载。
- 中英文 `notification-drawer-messages.*.json` 键值 **67/67 完全对称**；锁测清单 `.eng/test-locks/adm-notification-drawer-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），`apps/admin` 单测 **8/8 全部通过**，`tsc -p tsconfig.json --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
