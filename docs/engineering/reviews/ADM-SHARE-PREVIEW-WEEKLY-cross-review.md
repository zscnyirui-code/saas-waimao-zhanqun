# 独立交叉评审报告：ADM-SHARE-PREVIEW-WEEKLY

- **评审任务 ID**：`XR-ADM-SHARE-PREVIEW-WEEKLY`
- **原任务 ID**：`ADM-SHARE-PREVIEW-WEEKLY`（PR #1435，合并提交 `43ccd0de81d542c26c0bf17aa48e92aa49cb69ca`，锁测清单 `.eng/test-locks/adm-share-preview-weekly-tests.json`）
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

- `apps/admin/src/app/site/share-preview/page.tsx`
- `apps/admin/src/app/site/share-preview/loading.tsx`
- `apps/admin/src/app/site/share-preview/error.tsx`
- `apps/admin/src/app/site/share-preview/share-preview-model.ts`
- `apps/admin/src/app/site/share-preview/share-preview-workbench.tsx`
- `apps/admin/src/app/site/share-preview/revoke-preview-dialog.tsx`
- `apps/admin/src/app/site/share-preview/messages.en.json`
- `apps/admin/src/app/site/share-preview/messages.zh-CN.json`
- `apps/admin/tests/adm-share-preview-weekly.test.ts`
- `.eng/test-locks/adm-share-preview-weekly-tests.json`

## 2. 核验命令实测记录

1. `node tools/eng/collab.mjs verify-tests .eng/test-locks/adm-share-preview-weekly-tests.json`
   - 结果：`ok: true, checked: 1, mismatches: []`（退出码 `0`）
2. `(cd apps/admin && ./node_modules/.bin/vitest run tests/adm-share-preview-weekly.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - vitest：`1 passed (1)`，`11 passed (11)`（退出码 `0`）
   - tsc：`tsconfig.json --noEmit` 零报错（退出码 `0`）
3. `node tools/eng/collab.mjs verify-review docs/engineering/reviews/ADM-SHARE-PREVIEW-WEEKLY-cross-review.md`
   - 结果：通过（`APPROVED`）
4. `node tools/accept/secret-scan.mjs`
   - 结果：零命中通过
5. 源码静态扫描（`apps/admin/src/app/site/share-preview/*.ts*`）
   - 危险 DOM/脚本调用与硬编码十六进制色值：零命中（`static_hits=0`）
   - 双语消息对称性：`messages.en.json` 与 `messages.zh-CN.json` 均为 102 键，差集为 0（100% 对称）

## 3. J2-04 六维清单

### 租户隔离
- `page.tsx` 强制执行 `requireSession()` 与 `isUnprovisionedLocalDemoSession(session) -> LocalDemoNotice` 隔离守卫，并在服务端通过 `buildSharePreviewWorkspaceSummary` 将 `tenantId`/`userId` 脱敏为 `ORG-*`/`USR-*`/`SIT-*` 短编码及 `scopeKey`，绝不向客户端透传原始 36 位 UUID。
- 限时预览链接模型强制声明 `noindex: true`、`watermarked: true` 与 `adminAccess: false`，防止搜索引擎收录或越权进入商户后台。

### 权限矩阵
- `isReadOnlyRole` 与 `parseActorRole` 明确识别 `viewer`/`readonly`/`read_only`/`billing`/`finance` 只读角色并禁用生成/吊销/修改收件人等写动作；动态路由段通过 `encodeURIComponent` 编码防路径注入。

### 幂等性
- `computePreviewExpiryState`、`formatUtcTimestamp` 与收件人去重上限校验（`MAX_WEEKLY_RECIPIENTS = 10`，返回 `EMPTY`/`INVALID_FORMAT`/`DUPLICATE`/`LIMIT_EXCEEDED`）均为纯函数，重复操作输出确定且可预测。

### 错误处理
- `WeeklyTestSendOutcome` 区分 `sent`、`unconnected_preview`、`forbidden` 与 `retryable_error` 四态，后端未接通时诚实展示未连接预览态而不伪造发送成功；目录包含完整的 `loading.tsx` 与 `error.tsx` 边界组件。

### 敏感数据
- `redactRawUuids` 清洗文本内全部 36 位 UUID，客户端组件与 DOM 均不暴露原始租户/成员主键；`secret-scan.mjs` 扫描零命中。

### 规格逐条对照（含 Tokens v2 / 无障碍 / 双语对称）
- **触控与导航规范**：顶部 `/site`、`/site/releases`、`/analytics/weekly` 快捷入口均满足 `min-h-11`（>=44px）触控规范，吊销操作配有独立确认对话框 `revoke-preview-dialog.tsx`。
- **Tokens v2 与双语对称**：零硬编码十六进制色值与危险 DOM 调用；`messages.en.json` 与 `messages.zh-CN.json` 共 102 键 100% 对称。

## 4. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
| --- | --- | --- | --- | --- |
| — | Info | 全量评审范围 | 逐行代码审阅、11 项锁测、类型检查与静态扫描均未发现阻塞性或功能性缺陷。 | 无阻塞项 |

## 5. 结论

经独立源码审阅与本地门禁实测，任务 `ADM-SHARE-PREVIEW-WEEKLY`（PR #1435）完整实现了限时预览分享链接生成与吊销、经营周报收件人上限/去重与诚实降级状态机，11 项锁测与 `tsc --noEmit` 全部通过，评审结论为 `APPROVED`。
