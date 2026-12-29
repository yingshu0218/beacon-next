import test from 'node:test'
import assert from 'node:assert/strict'
import { rpc } from '../apps/server/mcp.ts'
import { command } from '../packages/core/domain.ts'
import { emptyState } from '../packages/core/model.ts'

function fixture() {
  const s = emptyState()
  const save = (input: unknown) => {
    command(s, input)
    return s
  }
  function call(name: string, args: Record<string, unknown> = {}, expectedError?: RegExp) {
    const before = structuredClone(s)
    const response = rpc({ id: 1, method: 'tools/call', params: { name, arguments: args } }, s, save)
    assert.ok(response && 'result' in response)
    const result = response.result
    if (!result || !('content' in result)) throw Error('没有工具结果')
    const value = JSON.parse(result.content[0].text)
    if (expectedError) {
      assert.equal(result.isError, true)
      assert.match(value, expectedError)
      assert.deepEqual(s, before)
    } else assert.equal(result.isError, false, JSON.stringify(value))
    return value
  }
  return { s, save, call }
}

test('小红书 MCP 只保存各渠道的筛选要求和语义参考，不强制扩词起点，不授权派单',()=>{
  const {s,call}=fixture()
  const {project}=call('beacon_project_create',{purpose:'acquisition',name:'运输咨询',description:'企业运输服务',audience:'有需求者'})
  for(const kind of ['xhs_leads','xhs_comment_dm']){
    const projectId=project.id
    const {revision}=call('beacon_project_get',{projectId})
    const cfg={projectId,revision,kind,name:kind,criteria:'限企业采购，福建优先'}
    const field=kind==='xhs_leads'?'replyHint':'message'
    call('beacon_task_create',{...cfg,[field==='message'?'replyHint':'message']:'越界'},/语义参考/)
    const {task}=call('beacon_task_create',{...cfg,[field]:'先了解用户诉求'})
    assert.equal(task.params.criteria,cfg.criteria)
    assert.equal(task.params[field],'先了解用户诉求')
    assert.equal(task.limit,100)
    assert.equal(task.params.perNoteLimit,3)
    assert.equal(s.orders.length,0)
  }
})

test('抖音留言配置与小红书隔离，管理 MCP 可保存配置但不能派单', () => {
  const { s, call, save } = fixture()
  const { project } = call('beacon_project_create', { purpose: 'acquisition', name: '示例',
    xhsReplies: ['小红书'], xhsKeywords: ['其他平台搜索词'] })
  const projectId = project.id
  save({ op: 'project', project: { ...project, accounts: [{ platform: '抖音', profile: 'p', account: 'demo' }] } })
  const before = call('beacon_project_check', { projectId, kind: 'dy_comment' })
  assert.equal(before.replyCount + before.keywordCount, 0)
  const { revision } = call('beacon_project_update', { projectId, revision: before.revision, dyReplies: ['原文'] })
  const config = { projectId, revision, kind: 'dy_comment', name: '抖音留言', keyword: '咨询' }
  call('beacon_task_create', config, /抖音账号/)
  call('beacon_task_create', { ...config, accountIds: ['demo'], expandKeywords: true }, /expandKeywords/)
  const { task } = call('beacon_task_create', { ...config, accountIds: ['demo'] })
  assert.equal(task.limit, 10)
  assert.equal(task.params.perNoteLimit, 3)
  assert.equal(task.params.dmPerNoteLimit,10)
  assert.equal(task.params.dyChannels,'comment')
  const check = call('beacon_project_check', { projectId, taskId: task.id })
  assert.equal(check.replyCount, 0)
  assert.equal(check.contentMode, 'generated')
  assert.equal(check.steps.replies, true)
  assert.equal(check.keywordCount, 1)
  assert.equal(call('beacon_project_get', { projectId }).tasks[0].kind, 'dy_comment')
  call('beacon_dispatch', { taskId: task.id }, /执行组件/)
  assert.equal(s.orders.length + s.plans.length, 0)
})

test('MCP 获客入口按项目类型隔离，不从平台、旧话术或账号推断用途', () => {
  const { s, save, call } = fixture()
  const response = rpc({ id: 1, method: 'tools/list' }, s, save)
  assert.ok(response && 'result' in response)
  const list = response.result
  assert.ok('tools' in list && list.tools)
  const names = list.tools.map((t) => t.name)
  assert.ok(!names.some((n) => n.includes('preview')))
  const tools = [
    'beacon_project_get',
    'beacon_project_create',
    'beacon_project_update',
    'beacon_project_check',
    'beacon_task_create',
  ]
  for (const name of tools) assert.ok(names.includes(name))
  for (const purpose of ['research', 'tender', 'talent', 'other', undefined]) {
    const name = '项目' + purpose
    save({
      op: 'project',
      project: {
        purpose,
        name,
        xhsReplies: ['历史话术'],
        accounts: [{ platform: '小红书', account: name, profile: name }],
      },
    })
    const projectId = s.projects[0].id
    call('beacon_project_create', { purpose, name }, /acquisition/)
    call('beacon_project_get', { projectId }, /获客/)
    call('beacon_project_check', { projectId }, /获客/)
    call('beacon_project_update', { projectId, revision: 'any', name: '改名' }, /获客/)
    call('beacon_task_create', { projectId, revision: 'any', name: '留言', kind: 'xhs_leads' }, /获客/)
    assert.deepEqual(call('beacon_project_get').projects, [])
  }
})

