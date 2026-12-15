import { useState, type DragEvent } from 'react'
import { ArrowDown, ArrowLeft, ArrowUp, Clock, GitBranch, Play, Repeat, Trash2, Plus, Minus } from 'lucide-react'
import { templates, type NodeSpec, type Task } from '../../packages/core/model'
import { Field, Heading, Sheet, useApp } from './ui'

const library = {
  run: ['运行业务流程', Play],
  wait: ['等待', Clock],
  repeat: ['循环', Repeat],
  if: ['条件分支', GitBranch],
} as const
type Type = NodeSpec['type']
type Tree = { nodes: NodeSpec[] }
const owner = (tree: Tree, path: number[]) => path.slice(0, -1).reduce((list, i) => list[i].children!, tree.nodes)
const get = (tree: Tree, path: number[]) => owner(tree, path)[path.at(-1)!]
function inspect(nodes: NodeSpec[]): { steps: number; seconds: number; runs: number } {
  return nodes.reduce(
    (total, n) => {
      const sub = n.children
        ? inspect(n.children)
        : { steps: 1, seconds: n.type === 'wait' ? n.max || n.min || 0 : 0, runs: n.type === 'run' ? 1 : 0 }
      const count = n.count || 1
      return {
        steps: total.steps + sub.steps * count,
        seconds: total.seconds + sub.seconds * count,
        runs: total.runs + sub.runs * count,
      }
    },
    { steps: 0, seconds: 0, runs: 0 },
  )
}

