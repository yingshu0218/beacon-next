import {
  emptyState,
  templates,
  type Project,
  type State,
  type Task,
  type Plan,
  type Kind,
  type Doc,
} from '../../packages/core/model'
import { localKey } from './api'
import { type Command, stamp } from './ui'

const when = (t: string) => stamp('2026-12-15', t)
const now = when('09:24')
const seedTask = (id: string, projectId: string, kind: Kind): Task => ({
  id,
  projectId,
  kind,
  name: templates[kind].name,
  mode: 'hybrid',
  bot: 'default',
  version: 1,
  limit: kind === 'screen' ? 15 : 10,
  params: {},
  nodes: [{ type: 'run', label: '运行业务流程' }],
})
const comments = [
  '零基础能上周末班吗？',
  '广州有线下课吗？',
  '可以先约一节试听吗？',
  '有适合上班族的晚课吗？',
  '吉他要自己准备吗？',
  '想了解一对一的价格',
  '海珠区有教室吗？',
  '多久能学会第一首歌？',
  '入门班下次什么时候开课？',
  '两人一起报名可以吗？',
  '周三晚上还有名额吗？',
  '之前学过一点可以插班吗？',
  '怎么预约体验课？',
  '想学民谣指弹，有推荐的课程吗？',
  '初学者可以买什么琴？',
  '周日上午能上课吗？',
  '天河区可以试听吗？',
  '可以按次付费吗？',
]
export function example(): State {
  const s = emptyState()
  s.now = now
  s.syncTarget = '飞书'
  s.devices = ['Windows 01', 'Mac mini 01'].map((name, i) => ({
    id: 'dev' + i,
    name,
    os: i ? 'macOS' : 'Windows',
    version: '1.0.0',
    lastSeen: now - 3000,
    capacity: 3 - i,
    paused: false,
    group: '办公设备',
    autoUpdate: true,
    component: '1.4.1',
    bots: ['default'],
    env: {
      Hermes: '已连接',
      模型连接: '已就绪',
      'Ego Browser': '已就绪',
      '本地 MCP': '已连接',
      ...(i ? { 诚猎通: '登录已过期' } : { 小红书: '已登录' }),
    } as Record<string, string>,
    profiles: [i ? '招聘专用' : '运营 A'],
  }))
  s.projects = [
    {
      id: 'music',
      name: '鹭米音乐',
      description: '面向广州成人初学者的吉他课程',
      audience: '成人音乐爱好者',
      keywords: ['广州吉他课', '零基础吉他'],
      accounts: [
        { platform: '小红书', account: '鹭米音乐号', profile: '运营 A', deviceId: 'dev0' },
        { platform: '抖音', account: '鹭米课堂', profile: '运营 A', deviceId: 'dev0' },
      ],
    },
    {
      id: 'hr',
      name: '猎头招聘',
      description: '互联网与产品岗位招聘',
      audience: '有求职意向的候选人',
      keywords: ['产品经理'],
      accounts: [{ platform: '诚猎通', account: '招聘顾问', profile: '招聘专用', deviceId: 'dev1' }],
    },
  ]
  s.tasks = [
    seedTask('t1', 'music', 'xhs_leads'),
    { ...seedTask('t2', 'hr', 'screen'), name: '每日开聊' },
    seedTask('t3', 'music', 'dy_leads'),
  ]
  s.orders = s.tasks.map((task, i) => {
    const start = when(['09:00', '09:15', '10:00'][i])
    const project = s.projects.find((p) => p.id === task.projectId)!
    const deviceId = i === 1 ? 'dev1' : 'dev0'
    const minutes = [40, 45, 30][i]
    const status = (['running', 'waiting', 'scheduled'] as const)[i]
    const message = ['正在采集与初筛', '诚猎通登录已过期。请在 Mac mini 01 重新登录。', '等待计划时间'][i]
    const step = i ? 0 : 2
    return {
      id: 'B-1215-0' + (i + 1),
      task,
      project,
      deviceId,
      group: '',
      account: project.accounts.find((a) => a.platform === templates[task.kind].platform)!,
      start,
      minutes,
      status,
      step,
      message,
      created: when('08:55'),
      deadline: start + minutes * 60000,
      write: false,
      offline: false,
      component: '1.4.1',
      conflict: 'queue',
      stats: (i === 0
        ? { read: 6, comments: 120, duplicates: 8, discarded: 94, leads: 18 }
        : i === 1
          ? { sent: 0 }
          : {}) as Record<string, number>,
      attempts:
        i === 2
          ? []
          : [
              {
                id: 'a' + i,
                deviceId,
                start,
                status,
                logs: i
                  ? [{ at: start, step, message }]
                  : [
                      { at: start, step: 0, message: 'Windows 01 已接收执行单' },
                      { at: when('09:01'), step: 0, message: '账号与登录环境已确认' },
                      { at: when('09:03'), step: 1, message: '搜索广州吉他课' },
                      { at: when('09:05'), step: 2, message },
                    ],
              },
            ],
    }
  })
  s.plans = [
    {
      id: 'p1',
      taskId: 't3',
      deviceId: 'dev0',
      group: '',
      start: when('10:00'),
      minutes: 30,
      repeat: 'weekdays',
      enabled: true,
      conflict: 'queue',
      offline: false,
      write: false,
    },
  ]
  s.orders[2].planId = 'p1'
  s.leads = comments.map((text, i) => ({
    id: 'l' + i,
    orderId: s.orders[0].id,
    projectId: 'music',
    platform: '小红书',
    commentId: 'c' + i,
    nickname: ['小满', '阿禾', '小满', '乔木', '雨声', '林夕'][i % 6],
    text,
    keyword: '广州吉他课',
    url: '',
    context: '下班后学吉他的第一个月',
    reason: i === 0 ? '询问入门条件和上课时间' : '表达了对吉他课程的兴趣',
    found: when('09:22') - (i ? 4 + i : 0) * 60000,
    sync: i ? 'synced' : 'pending',
  }))
  s.documents = [
    {
      id: 'intro',
      projectId: 'music',
      title: '成人吉他课介绍',
      body: '面向成人零基础学员，从持琴、调音和基础和弦开始。\n\n周末班每周六下午上课，支持预约试听。',
      updated: when('08:30'),
      version: 1,
    },
  ]
  s.components = ['1.4.2', '1.4.1'].map((version, i) => ({
    version,
    files: ['读取评论', '检查账号', '搜索笔记'],
    published: now - i * 86400000,
    active: !!i,
  }))
  s.pending = [{ id: 'pair', code: '865219', name: '演示笔记本', os: 'Windows', expires: now + 600000 }]
  return s
}