test('AI 与表单共用项目，局部更新保留已绑定账号和拓展词，拒绝过期版本', () => {
  const { s, save, call } = fixture()
  const input = {
    purpose: 'acquisition',
    name: '课程',
    description: '线下',
    audience: '不限',
    keywords: ['同行'],
    xhsKeywords: ['学员提问'],
  }
  const created = call('beacon_project_create', input)
  const projectId = created.project.id
  assert.deepEqual(call('beacon_project_get').projects, [{ id: projectId, name: '课程' }])
  call('beacon_project_create', input, /同名/)
  const accounts = [{ platform: '小红书', account: 'user', profile: 'A', deviceId: '' }]
  save({ op: 'project', project: { ...created.project, accounts, description: '厦门线下' } })
  call('beacon_project_update', { projectId, revision: created.revision, name: '新名称' }, /变更/)
  const { revision } = call('beacon_project_get', { projectId })
  call('beacon_project_update', { projectId, revision, accounts: [] }, /accounts/)
  call('beacon_project_update', { projectId, revision, purpose: 'talent' }, /purpose/)
  const xhsReplies = ['我们有自己的场地和老师，欢迎私我']
  const changed = call('beacon_project_update', { projectId, revision, xhsReplies })
  assert.deepEqual(s.projects[0], { id: projectId, ...input, description: '厦门线下', accounts, xhsReplies })
  const task = { name: '留言', kind: 'xhs_leads', projectId, revision: changed.revision }
  call('beacon_task_create', task, /账号/)
  call('beacon_task_create', { ...task, accountIds: ['other'] }, /未绑定/)
  const saved = call('beacon_task_create', {
    ...task,
    accountIds: ['user'],
    perNoteLimit: 3,
    limit: 40,
    expandKeywords: false,
  })
  assert.equal(saved.task.params.perNoteLimit, 3)
  assert.equal(saved.task.params.expandKeywords, false)
  assert.equal(saved.task.limit, 40)
  assert.deepEqual(saved.task.accountIds, ['user'])
  save({ op: 'project', project: { ...s.projects[0], accounts: [{ ...accounts[0], account: 'new-user' }] } })
  const check = call('beacon_project_check', { projectId, taskId: saved.task.id })
  assert.equal(check.steps.task, false)
  assert.deepEqual(check.missing, ['原任务账号已移除或更名，请编辑留言任务重新选择账号'])
  assert.deepEqual(s.tasks[0].accountIds, ['user'])
  assert.deepEqual(s.orders, [])
})

test('先存项目再补配置，检查不操作设备，创建任务不授权、不排期、不发单', () => {
  const { s, call } = fixture()
  const { project, revision } = call('beacon_project_create', { purpose: 'acquisition', name: '新项目' })
  const projectId = project.id
  const before = structuredClone(s)
  assert.equal(call('beacon_project_check', { projectId }).missing.length, 4)
  assert.deepEqual(s, before)
  const task = { projectId, revision, name: '留言', kind: 'xhs_leads' }
  call('beacon_task_create', { ...task, kind: 'chat' }, /xhs_leads/)
  for (const field of ['write', 'op', 'nodes', 'start', 'preview'])
    call('beacon_task_create', { ...task, [field]: true }, new RegExp(field))
  call('beacon_task_create', { ...task, perNoteLimit: 0 }, /perNoteLimit/)
  call('beacon_task_create', { ...task, perNoteLimit: 4 }, /perNoteLimit/)
  const { task: saved } = call('beacon_task_create', task)
  assert.equal(saved.limit, 100)
  assert.deepEqual(saved.params, { perNoteLimit: 3, expandKeywords: true })
  assert.equal(call('beacon_project_check', { projectId }).steps.task, true)
  call('beacon_project_check', { projectId, taskId: 'other' }, /不符/)
  call('beacon_task_create', task, /同名/)
  call('beacon_dispatch', { taskId: saved.id, write: true }, /绑定项目的小红书账号/)
  assert.equal(s.tasks.length, 1)
  assert.deepEqual(s.orders, [])
  assert.deepEqual(s.plans, [])
})
