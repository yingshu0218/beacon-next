import { useState, type PointerEvent } from 'react'
import type { Summary } from './overview-data'

const series = { orders: '执行单', leads: '新增线索' }
type Series = keyof typeof series
const keys = Object.keys(series) as Series[]

// Five integer steps, with a little room above a point that lands on a gridline.
function tickStep(max: number) {
  if (max <= 4) return 1
  const power = 10 ** Math.floor(Math.log10(max / 5))
  return Math.ceil((max + 1) / (power * 5)) * power
}

export function Trend({ history }: Pick<Summary, 'history'>) {
  const [range, setRange] = useState(7)
  const [hidden, hide] = useState<Series>()
  const [index, inspect] = useState<number>()
  const rows = history.slice(-range)
  const shown = keys.filter((key) => key !== hidden)
  const max = Math.max(...rows.flatMap((row) => shown.map((key) => row[key])))
  const step = tickStep(max)
  const x = (i: number) => 5 + (i * 90) / (range - 1)
  const y = (n: number) => 100 - (n * 20) / step
  const selected = rows[index ?? range - 1]
  function point(e: PointerEvent<HTMLDivElement>) {
    const box = e.currentTarget.getBoundingClientRect()
    const pos = ((e.clientX - box.left) / box.width - 0.05) / 0.9
    inspect(Math.round(Math.max(0, Math.min(pos, 1)) * (range - 1)))
  }
  return (
    <section className="box overview-trend">
      <header>
        <h2>业务趋势</h2>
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
        <div className="trend-ranges">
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
        aria-label="按日查看业务趋势"
        tabIndex={0}
        aria-valuemin={1}
        aria-valuemax={range}
        aria-valuenow={(index ?? range - 1) + 1}
        aria-valuetext={selected.date + '，执行单 ' + selected.orders + '，新增线索 ' + selected.leads}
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
            <span>{(i * step).toLocaleString('zh-CN')}</span>
          </div>
        ))}
        {Array.from({ length: 7 }, (_, tick) => {
          const i = Math.round(((range - 1) * tick) / 6)
          return (
            <span key={i} className="trend-label" style={{ left: x(i) + '%' }}>
              {rows[i].date.slice(5).replace('-', '/')}
            </span>
          )
        })}
        {max === 0 ? (
          <div className="trend-empty">
            近 {range} 天暂无{hidden ? series[shown[0]] : '业务数据'}
          </div>
        ) : (
          [...shown].reverse().map((key) => {
            const points = rows.map((r, i) => x(i) + ',' + y(r[key])).join(' ')
            return (
              <div key={key} className={'trend-line ' + key}>
                <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                  <defs>
                    <linearGradient id={'area-' + key} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="0" stopColor="currentColor" stopOpacity=".27" />
                      <stop offset="1" stopColor="currentColor" stopOpacity=".035" />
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
                    (range === 7 || index === i) && (
                      <i key={r.date} style={{ left: x(i) + '%', top: y(r[key]) + '%' }} />
                    ),
                )}
              </div>
            )
          })
        )}
        {index != null && max > 0 && (
          <div className="trend-marker" style={{ left: x(index) + '%' }}>
            <div className={index >= range / 2 ? 'left' : ''}>
              <b>{selected.date}</b>
              {shown.map((key) => (
                <span key={key} className={key}>
                  {series[key]} <b>{selected[key].toLocaleString('zh-CN')}</b>
                </span>
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  )
}
