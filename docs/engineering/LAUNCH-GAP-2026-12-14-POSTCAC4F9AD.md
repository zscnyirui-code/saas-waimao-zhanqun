# 上线差距复盘：三步询盘已有页面，仍缺买家提交到商户收件的同单证据

**建议先验商户发布，再用该版本的商品提交询盘。** 本期增加了独立询盘页和行业确认接口，但普通联系表单、三步询盘、商户收件箱各有不同的验收边界。测试服四次确认的是后台和数据库，不能据此认定买家能提交、商户能收到或买家已收到回复。

固定窗口：[主线 cac4f9ad 至 6aa4ae3f](https://github.com/zscnyirui-code/saas-waimao-zhanqun/compare/cac4f9ad79cd3f2af3054151d6d56caec4e153a3...6aa4ae3fdc30424720d42f9eb9999f4c756f3217)，2026-12-13 22:42:31 至 2026-12-14 03:56:34 UTC，左开右闭。[上期报告](LAUNCH-GAP-2026-12-13-POST141056A1.md)的证据止于左端；本期对上期工作只计 [#927](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/927) 文档合入及[台账归并](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/7bd46552356de86aeb26d0281938d2120a8a72e9)，不把上期 129 个 PR 和 5 次部署再算一遍。

## 1. 商户：能保存行业和检查页面，不等于已发布

- **开通。** [#931 的后台接口](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/6aa4ae3fdc30424720d42f9eb9999f4c756f3217/apps/admin/src/app/api/onboarding/industry/route.ts#L100-L119)按会话提交行业与业务类型，[已有测试](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/6aa4ae3fdc30424720d42f9eb9999f4c756f3217/apps/admin/tests/a3-industry-confirm-http.test.ts#L258-L376)覆盖跨会话续读到 `MARKETS`。但 [#950 的向导进度](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/6aa4ae3fdc30424720d42f9eb9999f4c756f3217/apps/admin/src/app/onboarding/onboarding-progress.tsx#L45-L78)读取的是开通会话；[向导首步](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/6aa4ae3fdc30424720d42f9eb9999f4c756f3217/apps/admin/src/app/onboarding/onboarding-wizard.tsx#L161-L193)中的选择还不能证明该接口被调用。[#959](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/959) 是登记，不是接通。应从同一受控商户确认一次、重开一次，核对会话、行业和服务端进度一致。
- **发布。** [#967 后的编辑器动作](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/6aa4ae3fdc30424720d42f9eb9999f4c756f3217/apps/admin/src/app/editor/actions.ts#L153-L198)仍返回区块和事实校验结果，未给发布编号。上期 [#911 的仓储](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/6aa4ae3fdc30424720d42f9eb9999f4c756f3217/packages/db-repositories/src/site-and-inquiry-repo.ts#L191-L311)能推进数据库版本；本截点在 `apps/` 未检出两个发布仓储方法或该受控 SQL 函数的直接名称引用。需在正常商户入口证明：预检不切版、质检阻断保留旧版；显式发布成功后，按同一发布编号核对买家详情、目录与搜索，另一租户不可见。
- **截点外。** [#980](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/980) 后续登记 `C6-MERCHANT-PUBLISH-PG` 的接通要求。它不在本期 46 个 PR 内，不算修复，也不重复登记。

## 2. 买家：分开验两种表单、持久化与回执

| 路径 | 截点证据 | 仍须独立证明 |
| --- | --- | --- |
| 普通联系 / 询盘区块 | [编译脚本](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/6aa4ae3fdc30424720d42f9eb9999f4c756f3217/apps/renderer/src/compiler.ts#L1221-L1233)仍发 `FormData`，而 [Worker](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/6aa4ae3fdc30424720d42f9eb9999f4c756f3217/apps/storefront-worker/src/api.ts#L82-L97)按 JSON 读入。 | [#900](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/900) 登记的传输对齐：从真实编译产物提交，不能用手组请求替代。 |
| 新三步询盘页 | [#909 的脚本](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/6aa4ae3fdc30424720d42f9eb9999f4c756f3217/apps/renderer/src/buyer-inquiry-flow.ts#L228-L265)改用 JSON，但姓名、邮箱字段和请求标识仍不符合 [Worker 受理契约](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/6aa4ae3fdc30424720d42f9eb9999f4c756f3217/apps/storefront-worker/src/api.ts#L131-L153)。脚本在 HTTP 成功、响应缺编号时仍会进入「已发送」。[锁定用例](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/6aa4ae3fdc30424720d42f9eb9999f4c756f3217/apps/renderer/tests/fix-buyer-pages-inquiry.test.ts#L255-L313)覆盖页面结构与文案，不等于 Worker 已受理。 | 服务端校验与字段映射就绪后，再验有效、异常、断网及重放四类响应。[#941](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/941) 只登记回执显示：不能确认时保留输入，不报成功。 |
| 落库与收件 | [Worker 返回受理结果](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/6aa4ae3fdc30424720d42f9eb9999f4c756f3217/apps/storefront-worker/src/api.ts#L153-L183)不能替代 [#853](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/853) 的持久化验收。[#940](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/6aa4ae3fdc30424720d42f9eb9999f4c756f3217/apps/admin/tests/adm-inq-own-read-handoff-qa.test.ts#L127-L161)测跨页读原文和改派隔离；[#946](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/6aa4ae3fdc30424720d42f9eb9999f4c756f3217/apps/admin/tests/adm-form-inventory-handoff-qa.test.ts#L193-L196)测双语草稿字段盘点，均不是这笔访客提交。 | 用同一商品、同一合成询盘重试，独立核库只留一笔；核对询盘编号、分派、原文和改派后的访问权限。 |
| 回复 | [既有验收](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/6aa4ae3fdc30424720d42f9eb9999f4c756f3217/packages/launch-readiness/tests/launch-real-pg-e2e.test.ts#L649-L694)使用沙盒并写入 `SENT`。 | 同一询盘通过已授权的受控通道发起回复，核对独立收件回执与发送编号；不向真实买家发信。 |

以上来自固定版本的代码与既有测试，不是线上故障实测。三步页使用 JSON，不能据此销掉普通表单的传输问题，也不能拿成功提示替代写库证据。

## 3. 测试服：仅核对末七笔提交的四份回执

对末七笔第一父链（`da050f5b` 至 `6aa4ae3f`，含两端）按完整 SHA 分查 `push` 和 `workflow_dispatch`。查到四次 `deploy`，均为后者，准备、同步和构建/迁移/重启/健康检查步骤成功。逐份取对应作业的五行白名单输出，交给[仓库回执校验器](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/6aa4ae3fdc30424720d42f9eb9999f4c756f3217/infra/deploy/check-deploy-run.mjs#L83-L114)核对，四份均为：提交标记与目标完全一致；无待应用迁移，最新为 `1012_c6_member_publish_release.sql`；后台 200、`ok:true` 且 `db:ok`、匿名访问 401。

| 目标提交 | 运行 / 作业 | 12 月 14 日回执时间（UTC） |
| --- | --- | --- |
| [`da050f5b`](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/da050f5bd18dfb04d66a17b1d2361c32f21f6770) | [49208138741 / 151381276274](https://github.com/zscnyirui-code/saas-waimao-zhanqun/actions/runs/49208138741/job/151381276274) | 03:51:44 |
| [`5308f85c`](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/5308f85c7f943c8629581820074a428548f59819) | [49208287177 / 151381746700](https://github.com/zscnyirui-code/saas-waimao-zhanqun/actions/runs/49208287177/job/151381746700) | 03:53:03 |
| [`e8ad59cf`](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/e8ad59cff76d4bfb58c8d774fca108ca8f90c654) | [49208732414 / 151383153651](https://github.com/zscnyirui-code/saas-waimao-zhanqun/actions/runs/49208732414/job/151383153651) | 03:56:54 |
| [`6aa4ae3f`](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/6aa4ae3fdc30424720d42f9eb9999f4c756f3217) | [49208792938 / 151383452653](https://github.com/zscnyirui-code/saas-waimao-zhanqun/actions/runs/49208792938/job/151383452653) | 03:57:35 |

**窗口按提交时间划分。** 后两份回执生成于截点之后，证明对应版本在各自回执时刻的结果，不作为额外提交，也不推断当前服务器版本。这四份不是整段 89 笔的部署总数。[部署范围](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/6aa4ae3fdc30424720d42f9eb9999f4c756f3217/infra/deploy/README.md#L3-L18)仅为显式本地档位下的测试服后台和数据库；不涵盖买家站、生产、预发或回滚演练。[#968](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/968) 是隔离构建任务登记。默认档位裁定 `B-017` 在截点仍为 `open`，不同于 [#952](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/952) 处理的 `B-019` 至 `B-023`。

## 4. 计数、评分与复算

- **89 笔首父链 = 46 个不同 PR + 43 次归并。** 45 个双父合并及单父 [#967](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/967)。其中 33 个涉及实现或工具，3 个仅验收（#939、#940、#946），1 个文档（#927），9 个仅分片（8 个登记：#923、#941、#947、#953、#959、#960、#968、#969；1 个销项：#952）。实现和验收共 36 个。
- 46 份分片用到 43 个路径，按提交逐份核对。事件从 5585 增至 5677：35 项新增任务、52 条笔记、5 项销项，另有 33 条变更日志。36 个新增测试与 36 份新增锁逐项对应；合入点和截点的内容及摘要一致。**锁证实内容，不能证明运行结果。**
- 按[原五档口径](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/6aa4ae3fdc30424720d42f9eb9999f4c756f3217/docs/engineering/agents/dot-fleet-briefs.md#L166-L175)仅计主线。截点未检出原始逐项评分表、权重与判档依据；前台、后台、上线工程三个百分比均未核定。不能用 PR 数或健康检查换算。
- 本次只核对 Git 记录、代码和现有 Actions 结果，未登录主机、部署、发信、访问业务数据、重跑产品套件或签署 XR。

<details>
<summary>在含本窗口完整历史的仓库根目录只读复算（部署回执另见上表）</summary>

```bash
python3 - <<'CHECK'
import collections, hashlib, html, json, re, subprocess
lo, hi = 'cac4f9ad79cd3f2af3054151d6d56caec4e153a3', '6aa4ae3fdc30424720d42f9eb9999f4c756f3217'
def git(*args): return subprocess.check_output(['git', *args])
def read(h, p): return git('show', h+':'+p)
def digest(b): return hashlib.sha256(b).hexdigest()
chain = git('rev-list', '--first-parent', '--reverse', lo+'..'+hi)
assert digest(chain) == '7945f5f10964a197dd24c8ec92523529921714e3160baf45321cca5361e0c028'
base, state = [json.loads(read(h, '.eng/state.json')) for h in (lo, hi)]
seen, locks, cases, pending = set(), set(), set(), set()
shards, kinds, operations = [], collections.Counter(), collections.Counter()
expected = collections.Counter()
rendered = read(hi,'DEVELOPMENT.html').decode()
previous = lo
for h in chain.decode().splitlines():
    parents, title = git('show','-s','--format=%P%n%s',h).decode().splitlines()
    assert parents.split()[0] == previous
    delta = git('diff','--no-renames','--name-status',previous,h).decode().splitlines()
    changed = {p:s for s,p in (line.split('\t',1) for line in delta)}
    previous = h
    inbox = {p for p in changed if p.startswith('.eng/inbox/')}
    assert not any(p.startswith('.eng/inbox-rejected/') for p in changed)
    m = re.search(r'^Merge pull request #(\d+) |\(#(\d+)\)$', title)
    if not m:
        assert '归并' in title and inbox and inbox <= pending
        assert all(changed[p]=='D' for p in inbox)
        pending -= inbox
        kinds['rollup'] += 1
        continue
    n = int(m[1] or m[2])
    assert n not in seen and len(parents.split()) == (1 if n == 967 else 2)
    seen.add(n)
    shard, = inbox
    assert changed[shard]=='A' and shard not in pending
    pending.add(shard)
    shards.append(shard)
    entry = json.loads(read(h,shard))
    for op in entry['operations']:
        operations[op['op']] += 1
        if op['op']=='changelog':
            for k in ('title','summary'):
                assert html.escape(op[k]).replace('&#x27;', '&#39;') in rendered
            continue
        kind, key = {'task_add':('task.added','title'), 'task_note':('task.noted','text'),
                     'blocker_resolve':('blocker.resolved','resolution')}[op['op']]
        expected[kind, entry['actor'], op['id'], op[key]] += 1
        if op['op']=='task_add':
            assert op['id'] not in base['tasks'] and op['id'] in state['tasks']
        if op['op']=='task_note':
            assert any(note['text']==op['text'] and note['actor']==entry['actor']
                       for note in state['tasks'][op['id']]['notes'])
        if op['op']=='blocker_resolve': assert state['blockers'][op['id']]['status']=='resolved'
    L = {p for p in changed if p.startswith('.eng/test-locks/')}
    T = {p for p in changed if p.endswith(('.test.ts','.test.tsx','.test.mjs','.spec.ts','.test.js'))}
    other = set(changed)-inbox-L-T
    category = ('code' if any(not p.startswith('docs/') for p in other) else
                'test' if T else 'docs' if other else 'inbox')
    kinds[category] += 1
    assert len(L)==len(T)==int(category in ('code','test'))
    assert not (locks & L or cases & T)
    targets = []
    for p in L | T:
        assert changed[p]=='A' and read(h,p)==read(hi,p)
    for p in L:
        for item in json.loads(read(h,p))['files']:
            assert digest(read(h,item['path']))==item['sha256']
            targets.append(item['path'])
    assert sorted(targets)==sorted(T)
    locks |= L
    cases |= T
events = [json.loads(x) for x in read(hi,'.eng/events.jsonl').splitlines()[base['seq']:]]
found = collections.Counter()
for e in events:
    key = {'task.added':'title', 'task.noted':'text', 'blocker.resolved':'resolution'}[e['type']]
    found[e['type'],e['actor'],e['data']['id'],e['data'][key]] += 1
assert expected == found
assert (previous,len(seen),len(shards),len(set(shards)),len(locks),len(cases)) == (hi,46,46,43,36,36)
assert not pending and not git('ls-tree','-r','--name-only',hi,'.eng/inbox','.eng/inbox-rejected')
assert kinds == dict(code=33,test=3,docs=1,inbox=9,rollup=43)
assert operations == dict(task_add=35,task_note=52,blocker_resolve=5,changelog=33)
assert state['blockers']['B-017']['status']=='open'
assert len(base['tasks'])==958 and len(state['tasks'])==993
assert (base['seq'],state['seq'])==(5585,5677)
assert len(base['checkpoints'])==363 and base['checkpoints']==state['checkpoints']
print(kinds,operations,'PR',len(seen),'locks',len(locks),'tests',len(cases))
CHECK
```

</details>
