import type { State } from '../../packages/core/model.ts'

// 测试中台网页与管理 MCP 共用完整联系记录和逐轮回执。执行器内部去重、未决索引仍仅供设备使用。
export function publicContacts(state: State): State {
  return {
    ...state,
    operations: undefined,
    archivedPlans: undefined,
    clearedDeliveries: undefined,
    legacyMutualReceipts: undefined,
    protectedOrders: undefined,
    xhsHistory: undefined,
    xhsDmHistory: undefined,
    dyHistory: undefined,
    dyDmHistory: undefined,
    orders: state.orders.map(order => order.dyPending ? { ...order, dyPending: undefined } : order),
  }
}
