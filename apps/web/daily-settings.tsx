import { useState } from 'react'
import {
  dyChannels,
  isDyCommentTask,
  type Account,
  type DailyChannel,
  type DyChannels,
  type Kind,
  type Task,
  type TaskDaily,
} from '../../packages/core/model'
import { allowedAccounts } from './accounts'
import { accountLabel } from './bindings'
import { channelNames } from './goal-data'
import { Sheet, Submit, useApp } from './ui'

const empty: TaskDaily = { enabled: false, schedule: 'daily', accountTargets: [] }
const choices = (kind: Kind, channels: DyChannels = 'comment'): DailyChannel[] =>
  isDyCommentTask(kind) ? (channels.split('_') as DailyChannel[]) : ['primary']

// 编辑中切换账号和渠道时保留草稿，保存时仅提交当前模板明确勾选的项。
export function dailySelection(daily: TaskDaily | undefined, accounts: Account[], kind: Kind, channels?: DyChannels) {
  if (!daily) return
  const allowed = choices(kind, channels)
  const accountTargets = daily.accountTargets.filter(
    (a) =>
      allowed.includes(a.channel) && accounts.some((x) => x.account === a.account) && (daily.enabled || a.target > 0),
  )
  return { ...daily, accountTargets }
}

export function DailyFields({
  daily = empty,
  change,
  accounts,
  kind,
  channels,
}: {
  daily?: TaskDaily
  change: (d: TaskDaily) => void
  accounts: Account[]
  kind: Kind
  channels?: DyChannels
}) {
  const { s } = useApp()
  const targets = daily.accountTargets
  return (
    <section className="daily-settings stack">
      <label className="check">
        <input
          type="checkbox"
          checked={daily.enabled}
          onChange={(e) => change({ ...daily, enabled: e.target.checked })}
        />
        <b>每日指标追踪</b>
      </label>
      <small>开启日指标仅用于每日盯盘与补量统计，不会自动开启写入或自动执行。单批上限保持不变。</small>
      {daily.enabled && (
        <>
          <label className="daily-schedule">
            追踪日期
            <select
              value={daily.schedule}
              onChange={(e) => change({ ...daily, schedule: e.target.value as TaskDaily['schedule'] })}
            >
              <option value="daily">每天</option>
              <option value="weekdays">工作日（周一至周五）</option>
            </select>
          </label>
          <small>按北京时间统计。勾选需要追踪的账号和渠道，新绑定的账号不会自动加入。</small>
          {!accounts.length && <div className="banner warn">请先选择任务账号。</div>}
          {accounts.map((a) => (
            <div className="daily-target" key={a.account}>
              <strong title={a.account}>{accountLabel(s.devices, a)}</strong>
              {choices(kind, channels).map((channel) => {
                const entry = targets.find((x) => x.account === a.account && x.channel === channel)
                const label = channel === 'primary' ? '每日目标' : channelNames[channel] + '目标'
                const update = (target?: number) => {
                  const others = targets.filter((x) => x !== entry)
                  change({
                    ...daily,
                    accountTargets:
                      target === undefined ? others : [...others, { account: a.account, channel, target }],
                  })
                }
                return (
                  <div key={channel}>
                    <label className="check">
                      <input
                        type="checkbox"
                        checked={!!entry}
                        onChange={(e) => update(e.target.checked ? 0 : undefined)}
                      />
                      {label}
                    </label>
                    <input
                      type="number"
                      min={1}
                      step={1}
                      required={!!entry}
                      disabled={!entry}
                      aria-label={a.account + ' ' + label}
                      placeholder="正整数"
                      value={entry?.target || ''}
                      onChange={(e) => update(Number(e.target.value))}
                    />
                  </div>
                )
              })}
            </div>
          ))}
        </>
      )}
    </section>
  )
}

export function DailySettings({ task, close }: { task: Task; close: () => void }) {
  const { s, command } = useApp()
  const [daily, setDaily] = useState(task.daily ?? empty)
  const { options, problem } = allowedAccounts(
    s.projects.find((p) => p.id === task.projectId),
    task,
  )
  const channels = dyChannels(task)
  const value = dailySelection(daily, options, task.kind, channels)!
  const invalid = daily.enabled && !value.accountTargets.length
  return (
    <Sheet title="设置每日指标" close={close} compact>
      <form
        onSubmit={async (e) => {
          e.preventDefault()
          if (
            !invalid &&
            (await command(
              { op: 'setTaskDaily', taskId: task.id, taskVersion: task.version, daily: value },
              '每日指标已保存',
            ))
          )
            close()
        }}
      >
        <div className="pad stack">
          <b>
            {task.name} · v{task.version}
          </b>
          {problem && <div className="banner warn">{problem}</div>}
          <DailyFields daily={daily} change={setDaily} accounts={options} kind={task.kind} channels={channels} />
          {invalid && <small className="warn">请至少勾选一项每日目标。</small>}
        </div>
        <Submit cancel={close} disabled={invalid || !!problem}>
          保存日指标
        </Submit>
      </form>
    </Sheet>
  )
}
