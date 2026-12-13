# 测试服版本回执：63592231 之后第一次成功

2026-12-13 · **在本次核对的主线区间内，首个成功版本是 #731 归并后的 `195d85d4`。** 接下来两个版本也通过了部署与健康检查。三次作业回报的服务端版本标记都与各自目标的完整 SHA 一致。这里的「首次」只按 `(63592231, c5304da4]` 八个第一父链提交的顺序判断，不追溯全仓首次部署，也不表示服务器现在仍运行这些版本。

## 逐次回执

| PR | 合并提交 | 实际作业目标（分片归并提交） | 部署作业 | 结果 |
| --- | --- | --- | --- | --- |
| [#727](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/727) 询盘与周报排队验收 | `636cc953` | `13ef121187a5d0c882f9899882a455fb0f634f3f` | [49116609285](https://github.com/zscnyirui-code/saas-waimao-zhanqun/actions/runs/49116609285/job/151088216775) | 前置准备失败，跳过同步与部署 |
| [#731](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/731) 编辑器自定义草稿 | `b63a09a5` | `195d85d4c642767b9f828a8e639dfeb8bf361066` | [49116723552](https://github.com/zscnyirui-code/saas-waimao-zhanqun/actions/runs/49116723552/job/151088574643) | 成功；本次应用 6 个迁移 |
| [#733](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/733) 行业选择持久化 | `de8476b2` | `2a86e68e1a59361bfa9425d935751391b17f86e0` | [49117411700](https://github.com/zscnyirui-code/saas-waimao-zhanqun/actions/runs/49117411700/job/151090755776) | 成功；没有待应用的迁移 |
| [#737](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/737) 商机重开验收 | `c8f40aa7` | `c5304da420fe2d01873bf7f473f8ca4c666e156d` | [49117525691](https://github.com/zscnyirui-code/saas-waimao-zhanqun/actions/runs/49117525691/job/151091123855) | 成功；没有待应用的迁移 |

三次成功作业的准备、同步和「装依赖、迁移数据库、构建、重启、健康检查」步骤均成功，未跳过。五项标准回执各出现一次、顺序一致：迁移版本均为 `1011_b3_story_revision.sql`，后台健康 HTTP 200，响应 `{"ok":true,"db":"ok"}`，经 nginx 匿名访问 401，版本标记为表中对应的完整 SHA。401 是匿名检查的预期结果，不是登录成功。首次执行了 6 项迁移，不表示这 6 项由 #731 引入。

[工作流](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/c5304da420fe2d01873bf7f473f8ca4c666e156d/.github/workflows/deploy.yml#L59-L87)使用归并后的 SHA；[服务端脚本](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/c5304da420fe2d01873bf7f473f8ca4c666e156d/infra/deploy/deploy.sh#L90-L106)在健康检查后写入并读回标记，[回执校验](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/c5304da420fe2d01873bf7f473f8ca4c666e156d/infra/deploy/check-deploy-run.mjs#L83-L114)核对五项结果。此处只复核已有作业及白名单结果，未登录主机独立读取。不能据此前后差异推断修复原因。

## 能确认到哪里

- [#365 的验收口径](../LAUNCH-GAP-AUTOMERGE-DEPLOY-RECEIPT.md)区分 PR 合入、台账归并与部署。[#750](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/750) 止于左端 `63592231`。这里是其后的部署回执，不改写上一期统计。逐个完整 SHA 查 `push`、`workflow_dispatch`，前者未返回运行，后者仅四个归并提交返回表中作业。采用所见最新尝试的作业；三次成功运行的工件列表首页均为空。事件类型本身不能证明发起人或排除其他触发路径。
- [测试环境范围](../../../infra/deploy/README.md)是商户后台与数据库。回执不证明具体编辑器操作、行业选择回读或商机重开已经在测试服走通，更不代表买家站发布、询盘回复或生产验收。应另用同一可核版本的合成数据补业务链路证据。
- 截点 B-017 仍为 `open`。按测试环境约定显式指定档位，即使部署成功，也不能替代未设 `APP_PROFILE` 时默认行为的决策。本次未重跑、部署、签署交叉评审或变更旧任务状态。

## 只读复核

在含完整区间的仓库根目录运行。脚本只核主线、分片及脚本版本；健康结果须对照上方作业，不能从 Git 推导。

```bash
python3 - <<'CHECK'
import hashlib, json, subprocess
def git(*args):
    return subprocess.check_output(['git', *args], text=True)
lo = '63592231c99c95407be750b27a4dfd588323c6f9'
hi = 'c5304da420fe2d01873bf7f473f8ca4c666e156d'
manifest = git('rev-list', '--first-parent', '--reverse', lo+'..'+hi)
assert hashlib.sha256(manifest.encode()).hexdigest() == '12ea179c30643836863c7e92b2ee01297cca0074697d0e53fe3f16e356999d90'
ids = manifest.splitlines()
assert len(ids) == 8
for i, pr in enumerate([727, 731, 733, 737]):
    merge, target = ids[2*i:2*i+2]
    assert git('show', '-s', '--format=%s', merge).startswith(f'Merge pull request #{pr} ')
    assert git('rev-parse', target+'^').strip() == merge
    shard = git('ls-tree', '-r', '--name-only', merge, '.eng/inbox').splitlines()
    assert len(shard) == 1 and not git('ls-tree', '-r', '--name-only', target, '.eng/inbox')
    print(merge, pr, shard[0])
    print(target, 'rollup')
    for path in ['.github/workflows/deploy.yml','infra/deploy/deploy.sh','infra/deploy/check-deploy-run.mjs']:
        assert git('rev-parse', target+':'+path) == git('rev-parse', hi+':'+path)
state = json.loads(git('show', hi+':.eng/state.json'))
assert state['blockers']['B-017']['status'] == 'open'
print('8 commits / 4 pull requests / 4 rollups / B-017 open')
CHECK
```
