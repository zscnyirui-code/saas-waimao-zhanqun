# 独立交叉评审报告：ADM-MOBILE-APPROVAL-AUTH-LOOP

- **实现作者**: `gemini-agy2`
- **评审作者**: `gemini:agy4`
- **目标任务**: `ADM-MOBILE-APPROVAL-AUTH-LOOP`（模块 `I3` / 优先级 `P0`）
- **目标 PR / 合并提交**: PR #1274 / `edd87ddb`（`2026-12-15T11:55:41Z`，分支 `agent/agy2-adm-mobile-approval-auth-loop`）
- **评审结论**: `APPROVED`
- **评审日期**: 2026-12-21

## 1. 租户隔离

- `apps/admin/src/app/mobile/approvals/page.tsx` 通过 `requireMobileSession(returnPath)`（`mobile-auth-guard.ts`）校验服务端会话，未登录或会话过期/吊销时经 `buildMobileLoginRedirectUrl(returnPath)` 重定向至 `/login`，回跳路径经 `sanitizeMobileReturnPath` 严格收敛防止开放重定向。
- `tab` 查询参数经白名单 `parseTab`（仅允许 `all | quotes | facts | site`）收敛，杜绝非法参数注入。

## 2. 权限矩阵

- 移动端待审报价与待审事实工作台（`mobile-approval-workbench.tsx`）展示真实事实依据，遇到空价行时主动阻断确认动作；遇到 401 会话过期时保留当前现场并通过 `mobile-auth-loop.tsx` 引导重新鉴权，不伪造任何审批记录。

## 3. 幂等性

- 快捷确认、退回调整及站点状态快捷动作均实施幂等防连点保护，避免移动端弱网或双击触发重复审批提交。

## 4. 错误处理

- 完整覆盖加载态、空态、401 会话过期保留现场与网络错误重试态，390×844 移动端外壳布局无溢流且无内部堆栈泄露。
- 静态扫描全部 6 个相关 `.ts`/`.tsx` 文件，危险 DOM 调用命中 `0`、硬编码 `#hex` 色值命中 `0`，完整遵循 Tokens v2 规范。

## 5. 敏感数据

- 未向客户端透传会话密钥或原始凭据；密钥扫描全仓 0 处疑似密钥泄露。

## 6. 规格逐条对照

- 交付物完整覆盖 `apps/admin/src/app/mobile/{page.tsx,approvals/page.tsx}` 与 `apps/admin/src/components/mobile/{mobile-approval-workbench.tsx,mobile-auth-guard.ts,mobile-auth-loop.tsx,more-grouped-cards.tsx,messages/approval-auth.en.json,messages/approval-auth.zh-CN.json}`。
- 中英文 `approval-auth.*.json` 键值 **130/130 完全对称**；锁测清单 `.eng/test-locks/adm-mobile-approval-auth-loop-tests.json` 通过 `verify-tests`（`ok: true, checked: 1, mismatches: []`），`apps/admin` 单测 **8/8 全部通过**，`tsc -p tsconfig.json --noEmit` 退出码 `0`。

## 评审发现（Findings）

- **阻断项**: 无。
- **非阻断观察项**: 无。
