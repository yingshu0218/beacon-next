import { useState } from 'react'
import { canSupplement, currentGoal, dailyChannel, dayKey } from '../../packages/core/daily-goals'
import { supplementBlock } from '../../packages/core/task-governance'
import { dyStages, requiresWrite, type Task } from '../../packages/core/model'
import { bindingBlocked } from './bindings'
import { channelNames, type MetricRow } from './goal-data'
import { Field, go, Sheet, Submit, useApp, type WebState } from './ui'

export function supplementOptions(s: WebState, row: MetricRow) {
  const g = row.goal
  if (!g || row.progress.met || g.day !== dayKey(s.now) || !canSupplement(g.kind)) return
  const task = s.tasks.find((t) => t.id === g.taskId)
  if (!task || task.archived || !task.daily?.enabled) return
  const channel = g.channel
  const stage = dyStages(task).find((t) => dailyChannel(t.kind) === channel)
  if (!stage) return
  const account = s.projects
    .find((p) => p.id === g.projectId)
    ?.accounts.find((a) => a.account === g.account && a.platform === g.platform)
  const budget = g.kind === 'xhs_comment_dm' ? s.greetingBudgets?.[g.account] : undefined
  const cap = Math.min(stage.limit, row.progress.allocatable, budget?.remaining ?? Infinity)
  let reason = task.migrationHold || ''
  if (!g.revision || currentGoal(s, task, g.day, g.account, channel)?.id !== g.id)
    reason = '指标尚未生效或已撤销，请刷新'
  else if (!account || bindingBlocked(s.devices, account)) reason = '请核对账号绑定'
  else if (g.kind === 'xhs_comment_dm' && (!budget || budget.day !== g.day)) reason = '打招呼余量待核实，请刷新'
  else if (budget && !budget.remaining) reason = '今日打招呼名额已用尽或被占用'
  else if (!cap) reason = '暂无可分配余量'
  const blockedBy = supplementBlock(s, task, g.account, channel)
  if (blockedBy !== undefined) reason = '有在途或待核操作，请查看或续领原单'
  return { task, stage, cap, budget, reason, account, blockedBy }
}

export function supplementRequest(row: MetricRow, task: Task, limit: number) {
  const g = row.goal!
  return {
    op: 'runLimited',
    taskId: task.id,
    taskVersion: task.version,
    account: g.account,
    channel: g.channel,
    dailyGoalId: g.id,
    dailyGoalRevision: g.revision,
    expectedAllocatable: row.progress.allocatable,
    limit,
    write: requiresWrite(task.kind),
  }
}

export function Supplement({ row }: { row: MetricRow }) {
  const { s, command, refresh } = useApp()
  const [amount, setAmount] = useState<string>()
  const [authorization, authorize] = useState('')
  const options = supplementOptions(s, row)
  if (!options) return null
  const { task, stage, cap, reason, budget, account, blockedBy } = options
  const limit = Number(amount),
    g = row.goal!
  const request = supplementRequest(row, task, limit)
  const signature = JSON.stringify([request, account?.deviceId, account?.profile, budget?.remaining])
  const valid = Number.isSafeInteger(limit) && limit > 0 && limit <= cap && !reason
  const close = () => {
    setAmount(undefined)
    authorize('')
  }
  return (
    <div className="supplement" onClick={(e) => e.stopPropagation()}>
      <button className="btn btn-sm" disabled={!!reason} title={reason} onClick={() => setAmount(String(cap))}>
        补余量
      </button>
      {reason && <small>{reason}</small>}
      {blockedBy && s.orders.some((o) => o.id === blockedBy) && <a href={'#orders/' + blockedBy}>查看原单</a>}
      {amount !== undefined && (
        <Sheet title="确认补余量" compact close={close}>
          <form
            onSubmit={async (e) => {
              e.preventDefault()
              if (!valid || authorization !== signature) return
              const next = await command(request, '已创建补量单')
              if (!next?.orderIds?.length) return refresh()
              close()
              go('orders', next.orderIds[0])
            }}
          >
            <div className="pad stack">
              <b>
                {s.projects.find((p) => p.id === g.projectId)?.name} · {task.name}
              </b>
              <div>
                {g.platform} · {g.account} · {channelNames[g.channel]} · {g.day}
              </div>
              <div className="banner">
                日目标 {g.target} · 已确认 {row.progress.completed} · 待核 {row.progress.pendingQuota}
                <br />
                剩余可分配 {request.expectedAllocatable} · 单批上限 {stage.limit}
              </div>
              <Field label="本次补量" hint={'立即下发单账号执行单，执行窗口 60 分钟。最多可补 ' + cap + '。'}>
                <input
                  type="number"
                  required
                  min={1}
                  max={cap}
                  step={1}
                  value={amount}
                  onChange={(e) => {
                    setAmount(e.target.value)
                    authorize('')
                  }}
                />
              </Field>
              {budget && (
                <div className="banner warn">
                  今日打招呼剩余 {budget.remaining} / {budget.limit}。 本次同步授权等量前置关注，最多新增关注{' '}
                  {valid ? limit : 0} 人。首信按实际发送成功计数。
                </div>
              )}
              {reason && <div className="banner warn">{reason}</div>}
              {authorization && authorization !== signature && (
                <small className="warn">指标或授权条件已变化，请重新核对。</small>
              )}
              <label className="check">
                <input
                  type="checkbox"
                  required
                  disabled={!valid}
                  checked={authorization === signature}
                  onChange={(e) => authorize(e.target.checked ? signature : '')}
                />
                {request.write ? '我授权该账号按本次额度真实提交' : '我确认下发本次只读采集'}
              </label>
            </div>
            <Submit cancel={close} disabled={!valid || authorization !== signature}>
              确认下发补量单
            </Submit>
          </form>
        </Sheet>
      )}
    </div>
  )
}
