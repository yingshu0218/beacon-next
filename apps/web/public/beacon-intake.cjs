// 每项任务在单独目录执行，连接文件不进入报告。
const fs = require('node:fs')
const read = name => JSON.parse(fs.readFileSync(name,'utf8').replace(/^\uFEFF/,''))
async function run(){
  const [file,action]=process.argv.slice(2)
  if(!file||!['claim','report','status'].includes(action)) throw Error('用法 node beacon-intake.cjs 连接文件.json claim、report 或 status')
  const {id,endpoint,token}=read(file)
  const url=new URL(endpoint)
  if((url.protocol!=='https:'&&url.origin!=='http://127.0.0.1:'+url.port)||url.username||url.password||
    !['/api/tenders/intake/agent','/api/tenders/daily/agent'].includes(url.pathname)||url.search||url.hash||!id||!/^[a-f0-9]{64}$/.test(token)) throw Error('请核对连接文件')
  const previous=fs.existsSync('brief.json')&&read('brief.json')
  if(action!=='status'&&(previous ? previous.job.id!==id : action==='report'||fs.existsSync('result.json'))) throw Error('请使用本批独立目录，先领取任务')
  const body=action!=='report'?{id,action}:previous.job.stage==='daily'?{id,action,report:read('result.json')}:{...read('result.json'),id,action:previous.job.stage}
  if(JSON.stringify(body).includes(token))throw Error('禁止回传连接凭据')
  const res=await fetch(url,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(45000)})
  const data=await res.json()
  if(!res.ok)throw Error(data.error||'Beacon 未接收')
  if(action==='claim')fs.writeFileSync('brief.json',JSON.stringify(data,null,2),{mode:0o600})
  const j=data.job||data
  if(action!=='claim')fs.writeFileSync('receipt.json',JSON.stringify(j,null,2),{mode:0o600})
  console.log(j.id,j.stage,j.state,'序号',j.seq??'-','条数',j.count,j.result?.outcome||'')
}
run().catch(e=>{console.error(e.message);process.exitCode=1})
