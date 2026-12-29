import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
import {reconcileXhs} from '../packages/core/xhs-reconcile.ts'

// 仅只读预演。导入由中台启动时从私有数据目录读取 xhs-reconcile.json。
const [database,manifest,mode]=process.argv.slice(2)
if(!database || !manifest || mode!=='--dry-run') throw Error('必须指定数据库、核对清单和 --dry-run')
const db=new DatabaseSync(database,{readOnly:true})
try {
  const data=db.prepare('SELECT data FROM workspace WHERE id=1').get()?.data
  if(typeof data!=='string') throw Error('未找到工作区')
  const snapshot=JSON.parse(data)
  const results=reconcileXhs(snapshot.state,JSON.parse(readFileSync(manifest,'utf8')))
  console.log(JSON.stringify({mode,results}))
} finally { db.close() }
