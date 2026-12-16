// 仅由 Beacon 校验过的客户端通过临时 --patch 加载，不改动用户的 DSH 配置。
export const name = 'beacon-dsh-project'
export const inject = ['workspaceRegistry', 'agents', 'agentDefaultModel', 'sessions', 'sessionTitle', 'permissionPresets']

export function apply(ctx) {
  const exit = ctx.get('appExit')
  createConversation(ctx).then(() => exit(0), () => exit(1))
}

async function createConversation(ctx) {
  await ctx.get('loader')?.await()
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  const { cwd, project, sessionId, title } = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  // DSH 按规范路径复用已有工作区，保留用户修改过的名称。
  const workspace = await ctx.workspaceRegistry.create(cwd, project)
  const { agent } = await ctx.agents.create({
    sessionId,
    meta: { cwd: workspace.path },
    agentOptions: { ...ctx.agentDefaultModel.currentSelection() },
  })
  await agent.whenIdle()
  const session = agent.session
  ctx.permissionPresets.set(session, 'read-only')
  const accepted = ctx.sessionTitle.rename(session, title)
  await ctx.sessions.flush(session)
  await workspace.attachSession(session.id)
  if (!workspace.sessionIds.includes(session.id)) throw Error('DSH 工作区未保存会话')
  process.stdout.write(JSON.stringify({
    workspaceId: workspace.id, sessionId: session.id, cwd: workspace.path, title: accepted.title,
  }))
}
