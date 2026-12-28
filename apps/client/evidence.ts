import { createCipheriv, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import { evidenceBinding, evidenceUpload, type Incident, type LocalEvidence, type EvidenceUpload } from '../../packages/core/platform-evidence.ts'

// 每张执行单独立生成查看码。只在本机保存，不进入工作目录、设备快照、插件或请求参数。
export function screenshotKey(folder:string,id:string,create=false) {
  const dir=join(folder,'evidence-keys')
  const file=join(dir,z.uuid().parse(id)+'.key')
  if(create && !existsSync(file)) {
    mkdirSync(dir,{recursive:true,mode:0o700})
    writeFileSync(file,randomBytes(32),{flag:'wx',mode:0o600,flush:true})
  }
  if(!existsSync(file)) throw Error('本机没有该执行单的截图查看码')
  const key=readFileSync(file)
  if(key.length!==32) throw Error('查看码不可用')
  return key
}

export function sealEvidence(folder:string,info:Pick<Incident,'id'|'attempt'|'call'|'op'|'at'>,event:LocalEvidence):EvidenceUpload {
  const row:Incident={...info,code:event.code,stage:event.stage,samePage:event.samePage,images:[]}
  const photos:Record<string,string>={}
  for(const side of ['before','after'] as const) {
    if(!event[side]) continue
    const {image,...summary}=event[side]
    row[side]=summary
    if(image){photos[side]=image;row.images.push(side)}
  }
  let sealed:string|undefined
  if(row.images.length) {
    try {
      const iv=randomBytes(12)
      const cipher=createCipheriv('aes-256-gcm',screenshotKey(folder,row.id,true),iv)
      cipher.setAAD(Buffer.from(evidenceBinding(row)))
      sealed=Buffer.concat([iv,cipher.update(JSON.stringify(photos)),cipher.final(),cipher.getAuthTag()]).toString('base64')
    }catch{
      for(const k of row.images) row[k]!.missing='encryption'
      row.images=[]
    }
  }
  return evidenceUpload.parse({...row,sealed})
}
