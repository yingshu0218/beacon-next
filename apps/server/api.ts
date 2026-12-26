import Fastify, { type FastifyRequest } from 'fastify'
import { z } from 'zod'
import { randomInt } from 'node:crypto'
import { readFileSync, existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createReadStream, mkdirSync } from 'node:fs'
import { atomic, unpack, versionPattern } from '../client/updates.ts'
import { accountSelection, claim, command, forDevice, manualClaim, manualReport, manualPermit, report } from '../../packages/core/domain.ts'
import { taskAccounts } from '../../packages/core/accounts.ts'
import { externalTender, isCommentTask, hasExecutor, nextManualAttempt, validDshModel, type State, type Asset } from '../../packages/core/model.ts'
import {
  DEFAULT_RUNBOOK_TITLE, defaultUnifiedRunbookContent, nextRunbookVersion, parseRunbookContent, runbookContentSchema, runbookKinds,
  runbookSha, type Runbook, type RunbookKind,
} from '../../packages/core/runbook.ts'
import { hash, secret, same, openStore, type Store } from './store.ts'
import { diagnose, diagnosticPoll, feedback } from './diagnostics.ts'
import { appVersion } from '../client/version.ts'
import { profileChecks } from './profile-check.ts'
import { linkSchema, receipt } from '../../packages/core/profile-check.ts'
import { rpc } from './mcp.ts'
import { publicContacts } from './contact-view.ts'
import { tenderProject } from '../../packages/core/tender-save.ts'
import { detailInput, readNotice, searchInput, searchTenders } from '../../packages/runtime/tender-search.ts'
import { tenderAccess } from '../../packages/core/tender-task.ts'
import { scanNext } from './tender-scan.ts'
import { lookupIntent, reportTask, taskHistory, taskIntent, taskStatus } from '../../packages/core/task-protocol.ts'
import { applies, composePolicy, editPolicy } from '../../packages/core/policy.ts'

