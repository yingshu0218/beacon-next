import { useState, type PointerEvent } from 'react'
import type { Summary } from './overview-data'

const series = { orders: '执行单', leads: '新增线索' }
type Series = keyof typeof series
const keys = Object.keys(series) as Series[]

function tickStep(max: number) {
  if (max <= 4) return 1
  const power = 10 ** Math.floor(Math.log10(max / 5))
  return Math.ceil(max / (power * 5)) * power
}

export function Trend({ history }: Pick<Summary, 'history'>) {
  const [mode, setMode] = useState<'rate' | 'volume'>('rate')
  const [range, setRange] = useState(7)
  const [hidden, hide] = useState<Series>()
  const [index, inspect] = useState<number>()
  const rows = history.slice(-range)
  const isRate = mode === 'rate'
  const shown = keys.filter((key) => key !== hidden)
  const max = isRate ? Math.max(100,...rows.map(r=>r.rate)) : Math.max(...rows.flatMap((row) => shown.map((key) => row[key])))
  const step = tickStep(max)
  const x = (i: number) => 5 + (i * 90) / (range - 1)
  const y = (n: number) => 100 - (n * 20) / step
  const selected = rows[index ?? range - 1]
  function point(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect()
    const pos = ((e.clientX - box.left) / box.width - 0.05) / 0.9
    inspect(Math.round(Math.max(0, Math.min(pos, 1)) * (range - 1)))
  }
  const hasData = isRate ? rows.some((r) => r.target > 0) : max > 0
  return (
    <section className="box overview-trend">
      <header>
        <h2>{isRate ? '综合达成率趋势' : '业务趋势'}</h2>
        <div className="segmented" role="group" aria-label="趋势指标">
          <button aria-pressed={isRate} onClick={() => setMode('rate')}>
            达成率 %
          </button>
          <button aria-pressed={!isRate} onClick={() => setMode('volume')}>
            执行单 / 线索
          </button>
        </div>
        {!isRate && (
          <div className="trend-legend">
            {keys.map((key) => (
              <button
                key={key}
                className={key}
                aria-pressed={hidden !== key}
                onClick={() => hide(hidden === key ? undefined : key)}
              >
                <i />
                {series[key]}
              </button>
            ))}
          </div>
        )}
        <div className="trend-ranges segmented">
          {[7, 30].map((n) => (
            <button
              key={n}
              aria-pressed={n === range}
              onClick={() => {
                inspect(undefined)
                setRange(n)
              }}
            >
              近 {n} 天
            </button>
          ))}
        </div>
      </header>
      <div
        className="trend-graph"
        role="slider"
        aria-label={isRate ? '按日查看综合达成率趋势' : '按日查看业务趋势'}
        tabIndex={0}
        aria-valuemin={1}
        aria-valuemax={range}
        aria-valuenow={(index ?? range - 1) + 1}
        aria-valuetext={
          isRate
            ? `${selected.date}，综合达成率 ${selected.rate}%（${selected.done}/${selected.target}）`
            : `${selected.date}，执行单 ${selected.orders}，新增线索 ${selected.leads}`
        }
        onPointerMove={point}
        onPointerDown={point}
        onPointerLeave={(e) => {
          if (e.pointerType !== 'touch') inspect(undefined)
        }}
        onBlur={() => inspect(undefined)}
        onFocus={() => inspect((i) => i ?? range - 1)}
        onKeyDown={(e) => {
          const i = index ?? range - 1
          if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') inspect(Math.max(0, i - 1))
          else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') inspect(Math.min(range - 1, i + 1))
          else if (e.key === 'Home') inspect(0)
          else if (e.key === 'End') inspect(range - 1)
          else if (e.key === 'Escape') inspect(undefined)
          else return
          e.preventDefault()
        }}
      >
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <div key={i} className="trend-axis" style={{ bottom: i * 20 + '%' }}>
            <span>{isRate ? i * step + '%' : (i * step).toLocaleString('zh-CN')}</span>
          </div>
        ))}
        {isRate && (
          <div className="trend-target-line" style={{ top: y(100)+'%' }}>
            <span>100% 达标线</span>
          </div>
        )}
        {Array.from({ length: 7 }, (_, tick) => {
          const i = Math.round(((range - 1) * tick) / 6)
          return (
            <span key={i} className="trend-label" style={{ left: x(i) + '%' }}>
              {rows[i].date.slice(5).replace('-', '/')}
            </span>
          )
        })}
        {!hasData ? (
          <div className="trend-empty">
            近 {range} 天暂无{isRate ? '定额指标数据' : hidden ? series[shown[0]] : '业务数据'}
          </div>
        ) : isRate ? (
          <div className="trend-line leads">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <defs>
                <linearGradient id="area-rate" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor="currentColor" stopOpacity=".24" />
                  <stop offset="1" stopColor="currentColor" stopOpacity=".02" />
                </linearGradient>
              </defs>
              <polygon
                points={'5,100 ' + rows.map((r, i) => x(i) + ',' + y(r.rate)).join(' ') + ' 95,100'}
                fill="url(#area-rate)"
              />
              <polyline
                points={rows.map((r, i) => x(i) + ',' + y(r.rate)).join(' ')}
                stroke="currentColor"
                strokeWidth="2.2"
                fill="none"
                vectorEffect="non-scaling-stroke"
                strokeLinejoin="round"
              />
            </svg>
            {rows.map(
              (r, i) => (range === 7 || index === i) && <i key={r.date} style={{ left: x(i) + '%', top: y(r.rate) + '%' }} />,
            )}
          </div>
        ) : (
          [...shown].reverse().map((key) => {
            const points = rows.map((r, i) => x(i) + ',' + y(r[key])).join(' ')
            return (
              <div key={key} className={'trend-line ' + key}>
                <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                  <defs>
                    <linearGradient id={'area-' + key} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0" stopColor="currentColor" stopOpacity=".24" />
                      <stop offset="1" stopColor="currentColor" stopOpacity=".02" />
                    </linearGradient>
                  </defs>
                  <polygon points={'5,100 ' + points + ' 95,100'} fill={'url(#area-' + key + ')'} />
                  <polyline
                    points={points}
                    stroke="currentColor"
                    strokeWidth="2.2"
                    fill="none"
                    vectorEffect="non-scaling-stroke"
                    strokeLinejoin="round"
                  />
                </svg>
                {rows.map(
                  (r, i) =>
                    (range === 7 || index === i) && <i key={r.date} style={{ left: x(i) + '%', top: y(r[key]) + '%' }} />,
                )}
              </div>
            )
          })
        )}
        {index != null && hasData && (
          <div className="trend-marker" style={{ left: x(index) + '%' }}>
            <div className={index >= range / 2 ? 'left' : ''}>
              <b>{selected.date}</b>
              {isRate ? (
                <>
                  <span>
                    达成率 <b>{selected.rate}%</b>
                  </span>
                  <span>
                    已确认 <b>{selected.done} / {selected.target}</b>
                  </span>
                  <span>达标 <b>{selected.metCount} / {selected.totalMetrics}</b></span>
                  <span>缺口 {selected.sumGap} · 超额 {selected.sumExcess}</span>
                </>
              ) : (
                shown.map((key) => (
                  <span key={key} className={key}>
                    {series[key]} <b>{selected[key].toLocaleString('zh-CN')}</b>
                  </span>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
