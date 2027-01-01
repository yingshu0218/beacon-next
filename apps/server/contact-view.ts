import { isCommentTask, type State } from '../../packages/core/model.ts'

// 测试中台网页与管理 MCP 共用完整联系记录和逐轮回执。执行器内部去重、未决索引仍仅供设备使用。
export function publicContacts(state: State): State {
  return {
    ...state,
    operations: undefined,
    businessRecords:state.operations?.map(({id,kind,orderId,attemptId,agent,projectId,account,platform,at,status,taskName,policy,intent,evidence})=>({
      id,orderId,attemptId,agent,projectId,account,platform,at,status,taskName,policy,
      ...(isCommentTask(kind) && {noteId:intent.noteId}),
      target:intent.target,action:intent.action,reason:intent.reason,
      evidence:evidence.map(({eventId,accepted,detail,agent,attemptId,orderId,recorded,correction,receiptId})=>({
        eventId,accepted,detail,agent,attemptId,orderId,recorded,correction,receiptId
      }))
    })),
    archivedPlans: undefined,
    clearedDeliveries: undefined,
    legacyMutualReceipts: undefined,
    protectedOrders: undefined,
    xhsHistory: undefined,
    xhsDmHistory: undefined,
    dyHistory: undefined,
    dyDmHistory: undefined,
    // 公开看板只需判断是否可补量，不下发旧版抖音待核作品编号。
    orders: state.orders.map(order => ({ ...order,dyPending:undefined,...(order.dyPending && {hasPendingAction:true}),
      attempts:order.attempts.map(a=>({...a,receipts:undefined,xhsReads:undefined,manual:a.manual&&{...a.manual,owner:""}})) })),
  }
}
