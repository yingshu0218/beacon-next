import { useEffect, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Copy, NotebookPen, Plus, RefreshCw } from 'lucide-react'
import { api, HttpError } from './api'
import { dateTime, Empty, Field, go, Heading, useApp } from './ui'
import {
  defaultUnifiedRunbookContent, previewRunbookPrompts, runbookScrollPolicies, runbookSorts,
  runbookTransientRetryPolicies, runbookWorkflowActions, type RunbookContent, type RunbookSort,
} from '../../packages/core/runbook-text'
import type { Runbook } from '../../packages/core/runbook'

const statusLabel: Record<Runbook['status'], string> = { draft: '草稿', published: '已发布', archived: '已归档' }
const scrollPolicyLabel: Record<string, string> = {
  skip: 'skip · 跳过当前内容，保留未完成记录',
  retry: 'retry · 重试一次，仍失败再跳过',
  stop: 'stop · 停止本轮，等待人工核对',
}

type Edit = { id: string; title: string; content: RunbookContent; updatedAt?: number }

function clone(content: RunbookContent): RunbookContent {
  return structuredClone(content)
}

function workflowText(content: RunbookContent): string {
  if (content.schemaVersion !== 2) return ''
  return content.workflow.steps.map((step, index) =>
    (index + 1) + '. ' + step.label + '\n   说明：' + step.instruction + '\n   动作：' +
    (step.actions.length ? step.actions.join('、') : '（完成核验，无新动作）'),
  ).join('\n\n')
}

type WorkflowAction = (typeof runbookWorkflowActions)[number]

function workflowActionStep(content: RunbookContent, action: WorkflowAction): string {
  if (content.schemaVersion !== 2) return ''
  return content.workflow.steps.find((step) => step.actions.includes(action))?.id || ''
}

