import { z } from 'zod'

const name=z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.]{0,63}$/)
const stamp=z.int().nonnegative()
const view=z.strictObject({
  at:stamp,label:z.string().regex(/^p\d{1,8}$/),
  route:z.enum(['profile','chat','search','detail','other']),
  popup:z.enum(['none','toast','dialog']),
  notice:z.enum(['none','verification','rate','restriction','login','greetingLimit']),
  restriction:z.enum(['restrictedSelf','restrictedTarget','restrictedUnknown']).optional(),
  hint:z.boolean(),editor:z.boolean(),relation:z.enum(['unknown','followed','unfollowed']),
  missing:z.enum(['capture','size','encryption','navigation']).optional(),
}).refine(v=>!v.restriction || (v.notice==='restriction' && v.popup!=='none'))
const frame=view.safeExtend({image:z.string().max(300000).startsWith('/9j/').base64().optional()})
export const localEvidence=z.strictObject({
  code:name,stage:z.enum(['before','after','closing','unavailable']),
  before:frame.optional(),after:frame.optional(),samePage:z.boolean().optional(),
})
export type LocalEvidence=z.infer<typeof localEvidence>
export const incident=z.strictObject({
  id:z.uuid(),attempt:z.uuid(),call:z.uuid(),op:name,at:stamp,code:name,
  stage:localEvidence.shape.stage,samePage:z.boolean().optional(),before:view.optional(),after:view.optional(),
  images:z.array(z.enum(['before','after'])).max(2),
})
export type Incident=z.infer<typeof incident>
export const evidenceUpload=incident.extend({
  sealed:z.string().min(44).max(820000).base64().optional(),
}).refine(v=>Boolean(v.images.length)===Boolean(v.sealed) && v.images.every(k=>v[k] && !v[k].missing))
export type EvidenceUpload=z.infer<typeof evidenceUpload>
export type EvidencePage={rows:Incident[],before?:number}
export const evidenceBinding=(row:Incident)=>[row.id,row.attempt,row.call,row.op,row.at,row.code].join('/')
