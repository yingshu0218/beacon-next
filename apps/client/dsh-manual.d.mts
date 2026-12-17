export const manualTools: { name: string; description: string; inputSchema: object }[]
export function apply(ctx: { tools: { register: (tool: any) => void } }, config?: { folder?: string }): void
