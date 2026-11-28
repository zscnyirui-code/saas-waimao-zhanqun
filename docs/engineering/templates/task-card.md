# 任务卡：<TASK_ID> · <模块与任务标题>

- 负责人（actor / agent）：`<claude | codex | gemini>`
- 状态：`ready | in_progress | under_review | testing | passed | completed`
- 模块与功能点编号（J2-02）：`<例如 M-A1：A1-01 ~ A1-15>`

## 1. 要改的目录（允许修改范围）

- `<例如 packages/core/src/...>`
- `<例如 packages/db/migrations/...>`

## 2. 不许碰的范围（硬边界）

- 禁止修改 `claude/`、`gpt/`、`gemini/`、`Claude outputs/` 历史研究目录；
- 禁止修改 `docs/spec/` 已定稿规格（发现歧义走 `docs/spec/rulings.md` 或 `docs/ADR/`）；
- 禁止修改他人 `in_progress` 任务锁定的目录；
- 若作为实现者，**禁止修改由独立测试作者锁定的验收测试文件**（见第 4 节 SHA-256）。

## 3. 输入与输出

- **上游输入**：模块规格 `docs/spec/modules/<MODULE>-*.md`、`docs/spec/00-共用规范.md`、`docs/spec/rulings.md`、关联接口文件；
- **预期输出**：代码实现、类型检查通过、审计日志/监控/中英文文案（如适用）、测试证据（`TR-XXXXXX`）。

## 4. 验收测试与防篡改指纹（J2-03）

- 独立测试作者：`<actor>`
- 实现者：`<actor>`（必须与测试作者不同）
- 锁定命令：`node tools/eng/collab.mjs lock-tests <测试文件路径...> --out .eng/test-locks/<名称>-tests.json`
- 核验命令：`node tools/eng/collab.mjs verify-tests <清单.json>`

## 5. 完成前必跑门禁（J2-07）

- [ ] 独立测试全绿且用 `node tools/eng/cli.mjs test run --task <ID> --suite <name> -- <cmd>` 留存证据；
- [ ] `pnpm accept` 全部必过步骤通过；
- [ ] 完成交叉评审（非实现作者按 `docs/engineering/templates/cross-review.md` 出具通过结论）；
- [ ] 更新 `HANDOVER.md` 第一节区段与任务备注并完成本地 `checkpoint save --commit`。
