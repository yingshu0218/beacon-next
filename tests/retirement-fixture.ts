import { dayKey, resultOf } from '../packages/core/daily-goals.ts'
import { emptyState, templates, type Kind, type Order, type Project, type State, type Task } from '../packages/core/model.ts'
import { syncDailyGoals } from '../packages/core/task-governance.ts'

export const bindings = [
  [
    '5fedfc74-8172-4c9b-a650-be950b9bf9a7',
    '路永泰',
    'Profile 3',
    'MS4wLjABAAAAd2DS0DHb_bYTpF4ucmdfrPLZGz1f5kyPojsJTBKBvz8',
    'd5dd93ad',
    '6354e6fe000000001901f931',
    '3c415eb0',
  ],
  [
    '66d68fd9-b694-4204-a7c9-13dcc8bd628e',
    '新联利',
    'Profile 1',
    'MS4wLjABAAAAcPgFO4Ruk3DH4dvgOUI10j_1bhKwETnxqg-MoehwYMQ',
    '77ed0986',
    '5f583b80000000000100a699',
    'f1804325',
  ],
  [
    '8b92799c-73c6-4f12-bd9a-165d52fbf527',
    '太极课程',
    'Profile 7',
    'MS4wLjABAAAA3kzfHjsDCMmaSrhpjEXCnNK8Bpi41C9EPVFEI-jNWI7YpIXSuauiG6NrizjYtHZw',
    'e6a561b9',
    '61414287000000000201f1a2',
    '297b45ef',
  ],
  [
    '3236f413-90d8-4c31-adcd-8fb5d0853d8b',
    '福建易工',
    'Profile 11',
    'MS4wLjABAAAAjkeFnQS0L_e8tSxAAEBrd1tSRwCxjpOdV27944bbYKoreLA1nvIRiLYLYPqbA1MG',
    'f9a0f504',
    '',
    '',
  ],
  ['47072a36-86a3-4b9c-b5a5-6914e909e8c7', '鹭米音乐', 'Profile 9', '', '', '610ac3f8000000000101dab3', '7c857a94'],
]

export function legacyState() {
  const s = emptyState()
  s.deliveryOnly = true
  s.schemaVersion = 2
  const project = (id: string, name: string): Project => ({
    id,
    name,
    purpose: 'acquisition',
    keywords: ['默认'],
    description: '项目资料',
    audience: '客户',
    accounts: [],
  })
  function add(p: Project, kind: Kind, prefix: string, account: string, params: Task['params']) {
    s.tasks.push({
      id: prefix + '-old',
      name: '旧模板 ' + prefix,
      projectId: p.id,
      kind,
      accountIds: [account],
      params,
      mode: 'hybrid',
      bot: 'legacy',
      limit: 5,
      nodes: [],
      version: 3,
      workDir: '旧目录/' + prefix,
    })
  }
  for (const [id, name, profile, dy, dyRef, xhs, xhsRef] of bindings) {
    const p = project(id, name)
    s.projects.push(p)
    for (const [kind, account, prefix] of [
      ['dy_mutual', dy, dyRef],
      ['xhs_mutual', xhs, xhsRef],
    ] as const) {
      if (!account) continue
      p.accounts.push({ platform: templates[kind].platform, profile, account, deviceId: 'pc' })
      add(p, kind, prefix, account, {
        keyword: prefix,
        expandKeywords: kind === 'dy_mutual',
        criteria: '筛选 ' + prefix,
        message: '邀请 ' + prefix,
        targets: ['旧名单'],
        strictKeywords: true,
        followLimit: 5,
        perNoteLimit: 1,
      })
    }
    if (name === '太极课程')
      add(p, 'dy_comment', 'e46a2bf2', dy, {
        criteria: '说明。本单仅在5名不同潜在学员的原评论下各定向回复一次。',
        replyHint: '自然交流',
        message: '勿复制',
        dyChannels: 'comment_dm',
        dmLimit: 5,
      })
    if (name === '新联利')
      add(p, 'xhs_leads', 'ffc56437', xhs, {
        keyword: '厦门办公室',
        perNoteLimit: 2,
        expandKeywords: false,
        criteria: '勿复制',
      })
    if (name === '福建易工')
      for (const platform of ['小红书', '抖音'] as const)
        p.accounts.push({ platform, profile: 'Profile 8', account: '易工获客', deviceId: 'pc' })
  }
  while (s.tasks.length < 127) {
    const p = s.projects[s.tasks.length % 5]
    add(p, 'dy_leads', 'old' + s.tasks.length, '易工获客', {})
    s.tasks.at(-1)!.archived = true
  }
  for (const name of ['易行千里', '蚂蚁逐鹿 · 诚猎通人才推荐']) {
    const p = project('other' + s.projects.length, name)
    p.accounts.push({ platform: '抖音', account: 'other', profile: 'B', deviceId: 'other' })
    s.projects.push(p)
    add(p, 'dy_leads', p.id, 'other', {})
  }
  for (const t of [s.tasks[0], s.tasks[1], s.tasks[2], s.tasks[3], s.tasks.at(-1)!]) {
    t.daily = {
      enabled: true,
      schedule: 'daily',
      accountTargets: [{ account: t.accountIds![0], channel: 'primary', target: 7 }],
    }
  }
  const goals = syncDailyGoals(s, s.now)
  const past = s.now - 86400000
  for (let i = 0; i < 30; i++) {
    const task = s.tasks[i === 1 ? 1 : 0],
      project = s.projects[0]
    const o: Order = {
      id: 'order' + i,
      project,
      task,
      account: project.accounts[i === 1 ? 1 : 0],
      deviceId: 'pc',
      group: '',
      component: 'old',
      write: true,
      offline: false,
      start: past,
      created: past,
      deadline: past + 60000,
      minutes: 1,
      conflict: 'queue',
      status: i % 2 ? 'review' : 'failed',
      step: 0,
      stats: { followed: 1 },
      message: '保留证据',
      businessDay: dayKey(past),
      attempts: [{ id: 'round' + i, start: past, end: past + 1000, deviceId: 'pc', status: 'failed', logs: [] }],
    }
    if (!i) o.dailyGoalId = goals[0].id
    s.orders.push(o)
  }
  goals[0].day = goals[1].day = goals[2].day = dayKey(past) // 原单直接绑定、按主模板匹配、归档成果直接绑定
  s.archivedResults = [
    resultOf({
      ...s.orders[0],
      id: 'cleared',
      task: s.tasks[2],
      project: s.projects[1],
      account: s.projects[1].accounts[0],
      dailyGoalId: goals[2].id,
    }),
  ]
  s.operations = s.orders
    .filter((_, i) => !(i % 2))
    .map((o) => ({
      id: 'action' + o.id,
      orderId: o.id,
      projectId: o.project.id,
      taskId: o.task.id,
      status: 'unknown',
      keys: ['永久保护'],
      evidence: [{ detail: '历史凭据' }],
    })) as State['operations']
  Object.assign(s, {
    contacts: [{ id: 'contact' }],
    mutualRecords: [{ id: 'mutual' }],
    tenders: [{ id: 'tender' }],
    protectedOrders: [{ id: 'protected' }],
    xhsWorks: { a: 1 },
    dyWorks: { b: 2 },
    xhsHistory: { a: ['x'] },
    dyDmHistory: { b: ['y'] },
    pending: [{ id: 'expired', expires: past }],
  })
  return s
}
