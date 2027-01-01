import { usePolicyPreview } from './policy-preview'
import { DailyFields, dailySelection } from './daily-settings'
import { taskAccounts } from '../../packages/core/accounts'
import { useState, type FormEvent, type ReactNode } from 'react'
import { templates, type Project, type Task } from '../../packages/core/model'
import { allTenderKinds, collectionFields, periods, provinces, tenderKinds, tenderResultFields, type TenderKind } from '../../packages/core/tenders'
import { ProvinceOptions } from './tenders'
import { Empty, Field, go, Sheet, splitList, Submit, useApp } from './ui'

export function tenderSummary(t: Task) {
  const p = t.params
  const stages = p.stages as TenderKind[] | undefined
  return [t.mode === 'external' ? (p.maxReports ? '外部 Agent · 最多 ' + p.maxReports + ' 条' : '外部 Agent · 不定额') : 'DSH 自动研判', p.sector === '01' ? '工程建设' : p.sector === '02' ? '政府采购' : '', provinces[String(p.province)] || '全国',
    stages ? stages.length === allTenderKinds.length ? '全部阶段' : stages.map(k => tenderKinds[k]).join('、') :
      p.stage === 'award' ? '中标结果' : p.stage === 'notice' ? '采购公告' : '采购与中标',
    p.industry, (p.keywords as string[]).join('、'), periods[p.period as keyof typeof periods],
    t.mode !== 'external' && '每轮最多 ' + t.limit + ' 份'].filter(Boolean).join(' · ')
}

export function TenderFields({ stage, stages, extraFields }: { stage: string; stages?: TenderKind[]; extraFields?: string[] }) {
  if (stages) {
    const { required, optional, extraFields: extra } = collectionFields(stages, extraFields)
    return <section className="tender-fields" aria-label="线索回传字段">
      <h3>采集回报模板</h3>
      <dl>
        <dt>每条必填</dt><dd>{required.title}</dd>
        <dt>来源与项目</dt><dd>公告类型、原文链接、来源平台、发布日期、项目名称与编号、标包、地区</dd>
        <dt>单位与人员</dt><dd>{['采购方', '代理机构', optional.candidates, optional.supplier && '正式中标方',
          '其他参与单位', '公开工作联系人及渠道'].filter(Boolean).join('、')}</dd>
        <dt>公告内容</dt><dd>{['金额', '采购内容', '预计时间或工期', optional.deadline && '响应截止时间', '资格要求', '摘要', '附件链接'].filter(Boolean).join('、')}</dd>
        {!!extra.length && <><dt>补充字段</dt><dd>{extra.join('、')}</dd></>}
      </dl>
      <small>一份公告有多个标包时分条回报。缺项可留空，重复发现保留原始记录。仅限公开信息，请勿提交私人联系方式。</small>
    </section>
  }
  const { required, requiredForAward, optional } = tenderResultFields(stage)
  return <section className="tender-fields" aria-label="线索回传字段">
    <h3>线索回传字段</h3>
    <dl>
      <dt>每条必填</dt><dd>{Object.values(required).join('、')}</dd>
      {requiredForAward && <><dt>中标另填</dt><dd>{requiredForAward.supplier}</dd></>}
      <dt>按需补充</dt><dd>{[optional.lot, optional.amount, optional.deadline && '投标截止时间',
        optional.buyerInfo, optional.supplierInfo, optional.opportunity, optional.nextStep, optional.channel].filter(Boolean).join('、')}</dd>
    </dl>
  </section>
}