type Options = { folder: string; release: string; password: string; origin?: string; publicDebugOrigin?: string; deliveryOnly?: boolean }
const clean = z.string().trim().min(1).max(100)
const environment = z.object({
  version: clean,
  os: clean,
  name: clean,
  env: z.record(clean, z.string().max(250)),
  profiles: z.array(clean).max(100),
  liepinProfiles: z.array(linkSchema).max(100).optional(),
  profileReceipt: receipt.optional(),
  profileBusy: z.boolean().optional(),
  profileNames: z.record(clean, z.string().trim().min(1).max(120)).optional(),
  bots: z.array(clean).max(50),
  canDiagnose: z.boolean().optional(),
  canCheckXhs: z.boolean().optional(),
  canWorkspace: z.boolean().optional(),
  canDeliver: z.boolean().optional(),
  taskProtocol: z.literal(2).optional(),
  folderAgent: z.boolean().optional(),
  dshAgent: z.boolean().optional(),
  windowsTest: z.boolean().optional(),
  runbookSchema: z.number().int().min(1).max(99).optional(),
  dshModels: z.array(z.string().refine(validDshModel)).max(200).optional(),
  dshDefault: z.string().refine(validDshModel).optional(),
  // 旧版 canResearch 只能处理原来的专用项目，不把客户项目下发给旧版。
  canCollectTenders: z.boolean().optional(),
  canReportTenders: z.boolean().optional(),
  canReportUnlimitedTenders: z.boolean().optional(),
  canReportTenderStages: z.boolean().optional(),
  acceptTenders: z.boolean().optional(),
  tenderAccess: tenderAccess.extend({ model: z.string().refine(validDshModel) }).optional(),
  diagnosticReady: z.boolean().optional(),
  diagnosticReceipt: feedback.optional(),
  workbuddy: z.literal('desktop').optional(),
  component: z.string().max(64),
})
const fail = (message: string, code = 400): never => {
  throw Object.assign(Error(message), { statusCode: code })
}
const bearer = (r: FastifyRequest) => r.headers.authorization?.replace(/^Bearer /, '') || ''
const cookie = (r: FastifyRequest) => hash(r.headers.cookie?.match(/(?:^|; )beacon=([a-f0-9]{64})/)?.[1] || '')
export function makeServer(opts: Options) {
  const debugOrigin = opts.publicDebugOrigin === opts.origin ? opts.publicDebugOrigin : undefined
  if (!debugOrigin && opts.password.length < 14) throw Error('需要设置至少 14 位的 BEACON_PASSWORD')
  const api = Fastify({ bodyLimit: 1024 * 1024, trustProxy: 'loopback', logger: false })
  const db = openStore(opts.folder, opts.deliveryOnly),
    sessions = new Map<string, number>()
  const limits = new Map<string, number[]>()
  // 精确匹配独立配置的测试站和实际请求。换域名、未配置或配置不一致时均要求管理会话。
  const publicDebug = (r: FastifyRequest) => !!debugOrigin && debugOrigin === r.protocol + '://' + r.headers.host
  const webAccess = (r: FastifyRequest) => {
    if (!publicDebug(r) && (sessions.get(cookie(r)) || 0) <= Date.now()) fail('中台需要管理会话', 401)
  }
  const visible = (r: FastifyRequest, state: State) =>
    publicDebug(r) ? publicContacts(state) : state
  const webState = (r: FastifyRequest, state: State) => ({
    ...visible(r, state),
    now: Date.now(),
    publicDebug: publicDebug(r),
  })
  // 测试站新发的凭据不带到正式站。此前配好的电脑仍使用原凭据。
  const tokenHash = (r: FastifyRequest, raw: string) =>
    publicDebug(r) ? 'debug:' + hash(debugOrigin + '/' + raw) : hash(raw)
  const deviceId = (r: FastifyRequest) => {
    const raw = bearer(r)
    return db.data.credentials[hash(raw)] || (publicDebug(r) && db.data.credentials[tokenHash(r, raw)])
  }
  const device = (r: FastifyRequest) => deviceId(r) || fail('设备尚未授权', 401)
  const rate = (r: FastifyRequest, limit: number) => {
    const key = r.ip + '/' + r.url.split('?')[0],
      now = Date.now()
    const hits = (limits.get(key) || []).filter((t) => t > now - 60000)
    if (hits.length >= limit) fail('请求频繁，请稍后再试', 429)
    limits.set(key, [...hits, now])
  }
  const folder = join(opts.release, 'components')
  const uploaded = join(opts.folder, 'components')
  mkdirSync(uploaded, { recursive: true, mode: 0o700 })
  const componentFile = (file: string) =>
    existsSync(join(folder, file)) ? join(folder, file) : join(uploaded, file)
  function releases(s: State) {
    const names = new Set([...(existsSync(folder) ? readdirSync(folder) : []), ...readdirSync(uploaded)])
    const versions = [...names]
      .filter((f) => /^[\w.-]+\.json$/.test(f))
      .map((f) => {
        const { payload } = JSON.parse(readFileSync(componentFile(f), 'utf8'))
        const { version, published, files, taskWorkspace, folderAgent, dshAgent, dshAuto } = JSON.parse(payload)
        return {
          version, published, taskWorkspace: taskWorkspace === true, folderAgent: folderAgent === true, dshAgent: dshAgent === true,
          dshAuto: dshAuto === true,
          files: Object.keys(files), active: false,
        }
      })
      .sort((a, b) => b.published - a.published)
    const current = s.components.find((c) => c.active)
    const version =
      current && versions.some((c) => c.version === current.version) ? current.version : versions[0]?.version
    s.components = versions.map((c) => ({ ...c, active: c.version === version }))
    // 仅由测试站的部署目录登记 Windows 整包。上传接口、组件下载接口均不处理测试包。
    const dir = join(opts.release, 'windows-test')
    if (debugOrigin && existsSync(dir)) {
      const schema = z.object({
        version: z.string().regex(/^\d+\.\d+\.\d+-wintest$/), published: z.number(),
        files: z.array(z.string().regex(/^[\w.-]+$/)), taskWorkspace: z.boolean(),
        folderAgent: z.boolean(), dshAgent: z.boolean(), dshAuto: z.boolean(),
      })
      for (const file of readdirSync(dir).filter(f => /^\d+\.\d+\.\d+-wintest\.json$/.test(f))) {
        const meta = schema.parse(JSON.parse(readFileSync(join(dir, file), 'utf8')))
        if (meta.version + '.json' !== file || s.components.some(c => c.version === meta.version))
          throw Error('Windows 测试组件版本冲突')
        s.components.push({ ...meta, windowsTest: true, active: false })
      }
    }
  }
  db.tx(({ state }) => releases(state))
  api.addHook('onRequest', async (r, rep) => {
    rep.header('Cache-Control', 'no-store')
    // 本机和 Nginx 一样独立提供静态文件，即使 API 不可访问也能显示错误和下载入口。
    if (r.routeOptions.url === '/*') return
    if (r.headers.origin && r.headers.origin !== (opts.origin || r.protocol + '://' + r.host))
      fail('来源不匹配', 403)
    if (r.method === 'POST' && !r.headers['content-type']?.startsWith('application/json'))
      fail('需要 JSON 请求', 415)
  })
  api.setErrorHandler((err: Error & { statusCode?: number }, _, rep) => {
    const error =
      err instanceof z.ZodError
        ? '参数有误 ' +
          err.issues
            .slice(0, 3)
            .map((i) => i.path.join('.') + ' ' + i.message)
            .join('、')
        : err.message.match(/SQLITE|ENOENT|EACCES|EPERM/)
          ? '数据存储或组件不可用'
          : err.message
    rep.code(err.statusCode || 400).send({ error })
  })
  api.get('/api/health', async () => ({ ok: true, version: appVersion }))
  // 本机联调使用单端口。线上大文件及静态资源由 Nginx 直接服务。
  api.get('/*', async (r, rep) => {
    const path = r.url.split('?')[0]
    const mime: Record<string, string> = {
      js: 'application/javascript',
      cjs: 'application/octet-stream',
      txt: 'text/plain; charset=utf-8',
      md: 'text/markdown; charset=utf-8',
      css: 'text/css',
      svg: 'image/svg+xml',
      html: 'text/html',
      exe: 'application/octet-stream',
      zip: 'application/zip',
      msixbundle: 'application/msixbundle',
    }
    const file = path === '/' ? 'index.html' : path.slice(1)
    if (!['skills/beacon-acquisition/SKILL.md','skills/beacon-execution/SKILL.md'].includes(file) && !/^(?:assets\/|downloads\/)?[\w.-]+\.[a-z]+$/.test(file))
      return rep.code(404).send({ error: '找不到资源' })
    const dir = file.startsWith('downloads/') ? opts.release : 'dist/web'
    const type = mime[file.split('.').at(-1)!]
    if (!type || !existsSync(join(dir, file))) return rep.code(404).send({ error: '找不到资源' })
    return rep.type(type).send(createReadStream(join(dir, file)))
  })
  api.get('/api/downloads', async (): Promise<Asset[]> => {
    const path = join(opts.release, 'downloads.json')
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : []
  })
  api.post('/api/login', async (r, rep) => {
    if (debugOrigin) fail('公开测试站无需登录', 404)
    rate(r, 12)
    const { password } = z.object({ password: z.string().max(500) }).parse(r.body)
    if (!same(opts.password, password)) fail('登录密码不正确', 401)
    const raw = secret()
    sessions.set(hash(raw), Date.now() + 86400000 * 7)
    rep.header(
      'Set-Cookie',
      'beacon=' +
        raw +
        '; Path=/; HttpOnly; SameSite=Strict; Max-Age=604800' +
        (opts.origin?.startsWith('https:') ? '; Secure' : ''),
    )
    return { ok: true }
  })
  api.post('/api/logout', async (r, rep) => {
    sessions.delete(cookie(r))
    rep.header('Set-Cookie', 'beacon=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict')
    return { ok: true }
  })
  api.get('/api/state', async (r) => {
    webAccess(r)
    return webState(r, db.data.state)
  })
  const reportQuery = z.strictObject({ projectId: clean, leadId: clean.optional(), orderId: clean.optional(),
    before: z.int().positive().optional() }).refine(q => !!q.leadId !== !!q.orderId, '请指定线索或执行单')
  api.post('/api/tenders/reports', async r => {
    webAccess(r)
    const query = reportQuery.parse(r.body)
    tenderProject(db.data.state, query.projectId)
    return db.tenderReports(query)
  })
  api.post('/api/tenders/search', async r => {
    webAccess(r)
    rate(r, 15)
    const { projectId, ...query } = searchInput.parse(r.body)
    tenderProject(db.data.state, projectId)
    return searchTenders(query)
  })
  api.post('/api/tenders/detail', async r => {
    webAccess(r)
    rate(r, 30)
    const { projectId, url } = detailInput.parse(r.body)
    tenderProject(db.data.state, projectId)
    return readNotice(url)
  })
  api.post('/api/key', async (r) => {
    webAccess(r)
    const token = secret()
    db.tx((t) => {
      if (publicDebug(r)) t.debugManagement = tokenHash(r, token)
      else t.management = hash(token)
    })
    return { token }
  })
  api.post('/api/policies',async r=>{
    webAccess(r)
    return db.tx(({state})=>editPolicy(state,r.body,publicDebug(r)?'测试中台':'管理员'))
  })
  api.post('/api/policies/preview',async r=>{
    webAccess(r)
    const {taskId,orderId,write,draft}=z.strictObject({
      taskId:clean.optional(),orderId:clean.optional(),write:z.boolean(),draft:clean.optional(),
    }).parse(r.body)
    const state=structuredClone(db.data.state)
    const order=orderId?state.orders.find(o=>o.id===orderId):undefined
    if(orderId && !order) throw Error('执行单不存在')
    const task=order?.task??state.tasks.find(t=>t.id===taskId)
    const row=draft && state.policies?.find(v=>v.id===draft)
    if(draft && !row) throw Error('规范不存在')
    if(row && row.status==='draft') editPolicy(state,{op:'publish',id:row.id,revision:row.revision},'预览')
    return {
      affected:row?state.tasks.filter(t=>applies(row.scope,t)).map(t=>t.id):[],
      orders:row?state.orders.filter(o=>!o.policy && applies(row.scope,o.task,o.id)).map(o=>o.id):[],
      snapshot:order?.policy??(task?composePolicy(state,task,order?.write??write,order?.id):undefined),
    }
  })
  // 历史小红书手册保留不可变的版本引用，新规范使用 policies。
  const runbookIdent = z.string().trim().min(1).max(80)
  const runbookEdit = z.strictObject({
    expectedUpdatedAt: z.number().optional(),
    title: z.string().trim().min(1).max(120).optional(),
    content: runbookContentSchema.optional(),
    note: z.string().trim().max(500).optional(),
  })
  function runbookRow(s: State, id: string): Runbook {
    return (s.runbooks || []).find((row) => row.id === id) || fail('操作手册不存在', 404)
  }
  api.get('/api/runbooks', async (r) => {
    webAccess(r)
    const { kind } = z.object({ kind: z.enum(runbookKinds).optional() }).parse(r.query)
    return (db.data.state.runbooks || [])
      .filter((row) => !kind || row.kind === kind)
      .slice()
      .sort((a, b) => (b.publishedAt || b.createdAt) - (a.publishedAt || a.createdAt))
  })
  api.get('/api/runbooks/:id', async (r) => {
    webAccess(r)
    return runbookRow(db.data.state, runbookIdent.parse((r.params as { id: string }).id))
  })
  api.post('/api/runbooks', async (r) => {
    webAccess(r)
    const input = z
      .strictObject({
        kind: z.enum(runbookKinds).default('xhs_leads'),
        title: z.string().trim().min(1).max(120).optional(),
        content: runbookContentSchema.optional(),
        copyFrom: runbookIdent.optional(),
        note: z.string().trim().max(500).optional(),
      })
      .parse(r.body ?? {})
    return db.tx(({ state }) => {
      const now = Date.now()
      const source = input.copyFrom ? runbookRow(state, input.copyFrom) : undefined
      const kind: RunbookKind = source?.kind || input.kind
      const content = parseRunbookContent(input.content ?? source?.content ?? defaultUnifiedRunbookContent())
      const row: Runbook = {
        id: crypto.randomUUID(),
        kind,
        version: 0,
        status: 'draft',
        sha256: runbookSha(content),
        title: input.title || source?.title || DEFAULT_RUNBOOK_TITLE,
        content,
        ...(input.note !== undefined ? { note: input.note } : {}),
        createdAt: now,
        updatedAt: now,
        createdBy: 'web',
        ...(source ? { basedOn: source.id } : {}),
      }
      ;(state.runbooks ??= []).unshift(row)
      return structuredClone(row)
    })
  })
  api.put('/api/runbooks/:id', async (r) => {
    webAccess(r)
    const id = runbookIdent.parse((r.params as { id: string }).id)
    const input = runbookEdit.parse(r.body ?? {})
    if (!['title', 'content', 'note'].some((key) => key in input)) fail('请提供要保存的标题、内容或备注')
    return db.tx(({ state }) => {
      const row = runbookRow(state, id)
      if (row.status !== 'draft') fail('已发布或已归档的手册不可修改，请复制为新草稿', 409)
      if (input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== (row.updatedAt ?? row.createdAt))
        fail('草稿已被其他编辑更新，请刷新后再保存', 409)
      if (input.title !== undefined) row.title = input.title
      if (input.note !== undefined) row.note = input.note
      if (input.content !== undefined) {
        row.content = parseRunbookContent(input.content)
        row.sha256 = runbookSha(row.content)
      }
      row.updatedAt = Date.now()
      return structuredClone(row)
    })
  })
  api.post('/api/runbooks/:id/publish', async (r) => {
    webAccess(r)
    const id = runbookIdent.parse((r.params as { id: string }).id)
    const input = z
      .strictObject({ expectedUpdatedAt: z.number().optional(), note: z.string().trim().max(500).optional() })
      .parse(r.body ?? {})
    return db.tx(({ state }) => {
      const row = runbookRow(state, id)
      if (row.status !== 'draft') fail('只有草稿可以发布；已发布版本不可变，请复制为新草稿后再发布', 409)
      if (input.expectedUpdatedAt !== undefined && input.expectedUpdatedAt !== (row.updatedAt ?? row.createdAt))
        fail('草稿已被其他编辑更新，请刷新后再发布', 409)
      const content = parseRunbookContent(row.content)
      const now = Date.now()
      row.content = content
      row.sha256 = runbookSha(content)
      row.version = nextRunbookVersion(state, row.kind)
      row.status = 'published'
      row.publishedAt = now
      row.updatedAt = now
      row.publishedBy = 'web'
      if (input.note !== undefined) row.note = input.note
      return structuredClone(row)
    })
  })
  api.post('/api/runbooks/:id/archive', async (r) => {
    webAccess(r)
    const id = runbookIdent.parse((r.params as { id: string }).id)
    return db.tx(({ state }) => {
      const row = runbookRow(state, id)
      if (row.status !== 'archived') {
        row.status = 'archived'
        row.updatedAt = Date.now()
      }
      return structuredClone(row)
    })
  })
  api.post('/api/runbooks/:id/duplicate', async (r) => {
    webAccess(r)
    const id = runbookIdent.parse((r.params as { id: string }).id)
    return db.tx(({ state }) => {
      const source = runbookRow(state, id)
      const now = Date.now()
      const content = parseRunbookContent(source.content)
      const row: Runbook = {
        id: crypto.randomUUID(),
        kind: source.kind,
        version: 0,
        status: 'draft',
        sha256: runbookSha(content),
        title: source.title,
        content,
        createdAt: now,
        updatedAt: now,
        createdBy: 'web',
        basedOn: source.id,
      }
      ;(state.runbooks ??= []).unshift(row)
      return structuredClone(row)
    })
  })
  api.post('/api/releases', { bodyLimit: 16 * 1024 * 1024 }, async (r) => {
    const management = publicDebug(r) ? db.data.debugManagement : db.data.management
    if (!management || !same(management, tokenHash(r, bearer(r)))) fail('管理密钥无效', 401)
    const box = z.object({ payload: z.string(), signature: z.string() }).parse(r.body)
    const version = z.string().regex(versionPattern).parse(JSON.parse(box.payload).version)
    if (version.endsWith('-wintest')) fail('Windows 测试版仅通过整包安装')
    unpack(box, version)
    if (existsSync(componentFile(version + '.json'))) fail('版本号已使用，请发布新版本', 409)
    atomic(join(uploaded, version + '.json'), box)
    db.tx((t) => releases(t.state))
    return { version, active: false }
  })
  function register(s: State, p: { id: string; name: string; os: string }) {
    s.devices.push({
      id: p.id,
      name: p.name,
      os: p.os,
      group: '',
      paused: false,
      lastSeen: 0,
      version: '—',
      autoUpdate: true,
      component: s.components.find((c) => c.active)?.version || '',
      env: {},
      bots: [],
      profiles: [],
    })
  }
  function mutate(b: unknown, k?: string) {
    return db.tx((t) => {
      const input = z.looseObject({ op: clean }).parse(b)
      if (k) {
        const key = hash(k),
          seen = t.seen[key]
        if (seen) return typeof seen === 'number' ? t.state : { ...t.state, orderIds: seen.orderIds }
        t.seen[key] = Date.now()
      }
      const s = t.state
      if (['approve', 'reject'].includes(input.op)) {
        const p = s.pending.find((p) => p.id === input.id) || fail('此请求已过期')
        const pair = Object.values(t.pairs).find((x) => x.id === p.id) || fail('请重新申请')
        s.pending = s.pending.filter((x) => x.id !== p.id)
        if (input.op === 'approve') {
          pair.approved = true
          register(s, p)
        } else pair.expires = 0
      } else if (input.op === 'diagnose') {
        diagnose(s, b, !!debugOrigin)
      } else if (input.op === 'sync') {
        const target = z.enum(['飞书', '腾讯文档', '']).parse(input.target)
        if (target) {
          const u = new URL(z.url().parse(input.url))
          if (
            u.protocol !== 'https:' ||
            u.port ||
            u.username ||
            u.password ||
            !(target === '飞书' ? /(^|\.)feishu\.cn$/ : /(^|\.)docs\.qq\.com$/).test(u.hostname)
          )
            fail('请使用对应平台的 HTTPS 自动化 Webhook 地址')
          t.sink = u.href
        } else delete t.sink
        s.syncTarget = target
      } else if (input.op === 'retrySync') {
        if (!t.sink) fail('请先设置同步地址')
        for (const l of s.leads) if (l.sync === 'failed' && (!input.id || l.id === input.id)) l.sync = 'pending'
      } else {
        const created = command(s, b)
        if (created.length) {
          const orderIds = created.map((order) => order.id)
          if (k) t.seen[hash(k)] = { at: Date.now(), orderIds }
          return { ...s, orderIds }
        }
        if (input.op === 'task') {
          const task = s.tasks.find((x) => x.id === (input.task as any)?.id) || s.tasks[0]
          ;(t.versions[task.id] ??= []).unshift(structuredClone(task))
        }
      }
      return s
    })
  }
  api.get('/api/tasks/:id/versions', async (r) => {
    webAccess(r)
    return db.data.versions[(r.params as any).id] || []
  })
  api.post('/api/command', async (r) => {
    webAccess(r)
    return webState(r, mutate(r.body, r.headers['idempotency-key']?.toString()))
  })
  api.post('/mcp', async (r, rep) => {
    if (!publicDebug(r) && (!db.data.management || !same(db.data.management, hash(bearer(r)))))
      fail('管理密钥无效', 401)
    const output = rpc(r.body, visible(r, db.data.state), (b) => visible(r, mutate(b, r.headers['idempotency-key']?.toString())))
    if (!output) return rep.code(202).send()
    return output
  })
  api.get('/api/export.csv', async (r, rep) => {
    webAccess(r)
    const csv = (v: string) => '"' + (/^\s*[=+@\-\t\r]/.test(v) ? "'" : '') + v.replaceAll('"', '""') + '"'
    const rows = db.data.state.leads.map((l) =>
      [l.platform, l.nickname, l.text, l.keyword, l.url, new Date(l.found).toISOString(), l.orderId]
        .map(csv)
        .join(','),
    )
    rep.type('text/csv; charset=utf-8').header('Content-Disposition', 'attachment; filename=beacon-leads.csv')
    return '\ufeff平台,昵称,评论,关键词,来源,发现时间,执行单\r\n' + rows.join('\r\n')
  })
  api.post('/api/pair', async (r) => {
    rate(r, 10)
    const { name, os } = z.object({ name: clean, os: clean }).parse(r.body)
    const auto = publicDebug(r) ? { name, os } : undefined
    const token = secret(),
      id = crypto.randomUUID(),
      code = auto ? '' : String(randomInt(100000, 1000000)),
      expires = Date.now() + 600000
    db.tx((t) => {
      if (!auto) t.state.pending.unshift({ name, os, code, id, expires })
      t.pairs[tokenHash(r, token)] = { id, expires, approved: false, auto }
    })
    return { token, id, code, expires }
  })
  api.post('/api/pair/status', async (r) => {
    const key = tokenHash(r, bearer(r))
    if (deviceId(r)) return { approved: true }
    const p = db.data.pairs[key]
    if (!p || p.expires <= Date.now()) fail('申请已失效，请重新连接', 410)
    if (!p.approved && !p.auto) return { approved: false }
    db.tx((t) => {
      if (p.auto) register(t.state, { id: p.id, ...p.auto })
      t.credentials[key] = p.id
      delete t.pairs[key]
    })
    return { approved: true }
  })
  const checks = profileChecks()
  api.post('/api/profile-check', async (r) => {
    rate(r, 60)
    return checks.submit(r.body, opts.origin || r.protocol + '://' + r.headers.host, db.data.state.devices)
  })
  api.post('/api/device/poll', async (r) => {
    const id = device(r),
      env = environment.parse(r.body)
    const { accept, known } = z
      .object({ accept: z.boolean(), known: z.array(clean).transform(ids => new Set(ids)).optional() })
      .parse(r.body)
    return db.tx(({ state: s }) => {
      const d = s.devices.find((x) => x.id === id)!
      const changed = d.version !== env.version || !d.canDiagnose
      Object.assign(d, {
        canDiagnose: env.canDiagnose,
        canWorkspace: env.canWorkspace,
        canDeliver: env.canDeliver === true,
        taskProtocol: env.taskProtocol,
        canReportTenders: !!(env.canReportTenders && env.canDeliver && env.canWorkspace),
        canReportUnlimitedTenders: !!(env.canReportUnlimitedTenders && env.canReportTenders && env.canDeliver && env.canWorkspace),
        canReportTenderStages: !!(env.canReportTenderStages && env.canReportUnlimitedTenders),
        folderAgent: env.folderAgent,
        windowsTest: !!(debugOrigin && env.os === 'Windows' && env.windowsTest && env.version === env.component &&
          s.components.some(c => c.windowsTest && c.version === env.version)),
        dshAgent: env.dshAgent,
        tenderAccess: env.canCollectTenders && env.dshAgent && env.canWorkspace ? env.tenderAccess : undefined,
        dshModels: env.dshAgent && env.dshModels ? [...new Set(env.dshModels)] : undefined,
        dshDefault: env.dshAgent && env.dshDefault && env.dshModels?.includes(env.dshDefault) ? env.dshDefault : undefined,
        runbookSchema: env.runbookSchema,
        canCheckXhs: env.canCheckXhs,
        env: env.env,
        bots: env.bots,
        workbuddy: env.workbuddy,
        version: env.version,
        profiles: env.profiles,
        liepinProfiles: env.liepinProfiles?.map(row =>
          env.profiles.includes(row.profile) ? row : { ...row, status: 'unavailable' }),
        profileNames: env.profileNames
          ? Object.fromEntries(Object.entries(env.profileNames).filter(([id]) => env.profiles.includes(id)))
          : undefined,
        lastSeen: Date.now(),
      })
      if (d.autoUpdate) d.component = env.component
      // 领取响应可能在传输中丢失。只向原设备补发同一批次，避免重复派单。
      const recovery =
        known &&
        s.orders.find(
          (o) => o.status === 'running' && o.deviceId === id &&
            (!o.attempts.at(-1)?.manual || (o.task.kind==='tender_research' && !externalTender(o.task) &&
              o.attempts.at(-1)?.receipts?.length===0)) && !known.has(o.attempts.at(-1)!.id),
        )
      const diagnostic = diagnosticPoll(
        s,
        d,
        !!debugOrigin,
        changed,
        !!env.diagnosticReady && !recovery && !env.profileBusy,
        env.diagnosticReceipt,
      )
      const profilePermit = checks.poll(d, !!env.diagnosticReady && !env.profileBusy && !diagnostic && !recovery, env.profileReceipt)
      // 授权撤销后，丢失的领取响应不能把任务资料再次交给已经关闭自动研判的电脑。
      if (recovery?.task.kind === 'tender_research' && !externalTender(recovery.task) && !d.tenderAccess?.projects.includes(recovery.project.id)) {
        const a = recovery.attempts.at(-1)!
        recovery.status = a.status = 'failed'
        recovery.message = '研判授权或模型不可用，请在客户端核对后重试'
        a.end = Date.now()
        recovery.control = undefined
      }
      const receive = accept || (s.deliveryOnly && env.acceptTenders && d.canReportTenders)
      const order = recovery
        ? forDevice(s, recovery, d)
        : (receive && (!s.deliveryOnly || d.canDeliver) && !diagnostic && !profilePermit && !env.profileBusy
          ? claim(s, id, Date.now(), !accept) : undefined)
      const controls = s.orders
        .filter((o) => o.deviceId === id && o.control)
        .map((o) => ({ id: o.id, action: o.control }))
      return {
        order,
        tenderProjects: env.canCollectTenders ? s.projects.map(({ id, name }) => ({ id, name })) : undefined,
        clearedDeliveries: s.clearedDeliveries?.[id],
        delivered: s.orders.filter(o => {
          const a = o.attempts.at(-1)
          return o.deviceId === id && a?.deliveryOnly && ((o.status === 'waiting' && !a.manual) ||
            (o.status === 'running' && !known?.has(a.id) && (a.receipts?.length===0 || a.manual?.phase === 'claimed' ||
              (externalTender(o.task) && a.logs.at(-1)?.phase === 'claimed'))))
        }).map(o => o.attempts.at(-1)!.id),
        // 续领编号仅供显示和人工领取，不进入自动派单队列。
        continuations: s.deliveryOnly ? s.orders.flatMap(o => {
          if (o.deviceId !== id) return []
          const next = nextManualAttempt(o, s.now)
          if (next) return [{ previous: o.attempts.at(-1)!.id, next }]
          // 续领响应丢失时，原对话仍能用同一编号取回未启动的轮次。
          const prev = o.attempts.at(-2), current = o.attempts.at(-1)
          return o.status === 'running' && (current?.manual?.phase === 'claimed' || current?.receipts?.length===0) &&
            prev && prev.manual?.nextAttempt === current.id ? [{ previous: prev.id, next: current.id }] : []
        }) : [],
        deliveryOnly: s.deliveryOnly,
        profilePermit,
        diagnostic,
        publicDebug: !!debugOrigin,
        controls,
        now: Date.now(),
        name: d.name,
        paused: d.paused,
        autoUpdate: d.autoUpdate,
        version: d.windowsTest ? d.version : d.autoUpdate ? s.components.find((c) => c.active)?.version : d.component,
      }
    })
  })
  api.post('/api/device/task/status', async r => taskStatus(db.data.state,device(r),r.body))
  api.post('/api/device/task/history', async r => taskHistory(db.data.state,device(r),r.body))
  api.post('/api/device/task/lookup', async r => lookupIntent(db.data.state,device(r),r.body))
  api.post('/api/device/task/intent', async r => {
    const id=device(r)
    return db.tx(({state})=>taskIntent(state,id,r.body))
  })
  api.post('/api/device/task/report', async r => {
    const id=device(r)
    return db.tx(({state},archive)=>{
      const {result,reports}=reportTask(state,id,r.body)
      archive(reports)
      return result
    })
  })
  api.post('/api/device/task/claim', async r => {
    const id=device(r)
    const input=z.object({id:clean,protocol:z.literal(2)}).parse(r.body)
    return db.tx(({ state }) => {
      if (!state.orders.some(o=>o.id===input.id && o.protocol===2)) throw Error('请核对任务协议')
      return manualClaim(state,id,r.body)
    })
  })
  api.post('/api/device/manual/claim', async r => {
    const id = device(r)
    return db.tx(({ state }) => {
      if (state.orders.some(o=>o.id===(r.body as {id:string}).id && o.protocol===2)) throw Error('请升级到统一任务协议')
      return manualClaim(state, id, r.body)
    })
  })
  api.post('/api/device/manual/status', async r => manualPermit(db.data.state, device(r), r.body))
  api.post('/api/device/manual/report', async r => {
    const id = device(r)
    return db.tx(({ state }, archive) => {
      archive(manualReport(state, id, r.body))
      const o = state.orders.find(o => o.id === (r.body as { id: string }).id)!
      return { ok: true, phase: o.attempts.at(-1)?.manual?.phase, status: o.status, nextAttempt: nextManualAttempt(o, state.now),
        tenderStats: externalTender(o.task) ? o.stats : undefined }
    })
  })
  api.post('/api/device/report', async (r) => {
    const id = device(r)
    db.tx(({ state }) => report(state, id, r.body))
    return { ok: true }
  })
  // 本机员工可以请求所属设备明确绑定的只读工作，决定权和调度仍在中台。
  const assigned = (s: State, id: string) => {
    const d = s.devices.find((x) => x.id === id)!
    return s.tasks.flatMap((t) => {
      const p = s.projects.find((x) => x.id === t.projectId)
      if (!p || isCommentTask(t.kind) || t.kind === 'tender_research' || !hasExecutor(d, t)) return []
      try {
        const accountIds = taskAccounts(p, t)
          .filter((a) => a.deviceId === id && d.profiles.includes(a.profile))
          .map((a) => a.account)
        return accountIds.length ? [{ id: t.id, name: t.name, kind: t.kind, bot: t.bot, mode: t.mode, accountIds }] : []
      } catch {
        // 已解除绑定的旧任务必须先在中台更正，不能影响其他可领取的任务。
        return []
      }
    })
  }
  api.get('/api/device/tasks', async (r) => assigned(db.data.state, device(r)))
  api.post('/api/device/request', async (r) => {
    const id = device(r),
      { taskId, accountIds } = z.object({ taskId: clean, accountIds: accountSelection.optional() }).parse(r.body)
    if (db.data.state.deliveryOnly) fail('当前仅接受中台下发，请在中台安排任务', 403)
    rate(r, 30)
    return db.tx(({ state }) => {
      const task = assigned(state, id).find((t) => t.id === taskId) || fail('任务未绑定本机', 403)
      if (!accountIds && task.accountIds.length > 1) fail('请选择本机执行账号或全选')
      const ids = Array.isArray(accountIds) ? accountIds : task.accountIds
      if (new Set(ids).size !== ids.length) fail('不能重复选择账号')
      if (ids.some((a) => !task.accountIds.includes(a))) fail('该任务账号未绑定本机', 403)
      const open = state.orders.filter(
        (o) => o.task.id === taskId && o.deviceId === id && !o.write && ['queued', 'running'].includes(o.status),
      )
      const pending = ids.filter((a) => !open.some((o) => o.account.account === a))
      if (pending.length) {
        open.push(...command(state, { op: 'run', deviceId: id, taskId, accountIds: pending, write: false }))
      }
      const orders = ids.map((a) => {
        const o = open.find((x) => x.account.account === a)!
        return { id: o.id, status: o.status, account: a }
      })
      return { id: orders[0].id, status: orders[0].status, orders }
    })
  })
  api.get('/api/components/:version', async (r, rep) => {
    device(r)
    const { version } = z.object({ version: clean.regex(/^[a-zA-Z0-9_.-]+$/) }).parse(r.params)
    if (!db.data.state.components.some((c) => !c.windowsTest && c.version === version)) fail('没有此版本', 404)
    return rep.type('application/json').send(readFileSync(componentFile(version + '.json')))
  })
  let sending = false
  async function sync() {
    if (sending || !db.data.sink) return
    const lead = db.data.state.leads.findLast((l) => l.sync === 'pending')
    if (!lead) return
    sending = true
    let ok = false
    try {
      const res = await fetch(db.data.sink, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': lead.id },
        body: JSON.stringify(lead),
      })
      const info = (await res.json()) as { code?: number; errcode?: number; success?: boolean }
      ok = res.ok && (info.code === 0 || info.errcode === 0 || info.success === true)
    } catch {
    } finally {
      sending = false
      db.tx(({ state }) => {
        const l = state.leads.find((x) => x.id === lead.id)
        if (l) l.sync = ok ? 'synced' : 'failed'
      })
    }
  }
  let scanning: Promise<void> | undefined
  const shutdown = new AbortController()
  const timer = setInterval(() => {
    db.tx(() => {})
    if (!scanning) scanning = scanNext(db, shutdown.signal)
      .catch(() => console.error('公告检索未完成，请检查数据库状态'))
      .finally(() => { scanning = undefined })
    void sync()
    for (const [key, expiry] of sessions) if (expiry < Date.now()) sessions.delete(key)
    for (const [k, v] of limits) if (v.at(-1)! < Date.now() - 60000) limits.delete(k)
  }, 5000).unref()
  api.addHook('onClose', async () => {
    clearInterval(timer)
    shutdown.abort()
    await scanning
    db.close()
  })
  return api
}
