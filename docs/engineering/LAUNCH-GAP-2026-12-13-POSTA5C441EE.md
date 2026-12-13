# 上线差距：真库已验证的流程，商户能否在测试服走通？

承接 [#776](LAUNCH-GAP-2026-12-13-POST63592231.md)，只统计 (a5c441ee, 141056a1] 的[主线变更](https://github.com/zscnyirui-code/saas-waimao-zhanqun/compare/a5c441ee99a87b80c00417dc612cf902a625db17...141056a1415457bdc664782c14cfaf810d802566)，截至 2026-12-13 15:16:37 UTC。**尚不能确认。** #769 已记录本地真库和浏览器结果，但测试自行推进发布状态，没有走现有商户发布仓储。测试服后台部署成功也不能补上这一步。

## 三种证据，分别能回答什么

| 证据 | 已证范围 | 尚不能据此认定 |
| --- | --- | --- |
| [#769 真库验收记录](evidence/launch-real-pg-e2e-2026-12-13.md) | 本地 PostgreSQL 18.7 应用 79 个迁移；报告记载锁测 2/2 通过，另记 Chromium 遍历后台桌面 13 条、手机 3 条路由及买家重复询盘 | 浏览器记录不是这两条锁测，也不是在远端测试服实际操作的结果 |
| [测试服作业 49116723552](https://github.com/zscnyirui-code/saas-waimao-zhanqun/actions/runs/49116723552/job/151088574643) 与[历史回执](reviews/TEST-DEPLOY-FIRST-SUCCESS-2026-12-13.md) | 远端版本标记为 `195d85d4`，本次应用 6 个迁移，最新为 1011；后台健康 200、数据库正常、匿名访问 401 | 该提交早于本窗口。迁移末号相同不等于应用版本相同。不能推断 #778、#788 已部署，也不能拿健康检查代替业务验收 |
| [#354 构建清单](runbooks/J4-deploy-release-manifest.md) 与 [#358 迁移核对](runbooks/J4-deploy-migration-proof.md) | 前者离线比对暂存材料与独立清单；后者比对指定运行、作业、回执和提供的迁移历史 | 工具合入不证明材料来源、应用已运行、真实备份存在或恢复演练通过 |

## 下次验收先补三条证据

1. **把版本对齐。** 选一个包含待验修复的候选提交，逐项核对后台、买家服务实际版本、同次作业的部署标记和独立留存的迁移历史；备份与恢复要另附演练结果。截点的 `B-017`（未设运行档位时的行为）仍为 `open`，指定档位的一次启动成功不能关闭该问题。
2. **从商户发布，按发布编号在买家端读回。** [#769 锁测](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/141056a1415457bdc664782c14cfaf810d802566/packages/launch-readiness/tests/launch-real-pg-e2e.test.ts#L392-L419)在系统事务中显式写入质检和发布状态。[商户发布仓储](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/141056a1415457bdc664782c14cfaf810d802566/packages/db-repositories/src/site-and-inquiry-repo.ts#L43-L71)走的是另一条路径，#769 §4 记录其与全量迁移要求不符。[#806](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/806) 是登记提案，截点未合入，不能算修复。需由授权商户选行业、确认商品、建页并提交发布，留存质检结果和发布编号。核对 [#788](../../apps/admin/src/app/editor/lifecycle-panel.tsx) 新建失败保留输入、等待期间不重复提交；把页面改回原址后，核对 [#778](../../packages/editor-engine/src/engine.ts) 对应的当前地址直接显示正文、前址仍正确跳转，买家目录与搜索读到同一版商品。
3. **从同一商品发起询盘，分开核对交接与送达。** #769 记录同一外部编号提交两次只入库一条，轮派后销售可见；[回复部分](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/141056a1415457bdc664782c14cfaf810d802566/packages/launch-readiness/tests/launch-real-pg-e2e.test.ts#L649-L700)显式调用沙盒并写入 `SENT`，核对了首次回复时间，不证明公网送达。下一步要从实际收件箱回复，关联唯一询盘、销售、发送记录及独立的受控收件回执，重试不多发。[#786 巡检](../../packages/scheduler/src/jobs.ts)只采信同租户、有编号、明确为自测且未隔离的回执，不能替代这条业务链。

## 固定窗口对账

第一父链 **48 笔 = 37 个不同 PR + 11 次归并**。其中 33 个实质 PR，按是否改动实现分列：

| 类别 | PR |
| --- | --- |
| 实现 8 | #354、#358 离线工具，#765 选文件，#770 恢复商品时检查货号占用，#771 版本说明，#778 回到原址，#786 巡检回执，#788 新建页面 |
| 验收 25 | #754、#755、#756、#757、#759、#760、#761、#762、#763、#764、#768、#769、#773、#774、#775、#777、#779、#780、#781、#783、#784、#785、#787、#789、#790 |
| 不计实质 4 | #766、#767、#772 仅登记，#776 为上期报告。行业确认 HTTP 与 `D3-DAY14-FOLLOWUP` 截点均为 `ready`，不代表已修 |

#769 在 `eb03da5b` 合入、`78b2f189` 归并；#776 在 `a3bd8b04` 合入、`be09848c` 归并。37 个分片的 41 条任务笔记均能逐条读回，期初期末无遗留。#354、#358 各两对锁与测试，其余实质 PR 各一对。35 个新增测试文件（31 TS、4 MJS）及各自锁在合入点与截点内容一致，摘要匹配。没有可复算的上线权重，不报百分比。

## 只读复核

在含上述完整历史的仓库根目录运行。仅核 Git 对象与台账；运行结果来自所引记录，本轮没有重跑测试、连接主机或触发部署，也未逐笔检查 CI。

```bash
python3 - <<'CHECK'
import hashlib, json, re, subprocess
lo, hi = 'a5c441ee99a87b80c00417dc612cf902a625db17', '141056a1415457bdc664782c14cfaf810d802566'
def git(*a): return subprocess.check_output(['git', *a])
def sha(b): return hashlib.sha256(b).hexdigest()
def show(h,p): return git('show',h+':'+p)
def inbox(h): return git('ls-tree','-r','--name-only',h,'.eng/inbox')
ids = git('rev-list','--first-parent','--reverse',lo+'..'+hi)
assert sha(ids)=='69a12e24fa07fbd4de8c5a9e0da095cc9569b86a23b9d78f7ead05123e4894ca'
assert not inbox(lo) and not inbox(hi)
state = json.loads(show(hi,'.eng/state.json'))
tasks = state['tasks']
assert state['blockers']['B-017']['status']=='open'
assert all(tasks[k]['status']=='ready' for k in ('A3-INDUSTRY-CONFIRM-HTTP','D3-DAY14-FOLLOWUP'))
assert 'C6-PG-PUBLISH-CONTRACT-INTAKE-DOT5' not in tasks
groups = {'实现':{354,358,765,770,771,778,786,788},'登记':{766,767,772},'上轮':{776},
          '验收':{754,755,756,757,759,760,761,762,763,764,768,769,773,774,775,777,779,780,781,783,784,785,787,789,790}}
reports = {769:('ca6deb1fccdc2b2eb5d604488ab25390b9604f6f','16f1e087911820db69e64d575fc3bb6aa23b00cde326c333bc0004d8ce76a51e','78b2f189'),
           776:('83b0e4bc913bedebdbdb5292126a1eb844364c9c','b260907de78a638f6a5a6ee3d60be6664c9eda6b9c4e0c530f02bd0c647c5974','be09848c')}
target={}
prev,rolls,notes=lo,0,0
prs,shards,pending,locks,tests=set(),set(),set(),set(),set()
for h in ids.decode().splitlines():
    parents,title=git('show','-s','--format=%P%n%s',h).decode().splitlines()
    assert parents.split()[0]==prev
    d={p:s for s,p in (line.split('\t') for line in git('diff','--no-renames','--name-status',prev,h).decode().splitlines())}
    prev=h
    I={p for p in d if p.startswith('.eng/inbox/')}
    if title=='chore(eng): 自动合并后归并 .eng/inbox/ 分片台账':
        assert len(parents.split())==1 and I and I<=pending and all(d[p]=='D' for p in I)
        for p in I:
            if p in target: assert h.startswith(target.pop(p))
        assert set(d)-I<={'.eng/events.jsonl','.eng/state.json','DEVELOPMENT.html','PROGRESS.md','TASKS.md','HANDOVER.md','BLOCKERS.md'}
        rolls+=1
        pending-=I
        print(h,'归并',len(I))
        continue
    n=int(re.match(r'Merge pull request #(\d+) ',title)[1])
    assert len(parents.split())==2 and n not in prs
    prs.add(n)
    shard,=I
    assert d[shard]=='A' and shard not in shards
    shards.add(shard)
    pending.add(shard)
    for op in json.loads(show(h,shard))['operations']:
        if op['op']=='task_note':
            assert any(x['text']==op['text'] for x in tasks[op['id']]['notes'])
            notes+=1
    L={p for p in d if p.startswith('.eng/test-locks/')}
    T={p for p in d if p.endswith(('.test.ts','.test.mjs'))}
    S=set(d)-I-L-T
    code={p for p in S if not p.startswith('docs/')}
    tag='实现' if code else '验收' if T else '上轮' if n==776 else '登记'
    assert n in groups[tag] and len(L)==len(T)==(2 if n in (354,358) else int(tag in ('实现','验收')))
    if n in reports:
        doc,=S
        assert (parents.split()[1],sha(show(h,doc)))==reports[n][:2] and show(h,doc)==show(hi,doc)
        target[shard]=reports[n][2]
        if n==776: assert sha(show(h,shard))=='2cc3bdc592972a6e768fc5d82bc451ac22a0c36c7951beb5e9dc5c734f868d5e'
    assert not L&locks and not T&tests
    for p in L|T:
        assert d[p]=='A' and show(h,p)==show(hi,p)
    for lock in L:
        entry,=json.loads(show(hi,lock))['files']
        test=entry['path']
        assert test in T and test not in tests and sha(show(hi,test))==entry['sha256']
        tests.add(test)
    locks|=L
    print(h,n,tag,len(L))
assert prev==hi and not pending and not target and prs==set.union(*groups.values())
counts=(len(ids.splitlines()),len(prs),rolls,len(prs-groups['上轮']-groups['登记']),len(shards),notes,len(locks),len(tests))
assert counts==(48,37,11,33,37,41,35,35)
assert sum(p.endswith('.test.mjs') for p in tests)==4
print('提交、PR、归并、实质、分片、笔记、锁、测试文件',counts)
CHECK
```