export function Workflow({ task }: { task: Task }) {
  const { s, command, busy, notify } = useApp()
  const [draft, set] = useState(task)
  const [path, choose] = useState([0])
  const [zoom, scale] = useState(1)
  const [preview, open] = useState(false)
  const [dirty, mark] = useState(false)
  const stats = inspect(draft.nodes)
  const node = get(draft, path)
  const index = path.at(-1)!
  const list = owner(draft, path)
  const problem = !stats.runs
    ? '请添加运行业务流程节点'
    : stats.steps > 200
      ? '流程展开后不能超过 200 步'
      : !valid(draft.nodes)
        ? '请检查节点名称、等待时间、循环次数和子节点数量'
        : ''
  function valid(nodes: NodeSpec[]): boolean {
    return (
      nodes.length > 0 &&
      nodes.length <= 25 &&
      nodes.every(
        (n) =>
          n.label.trim() &&
          (n.type !== 'wait' ||
            (Number.isInteger(n.min ?? 0) &&
              Number.isInteger(n.max ?? 0) &&
              (n.min ?? 0) >= 0 &&
              (n.max ?? n.min ?? 0) >= (n.min ?? 0) &&
              (n.max ?? 0) <= 86400)) &&
          (n.type !== 'repeat' || (Number.isInteger(n.count) && n.count! > 0 && n.count! <= 50)) &&
          (!n.children || valid(n.children)),
      )
    )
  }
  function update(fn: (t: Task) => void) {
    const next = structuredClone(draft)
    fn(next)
    set(next)
    mark(true)
  }
  const patch = (values: Partial<NodeSpec>) => update((t) => Object.assign(get(t, path), values))
  function move(from: number, to: number, parent = path) {
    update((t) => {
      const items = owner(t, parent)
      items.splice(to, 0, ...items.splice(from, 1))
    })
    choose([...parent.slice(0, -1), to])
  }
  function drop(e: DragEvent, at: number[]) {
    e.preventDefault()
    e.stopPropagation()
    const value = e.dataTransfer.getData('text/plain')
    if (Object.hasOwn(library, value)) return insert(value as Type, at)
    const prior = value.split('.').map(Number)
    if (
      !value ||
      prior.slice(0, -1).join('.') !== at.slice(0, -1).join('.') ||
      !Number.isInteger(prior.at(-1)) ||
      !get(draft, prior)
    )
      return
    move(prior.at(-1)!, at.at(-1)!, at)
  }
  function insert(type: Type, at = path, inside = false) {
    const next = inside ? [...at, get(draft, at).children!.length] : [...at.slice(0, -1), at.at(-1)! + 1]
    if (next.length > 3 || ((type === 'repeat' || type === 'if') && next.length >= 3)) return notify('最多支持三层节点')
    const node: NodeSpec = { label: library[type][0], type }
    if (type === 'wait') Object.assign(node, { min: 3, max: 5 })
    if (type === 'repeat' || type === 'if') {
      if (type === 'repeat') node.count = 2
      else node.condition = 'results'
      node.children = [{ type: 'wait', label: '等待', min: 3, max: 5 }]
    }
    update((t) => owner(t, next).splice(next.at(-1)!, 0, node))
    choose(next)
  }
  function remove() {
    update((t) => owner(t, path).splice(index, 1))
    choose([...path.slice(0, -1), Math.max(0, index - 1)])
  }
  function render(nodes: NodeSpec[], parent: number[] = []): React.ReactNode {
    return (
      <div className="flow-line">
        {nodes.map((n, i) => {
          const at = [...parent, i]
          const key = at.join('.')
          const Icon = library[n.type][1]
          return (
            <div className="flow-step" key={key}>
              <button
                draggable
                onDragStart={(e) => e.dataTransfer.setData('text/plain', key)}
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => drop(e, at)}
                onClick={() => choose(at)}
                aria-pressed={key === path.join('.')}
              >
                <Icon />
                <div>
                  <b>{n.label || '未命名节点'}</b>
                  <small>
                    {n.type === 'run'
                      ? templates[task.kind].name
                      : n.type === 'wait'
                        ? (n.min || 0) + ' – ' + (n.max ?? n.min ?? 0) + ' 秒'
                        : n.type === 'repeat'
                          ? '最多 ' + n.count + ' 次'
                          : n.condition === 'empty'
                            ? '无结果时'
                            : '有结果时'}
                  </small>
                </div>
              </button>
              {n.children && render(n.children, at)}
            </div>
          )
        })}
      </div>
    )
  }
  async function save() {
    const next = await command({ op: 'task', task: draft }, '流程新版本已保存')
    if (next) {
      set(next.tasks.find((t) => t.id === task.id)!)
      mark(false)
    }
  }
  return (
    <div className="stack">
      <div>
        <a href="#tasks">
          <ArrowLeft />
          项目任务
        </a>
      </div>
      <Heading title={task.name} sub={'流程编排 · v' + draft.version + (dirty ? ' · 未保存' : '')}>
        <button className="btn" onClick={() => open(true)}>
          检查流程
        </button>
        <button className="primary" disabled={busy || !!problem || !dirty} onClick={save}>
          保存流程
        </button>
      </Heading>
      {problem && <div className="banner warn">{problem}</div>}
      <div className="workflow box">
        <section className="stack">
          <h3>组件库</h3>
          <small>点击添加至所选节点后，或拖动到目标节点。</small>
          {(Object.keys(library) as Type[]).map((k) => {
            const [text, Icon] = library[k]
            return (
              <button
                className="btn"
                key={k}
                draggable
                onDragStart={(e) => e.dataTransfer.setData('text/plain', k)}
                onClick={() => insert(k)}
              >
                <Icon />
                {text}
              </button>
            )
          })}
        </section>
        <div className="canvas">
          <div className="scale">
            <button aria-label="缩小" className="icon" disabled={zoom <= 0.6} onClick={() => scale(zoom - 0.1)}>
              <Minus />
            </button>
            {Math.round(100 * zoom)}%
            <button aria-label="放大" className="icon" disabled={zoom >= 1.4} onClick={() => scale(zoom + 0.1)}>
              <Plus />
            </button>
          </div>
          <div style={{ zoom }}>{render(draft.nodes)}</div>
        </div>
        <section className="stack">
          <h3>{library[node.type][0]}</h3>
          <Field label="节点名称">
            <input value={node.label} maxLength={120} onChange={(e) => patch({ label: e.target.value })} />
          </Field>
          {node.type === 'run' && <p>{templates[task.kind].steps.join(' → ')}</p>}
          {node.type === 'wait' &&
            (['min', 'max'] as const).map((k) => (
              <Field key={k} label={k === 'min' ? '最少等待（秒）' : '最多等待（秒）'}>
                <input
                  type="number"
                  min={0}
                  max={86400}
                  value={node[k] ?? 0}
                  onChange={(e) => patch({ [k]: Number(e.target.value) })}
                />
              </Field>
            ))}
          {node.type === 'repeat' && (
            <Field label="循环次数">
              <input
                type="number"
                min={1}
                max={50}
                value={node.count || ''}
                onChange={(e) => patch({ count: Number(e.target.value) })}
              />
            </Field>
          )}
          {node.type === 'if' && (
            <Field label="执行条件">
              <select
                value={node.condition}
                onChange={(e) => patch({ condition: e.target.value as NodeSpec['condition'] })}
              >
                <option value="results">有结果</option>
                <option value="empty">无结果</option>
              </select>
            </Field>
          )}
          {node.children && (
            <button className="btn" onClick={() => insert('run', path, true)}>
              添加运行子节点
            </button>
          )}
          <div className="tools">
            <button className="btn" aria-label="上移" disabled={!index} onClick={() => move(index, index - 1)}>
              <ArrowUp />
            </button>
            <button
              className="btn"
              aria-label="下移"
              disabled={index === list.length - 1}
              onClick={() => move(index, index + 1)}
            >
              <ArrowDown />
            </button>
            <button className="btn red" aria-label="删除节点" disabled={list.length === 1} onClick={remove}>
              <Trash2 />
            </button>
          </div>
          <small>拖动可在同一层排序。保存后新执行单使用新版本。</small>
        </section>
      </div>
      {preview && (
        <Sheet compact title="流程检查" close={() => open(false)}>
          <div className="pad stack">
            <h3>{problem || '节点配置通过检查'}</h3>
            <p>
              按全部条件满足计算，最多展开 {stats.steps} 步，运行 {stats.runs} 次业务流程。节点等待合计最多{' '}
              {stats.seconds} 秒，未计入业务执行时间。
            </p>
            <p>仅检查本地配置，不调用客户端或外部平台。</p>
            {s.tasks.find((t) => t.id === task.id)?.version !== draft.version && (
              <p className="warn">任务已在其他位置修改，请重新打开流程。</p>
            )}
          </div>
        </Sheet>
      )}
    </div>
  )
}
