# 交叉评审报告：<TASK_ID> · <评审标题>

- 任务编号：`<TASK_ID>`
- 实现作者（actor）：`<claude | codex | gemini>`
- 评审作者（actor）：`<必须不同于实现作者>`
- 评审结论：`APPROVED` / `CHANGES_REQUESTED`

## 必查六维清单（J2-04）

- [ ] **租户隔离**：新表含 `tenant_id` 与强制 RLS；外键带 `tenant_id`；`app_public` 零多余权限；跨租户读写测试实测拦截。
- [ ] **权限矩阵**：严格对齐 `packages/core/src/authz.ts`、`TRUST_REQUIREMENTS` 与角色授权格；未越权放行。
- [ ] **幂等性**：对外副作用经工作流并带幂等键；回调、通知、扣费具备重放防护测试。
- [ ] **错误处理**：失败关闭（fail-closed）；确定性错误码；事务中止与连接状态异常不静默吞错。
- [ ] **敏感数据**：PII 与凭据脱敏；`RESTRICTED` 数据拦截入模；日志与测试无真实商户数据（J2-08）及明文密钥。
- [ ] **规格逐条对照**：对照 `docs/spec/modules/<MODULE>-*.md` 功能点与“验收”栏逐条核验，未擅自改写测试文件（SHA-256 核验通过）。

## 发现清单

| 严重级别 | 文件与行号 | 问题描述 | 验证方式（实测 / 读代码推断） | 修复状态 |
|---|---|---|---|---|
| 无 | - | - | - | - |

## 核验命令记录

- 测试文件指纹核验：`node tools/eng/collab.mjs verify-tests <manifest.json>`
- 统一验收门禁：`pnpm accept`
