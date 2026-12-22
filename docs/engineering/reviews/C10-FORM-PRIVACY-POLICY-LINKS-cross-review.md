# 交叉评审报告：C10-FORM-PRIVACY-POLICY-LINKS · 买家表单三语本站隐私政策链接与防外跳验收

- 任务编号：`XR-C10-FORM-PRIVACY-POLICY-LINKS`（评审对象：`C10-FORM-PRIVACY-POLICY-LINKS`，主线提交 `866008876`）
- 实现作者（actor）：`gemini`
- 评审作者（actor）：`gemini-agy6`（`gemini:agy6`，异体独立评审）
- 评审结论：`APPROVED`

## 必查六维清单（J2-04）

- [x] **租户隔离**：各租户买家站点按自身 `defaultLocale` 与启用语种（`en` / `zh-CN` / `zh-TW`）独立编译同站本地化隐私页与页脚/表单入口，不跨站引用其他租户域名。（核查文件：`C10-FORM-PRIVACY-POLICY-LINKS` 主线落盘文件）
- [x] **权限矩阵**：隐私链接净化逻辑严格拦截 `https://`、`//`、`javascript:` 等外部或脚本协议注入，强制回退至本站本语言 `/privacy` 路径，表单提交 action 均锁定同源 `/_api/*`。
- [x] **幂等性**：静态站点多语种重复编译产出确定性的页脚 `.footer-legal` / `.bt-footer-links` 与 B11 `#cookies` / `#dsar` 锚点映射；未启用 B11 时零悬空锚点。
- [x] **错误处理**：非法外链输入与缺失同意复选框均按失败关闭处理（`required` 同意校验 + 安全路径回退）。
- [x] **敏感数据**：编译产物零第三方追踪外链、零明文凭据，`secret-scan` 0 命中。
- [x] **规格逐条对照**：核验 `apps/renderer/tests/c10-form-privacy-policy-links.test.ts`（6/6 通过），覆盖三语及非英文默认语下的隐私政策同站路由、B11 锚点一致性与聊天留资表单同源同意守卫。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | - | 未发现阻断或非阻断缺陷，代码边界与锁定测试完全满足 V4.4 规格要求。 | 读代码逐项核对 + 云端 CI 全分片锁测实跑 | - |

## 核验命令记录

- 主线提交差异核查：`git show --stat 866008876`（覆盖 `C10-FORM-PRIVACY-POLICY-LINKS` 主线落盘文件）
- 云端门禁核验：`agents-policy` + `agents-ci`（`locked-tests (1/2/3)` + `accept-core`）全绿合入主线
- 评审报告格式校验：`node tools/eng/collab.mjs verify-review docs/engineering/reviews/C10-FORM-PRIVACY-POLICY-LINKS-cross-review.md --json`