export function TenderTaskForm({ project, original, selectors, close }: {
  project?: Project; original?: Task; selectors: ReactNode; close: () => void
}) {
  const { s, scope, projectId, edit, command, notify } = useApp()
  const [daily,setDaily]=useState(original?.daily)
  const accounts=project?taskAccounts(project,{kind:'tender_research'}):[]
  const preview=usePolicyPreview("tender_research",project?.id||"",original)
  const p = original?.params || {}
  const external = !original || original.mode === 'external'
  const [stage, setStage] = useState(String(p.stage || 'all'))
  const [multi, setMulti] = useState(!original || !!p.stages)
  const [stages, setStages] = useState<TenderKind[]>(() => p.stages as TenderKind[] ||
    (!original ? allTenderKinds : stage === 'all' ? ['notice', 'award'] : [stage as TenderKind]))
  const [fields, setFields] = useState(((p.extraFields as string[]) || []).join('、'))
  const extraFields = [...new Set(splitList(fields))]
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
    if (!keywords.length && !value('industry') && !value('requirements'))
      return notify(external ? '请填写行业、关键词或收集需求' : '至少填写一个关键词或行业')
    if (keywords.some(k => k.length > 120)) return notify('每个关键词不超过 120 字')
    if (keywords.length > (external ? 200 : 8)) return notify(external ? '最多填写 200 个关键词' : '最多填写 8 个关键词')
    if (external && multi && !stages.length) return notify('请至少选择一个采集阶段')
    if (extraFields.length > 20 || extraFields.some(f => f.length > 40)) return notify('最多 20 个补充字段，每个不超过 40 字')
    const params = { sector: value('sector'), province: value('province'), industry: value('industry'),
      ...(external && multi ? { stages, extraFields } : { stage }), period: value('period'), keywords,
      ...(external ? { requirements: value('requirements'), ...(value('maxReports') && { maxReports: Number(value('maxReports')) }) } : { pages: Number(value('pages')) }) }
    const targets=dailySelection(daily,accounts,'tender_research')
    if(targets?.enabled && !targets.accountTargets.length) return notify('请勾选每日目标。')
    const task={policyIds:preview.ids,daily:targets,
      id: original?.id || '', version: original?.version, projectId: project.id, name: value('name'),
      kind: 'tender_research', mode: external ? 'external' : 'dsh', params, ...(!external && { limit: Number(value('limit')) }),
    }
    if(await preview.request(event,task)) return
    const result=await command({op:'task',task,previewHash:preview.hash}, '已在「' + project.name + '」保存招投标线索收集任务')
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
        <div className="cols">{selectors}</div>
        {!project ? <Empty action={!s.projects.length && <button type="button" className="btn"
          onClick={() => edit({ type: 'project' })}>新建项目</button>}>请选择客户项目</Empty> :
          <div className="stack" key={project.id}>
            {external ? <div className="banner info"><b>外部 Agent 自主采集 · 可选回传上限</b>
              <div>Agent 领取后按模板回报公开信息，线索归入「{project.name}」。保存任务不会派单。</div>
            </div> : <small>旧版 DSH 自动研判任务。若要改由其他 Agent 采集，请新建任务。</small>}
            <Field label="任务名称"><input name="name" required maxLength={120}
              defaultValue={original?.name || suggested} /></Field>
            <DailyFields daily={daily} change={setDaily} accounts={accounts} kind="tender_research"/>
            <div className="cols">
              <Field label="业务类型"><select name="sector" defaultValue={String(p.sector ?? (external ? '' : '02'))}>
                {external && <option value="">不限</option>}
                <option value="02">政府采购</option><option value="01">工程建设</option>
              </select></Field>
              {(!external || !multi) && <Field label="公告阶段"><select name="stage" value={stage} onChange={e => setStage(e.target.value)}>
                <option value="all">采购公告和中标结果</option>
                <option value="notice">仅采购 / 招标公告</option><option value="award">仅中标 / 成交结果</option>
              </select></Field>}
              <Field label="地区"><select name="province" defaultValue={String(p.province ?? project.tenderProvince ?? '')}>
                <ProvinceOptions />
              </select></Field>
              <Field label="行业"><input name="industry" maxLength={60} placeholder="如 教育" defaultValue={String(p.industry ?? project.tenderIndustry ?? '')} /></Field>
              <Field label="关键词" hint={external ? '' : '最多 8 个，用逗号分隔。'}>
                <input name="keywords" defaultValue={((p.keywords as string[]) || project.keywords).join('、')} placeholder="智慧教室、录播" />
              </Field>
              <Field label="公告发布时间"><select name="period" defaultValue={String(p.period ?? (external ? '' : '03'))}>
                {external && <option value="">不限</option>}
                {Object.entries(periods).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
              </select></Field>
            </div>
            {external ? <>
              {multi ? <fieldset className="tender-stages">
                <legend>采集阶段</legend>
                <div className="bar">
                  <small>{stages.length === allTenderKinds.length ? '全部阶段' : '已选 ' + stages.length + ' 个阶段'}</small>
                  <div className="tools">
                    <button className="link" type="button" onClick={() => setStages(allTenderKinds)}>全选</button>
                    <button className="link" type="button" onClick={() => setStages(['award'])}>仅中标结果</button>
                    <button className="link" type="button" onClick={() => setStages([])}>清空</button>
                  </div>
                </div>
                <div className="tender-checks">{allTenderKinds.map(k =>
                  <label className="check" key={k}><input type="checkbox" checked={stages.includes(k)}
                    onChange={() => setStages(prev => allTenderKinds.filter(v => v === k ? !prev.includes(k) : prev.includes(v)))} />
                    {tenderKinds[k]}</label>)}</div>
                <small>多阶段采集需要支持新版模板的 Windows 测试客户端。中标结果可独立收集。</small>
              </fieldset> : <div className="bar">
                <small>此任务沿用旧表单，已下发的执行单保持不变。</small>
                <button className="btn" type="button" onClick={() => {
                  setStages(stage === 'all' ? ['notice', 'award'] : [stage as TenderKind])
                  setMulti(true)
                }}>改用多阶段采集</button>
              </div>}
              <Field label="每单回传上限" hint="可选，按标包累计，含重复线索。留空不限。">
                <input name="maxReports" type="number" min={1} max={500} defaultValue={String(p.maxReports || '')} />
              </Field>
              <Field label="收集需求" hint="行业、关键词、收集需求至少填一项。多个关键词用逗号分隔。">
                <textarea name="requirements" rows={3} maxLength={1600} defaultValue={String(p.requirements || '')}
                  placeholder="例如，收集包含护栏的公路工程，按标段记录工程量和参与单位。缺少中标方时保留原文链接。" />
              </Field>
              {multi && <Field label="补充采集字段" hint="可选，用逗号分隔。Agent 会按字段记录原文披露的信息。">
                <input value={fields} onChange={e => setFields(e.target.value)} placeholder="例如，护栏长度、材质、防腐工艺" />
              </Field>}
              <TenderFields stage={stage} stages={multi ? stages : undefined} extraFields={extraFields} />
              <small>Agent 可分批回传，没有新线索也可完成。首次收单后，在客户端复制本任务 MCP 配置供 Agent 查单。</small>
            </> : <>
              <div className="cols">
                <Field label="每个词检索页数"><select name="pages" defaultValue={Number(p.pages || 1)}>
                  {[1, 2, 3].map(n => <option value={n} key={n}>{n} 页</option>)}
                </select></Field>
                <Field label="每轮最多研判公告数" hint="1 至 20 份。">
                  <input name="limit" type="number" required min={1} max={20} defaultValue={original?.limit || 5} />
                </Field>
              </div>
              <div className="banner info">中台定期查询全国公共资源交易平台，指定电脑上的 DSH 自动研判。</div>
            </>}
            {!original && <label className="check"><input type="checkbox" name="schedule" defaultChecked />保存后设置执行计划</label>}
          </div>}
      </div>
      {project&&<div className="pad">{preview.fields}</div>}
      <Submit cancel={close} disabled={!project}>保存任务</Submit>
    </form>
  </Sheet>
}
