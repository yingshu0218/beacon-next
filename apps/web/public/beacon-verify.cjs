'use strict'
// 只读核对签名版组件和文件，不调用任何业务工具。
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const crypto = require('node:crypto')
const assert = require('node:assert/strict')
const key = '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEADZJmgWNWvOOsMbMl+32/nTM1DVfx8cYavUa/Vd7hAGI=\n-----END PUBLIC KEY-----\n'
const root=process.argv[2]||path.join(process.env.APPDATA||path.join(os.homedir(),'Library','Application Support'),'Beacon')
const version=JSON.parse(fs.readFileSync(path.join(root,'active.json'),'utf8'))
assert.match(version,/^\d+\.\d+\.\d+(?:-[a-zA-Z0-9]+)?$/)
const dir=path.join(root,'versions',version)
const {payload,signature}=JSON.parse(fs.readFileSync(path.join(dir,'manifest.json'),'utf8'))
assert.ok(crypto.verify(null,Buffer.from(payload),key,Buffer.from(signature,'base64')))
const pack=JSON.parse(payload)
assert.equal(pack.version,version)
for(const [name,base64] of Object.entries(pack.files)) {
  assert.match(name,/^[a-zA-Z][\w.-]+$/)
  assert.ok(fs.readFileSync(path.join(dir,name)).equals(Buffer.from(base64,'base64')))
}
console.log(JSON.stringify({version,signed:true,protocol:pack.taskProtocol||1,files:Object.keys(pack.files).length,
  sha256:crypto.createHash('sha256').update(payload).digest('hex')}))
