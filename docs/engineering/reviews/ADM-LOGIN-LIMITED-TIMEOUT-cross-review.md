# 独立交叉评审报告：ADM-LOGIN-LIMITED-TIMEOUT

- **评审任务 ID**：`XR-ADM-LOGIN-LIMITED-TIMEOUT`
- **原任务 ID**：`ADM-LOGIN-LIMITED-TIMEOUT`（PR #1339，合并提交 `1607d86a`，锁测清单 `.eng/test-locks/adm-login-limited-timeout-tests.json`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `apps/admin/src/app/login/actions.ts`
- `apps/admin/src/app/login/login-form.tsx`
- `apps/admin/src/app/login/login-guard-model.ts`
- `apps/admin/src/app/login/messages/en.json`
- `apps/admin/src/app/login/messages/zh-CN.json`
- `apps/admin/src/app/login/page.tsx`
- `apps/admin/src/app/login/state.ts`
- `apps/admin/tests/adm-login-limited-timeout.test.ts`
- `.eng/test-locks/adm-login-limited-timeout-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-login-limited-timeout-tests.json`
   - 结果：`ok: true, checked: 1, mismatches: []`（退出码 `0`）
2. `(cd /working_dir/c_0d439532830842d6/repo/apps/admin && ./node_modules/.bin/vitest run tests/adm-login-limited-timeout.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - vitest：`1 passed (1)`，`5 passed (5)`（1.57s，退出码 `0`）
   - tsc：`tsconfig.json --noEmit` 零报错（退出码 `0`）
3. 源码静态扫描（`apps/admin/src/app/login/`）
   - 十六进制硬编码色值（`#[0-9a-fA-F]{3,8}\b`）：零命中
   - 硬编码黑白/视口溢出类（`100vw`、`text-white`、`bg-white`、`text-black`、`bg-black`）：零命中（`page.tsx` 已将原 `text-white` 统一替换为 `text-on-brand`）
   - 危险 DOM/脚本调用（`dangerouslySetInnerHTML`、`innerHTML`、`eval(`、`new Function`）：零命中
   - 外链 URL（`https?://`）：仅 `login-guard-model.ts` 内部用于 `new URL` 相对路径校验的 `INTERNAL_ORIGIN = 'http://admin.internal'`

## 3. J2-04 六维清单

### 租户隔离
- 登录页与验证挑战处于会话建立前阶段，所有失败计数按归一化 `challengeId`（非空且长度 `<= 128`）独立键控，并设 `MAX_TRACKED_LOGIN_CHALLENGES = 5_000` 上限与 FIFO 淘汰，避免跨挑战污染与内存无界增长。
- `sanitizeLoginNextPath` 严格限定仅放行同源单斜杠站内相对路径，拦截 `//evil.com`、绝对协议地址、反斜杠、控制字符、空白、`..` 路径穿越（含 URL 解码后二次校验）以及 `/login` 或 `/login/*` 自循环跳转，杜绝开放重定向。

### 权限矩阵
- 未通过 `completeEmailLogin` 核验的请求绝不写入 `SESSION_COOKIE`；`isLoginAvailable()` 为 `false` 时直接短路返回 `unavailable`。
- 已进入 `limited` 锁定态的挑战由 `checkPreLockedChallenge` 在调用底层核验前拦截，防止绕过锁定继续尝试验证码。
- `next` 路径仅在服务端 `verifyCode` 核验成功或 `currentSession()` 已存在时作为站内跳转目标，不授予额外权限。

### 幂等性
- `checkPreLockedChallenge`、`recordFailedChallengeAttempt` 与 `resetChallengeAttempts` 均兼容无状态 `prev.failedAttempts` 链式累加与同一 `challengeId` 内存计数，连错 1..5 次返回 `invalidCode`，第 6 次起稳定返回 `limited` 且 `retryAfterSec > 0`。
- 同一 `challengeId` 在锁定窗口内重复提交不会重置 `lockedUntilMs` 冷却截止时间；新发码（`requestCode`）或验证成功（`verifyCode`）时显式调用 `resetChallengeAttempts(challengeId)` 重置计数。
- `parseLoginReason`、`sanitizeLoginNextPath`、`resolveSmsChannelMode`、`formatCountdownClock` 与 `formatLoginMessage` 均为纯同构函数，输出确定可复现。

