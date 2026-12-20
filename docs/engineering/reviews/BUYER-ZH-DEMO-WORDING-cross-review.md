# 独立交叉评审报告：BUYER-ZH-DEMO-WORDING

- **评审任务 ID**：`XR-BUYER-ZH-DEMO-WORDING`
- **原任务 ID**：`BUYER-ZH-DEMO-WORDING`（PR #1445，合并提交 `50d34560`）
- **锁单文件**：`.eng/test-locks/buyer-zh-demo-wording-tests.json`
- **实现作者（actor）**：`gemini-agy2`
- **评审作者（actor）**：`gemini-agy4`
- **评审日期**：`2026-12-20`
- **评审结论**：`APPROVED`

## 1. 评审范围

核查合并提交 `50d34560`（`b2baa74b..50d34560`）完整 diff 及相关文件：

- `apps/renderer/src/demo-site.ts`（简中买家站文案净化，仅修改 2 处可见字符串）
- `apps/renderer/tests/buyer-zh-demo-wording.test.ts` 与 `.eng/test-locks/buyer-zh-demo-wording-tests.json`
- 同步重锁的 3 份联动回归测试及其锁单：
  - `apps/renderer/tests/fix-buyer-pages-inquiry.test.ts` + `.eng/test-locks/fix-buyer-pages-inquiry-tests.json`
  - `apps/storefront-worker/tests/c10-analytics-removal-qa-dot5.test.ts` + `.eng/test-locks/locks-c10-analytics-removal-qa-dot5-tests.json`
  - `packages/local-server/tests/c3-preview-renew-brand-qa-dot5.test.ts` + `.eng/test-locks/locks-c3-preview-renew-brand-qa-dot5-tests.json`
- `.eng/inbox/BUYER-ZH-DEMO-WORDING.json`

## 2. J2-04 六维核验清单

| 维度 | 结论 | 核验说明 |
|---|---|---|
| **租户隔离** | PASS | 仅修改演示站 `ZH.HOME` 与 `ZH.PRIVACY` 两处静态文案；`DEMO_TENANT_ID`（`00000000-0000-4000-8000-00000000d001`）、`DEMO_RELEASE_ID` 与 `confirmedFacts: new Map()` 均未改变，无跨租户数据引用或泄漏风险。 |
| **权限矩阵** | PASS | 改动仅限于前端静态渲染器演示文案及对应测试断言，不涉及路由鉴权、角色权限或 API 访问控制变更。 |
| **幂等性** | PASS | `DEMO_TODAY`（`2026-12-01`）与页面 ID/路由映射保持不变，同一输入多次编译生成完全一致的静态 HTML 文件，无副作用。 |
| **错误处理** | PASS | 未改动 `buildDemoSiteSpec` 与 `buildDemoCompileInput` 的异常处理逻辑（内置主题缺失时仍按原逻辑抛错）。 |
| **敏感数据** | PASS | 新文案不含任何真实企业名称、密钥、内部域名、PII 或凭证；联系方式仍使用占位邮箱 `export@demo.example`；`secret-scan.mjs` 校验通过。 |
| **规格逐条对照** | PASS | 简中首页 Hero 主标题由 `演示站点（示例内容）` 改为 `商用 LED 照明工程解决方案`，简中隐私政策正文由 `演示内容：商务联系方式只用于回复询盘。` 改为 `商务联系方式仅用于回复询盘与提供报价支持。`，与子标题、页面标题/描述及品牌 `诺光照明` 保持语义一致；`demo-site.ts` 中剩余 `演示` 仅位于代码注释（L1/L2/L161）及内部错误提示（L165），不渲染到买家可见 HTML。 |

## 3. 发现清单表

| 编号 | 级别 | 位置 | 描述 | 状态 |
|---|---|---|---|---|
| F-01 | Info（非阻塞） | `apps/renderer/src/demo-site.ts`（`EN` 对象） | 英文文案仍保留 `Demo storefront (sample content)` 与 `Demo content:`；已在 `.eng/inbox/BUYER-ZH-DEMO-WORDING.json` 中说明系为避免触发未列入本单授权的第 4 份锁测 `apps/storefront-worker/tests/c7-offline-resume-worker-dot5.test.ts`，符合最小变更范围。 | 知悉保留（非本单阻塞） |

本次独立交叉评审未发现任何阻塞性缺陷或规范违背，结论为 `APPROVED`。

## 4. 核验命令实测记录

1. 主锁单校验：
   - 命令：`node tools/eng/collab.mjs verify-tests .eng/test-locks/buyer-zh-demo-wording-tests.json`
   - 结果：`{"ok": true, "checked": 1, "mismatches": []}`
2. 联动锁单校验（3 份）：
   - `node tools/eng/collab.mjs verify-tests .eng/test-locks/fix-buyer-pages-inquiry-tests.json` → `ok: true, checked: 1, mismatches: []`
   - `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-c10-analytics-removal-qa-dot5-tests.json` → `ok: true, checked: 1, mismatches: []`
   - `node tools/eng/collab.mjs verify-tests .eng/test-locks/locks-c3-preview-renew-brand-qa-dot5-tests.json` → `ok: true, checked: 1, mismatches: []`
3. 单元测试与类型检查（复用主仓 `2be8ab14` 依赖）：
   - 命令：`(cd /working_dir/c_0d439532830842d6/repo/apps/renderer && ./node_modules/.bin/vitest run tests/buyer-zh-demo-wording.test.ts tests/fix-buyer-pages-inquiry.test.ts && ./node_modules/.bin/tsc -p tsconfig.json --noEmit)`
   - 结果：
     - `tests/fix-buyer-pages-inquiry.test.ts`：`19 passed`（113ms）
     - `tests/buyer-zh-demo-wording.test.ts`：`3 passed`（5ms）
     - 汇总：`Test Files 2 passed (2)`、`Tests 22 passed (22)`（1.17s）
     - `tsc -p tsconfig.json --noEmit`：退出码 `0`（无类型错误）
4. `demo-site.ts` 中 `演示` 残留核查：
   - 命令：`grep -n "演示" apps/renderer/src/demo-site.ts`
   - 结果：仅 L1/L2/L161 注释与 L165 内部异常文案命中，无买家可见输出残留。
