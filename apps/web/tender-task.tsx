import type { FormEvent } from 'react'
import { templates, type Project, type Task } from '../../packages/core/model'
import { periods, provinces } from '../../packages/core/tenders'
import { ProvinceOptions } from './tenders'
import { Empty, Field, go, ProjectSelect, Sheet, splitList, Submit, useApp } from './ui'

export function tenderSummary(t: Task) {
  const p = t.params
  return [p.sector === '01' ? '工程建设' : '政府采购', provinces[String(p.province)] || '全国',
    p.stage === 'award' ? '中标结果' : p.stage === 'notice' ? '采购公告' : '采购与中标',
    p.industry, (p.keywords as string[]).join('、'), '每轮最多 ' + t.limit + ' 份'].filter(Boolean).join(' · ')
}

export function TenderTaskForm({ project, original, pick, close }: {
  project?: Project; original?: Task; pick: (id: string) => void; close: () => void
}) {
  const { s, scope, projectId, edit, command, notify } = useApp()
  const p = original?.params || {}
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!project || project.purpose !== 'tender') return
    const data = new FormData(event.currentTarget)
    const value = (name: string) => String(data.get(name) || '').trim()
    const keywords = [...new Set(splitList(value('keywords')))]
    if (!keywords.length && !value('industry')) return notify('至少填写一个关键词或行业')
    if (keywords.length > 8 || keywords.some(k => k.length > 120)) return notify('最多 8 个关键词，每个不超过 120 字')
    const params = { sector: value('sector'), province: value('province'), industry: value('industry'),
      stage: value('stage'), period: value('period'), keywords, pages: Number(value('pages')) }
    const result = await command({ op: 'task', task: {
      id: original?.id || '', version: original?.version, projectId: project.id, name: value('name'),
      kind: 'tender_research', mode: 'dsh', limit: Number(value('limit')), params,
    } }, '自动搜索任务已保存')
    if (!result) return
    if (projectId && projectId !== project.id) scope(project.id)
    close()
    const saved = result.tasks.find(t => t.projectId === project.id && !s.tasks.some(prev => prev.id === t.id))
    if (data.get('schedule') && saved) edit({ type: 'plan', taskId: saved.id })
    else go('projects', project.id, 'overview')
  }
  return <Sheet title={original ? '编辑自动搜索任务' : '新建自动搜索任务'} close={close}>
    <form onSubmit={save}>
      <div className="pad stack">
        <Field label="所属项目">
          <ProjectSelect value={project?.id || ''} set={pick} required />
        </Field>
        {project?.purpose !== 'tender' ? <Empty action={<button type="button" className="btn"
          onClick={() => edit({ type: 'project' })}>新建项目</button>}>请选择招投标线索项目</Empty> :
          <div className="stack" key={project.id}>
            <Field label="任务名称"><input name="name" required maxLength={120}
              defaultValue={original?.name || templates.tender_research.name} /></Field>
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
            <Field label="关键词" hint="用逗号分隔，最多 8 个。逐词搜索，再按行业筛选。未填关键词时用行业搜索。">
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
            <Field label="每轮最多研判公告数" hint="1 至 20 份，优先最新公告。同一份公告可能包含多个标包。">
              <input name="limit" type="number" required min={1} max={20} defaultValue={original?.limit || 5} />
            </Field>
            <div className="banner info">中台定期查询全国公共资源交易平台。发现新匹配后，指定电脑上的 DSH 核实采购方、正式中标方和合作机会，自动回传项目线索库。</div>
            {!original && <label className="check"><input type="checkbox" name="schedule" defaultChecked />保存后设置执行计划</label>}
          </div>}
      </div>
      <Submit cancel={close} disabled={project?.purpose !== 'tender'}>保存任务</Submit>
    </form>
  </Sheet>
}