### 错误处理
- `requestCode` 异常处理完整，保留既有错误回退；`verifyCode` 在 `limited` 态不混显 `invalidCode`，在客户端以 `data-login-limited="true"` 卡片呈现解锁倒计时（`aria-live="polite"`）、切换邮箱按钮及 `/help` 客服入口，同时对验证码输入框设为 `readOnly={isLimitedLocked}` 并禁用主提交按钮。
- `reason` 查询参数经 `parseLoginReason` 严格白名单过滤，仅精确匹配 `'expired'` 时渲染 `role="status"` 会话过期横幅，其余值一律忽略。
- 短信通道通过 `resolveSmsChannelMode(process.env.SMS_PROVIDER_MODE)` 支持 `b008-disabled` 整块降级提示（`role="status"`，`data-sms-b008-degraded="true"`）与 `connected` 模式下 60 秒重发冷却倒计时（`aria-live="polite"`），缺省维持 `interactive-fallback` 兼容行为。

### 敏感数据
- 源码与测试中无任何真实密钥、口令、Token 或个人信息；`secret-scan.mjs` 扫描通过。
- 防枚举与最小暴露原则落实良好：邮件发码阶段不暴露邮箱注册状态；验证码失败第 1..5 次统一返回 `invalidCode`，第 6 次起统一返回 `limited` 与冷却秒数；英文界面与文案无中文残留及内部编号泄露。

### 规格逐条对照（含 Tokens v2 / 无障碍 / 账号限流防枚举）
- **Tokens v2**：`apps/admin/src/app/login/` 零硬编码 hex 色值，全部使用语义令牌（`bg-surface`、`bg-surface-muted`、`bg-brand`、`text-on-brand`、`text-ink`、`text-ink-muted`、`bg-warn-soft`、`text-warn`、`bg-danger-soft`、`text-danger`、`border-line`、`border-line-strong`）；`page.tsx` 已消除原有 `text-white`。
- **无障碍与 390px 触控规范**：所有交互控件与按钮采用 `min-h-11`（44px）触控高度，容器配备 `min-w-0` / `break-words` / `truncate` 防止 390px 窄屏溢出；动态倒计时使用 `aria-live="polite"`，会话过期横幅与短信降级提示使用 `role="status"`，行内校验错误使用 `role="alert"`，避免播报语义冲突；进入邮箱/短信验证码步自动聚焦输入框。
- **双语对称**：`messages/en.json` 与 `messages/zh-CN.json` 键集完全对称（新增 `sessionExpired*`、`limited*`、`smsDegraded*`、`smsResend*` 共 13 个键），模板占位符一致。
- **账号限流防枚举**：连错 1..5 次返回 `invalidCode`、第 6 次进入 15 分钟（`900s`）`limited` 锁定倒计时，锁定期间阻断底层核验调用，新发码或登录成功后清除计数。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| OBS-1 | Info（非阻塞） | `apps/admin/src/app/login/login-guard-model.ts` | `challengeAttempts` 为单进程内存 `Map`，符合当前任务契约与锁测要求；后续多实例/无状态部署时建议迁移至共享存储（如 Redis/DB）以保证跨实例一致与重启持久。 | 后续演进建议 |
| OBS-2 | Info（非阻塞） | `apps/admin/src/app/login/login-form.tsx` | 渲染体内通过 `lastLockAttemptRef.current !== attemptTag` 同步调用 `setElapsedLockSec(0)`，当前逻辑因 ref 先行更新不会死循环；后续可改为在 `useEffect` 或以 `lockedAttemptTag` 派生状态复位以更贴合 React StrictMode 规范。 | 后续演进建议 |

## 5. 结论

经独立代码审查与本地门禁实测，任务 `ADM-LOGIN-LIMITED-TIMEOUT` 满足全部交付契约、J2-04 六维要求以及 Tokens v2 / 无障碍 / 账号限流防枚举规范，未发现阻塞性或功能性缺陷（仅记录 2 项非阻塞演进建议），评审结论为 `APPROVED`。
