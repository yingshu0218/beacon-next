import {DatabaseSync} from 'node:sqlite'
import {readFileSync,writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {reconcileXhs} from '../packages/core/xhs-reconcile.ts'

// 默认只读预演。写入仅限停服窗口，保留原 workspace 离线备份，整个批次一起提交或回滚。
const [database,manifest,mode,backup]=process.argv.slice(2)
if(!database || !manifest || !['--dry-run','--apply'].includes(mode)) throw Error('必须指定数据库、核对清单与执行模式')
const apply=mode==='--apply'
if(apply && (!backup || execFileSync('systemctl',['show','-p','ActiveState','--value','beacon-next'],{encoding:'utf8'}).trim()!=='inactive'))
  throw Error('写入前须停服并指定新备份路径')
const db=new DatabaseSync(database,{readOnly:!apply})
try {
  db.exec(apply?'BEGIN IMMEDIATE':'BEGIN')
  const data=db.prepare('SELECT data FROM workspace WHERE id=1').get()?.data
  if(typeof data!=='string') throw Error('未找到工作区')
  const snapshot=JSON.parse(data)
  const results=reconcileXhs(snapshot.state,JSON.parse(readFileSync(manifest,'utf8')))
  if(apply && Object.keys(results).length) {
    writeFileSync(backup,data,{flag:'wx',mode:0o600,flush:true})
    if(db.prepare('UPDATE workspace SET data=? WHERE id=1').run(JSON.stringify(snapshot)).changes!==1)
      throw Error('工作区未更新')
  }
  db.exec('COMMIT')
  console.log(JSON.stringify({mode,results}))
} finally { db.close() }
