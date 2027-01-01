import { OperationJournal } from '../packages/runtime/operation-journal.ts'
import type { Order } from '../packages/core/model.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

const tool = 'apps/web/public/beacon-verify.cjs'
const instructions = readFileSync('apps/web/public/beacon-agent.txt', 'utf8')
const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex')

test('Windows 验证指令中的工具指纹和下载文件一致', () => {
  assert.ok(instructions.toLowerCase().includes(sha256(readFileSync(tool))))
})

test('签名组件核对全部文件，拒绝文件或签名变更', t => {
  const version='2.0.0',root=mkdtempSync(join(tmpdir(),'Beacon 验收-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const dir=join(root,'versions',version)
  mkdirSync(dir,{recursive:true})
  const {publicKey,privateKey}=generateKeyPairSync('ed25519')
  const verifier=join(root,'verify.cjs')
  const key=publicKey.export({type:'spki',format:'pem'})
  writeFileSync(verifier,readFileSync(tool,'utf8').replace(/^const key = .*$/m,'const key = '+JSON.stringify(key)))
  writeFileSync(join(root,'active.json'),JSON.stringify(version))
  const guide=join(dir,'ego-operation-guide.md')
  writeFileSync(guide,'规范')
  const payload=JSON.stringify({version,taskProtocol:2,files:{'ego-operation-guide.md':Buffer.from('规范').toString('base64')}})
  const signature=sign(null,Buffer.from(payload),privateKey).toString('base64')
  const manifest=join(dir,'manifest.json')
  writeFileSync(manifest,JSON.stringify({payload,signature}))
  const verify=()=>spawnSync(process.execPath,[verifier,root],{encoding:'utf8',timeout:15000})
  const clean=verify()
  assert.equal(clean.status,0,clean.stderr)
  assert.deepEqual(JSON.parse(clean.stdout),{version,signed:true,protocol:2,files:1,sha256:sha256(payload)})
  writeFileSync(guide,'changed')
  assert.equal(verify().status,1)
  writeFileSync(guide,'规范')
  writeFileSync(manifest,JSON.stringify({payload:payload+' ',signature}))
  assert.equal(verify().status,1)
})

test('许可前归属登记失败禁止 armed，损坏主记录不得被迟到回执覆盖',t=>{
  const folder=mkdtempSync(join(tmpdir(),'beacon-owner-'))
  t.after(()=>rmSync(folder,{recursive:true,force:true}))
  const order={id:'o',attempts:[{id:'r'}],start:1,deadline:Date.now()+60000,account:{platform:'抖音',profile:'p',account:'a'},
    project:{id:'test'},task:{kind:'dy_mutual'}} as unknown as Order
  const binding={id:'o',attempt:'r',owner:'b'.repeat(64)}
  const intent={operationId:crypto.randomUUID(),target:'u',action:'follow' as const,reason:'测试',profile:'p',account:'a'}
  const journal=new OperationJournal(folder)
  const dir=join(folder,'receipts','operations'),index=join(dir,'owners')
  writeFileSync(index,'unreadable')
  assert.throws(()=>journal.begin(order,binding,intent))
  assert.ok(journal.blocked('other','q','b'))
  rmSync(index)
  const row=journal.begin(order,binding,intent)
  const file=join(dir,intent.operationId+'.json')
  const permit={operationId:intent.operationId,keys:JSON.parse(readFileSync(file,'utf8')).keys,deadline:order.deadline}
  row.arm(permit)
  writeFileSync(file,'{')
  assert.throws(()=>row.result({operationId:intent.operationId,account:'a',target:'u',eventId:crypto.randomUUID(),
    result:'unknown',detail:'未知',at:Date.now()}))
  assert.throws(()=>journal.acknowledge(intent.operationId,'confirmed'))
  assert.equal(readFileSync(file,'utf8'),'{')
  assert.equal(journal.protection(order,'u').follow,'protected')
})
