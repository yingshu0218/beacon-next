import { useState } from 'react'
import { analyzeTaskHistory, isolatedHistoryTasks, longTermName } from '../../packages/core/task-analysis'
import { checkArchive } from '../../packages/core/task-governance'
import { dyStages, templates, type State, type Task } from '../../packages/core/model'
import { dailyChannel } from '../../packages/core/daily-goals'
import { channelNames } from './goal-data'
import { Confirm, Empty, useApp } from './ui'
import { accountSummary } from './accounts'

type Group = ReturnType<typeof analyzeTaskHistory>[number]
const reasons = { targetMismatch: '目标有差异', multipleMain: '多个主单', missingMain: '缺少明确主单' }
const versioned = ({ id, version }: Task) => ({ id, version })

function archiveProblem(s: State, t: Task) {
  if (s.tasks.some((x) => x.canonicalTaskId === t.id)) return '仍有任务归属此主模板，请先调整映射'
  try {
    checkArchive(s, t)
    return ''
  } catch (error) {
    return (error as Error).message
  }
}

function OrganizeCard({ tasks, group }: { tasks: Task[]; group?: Group }) {
  const { s, command } = useApp()
  const [mainId, pick] = useState(group?.suggestedMainId)
  const main = tasks.find((t) => t.id === mainId)
  const [name, rename] = useState(main ? longTermName(main.name) : '')
  const rows = tasks.map((t) => ({ t, problem: archiveProblem(s, t) }))
  const available = rows.filter(({ t, problem }) => !problem && t.id !== mainId).map(({ t }) => t.id)
  const [ids, select] = useState<string[]>(() => (group?.confidence === 'high' ? available : []))
  const copies = tasks.filter((t) => ids.includes(t.id) && t.id !== mainId)
  const project = s.projects.find((p) => p.id === tasks[0].projectId)
  const blocked = copies.some((t) => !available.includes(t.id))
  const invalid = !copies.length || blocked || (!!group && (!main || !name.trim()))
  return (
    <section className="box pad stack organize-card">
      {group && (
        <>
          <div className="bar">
            <h3>
              {project?.name} · {templates[tasks[0].kind].name}
            </h3>
            <span className={'plat-chip ' + (group.review ? 'waiting' : 'done')}>
              {group.review ? reasons[group.review] : '高置信'}
            </span>
          </div>
          <small>
            {accountSummary(s.devices, project, tasks[0])} · 同账号和执行配置 · {tasks.length} 个活跃模板
          </small>
          <div className="organize-main">
            <label>
              长期主模板
              <select
                value={mainId ?? ''}
                onChange={(e) => {
                  const t = tasks.find((x) => x.id === e.target.value)
                  pick(t?.id)
                  rename(t ? longTermName(t.name) : '')
                  select([])
                }}
              >
                <option value="">手动指定主模板</option>
                {tasks
                  .filter((t) => !t.canonicalTaskId)
                  .map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                      {t.id === group.suggestedMainId ? '（建议）' : ''}
                    </option>
                  ))}
              </select>
            </label>
            <label>
              归并后的名称
              <input disabled={!main} maxLength={120} value={name} onChange={(e) => rename(e.target.value)} />
            </label>
            {main && (
              <button className="btn" onClick={() => rename(longTermName(main.name))}>
                去掉日期后缀
              </button>
            )}
          </div>
          {!!group.targets.length && (
            <details className="advanced">
              <summary>历史日目标建议 · {group.targets.length} 项，仅供核对</summary>
              {group.targets.map((r, i) => (
                <div key={i}>
                  {r.day} · {r.account} · {channelNames[r.channel]} · {r.orderIds.length} 单 ·
                  {r.review ? '待核定（' + reasons[r.review] + '）' : '建议目标 ' + r.suggestedTarget}
                </div>
              ))}
            </details>
          )}
        </>
      )}
      <div className="bar">
        <button className="link" onClick={() => select(available)}>
          全选可归档项（{available.length}）
        </button>
        <button className="link" onClick={() => select([])}>
          清空选择
        </button>
      </div>
      <div className="organize-list">
        {rows.map(({ t, problem }) => {
          const root = t.id === mainId
          return (
            <label key={t.id}>
              <input
                type="checkbox"
                disabled={root || (!!problem && !ids.includes(t.id))}
                checked={!root && ids.includes(t.id)}
                onChange={(e) => select(e.target.checked ? [...ids, t.id] : ids.filter((id) => id !== t.id))}
              />
              <span>
                <b>{t.name}</b> · v{t.version}
                {!group && (
                  <small>
                    {s.projects.find((p) => p.id === t.projectId)?.name} · {templates[t.kind].name}
                  </small>
                )}
              </span>
              <span>
                {dyStages(t)
                  .map((stage) => channelNames[dailyChannel(stage.kind)] + ' ' + (stage.limit || '不限额'))
                  .join(' / ')}
              </span>
              {root ? <b>保留主模板</b> : problem ? <small className="warn">{problem}</small> : <small>可归档</small>}
            </label>
          )
        })}
      </div>
      <div className="bar">
        <small>已选 {copies.length} 项 · 历史成果和已核定的日目标保留</small>
        <Confirm
          title={group ? '归并并归档副本' : '归档一次性任务'}
          disabled={invalid}
          action={() =>
            command(
              {
                op: 'organizeTasks',
                main: main ? { ...versioned(main), name: name.trim() } : undefined,
                copies: copies.map(versioned),
              },
              group ? '副本已归并并归档' : '一次性任务已归档',
            )
          }
        >
          {main && (
            <p>
              将「{main.name}」保留为「{name.trim()}」，下列副本映射到此主模板。
            </p>
          )}
          <p>
            归档 {copies.length} 项 · {copies.map((t) => t.name).join('、')}
          </p>
          不自动采用历史目标建议。归档后停止生成新日指标，可在已归档列表恢复模板。
        </Confirm>
      </div>
    </section>
  )
}

export function TaskOrganization({ tasks }: { tasks: Task[] }) {
  const { s } = useApp()
  const groups = analyzeTaskHistory(s)
  const scope = new Set(tasks.map((t) => t.id))
  const isolated = isolatedHistoryTasks(s, groups).filter((t) => scope.has(t.id))
  const visible = groups
    .map((group) => ({ group, items: tasks.filter((t) => !t.archived && group.taskIds.includes(t.id)) }))
    .filter((r) => r.items.length > 1)
  const key = (items: Task[]) => JSON.stringify(items.map(versioned))
  return (
    <div className="stack">
      <div className="banner">
        请核对账号、执行配置与各渠道单批上限，再指定长期主模板。归并只调整名称和归属，不改写历史日指标。
      </div>
      {['high', 'review'].map((confidence) => {
        const rows = visible.filter((r) => r.group.confidence === confidence)
        return (
          <div key={confidence} className="stack">
            <h2>
              {confidence === 'high' ? '高置信归并建议' : '待核定'}（{rows.length}）
            </h2>
            {rows.map(({ group, items }) => (
              <OrganizeCard key={key(items)} tasks={items} group={group} />
            ))}
          </div>
        )
      })}
      <h2>可安全归档的一次性任务（{isolated.length}）</h2>
      {isolated.length ? (
        <OrganizeCard key={key(isolated)} tasks={isolated} />
      ) : (
        <Empty>没有可单独归档的历史或测试任务</Empty>
      )}
    </div>
  )
}
