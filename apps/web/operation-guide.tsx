import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowUp, BookOpen, ChevronDown, Download, ExternalLink, List } from 'lucide-react'

const download = '/douyin-comments.md'
const route = '#tasks/dy_comment/guide'
export type GuideAction = { id: string; name: string; method: string; check: string; stop: string }

const actionTitle = '拟人化操作指令'
const verification = '平台动作供现场选择。执行时以领取快照和 EGO 操作规范为准，成果按客观证据验收。'

const ActionList = memo(function ActionList({ actions }: { actions: GuideAction[] }) {
  const text = [
    '# 抖音评论区留言获客 · ' + actionTitle,
    verification,
    ...actions.map(a => [
      '## ' + a.name + ' `' + a.id + '`',
      '- **操作**　' + a.method,
      '- **核验**　' + a.check,
      '- **停止**　' + a.stop,
    ].join('\n')),
  ].join('\n\n')
  return (
    <>
      <p>以下 {actions.length} 项动作取自抖音留言脚本的动作目录。展开查看操作方法、核验要求和停止条件。{verification}</p>
      <a className="guide-appendix" href={'data:text/markdown;charset=utf-8,' + encodeURIComponent(text)}
        download="douyin-comment-actions.md"><Download />下载动作说明</a>
      <div className="guide-actions">
        {actions.map(action => (
          <details key={action.id}>
            <summary>{action.name} <code>{action.id}</code><ChevronDown /></summary>
            <dl>
              <dt>操作</dt><dd>{action.method}</dd>
              <dt>核验</dt><dd>{action.check}</dd>
              <dt className="warn">停止</dt><dd>{action.stop}</dd>
            </dl>
          </details>
        ))}
      </div>
    </>
  )
})

export function GuideLinks({ projectId, editing }: { projectId?: string; editing?: boolean }) {
  const href = projectId ? '#projects/' + encodeURIComponent(projectId) + '/guide-dy' : route
  return (
    <span className="guide-links">
      <a href={href} target={editing ? '_blank' : undefined} rel={editing ? 'noopener' : undefined}
        title={editing ? '在新标签页查看，保留当前编辑内容' : undefined}>
        {editing ? <ExternalLink /> : <BookOpen />}查看操作规范
      </a>
      <a href={download} download><Download />下载操作规范</a>
    </span>
  )
}

// 只处理仓库规范中使用的标题、列表、表格、强调和代码。正文始终渲染为文本。
function inline(text: string) {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
    if (part.startsWith('**')) return <strong key={i}>{part.slice(2, -2)}</strong>
    if (part.startsWith('`')) return <code key={i}>{part.slice(1, -1)}</code>
    return part
  })
}

