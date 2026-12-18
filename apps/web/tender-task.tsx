import type { FormEvent, ReactNode } from 'react'
import { templates, type Project, type Task } from '../../packages/core/model'
import { periods, provinces } from '../../packages/core/tenders'
import { ProvinceOptions } from './tenders'
import { Empty, Field, go, Sheet, splitList, Submit, useApp } from './ui'

export function tenderSummary(t: Task) {
  const p = t.params
  return [t.mode === 'external' ? '外部 Agent' : 'DSH 自动研判', p.sector === '01' ? '工程建设' : '政府采购', provinces[String(p.province)] || '全国',
    p.stage === 'award' ? '中标结果' : p.stage === 'notice' ? '采购公告' : '采购与中标',
    p.industry, (p.keywords as string[]).join('、'), '每轮最多 ' + t.limit + ' 份'].filter(Boolean).join(' · ')
}

export function TenderTaskForm({ project, original, selectors, close }: {
  project?: Project; original?: Task; selectors: ReactNode; close: () => void
}) {
  const { s, scope, projectId, edit, command, notify } = useApp()
  const p = original?.params || {}
  const external = !original || original.mode === 'external'
  const names = new Set(s.tasks.filter(t => t.projectId === project?.id).map(t => t.name))
  const base = templates.tender_research.name
  let suggested: string = base
  for (let n = 2; names.has(suggested); n++) suggested = base + ' ' + n
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!project) return
    const data = new FormData(event.currentTarget)
    const value = (name: string) => String(data.get(name) || '').trim()
    const keywords = [...new Set(splitList(value('keywords')))]
    if (!keywords.length && !value('industry')) return notify('至少填写一个关键词或行业')
    if (keywords.length > 8 || keywords.some(k => k.length > 120)) return notify('最多 8 个关键词，每个不超过 120 字')
    const params = { sector: value('sector'), province: value('province'), industry: value('industry'),
      stage: value('stage'), period: value('period'), keywords, pages: Number(value('pages')) }
    const result = await command({ op: 'task', task: {
      id: original?.id || '', version: original?.version, projectId: project.id, name: value('name'),
      kind: 'tender_research', mode: external ? 'external' : 'dsh', limit: Number(value('limit')), params,
    } }, '已在「' + project.name + '」保存招投标线索收集任务')
    if (!result) return
    if (projectId && projectId !== project.id) scope(project.id)
    close()
    const saved = result.tasks.find(t => t.kind === 'tender_research' && t.projectId === project.id && !s.tasks.some(prev => prev.id === t.id))
    if (data.get('schedule') && saved) edit({ type: 'plan', taskId: saved.id })
    else go('projects', project.id, 'overview')
  }
  return <Sheet title={original ? '编辑任务' : '新建任务'} close={close}>
    <form onSubmit={save}>
      <div className="pad stack">
        {selectors}
        {!project ? <Empty action={!s.projects.length && <button type="button" className="btn"
          onClick={() => edit({ type: 'project' })}>新建项目</button>}>请选择客户项目</Empty> :
          <div className="stack" key={project.id}>
            {external ? <div className="banner info"><b>外部 Agent 采集</b>
              <div>Agent 根据「{project.name}」的业务背景和下方条件自行搜索公告，核实采购方和中标方。Beacon 负责排期、展示进度和接收线索。</div>
            </div> : <small>旧版 DSH 自动研判任务。若要改由其他 Agent 采集，请新建任务。</small>}
            <Field label="任务名称"><input name="name" required maxLength={120}
              defaultValue={original?.name || suggested} /></Field>
            <div className="cols">
              <Field label="业务类型"><select name="sector" defaultValue={String(p.sector || '02')}>
                <option value="02">政府采购</option><option value="01">工程建设</option>
              </select></Field>
              <Field label="公告阶段"><select name="stage" defaultValue={String(p.stage || 'all')}>
                <option value="all">采购公告和中标结果</option>
                <option value="notice">仅采购 / 招标公告</option><option value="award">仅中标 / 成交结果</option>
              </select></Field>
              <Field label="地区"><select name="province" defaultValue={String(p.province ?? project.tenderProvince ?? '')}>
                <ProvinceOptions />
              </select></Field>
              <Field label="行业"><input name="industry" maxLength={60} placeholder="如 教育" defaultValue={String(p.industry ?? project.tenderIndustry ?? '')} /></Field>
            </div>
            <Field label="关键词" hint="最多 8 个，用逗号分隔。逐词搜索后按行业筛选。修改只影响本任务。">
              <input name="keywords" defaultValue={((p.keywords as string[]) || project.keywords).join('、')} placeholder="智慧教室、录播" />
            </Field>
            <div className="cols">
              <Field label="公告发布时间"><select name="period" defaultValue={String(p.period || '03')}>
                {Object.entries(periods).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select></Field>
              <Field label="每个词检索页数"><select name="pages" defaultValue={Number(p.pages || 1)}>
                {[1, 2, 3].map(n => <option value={n} key={n}>{n} 页</option>)}
              </select></Field>
            </div>
            <Field label={external ? '每次最多回传公告数' : '每轮最多研判公告数'} hint="1 至 20 份。同一份公告可含多个标包，没有匹配也可完成。">
              <input name="limit" type="number" required min={1} max={20} defaultValue={original?.limit || 5} />
            </Field>
            {external ? <small>收件电脑无需绑定平台账号或配置 DSH。首次收单后，在客户端复制本任务 MCP 配置，供外部 Agent 定期查单。</small> :
              <div className="banner info">中台定期查询全国公共资源交易平台，指定电脑上的 DSH 自动研判。</div>}
            {!original && <label className="check"><input type="checkbox" name="schedule" defaultChecked />保存后设置执行计划</label>}
          </div>}
      </div>
      <Submit cancel={close} disabled={!project}>保存任务</Submit>
    </form>
  </Sheet>
}
