# J4 复盘：自动合并后怎样验收测试服上了哪个版本

结论：**PR 合入、台账分片归并、测试服部署是三件事。** 前两项已有实证，不自动代表第三项。以下是 2026-12-13 02:20 UTC 对 GitHub Actions 的只读抽样；未连接测试服务器、未重跑作业。

| 对照 | 主线提交 | 同一提交的 `push` 部署回执 |
| --- | --- | --- |
| [#348](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/348) 经连接器正常合并（正对照） | `133775f012c143497698ce030e4e3d55ee6a09d9` | [deploy 49050238126](https://github.com/zscnyirui-code/saas-waimao-zhanqun/actions/runs/49050238126) 已触发，预检失败；未同步、迁移、重启或检查健康。 |
| [#353](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/353) 自动合并（登记） | `e049e8ccf3bcc66dec767ac592a5938295236635` | 精确 SHA 未查到 `deploy`；自动归并提交 `ddcb33e7d5eed65768dbd20ca2c189dc80f59397` 也未查到。 |
| [#355](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/355) 自动合并（独立测试） | `3aabe7f243aad1a80a44351d4bc69c7dd54c540b` | 精确 SHA 未查到 `deploy`；自动归并提交 `ca93e42057fde40c931bd76fa59e955e401de6f6` 也未查到。 |
| [#352](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/352) 自动合并（含询盘收件箱仓储代码） | `fc900c3c4b66eeafa1fe77b9df44b0c15559f398` | 精确 SHA 未查到 `deploy`；所以这个差异不限于纯台账或测试 PR。 |

取证口径：以 GitHub 主线可达的合并提交为准。按 `head_sha` 和 `event=push` 查真实工作流，按作业步骤区分触发与实施。后三个合并提交的 Git 作者显示为 `github-actions[bot]`；当前 `agents-automerge.yml` 默认使用仓库 `GITHUB_TOKEN` 执行合并，`deploy.yml` 只定义 `main` 的 `push` 和人工入口。现象与 [GitHub 仓库令牌不触发后续 push 工作流的规则](https://docs.github.com/en/actions/concepts/security/github_token#when-github_token-triggers-workflow-runs) 一致。未查到某个 SHA 的回执，不等于断言服务器现在没有较晚或经其他路径部署的版本。

### 验收口径

- **已合并**：记录 PR 及主线中的最终合并 SHA。**已登记**：另外读回任务与事件，不能用绿灯代替。
- **已部署**：记录目标 SHA 对应的实际同步、迁移、构建、重启及健康回执，并核对服务器报告的版本。若部署的是后续提交，先确认目标提交是其祖先，再如实报告部署 SHA。无运行记录记为「未查到部署回执」；预检失败并跳过部署步骤记为「未部署」。
- 总控若后来增加自动部署衔接，应验证一次含业务代码的自动合并、重复事件不重复部署、分片归并不单独部署。此次只登记质量证据：不更改工作流、权限、服务器或部署设置，不手动触发。
