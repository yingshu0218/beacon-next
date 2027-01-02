import { useState } from 'react'
import { dayKey } from '../../packages/core/daily-goals'
import { requiresWrite, type Task } from '../../packages/core/model'
import { cleanTaskTitle, displayText, humanAccountName } from './bindings'
import { channelNames, type MetricRow } from './goal-data'
import { Field, Sheet, stamp, Submit, time, useApp } from './ui'
export { supplementOptions } from './goal-data'

export function dispatchWindow(now: number, minutes: number) {
  const date = dayKey(now)
  const deadline = now + minutes * 60000
  const remaining = (stamp(date, '23:59') - now) / 60000
  const untilTonight = remaining >= 10 ? Math.ceil(remaining) : 0
  return {
    start: date + ' ' + time(now),
    end: dayKey(deadline) + ' ' + time(deadline),
    overnight: date !== dayKey(deadline),
    untilTonight,
  }
}

export function defaultDispatchMinutes(kind: Task['kind']) {
  if (kind === 'dy_mutual') return 420
  if (kind === 'xhs_mutual') return 360
  if (kind === 'dy_comment' || kind === 'xhs_leads') return 180
  return 60
}

export function supplementRequest(
  row: MetricRow,
  task: Task,
  limit: number,
  minutes = defaultDispatchMinutes(task.kind),
) {
  const g = row.goal!
  return {
    op: 'runLimited',
    taskId: task.id,
    taskVersion: task.version,
    account: g.account,
    channel: g.channel,
    dailyGoalId: g.id,
    dailyGoalRevision: g.revision,
    expectedDeviceId: row.dispatch?.account?.deviceId ?? '',
    expectedProfile: row.dispatch?.account?.profile ?? '',
    expectedAllocatable: row.progress.allocatable,
    limit,
    minutes,
    write: requiresWrite(task.kind),
  }
}

export function dispatchKey(row: MetricRow, options: NonNullable<MetricRow['dispatch']>) {
  const { account, task, budget, cap, reason, history } = options
  return JSON.stringify([row.id, row.goal?.revision, task.id, task.version, account?.deviceId, account?.profile,
    row.progress, row.records.length, budget, cap, reason, history])
}

export function Supplement({ row }: { row: MetricRow }) {
  const options = row.dispatch
  // 轮询中任一授权条件改变即卸载旧表单，即使下一次又恢复原值也须重新确认。
  return options ? <DispatchForm key={dispatchKey(row, options)} row={row} options={options} /> : null
}

function DispatchForm({ row, options }: { row: MetricRow; options: NonNullable<MetricRow['dispatch']> }) {
  const { s, command, refresh } = useApp()
  const [amount, setAmount] = useState<string>()
  const [minutesText, setMinutesText] = useState('')
  const [authorization, authorize] = useState('')
  const { task, stage, cap, reason, budget, account, blockedBy, original, history } = options
  const device = s.devices.find((d) => d.id === account?.deviceId)
  const projectName = displayText(s.projects.find(p => p.id === row.projectId)?.name ?? '') || '未命名项目'
  const accountName = account ? humanAccountName(s.devices, account) : '未命名账号'
  const first = row.records.length === 0
  const limit = Number(amount),
    minutes = Number(minutesText),
    g = row.goal!
  const request = supplementRequest(row, task, limit, minutes)
  const windowValid = Number.isSafeInteger(minutes) && minutes >= 10 && minutes <= 1440
  const preview = dispatchWindow(s.now, windowValid ? minutes : 0)
  const signature = JSON.stringify([request, budget, history, preview.overnight])
  if (authorization && authorization !== signature) authorize('')
  const valid =
    Number.isSafeInteger(limit) &&
    limit > 0 &&
    limit <= cap &&
    windowValid &&
    !reason
  const close = () => {
    setAmount(undefined)
    setMinutesText('')
    authorize('')
  }
  return (
    <div className="supplement" onClick={(e) => e.stopPropagation()}>
      {!blockedBy && <button
        className="btn btn-sm"
        disabled={!!reason}
        title={displayText(reason)}
        onClick={() => {
          authorize('')
          setAmount(String(cap))
          setMinutesText(String(defaultDispatchMinutes(task.kind)))
        }}
      >
        {first ? '手动派单' : '补余量'}
      </button>}
      {budget && budget.day === g.day && (
        <small>打招呼剩余 {budget.remaining} · 待核 {budget.held + budget.pending}{budget.reached ? ' · 已达限' : !budget.remaining ? ' · 已占满' : ''}</small>
      )}
      {blockedBy && (original ? <a href={'#orders/' + blockedBy}>查看原单</a> : <small>仅保留历史记录，无原单详情</small>)}
      {!!history.length && <a href={'#orders/' + history[0].orderId}>历史保护 {history.length} 单</a>}
      {amount !== undefined && (
        <Sheet title={projectName + ' · ' + cleanTaskTitle(task.name, projectName, accountName)} compact close={close}>
          <form
            onSubmit={async (e) => {
              e.preventDefault()
              if (!valid || authorization !== signature) return
              const next = await command(request, first ? '已创建执行单' : '已创建补量单')
              close()
              if (!next?.orderIds?.length) refresh()
            }}
          >
            <div className="pad stack">
              <div className="dispatch-heading">
                <strong>{accountName}</strong>
                <span className="plat-chip">{g.platform}</span>
                <span className="plat-chip">{channelNames[g.channel]}</span>
                <small>{first ? '确认手动派单' : '确认补余量'} · {displayText(device?.name ?? '') || '按可用设备分配'}</small>
              </div>
              {!!history.length && <div className="banner warn">
                {history.length} 张历史单已过窗，原对象继续防重。仅授权其他合规对象，原单仍可补证。
              </div>}
              <div className="banner">
                日目标 {g.target} · 已确认 {row.progress.completed} · 待核 {row.progress.pendingQuota}
                <br />
                剩余可分配 {request.expectedAllocatable} · 单批上限 {stage.limit}
              </div>
              <Field label={first ? '本次目标数量' : '本次补量'} hint={'立即下发单账号执行单，最多可下发 ' + cap + '。'}>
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
              <Field
                label="执行窗口（分钟）"
                hint="建议抖音互关 420 分钟、小红书互关 360 分钟、留言 180 分钟（范围 10–1440 分钟）。"
              >
                <input
                  type="number"
                  required
                  min={10}
                  max={1440}
                  step={1}
                  value={minutesText}
                  onChange={(e) => {
                    setMinutesText(e.target.value)
                    authorize('')
                  }}
                />
              </Field>
              {windowValid && <div>
                预计执行（北京时间）<br />{preview.start} → {preview.end}
                {preview.overnight && <p className="warn">跨午夜，成果计入下单当日（{g.day}）。小红书打招呼额度按实际操作的北京时间自然日计算。</p>}
              </div>}
              {preview.untilTonight >= 10 && (
                <button type="button" className="btn" onClick={() => {
                  setMinutesText(String(preview.untilTonight))
                  authorize('')
                }}>截至今日 23:59</button>
              )}
              {budget && (
                <div className="banner warn">
                  今日打招呼剩余 {budget.remaining} / {budget.limit} · 待核 {budget.held + budget.pending}。
                  {g.kind === 'xhs_mutual'
                    ? '互关按新增关注人数计量，未回关对象的首信占打招呼额度，达限后停止。'
                    : <>本次同步授权等量前置关注，最多新增关注 {valid ? limit : 0} 人。首信按实际发送成功计数。</>}
                </div>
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
              {first ? '确认下发执行单' : '确认下发补量单'}
            </Submit>
          </form>
        </Sheet>
      )}
    </div>
  )
}
