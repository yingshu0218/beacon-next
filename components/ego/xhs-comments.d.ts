/* xhs-comments.js 的最小类型契约，供 TS 侧测试导入纯函数。 */
export function filterTarget(label: string): { nth: number; active: boolean } | null
export function readResults(input: { keyword: string; id?: string; checkOnly?: boolean }): unknown
export const navigation: Record<string, (page: unknown, cfg: Record<string, unknown>, ctx: unknown) => Promise<Record<string, unknown>>>
