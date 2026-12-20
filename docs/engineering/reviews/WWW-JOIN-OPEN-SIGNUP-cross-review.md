# 独立交叉评审报告：WWW-JOIN-OPEN-SIGNUP

- **评审任务 ID**：`XR-WWW-JOIN-OPEN-SIGNUP`
- **原任务 ID**：`WWW-JOIN-OPEN-SIGNUP`（PR #1440，合并提交 `f8e34fe068c65f6207a8a4283e3f64cc820200d3`，锁测清单 `.eng/test-locks/www-join-open-signup-tests.json`）
- **实现作者（actor）**：`gemini-referral`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `apps/www/src/app/join/page.tsx`
- `apps/www/src/components/join-funnel.tsx`
- `apps/www/src/components/join-handoff.ts`
- `apps/www/src/components/join-validation.ts`
- `apps/www/src/components/messages/en.json`
- `apps/www/src/components/messages/zh-CN.json`
- `apps/www/tests/www-join-open-signup.test.ts`
- `apps/www/tests/www-join-precheck-state.test.ts`
- `apps/www/tests/www-launch-polish.test.ts`
- `apps/www/tests/www-ui-hero-funnel.test.ts`
- `.eng/test-locks/www-join-open-signup-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/www-join-open-signup-tests.json`
   - 结果：`ok: true, checked: 1, mismatches: []`（退出码 `0`）
2. `(cd apps/www && ./node_modules/.bin/vitest run tests/www-join-open-signup.test.ts tests/www-join-precheck-state.test.ts tests/www-launch-polish.test.ts tests/www-ui-hero-funnel.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - vitest：`4 passed (4)`，`51 passed (51)`（`www-join-open-signup.test.ts` 14 项、`www-join-precheck-state.test.ts` 16 项、`www-launch-polish.test.ts` 15 项、`www-ui-hero-funnel.test.ts` 6 项，退出码 `0`）
   - tsc：`tsconfig.json --noEmit` 零报错（退出码 `0`）
3. `node tools/eng/collab.mjs verify-review docs/engineering/reviews/WWW-JOIN-OPEN-SIGNUP-cross-review.md`
   - 结果：通过（`APPROVED`）
4. `node tools/accept/secret-scan.mjs`
   - 结果：零命中通过
5. 源码静态扫描（`apps/www/src/app/join/page.tsx` 与 `apps/www/src/components/join-*.ts*`）
   - 危险 DOM/脚本调用与硬编码十六进制色值：零命中（`static_hits=0`）
   - 双语消息对称性：`messages/en.json` 与 `messages/zh-CN.json` 均为 594 键，差集为 0（100% 对称）

## 3. J2-04 六维清单

### 租户隔离
- `/join` 注册漏斗位于公开营销站点（`apps/www`），为未登录态入口，不读取或回显任何既有租户或商户私密记录。
- `parseJoinReferralParam` 仅从 URL 查询参数读取推荐码（`referral` 优先于 `ref`）并经 `normalizeJoinReferralCode` 归一化（去除空白与连字符、转大写并校验 `/^[0-9A-F]{8}$/`），不信任未校验字符串作为租户标识。

### 权限矩阵
- 严守独占路径边界，仅调整 `/join` 注册漏斗校验、URL 预填与 `/login` 交接链接构造，未触碰后端注册鉴权、会话签发或商户 RBAC。
- `buildJoinHandoffUrl` 仅允许跳转到受控 `adminUrl` 下的 `/login` 路径，避免开放重定向风险。

### 幂等性
- `normalizeJoinReferralCode`、`parseJoinReferralParam`、`validateJoinInput` 与 `buildJoinHandoffUrl` 均为纯函数，重复调用或多次输入同一推荐码（含大小写与连字符变体）产生完全一致的规范化结果与跳转 URL。
- 预填推荐码仅作表单初始值，用户清空或修改后行为确定可复现。

### 错误处理
- 移除 `#join-invite` 输入框的 `required` 属性后，未填写邀请码/推荐码时允许直接通过客户端校验；仅当用户输入非空值时校验其是否符合 `INVITE_CODE_RE` 或 8 位十六进制 `REFERRAL_CODE_RE`，格式不合法时给出清晰的双语错误提示。
- 无效的 URL `referral`/`ref` 查询参数被安全忽略（不崩溃、不预填脏值）。

### 敏感数据
- `buildJoinHandoffUrl` 仅在 `/login` 跳转 URL 中附加合规的 `referral` 推荐码参数，绝不将用户邮箱、公司名等 PII 拼接到查询字符串或浏览器历史记录中。
- 全量变更经 `secret-scan.mjs` 扫描零命中，无硬编码密钥或真实客户资料。

### 规格逐条对照（含开放注册裁定 / Tokens v2 / 双语对称）
- **开放注册与推荐码选填**：完整落实开放免费注册策略，邀请码/推荐码改为选填（optional），同时支持 8 位十六进制推荐码归一化与 URL 参数自动预填（`referral` 优先于 `ref`）。
- **Tokens v2 与无障碍**：表单组件全程使用语义化令牌，无硬编码十六进制色值，字段标签与校验状态语义完整。
- **双语对称性**：`messages/en.json` 与 `messages/zh-CN.json` 全部 594 个键保持 100% 对称一致。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| — | Info | 全量评审范围 | 本次逐行审阅与 51 项单元测试、类型检查及静态扫描均未发现阻塞性或功能性缺陷。 | 无阻塞项 |

## 5. 结论

经独立源码审阅与本地门禁实测，任务 `WWW-JOIN-OPEN-SIGNUP`（PR #1440）准确落实了开放免费注册、选填推荐码校验与规范化、URL 预填及无 PII 泄漏的安全 `/login` 交接流程，51 项测试与 `tsc --noEmit` 全部通过，评审结论为 `APPROVED`。
