export const manualTools: { name: string; description: string; inputSchema: object }[]
export const taskTools: typeof manualTools
export function streamClock(ctx: { on?: (key:string,listener:(e:Record<string,any>)=>void)=>void }): (session:object)=>{start:number,end:number}|undefined
export function apply(ctx: { tools: { register: (tool: any) => void } }, config?: { folder?: string }): void
