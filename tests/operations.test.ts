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