// Demo is isolated in memory. No API, storage, timers or external submissions.
export function simulate(previous: State, cmd: Command) {
  const s = structuredClone(previous)
  const c = structuredClone(cmd)
  const id = () => localKey().slice(0, 8)
  function upsert<T extends { id: string }>(rows: T[], item: T) {
    const i = rows.findIndex((r) => r.id === item.id)
    if (i < 0) rows.unshift({ ...item, id: id() })
    else rows[i] = item
  }
  const order = s.orders.find((o) => o.id === c.id)
  switch (c.op) {
    case 'project':
      upsert(s.projects, c.project as Project)
      break
    case 'task': {
      const t = c.task as Task
      upsert(s.tasks, { ...t, version: t.version + 1 })
      break
    }
    case 'doc': {
      const d = c.doc as Doc
      s.documents.unshift({ ...d, id: d.id || id(), version: d.version + 1, updated: s.now })
      break
    }
    case 'plan':
      upsert(s.plans, c.plan as Plan)
      break
    case 'run': {
      const task = s.tasks.find((t) => t.id === c.taskId)!
      const project = s.projects.find((p) => p.id === task.projectId)!
      const account = project.accounts.find((a) => a.platform === templates[task.kind].platform)!
      const start = Number(c.start) || s.now
      const minutes = Number(c.minutes)
      s.orders.unshift({
        id: 'B-' + id(),
        task,
        project,
        account,
        deviceId: String(c.deviceId || account.deviceId || ''),
        group: String(c.group || ''),
        start,
        minutes,
        status: start > s.now ? 'scheduled' : 'queued',
        step: 0,
        message: '演示执行单，未发送到设备',
        stats: {},
        attempts: [],
        write: !!c.write,
        offline: !!c.offline,
        component: '',
        created: s.now,
        deadline: start + minutes * 60000,
        conflict: c.conflict === 'skip' ? 'skip' : 'queue',
        dependsOn: c.dependsOn as string,
      })
      break
    }
    case 'move':
      if (order) {
        order.start = Number(c.start)
        order.deadline = order.start + order.minutes * 60000
      }
      break
    case 'control':
      if (order) {
        order.status = c.action === 'pause' ? 'paused' : c.action === 'stop' ? 'stopped' : 'queued'
        order.message = '演示状态已更新'
      }
      break
    case 'approve':
    case 'reject': {
      const d = s.pending.find((p) => p.id === c.id)!
      if (c.op === 'approve')
        s.devices.push({
          ...s.devices[0],
          id: d.id,
          name: d.name,
          os: d.os,
          lastSeen: 0,
          env: {},
          profiles: [],
          bots: [],
        })
      s.pending = s.pending.filter((p) => p.id !== c.id)
      break
    }
    case 'device': {
      const { op, ...patch } = c
      Object.assign(s.devices.find((d) => d.id === c.id)!, patch)
      break
    }
    case 'component':
      s.components.forEach((x) => (x.active = x.version === c.version))
      break
    case 'sync':
      s.syncTarget = String(c.target)
      break
    case 'retrySync':
      s.leads.forEach((l) => {
        if (l.sync === 'failed' && (!c.id || c.id === l.id)) l.sync = 'pending'
      })
      break
    default:
      throw Error('该操作需要登录中台')
  }
  return s
}
