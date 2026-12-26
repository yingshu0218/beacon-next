import { realpathSync } from 'node:fs'
import { join, relative } from 'node:path'
import type { Order } from '../../packages/core/model.ts'
import type { Workspace } from '../../packages/core/workspace.ts'
import { atomic } from './updates.ts'

function verifyRun(workspace: Workspace) {
  const { cwd, runDir, attemptId } = workspace
  if (runDir !== join(cwd, 'runs', attemptId) || relative(runDir, realpathSync.native(runDir)))
    throw Error('本次执行目录已改变')
}

export function writeProgress(workspace: Workspace, order: Order, status: string, step: number,
  stats: Record<string, number>) {
  verifyRun(workspace)
  atomic(join(workspace.runDir, 'progress.json'), {
    taskId: workspace.taskId, orderId: workspace.orderId, attemptId: workspace.attemptId,
    mode: order.task.mode, status, step, stats, updated: Date.now(),
  })
}