export function Runbooks() {
  const { s, route, refresh, notify } = useApp()
  const rows = s.runbooks || []
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [edit, setEdit] = useState<Edit | null>(null)

  // 左侧顺序：草稿 → 已发布（新版本在前）→ 已归档。
  const ordered = useMemo(() => {
    const rank: Record<Runbook['status'], number> = { draft: 0, published: 1, archived: 2 }
    return rows
      .slice()
      .sort((a, b) => rank[a.status] - rank[b.status] || b.version - a.version || (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt))
  }, [rows])
  const current = rows.find((row) => row.id === route.id)

  useEffect(() => {
    if (!route.id && ordered.length) {
      const pick = ordered.find((row) => row.status === 'published') || ordered[0]
      go('runbooks', pick.id)
    }
  }, [route.id, ordered])

  // 草稿进入页面即可编辑；已发布/归档版本只读。
  useEffect(() => {
    if (!current) {
      setEdit(null)
      return
    }
    if (current.status === 'draft') {
      setEdit((prev) =>
        prev && prev.id === current.id && prev.updatedAt === (current.updatedAt ?? current.createdAt)
          ? prev
          : { id: current.id, title: current.title, content: clone(current.content), updatedAt: current.updatedAt ?? current.createdAt },
      )
    } else setEdit(null)
  }, [current?.id, current?.status, current?.updatedAt])

  async function run<T>(fn: () => Promise<T>, success?: string): Promise<T | undefined> {
    if (busy) return undefined
    setBusy(true)
    setError('')
    try {
      const result = await fn()
      await refresh()
      if (success) notify(success)
      return result
    } catch (e) {
      const message = e instanceof HttpError ? e.message : '操作失败，请稍后重试'
      setError(message)
      notify(message)
      return undefined
    } finally {
      setBusy(false)
    }
  }

  const patch = (change: (content: RunbookContent) => RunbookContent) =>
    setEdit((prev) => (prev ? { ...prev, content: change(prev.content) } : prev))

  async function newDraft() {
    const row = await run(() => api<Runbook>('runbooks', { kind: 'xhs_leads', content: defaultUnifiedRunbookContent() }), '已新建草稿')
    if (row) go('runbooks', row.id)
  }

  async function duplicate(row: Runbook) {
    const copy = await run(() => api<Runbook>('runbooks/' + row.id + '/duplicate', {}), '已复制为新草稿，可编辑后发布')
    if (copy) go('runbooks', copy.id)
  }

  async function archive(row: Runbook) {
    await run(() => api<Runbook>('runbooks/' + row.id + '/archive', {}), '已归档（历史版本保留；不影响已领取的轮次）')
  }

  async function saveDraft(): Promise<Runbook | undefined> {
    if (!edit) return undefined
    return run(() =>
      api<Runbook>('runbooks/' + edit.id, {
        expectedUpdatedAt: edit.updatedAt,
        title: edit.title.trim(),
        content: edit.content,
      }, undefined, 'PUT'), '草稿已保存')
  }

  async function publishDraft() {
    if (!edit) return
    const saved = await run(() =>
      api<Runbook>('runbooks/' + edit.id, {
        expectedUpdatedAt: edit.updatedAt,
        title: edit.title.trim(),
        content: edit.content,
      }, undefined, 'PUT'))
    if (!saved) return
    await run(() =>
      api<Runbook>('runbooks/' + edit.id + '/publish', { expectedUpdatedAt: saved.updatedAt }),
      '已发布 v' + (saved.version + 1) + '，下一轮领取生效')
  }

  function toggleSort(sort: RunbookSort) {
    patch((content) => {
      const list = content.sequence.sorts
      const next = list.includes(sort) ? list.filter((item) => item !== sort) : [...list, sort]
      return { ...content, sequence: { ...content.sequence, sorts: next } }
    })
  }
  function moveSort(index: number, delta: number) {
    patch((content) => {
      const list = [...content.sequence.sorts]
      const to = index + delta
      if (to < 0 || to >= list.length) return content
      ;[list[index], list[to]] = [list[to], list[index]]
      return { ...content, sequence: { ...content.sequence, sorts: list } }
    })
  }

  function assignWorkflowAction(action: WorkflowAction, toStepId: string) {
    patch((content) => {
      if (content.schemaVersion !== 2) return content
      return {
        ...content,
        workflow: {
          ...content.workflow,
          steps: content.workflow.steps.map((step) => ({
            ...step,
            actions: step.id === toStepId
              ? [...step.actions.filter((item) => item !== action), action]
              : step.actions.filter((item) => item !== action),
          })),
        },
      }
    })
  }

  const previewContent = edit?.content || current?.content
  const prompts = previewContent ? previewRunbookPrompts(previewContent) : []
  const editWorkflow = edit?.content.schemaVersion === 2 ? edit.content.workflow : null

  return (
    <>
      <Heading title="执行规范" sub="中台维护统一执行规范：步骤与动作归属、判断标准、阈值和异常策略；发布后随下一轮领取下发客户端并按 sha256 校验">
        <button className="btn" disabled={busy} onClick={() => refresh()}>
          <RefreshCw />刷新
        </button>
        <button className="primary" disabled={busy} onClick={() => void newDraft()}>
          <Plus />新建草稿
        </button>
      </Heading>
      <p className="runbook-note">
        新建草稿使用<strong>统一执行规范 v2</strong>：步骤、每一步的说明和动作归属与判断提示、排序阈值、瞬时错误策略保存在同一份快照里。
        不能下发任意 JS 或 DOM 选择器；点击、输入、回读等动作实现仍由客户端组件负责，页面结构变化时仍需发布客户端组件版本。
        草稿可改；<strong>发布后版本不可变</strong>，再次修改请复制为新草稿。领取时会把版本、sha256 固定进 attempt，
        同一轮中途再发布新版不影响已领取的轮次。
      </p>
      {error && <p role="alert" className="runbook-error">{error}</p>}
      <div className="runbook-layout">
        <aside className="panel-list runbook-list" aria-label="操作手册版本">
          {ordered.length === 0 && <p className="muted">暂无手册草稿，点击右上角「新建草稿」。</p>}
          {(['draft', 'published', 'archived'] as const).map((group) => {
            const list = ordered.filter((row) => row.status === group)
            if (!list.length) return null
            return (
              <div key={group} className="runbook-group">
                <small>{statusLabel[group]} · {list.length}</small>
                {list.map((row) => (
                  <button key={row.id} aria-pressed={row.id === current?.id} onClick={() => go('runbooks', row.id)}>
                    <NotebookPen />
                    <div>
                      <b>{row.title}</b>
                      <small>
                        {row.status === 'draft' ? '未发布草稿' : 'v' + row.version} · {dateTime(row.updatedAt || row.createdAt)}
                      </small>
                    </div>
                  </button>
                ))}
              </div>
            )
          })}
        </aside>
        <div className="runbook-main">
          {!current ? (
            <Empty>选择左侧版本，或新建草稿来维护小红书留言获客的操作手册。</Empty>
          ) : (
            <>
              <article className="box pad stack runbook-view">
                <div className="bar">
                  <div>
                    <h2>{current.title}</h2>
                    <small className="muted">
                      kind {current.kind} · {statusLabel[current.status]}
                      {current.status === 'draft' ? '（未发布）' : ' v' + current.version}
                    </small>
                  </div>
                  <div className="tools">
                    {current.status !== 'draft' && (
                      <button className="btn" disabled={busy} onClick={() => void duplicate(current)}>
                        <Copy />复制为新草稿
                      </button>
                    )}
                    {current.status !== 'archived' && (
                      <button className="btn" disabled={busy} onClick={() => void archive(current)}>
                        归档
                      </button>
                    )}
                  </div>
                </div>
                <dl className="runbook-meta">
                  <div><dt>sha256</dt><dd><code>{current.sha256}</code></dd></div>
                  <div><dt>状态</dt><dd>{statusLabel[current.status]}{current.status === 'draft' ? ' · 可编辑' : ' · 不可变快照'}</dd></div>
                  {current.status !== 'draft' && <div><dt>版本</dt><dd>v{current.version}</dd></div>}
                  <div><dt>创建</dt><dd>{dateTime(current.createdAt)}</dd></div>
                  {current.updatedAt && <div><dt>更新</dt><dd>{dateTime(current.updatedAt)}</dd></div>}
                  {current.publishedAt && <div><dt>发布</dt><dd>{dateTime(current.publishedAt)}</dd></div>}
                  {current.basedOn && <div><dt>来源版本</dt><dd><code>{current.basedOn}</code></dd></div>}
                  {current.note && <div><dt>备注</dt><dd>{current.note}</dd></div>}
                </dl>
                {current.status === 'published' && (
                  <p className="muted">
                    当前已发布版本不会被修改。要调整标准：复制为新草稿 → 编辑 → 发布（版本号自动 +1）；下一轮领取使用最新发布版本，已领取的轮次保持原版本。
                  </p>
                )}
                {current.status === 'archived' && (
                  <p className="muted">已归档：不再作为「最新 published」被新领取选中，历史 attempt 仍可按固定 ref 追溯。</p>
                )}
              </article>

              {edit && current.status === 'draft' && (
                <form
                  className="runbook-editor"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void saveDraft()
                  }}
                >
                  <div className="box pad stack">
                    <div className="bar">
                      <h2>编辑草稿</h2>
                      <span className="status waiting">草稿 · 未发布</span>
                    </div>
                    <Field label="手册标题">
                      <input
                        required
                        maxLength={120}
                        value={edit.title}
                        onChange={(e) => setEdit((prev) => (prev ? { ...prev, title: e.target.value } : prev))}
                      />
                    </Field>

                    {editWorkflow && (
                      <>
                        <h3>执行步骤</h3>
                        <p className="muted">
                          五个阶段的顺序由执行器固定；这里可以修改步骤名称、步骤说明和动作归属。动作归属会决定进度里显示或回传的步骤号，
                          不能注入脚本或选择器。
                        </p>
                        <div className="runbook-workflow">
                          {editWorkflow.steps.map((step, index) => (
                            <div className="runbook-workflow-step" key={step.id}>
                              <div className="runbook-workflow-head">
                                <b>{index + 1}. {step.id}</b>
                                <small>动作：{step.actions.join('、') || '（完成核验，无新动作）'}</small>
                              </div>
                              <Field label="步骤名称">
                                <input
                                  required
                                  maxLength={100}
                                  value={step.label}
                                  onChange={(e) =>
                                    patch((content) =>
                                      content.schemaVersion === 2
                                        ? {
                                            ...content,
                                            workflow: {
                                              ...content.workflow,
                                              steps: content.workflow.steps.map((item) =>
                                                item.id === step.id ? { ...item, label: e.target.value } : item,
                                              ),
                                            },
                                          }
                                        : content,
                                    )
                                  }
                                />
                              </Field>
                              <Field label="步骤说明">
                                <textarea
                                  required
                                  rows={2}
                                  maxLength={1000}
                                  value={step.instruction}
                                  onChange={(e) =>
                                    patch((content) =>
                                      content.schemaVersion === 2
                                        ? {
                                            ...content,
                                            workflow: {
                                              ...content.workflow,
                                              steps: content.workflow.steps.map((item) =>
                                                item.id === step.id ? { ...item, instruction: e.target.value } : item,
                                              ),
                                            },
                                          }
                                        : content,
                                    )
                                  }
                                />
                              </Field>
                            </div>
                          ))}
                        </div>
                        <h3>动作归属</h3>
                        <p className="muted">11 个固定动作必须且只能归属一个步骤；把动作改到别的步骤时，原步骤会自动移除它。</p>
                        <div className="runbook-action-assign">
                          {runbookWorkflowActions.map((action) => (
                            <Field key={action} label={action}>
                              <select
                                value={workflowActionStep(edit.content, action)}
                                onChange={(e) => assignWorkflowAction(action, e.target.value)}
                              >
                                {editWorkflow.steps.map((step) => (
                                  <option key={step.id} value={step.id}>{step.label || step.id}</option>
                                ))}
                              </select>
                            </Field>
                          ))}
                        </div>
                      </>
                    )}

                    <h3>选笔记</h3>
                    <Field label="选笔记判断提示" hint="替代 comment-job 里写死的选笔记判断文字；返回 JSON 的格式仍由代码拼接。">
                      <textarea
                        required
                        rows={3}
                        maxLength={4000}
                        value={edit.content.notes.selectionPrompt}
                        onChange={(e) =>
                          patch((content) => ({ ...content, notes: { ...content.notes, selectionPrompt: e.target.value } }))
                        }
                      />
                    </Field>
                    <Field label="关键词扩展提示" hint="仅在允许扩展关键词且尚未达到上限时拼入选笔记提示。">
                      <textarea
                        required
                        rows={2}
                        maxLength={4000}
                        value={edit.content.notes.keywordExpansionPrompt}
                        onChange={(e) =>
                          patch((content) => ({ ...content, notes: { ...content.notes, keywordExpansionPrompt: e.target.value } }))
                        }
                      />
                    </Field>
                    <div className="runbook-grid two">
                      <Field label="最多扩展关键词数" hint="0 表示不允许扩展；默认 20。">
                        <input
                          type="number"
                          required
                          min={0}
                          max={50}
                          value={edit.content.notes.maxExpandedKeywords}
                          onChange={(e) =>
                            patch((content) => ({
                              ...content,
                              notes: { ...content.notes, maxExpandedKeywords: Number(e.target.value) },
                            }))
                          }
                        />
                      </Field>
                    </div>

                    <h3>评论判断与回复生成</h3>
                    <Field label="评论判断提示" hint="替代 comment-job 里写死的评论是否客户的判断文字；返回格式仍由代码拼接。">
                      <textarea
                        required
                        rows={4}
                        maxLength={4000}
                        value={edit.content.comments.decisionPrompt}
                        onChange={(e) =>
                          patch((content) => ({ ...content, comments: { ...content.comments, decisionPrompt: e.target.value } }))
                        }
                      />
                    </Field>
                    <Field label="回复生成规则" hint="拼在评论判断提示末尾，和固定格式一起发给模型。">
                      <textarea
                        required
                        rows={2}
                        maxLength={1000}
                        value={edit.content.comments.replyTemplateUsage}
                        onChange={(e) =>
                          patch((content) => ({ ...content, comments: { ...content.comments, replyTemplateUsage: e.target.value } }))
                        }
                      />
                    </Field>

                    <h3>排序与阈值</h3>
                    <Field label="排序顺序（仅白名单 5 项；勾选并按上移/下移决定尝试顺序）">
                      <div className="runbook-sorts">
                        {runbookSorts.map((sort) => {
                          const at = edit.content.sequence.sorts.indexOf(sort)
                          return (
                            <div key={sort} className={'runbook-sort' + (at >= 0 ? ' on' : '')}>
                              <label>
                                <input type="checkbox" checked={at >= 0} onChange={() => toggleSort(sort)} />
                                {sort}
                              </label>
                              {at >= 0 && (
                                <span className="runbook-order">
                                  <b>{at + 1}</b>
                                  <button type="button" aria-label={sort + ' 上移'} disabled={at === 0} onClick={() => moveSort(at, -1)}>
                                    <ArrowUp />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={sort + ' 下移'}
                                    disabled={at === edit.content.sequence.sorts.length - 1}
                                    onClick={() => moveSort(at, 1)}
                                  >
                                    <ArrowDown />
                                  </button>
                                </span>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    </Field>
                    <div className="runbook-grid two">
                      <Field label="dryLimit · 连续无新增上限" hint="连续多少篇笔记无新增留言后结束当前排序。默认 5。">
                        <input
                          type="number"
                          required
                          min={1}
                          max={100}
                          value={edit.content.sequence.dryLimit}
                          onChange={(e) =>
                            patch((content) => ({ ...content, sequence: { ...content.sequence, dryLimit: Number(e.target.value) } }))
                          }
                        />
                      </Field>
                      <Field label="blankLimit · 连续空屏上限" hint="连续多少屏没有可打开的新笔记后切换排序。默认 3。">
                        <input
                          type="number"
                          required
                          min={1}
                          max={100}
                          value={edit.content.sequence.blankLimit}
                          onChange={(e) =>
                            patch((content) => ({ ...content, sequence: { ...content.sequence, blankLimit: Number(e.target.value) } }))
                          }
                        />
                      </Field>
                    </div>

                    <h3>异常策略</h3>
                    <Field label="滚动失败 / 滚动区域缺失时">
                      <select
                        value={edit.content.exceptions.scrollRegionMissing}
                        onChange={(e) =>
                          patch((content) => ({
                            ...content,
                            exceptions: { ...content.exceptions, scrollRegionMissing: e.target.value as RunbookContent['exceptions']['scrollRegionMissing'] },
                          }))
                        }
                      >
                        {runbookScrollPolicies.map((policy) => (
                          <option key={policy} value={policy}>{scrollPolicyLabel[policy]}</option>
                        ))}
                      </select>
                    </Field>
                    {edit.content.schemaVersion === 2 && (
                      <Field label="未提交的瞬时错误（手动执行）" hint="引擎仍会硬性拦截风控、账号不符、登录失效、预算上限和提交结果未知。">
                        <select
                          value={edit.content.policies.transientRetry}
                          onChange={(e) =>
                            patch((content) =>
                              content.schemaVersion === 2
                                ? { ...content, policies: { ...content.policies, transientRetry: e.target.value as 'manual_once' | 'off' } }
                                : content,
                            )
                          }
                        >
                          {runbookTransientRetryPolicies.map((policy) => (
                            <option key={policy} value={policy}>{policy === 'manual_once' ? 'manual_once · 允许手动重试一次' : 'off · 不提供额外重试'}</option>
                          ))}
                        </select>
                      </Field>
                    )}

                    <div className="tools">
                      <button className="primary" type="submit" disabled={busy}>
                        {busy ? '正在保存…' : '保存草稿'}
                      </button>
                      <button className="btn" type="button" disabled={busy || !edit.content.sequence.sorts.length} onClick={() => void publishDraft()}>
                        保存并发布
                      </button>
                      <button className="btn" type="button" disabled={busy} onClick={() => void archive(current)}>
                        归档草稿
                      </button>
                    </div>
                    <small className="muted">
                      发布时服务端会重新校验 schema 并重算 sha256；发布后该版本不可再改。当前编辑内容仅保存在浏览器，未保存前不生效。
                    </small>
                  </div>

                  <div className="box pad stack runbook-preview-panel">
                    <h2>预览：客户端实际会发给模型的提示</h2>
                    <p className="muted">按当前（可能尚未保存）的表单内容实时拼装，只预览，不发送。</p>
                    {edit.content.schemaVersion === 2 && (
                      <div className="runbook-prompt">
                        <h3>执行步骤与动作归属</h3>
                        <pre>{workflowText(edit.content)}</pre>
                      </div>
                    )}
                    {prompts.map((prompt) => (
                      <div key={prompt.key} className="runbook-prompt">
                        <h3>{prompt.label}</h3>
                        <pre>{prompt.text}</pre>
                      </div>
                    ))}
                    <div className="runbook-prompt">
                      <h3>排序顺序</h3>
                      <pre>{edit.content.sequence.sorts.join(' → ') || '（未选择）'}</pre>
                    </div>
                    <div className="runbook-prompt">
                      <h3>阈值与异常</h3>
                      <pre>
                        {[
                          'dryLimit = ' + edit.content.sequence.dryLimit,
                          'blankLimit = ' + edit.content.sequence.blankLimit,
                          'maxExpandedKeywords = ' + edit.content.notes.maxExpandedKeywords,
                          'scrollRegionMissing = ' + edit.content.exceptions.scrollRegionMissing,
                          ...(edit.content.schemaVersion === 2
                            ? ['transientRetry = ' + edit.content.policies.transientRetry] : []),
                        ].join('\n')}
                      </pre>
                    </div>
                  </div>
                </form>
              )}

              {!edit && (
                <div className="box pad stack">
                  <h2>预览：客户端实际会发给模型的提示</h2>
                  <p className="muted">以上版本为不可变快照；以下由它的 content 拼装，只预览，不发送。</p>
                  {current.content.schemaVersion === 2 && (
                    <div className="runbook-prompt">
                      <h3>执行步骤与动作归属</h3>
                      <pre>{workflowText(current.content)}</pre>
                    </div>
                  )}
                  {prompts.map((prompt) => (
                    <div key={prompt.key} className="runbook-prompt">
                      <h3>{prompt.label}</h3>
                      <pre>{prompt.text}</pre>
                    </div>
                  ))}
                  <div className="runbook-prompt">
                    <h3>排序顺序</h3>
                    <pre>{current.content.sequence.sorts.join(' → ')}</pre>
                  </div>
                  <div className="runbook-prompt">
                    <h3>阈值与异常</h3>
                    <pre>
                      {[
                        'dryLimit = ' + current.content.sequence.dryLimit,
                        'blankLimit = ' + current.content.sequence.blankLimit,
                        'maxExpandedKeywords = ' + current.content.notes.maxExpandedKeywords,
                        'scrollRegionMissing = ' + current.content.exceptions.scrollRegionMissing,
                        ...(current.content.schemaVersion === 2
                          ? ['transientRetry = ' + current.content.policies.transientRetry] : []),
                      ].join('\n')}
                    </pre>
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </>
  )
}
