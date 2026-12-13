# PDF 专项回执：#108 之后，#116 的改动是否到了主线？

**到了。** [#116](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/116) 的两份实现文件、一份测试和一份锁，在 PR 头、历史 CI 检出、合并提交和[本次主线截点](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/9883d6c364de77a914f9aa225c404055b36caeb0)上逐件相同。**还不能据此给 [#108](https://github.com/zscnyirui-code/saas-waimao-zhanqun/pull/108) 签收。** 历史作业记录了包级测试与总验收通过，未给出这份新增测试的逐例结果。下一步应核对专项验收，不应因任务仍显示 `ready` 就重复实施同一份改动。

本次按[分工第 5 节](../agents/dot-fleet-briefs.md)核对历史回执，固定截点为 `9883d6c3`（2026-12-13 12:30:34 UTC）。没有执行上传、解析、外部服务联调或 CI，不作新的安全评审，不改原任务状态。

## 84 项通过对应哪个版本

[历史作业 148905633988](https://github.com/zscnyirui-code/saas-waimao-zhanqun/actions/runs/48474162534/job/148905633988) 的原始日志中，第 95、120、123 行确认检出的是 `pull/116/merge`：把 `b1442df0` 合到评审时的基线 `c9d55f99`，得到 `8fb3cee0`。第 971 行显示 `test:core` 通过，第 1014 行报告 84/84 项必过检查通过。**84 是验收项数，不是 PDF 用例数。** 已查日志没有列出新增测试的逐例结果；本次对该次运行的产物查询也返回空列表。没有逐例记录不等于没有执行。

| 位置 | 提交 | 四件内容核对 |
| --- | --- | --- |
| #116 分支头 | [b1442df0](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/b1442df0403a4f5df0092c201e056cf5df7557b9) | 4/4 与截点相同 |
| CI 预合并检出 | [8fb3cee0](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/8fb3cee01461cb9f6c207249cdd6c33dcdbf721d) | 4/4 与截点相同 |
| #116 实际合并 | [d6d374f3](https://github.com/zscnyirui-code/saas-waimao-zhanqun/commit/d6d374f3ac16f8333ec023b0a68f38dbcef38260) | 4/4 与截点相同 |

#116 变更清单共六项。上表仅核对两份源码、测试及锁，路径和完整 Git 对象号见脚本。另两项是持续变化的全局台账，不以文件相同作为验收条件。四件相同不等于整棵树、依赖或运行环境相同。

## 哪些回执还不能相互替代

- [#108 合并时的报告](https://github.com/zscnyirui-code/saas-waimao-zhanqun/blob/541a05de33a23648b1ea68a268862db3daa3f0c2/docs/engineering/reviews/FIX-M-I6-C-R2-cross-review.md)和[主线报告](FIX-M-I6-C-R2-cross-review.md)对象均为 `63119093ef210d8d7ad1dfe2f5df85bbe92b36b5`，仍是 `CHANGES_REQUESTED`。原报告对旧基线选取的 3 项用例通过，另 51 项未选；不能算作后来 #116 的验收。
- [原锁](../../../.eng/test-locks/locks-fix-m-i6-c-r2-tests.json)及其两个测试文件从 `c9d55f99` 到截点未变。[新增锁](../../../.eng/test-locks/locks-candidate-work-budget-tests.json)另指向一个文件。三份文件摘要均匹配。摘要证明对应的文件存在且内容一致，不证明运行结果。
- 截点的 `FIX-M-I6-C-R2` 为 `passed`，`XR-FIX-M-I6-C-R2` 与 `FU-M-I6-PDF-BUDGET` 均为 `ready`。按这三个任务号精确查台账，唯一对应记录 `TR-000250` 属于原实现，不是 #116 或后续复评的测试记录。状态不单独证明交付或缺失。

**交给 dot1 的最小回执**：对照原评审逐条列出当前待验 SHA、对应实现与测试文件、实际选中用例和通过/失败/跳过数、执行环境及独立复核结论。历史记录不足的项目保持未签收；不要把本备忘当作批准或签收。

## 只读复核

本次通过 GitHub 按历史 SHA 和路径读取对象号，再与主线比对。下段只读本地 Git 对象，不运行被核对的代码。需包含旧基线与截点。若浅克隆缺某次历史提交，脚本会明确提示，不能把截点的摘要核对当成该次历史对象已在本地比过。可另在 GitHub 上按脚本中的 SHA、路径核实每一项的 blob SHA。

```bash
python3 - <<'PY'
import hashlib, json, os, subprocess
os.environ['GIT_NO_LAZY_FETCH'] = '1'
old = 'c9d55f99f99e2cb1e135ba809ceb4c4e53a3fb25'
end = '9883d6c364de77a914f9aa225c404055b36caeb0'
report = 'docs/engineering/reviews/FIX-M-I6-C-R2-cross-review.md'
history = {'#108': ('541a05de33a23648b1ea68a268862db3daa3f0c2',
                    {report:'63119093ef210d8d7ad1dfe2f5df85bbe92b36b5'})}
objects = {
    '.eng/test-locks/locks-candidate-work-budget-tests.json': '75bc1892bf937ea3ba9e7db50cf77e259ef1a89c',
    'packages/core/internal/pdf-candidate-budget.ts': '0e5871fed43a674c221685666391b0efe697299d',
    'packages/core/src/net-safety.ts': 'ad8753845d2501b5bca65e76208e0bdde5b50426',
    'packages/core/tests/candidate-work-budget.test.ts': '0e812e01bd81af538cc10935cdf8e4d6ac3dbb24',
}
for label,r in [('PR 头','b1442df0403a4f5df0092c201e056cf5df7557b9'),
                ('CI 检出','8fb3cee01461cb9f6c207249cdd6c33dcdbf721d'),
                ('合并','d6d374f3ac16f8333ec023b0a68f38dbcef38260')]:
    history[label] = (r,objects)
def git(*args): return subprocess.check_output(['git',*args])
def blob(r,p): return git('show', r+':'+p)
def oid(r,p): return git('rev-parse', r+':'+p).decode().strip()
def check(ok,label):
    if not ok: raise SystemExit('不符：'+label)
for label,(r,paths) in history.items():
    for p,value in paths.items():
        check(oid(end,p)==value,p)
    if subprocess.run(['git','cat-file','-e',r+'^{commit}'],stderr=subprocess.DEVNULL).returncode:
        print(label,'本地无该历史提交，需另查 GitHub；仅核对了截点与记录的对象号')
    else:
        for p,value in paths.items(): check(oid(r,p)==value,p)
        print(label,'已核对历史提交与截点',len(paths))
check(b'CHANGES_REQUESTED' in blob(end,report),report)
locks = ['locks-fix-m-i6-c-r2-tests.json','locks-candidate-work-budget-tests.json']
for name,n in zip(locks,[2,1]):
    path = '.eng/test-locks/'+name
    files = json.loads(blob(end,path))['files']
    check(len(files)==n and len({f['path'] for f in files})==n,name)
    if n==2: check(oid(old,path)==oid(end,path),path)
    for f in files:
        p = f['path']
        check(hashlib.sha256(blob(end,p)).hexdigest()==f['sha256'],p)
        if n==2: check(oid(old,p)==oid(end,p),p)
        else: check(p=='packages/core/tests/candidate-work-budget.test.ts',p)
    print(name,n,'个文件摘要匹配')
state = json.loads(blob(end,'.eng/state.json'))
expected = {'FIX-M-I6-C-R2':'passed','XR-FIX-M-I6-C-R2':'ready','FU-M-I6-PDF-BUDGET':'ready'}
for task,status in expected.items(): check(state['tasks'][task]['status']==status,task)
tests = {k:v['task'] for k,v in state['tests'].items() if v['task'] in expected}
check(tests=={'TR-000250':'FIX-M-I6-C-R2'},'台账回执归属')
print('核对通过：截点五个对象、两锁三文件、三个任务状态和测试归属')
PY
```