function GuideTable({ lines }: { lines: string[] }) {
  const [headers, , ...rows] = lines.map(line => line.slice(1, -1).split('|').map(cell => cell.trim()))
  const choices = headers[1] === '选择'
  return (
    <div className="guide-table">
      <table className={choices ? 'guide-examples' : 'guide-checks'}>
        <thead><tr>{headers.map(h => <th key={h} scope="col">{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((row, i) => <tr key={i}>
            {row.map((cell, j) => (
              <td key={j} data-label={headers[j]}>
                {choices && j === 1 && /^\d+$/.test(cell)
                  ? <span className={'guide-choice' + (cell === '0' ? ' skip' : '')}>
                      {cell === '0' ? '跳过（0）' : '话术 ' + cell}
                    </span>
                  : inline(cell)}
              </td>
            ))}
          </tr>)}
        </tbody>
      </table>
    </div>
  )
}

function Block({ text }: { text: string }) {
  const lines = text.split('\n')
  if (text.startsWith('|')) return <GuideTable lines={lines} />
  if (/^(?:\d+\. |- )/.test(text)) {
    const ListTag = text.startsWith('- ') ? 'ul' : 'ol'
    return <ListTag>{lines.map((line, i) =>
      <li key={i}>{inline(line.replace(/^(?:\d+\. |- )/, ''))}</li>
    )}</ListTag>
  }
  return <p>{inline(text)}</p>
}

function parseGuide(source: string) {
  const [start, ...parts] = source.trim().replace(/\r\n/g, '\n').split(/^## /m)
  const [title, ...intro] = start.trim().split(/\n\n+/)
  const sections = parts.map(part => {
    const [heading, ...blocks] = part.trim().split(/\n\n+/)
    return { heading, blocks }
  })
  sections.push({ heading: actionTitle, blocks: [] })
  return { title: title.replace(/^# /, ''), intro, sections }
}

const number = (index: number) => String(index + 1).padStart(2, '0')

type GuideProps = { source: string; projectId?: string; actions: GuideAction[] }
export const OperationGuide = memo(function OperationGuide({ source, projectId, actions }: GuideProps) {
  const { title, intro, sections } = useMemo(() => parseGuide(source), [source])
  const [active, setActive] = useState(-1)
  const body = useRef<HTMLElement>(null)
  const back = projectId ? '#projects/' + encodeURIComponent(projectId) + '/prepare-dy' : '#tasks//catalog'
  useEffect(() => {
    const chapters = Array.from(body.current!.querySelectorAll('section'))
    function update() {
      const top = parseFloat(getComputedStyle(chapters[0]).scrollMarginTop) + 4
      const bottom = window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 2
      const index = bottom ? chapters.length - 1 : chapters.findLastIndex(el => el.getBoundingClientRect().top <= top)
      setActive(index)
    }
    update()
    window.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    return () => {
      window.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
    }
  }, [sections])
  function jump(i: number) {
    if (i < 0) return window.scrollTo(0, 0)
    const el = body.current?.querySelectorAll('section')[i]
    el?.scrollIntoView({ block: 'start' })
    el?.focus({ preventScroll: true })
  }
  return (
    <div className="op-guide">
      <header className="guide-head">
        <a className="guide-back" href={back}><ArrowLeft />{projectId ? '返回获客配置' : '返回任务模板'}</a>
        <h1>{title}</h1>
        <a className="primary guide-download" href={download} download><Download />下载操作规范</a>
      </header>
      <div className="guide-layout">
        <nav className="guide-toc" aria-label="操作规范目录">
          <h2><List />本页目录</h2>
          {sections.map(({ heading }, i) => (
            <button key={heading} type="button" aria-current={Math.max(0, active) === i ? 'location' : undefined}
              onClick={() => jump(i)}><span>{number(i)}</span>{heading}</button>
          ))}
          <button className="guide-top" type="button" onClick={() => window.scrollTo(0, 0)}>
            <ArrowUp />返回顶部
          </button>
          <label><List />章节
            <select aria-label="跳转到章节" value={active} onChange={e => jump(Number(e.target.value))}>
              <option value="-1">{active < 0 ? '选择章节' : '返回顶部'}</option>
              {sections.map(({ heading }, i) => <option key={heading} value={i}>{number(i)}　{heading}</option>)}
            </select>
          </label>
        </nav>
        <article ref={body} aria-label={title}>
          <div className="guide-intro">{intro.map((text, i) => <Block key={i} text={text} />)}</div>
          {sections.map(({ heading, blocks }, i) => (
            <section key={heading} tabIndex={-1} aria-labelledby={'guide-' + i}>
              <h2 id={'guide-' + i}><span aria-hidden="true">{number(i)}</span>{heading}</h2>
              {blocks.map((text, j) => <Block key={j} text={text} />)}
              {i === sections.length - 1 && <ActionList actions={actions} />}
            </section>
          ))}
          <footer>
            <a href={back}><ArrowLeft />{projectId ? '返回获客配置' : '返回任务模板'}</a>
            <a href={download} download><Download />下载操作规范</a>
          </footer>
        </article>
      </div>
    </div>
  )
})
