/** 在本次任务的独立目录使用 Node.js 24 运行。只有连接文件含密钥，不能上传或写入报告。 */
const fs = require('node:fs')
const load = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
const save = (file, value) => fs.writeFileSync(file, JSON.stringify(value, null, 2), { encoding:'utf8', mode:0o600 })

async function main() {
  const [file, action, ...args] = process.argv.slice(2)
  if (!file || !['claim','lookup','report'].includes(action))
    throw Error('用法 node beacon-mining.cjs 连接文件.json claim | lookup 关键词 | report')
  const { endpoint, token, id } = load(file)
  const url = new URL(endpoint)
  if ((url.protocol !== 'https:' && url.origin !== 'http://127.0.0.1:' + url.port) ||
    url.username || url.password || url.pathname !== '/api/tenders/mining/agent' || url.search || url.hash ||
    !/^[a-f0-9]{64}$/.test(token) || typeof id !== 'string') throw Error('请核对挖掘连接文件')
  if (action !== 'claim' || fs.existsSync('brief.json')) {
    if (load('brief.json').job.id !== id) throw Error('请在本任务独立目录操作，禁止混用其他任务的资料')
  }
  if (action === 'claim' && !fs.existsSync('brief.json') && fs.existsSync('result.json'))
    throw Error('已有其他报告，请使用空目录领取')
  const body = { action, id }
  if (action === 'report') {
    body.report = load('result.json')
    if (JSON.stringify(body.report).includes(token)) throw Error('请移除报告中的连接凭据')
  }
  if (action === 'lookup') body.query = args.join(' ')
  const res = await fetch(url, { method:'POST', redirect:'error', signal: AbortSignal.timeout(45000),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(body) })
  const json = await res.json()
  if (!res.ok) throw Error(json.error || '中台未接收')
  if (action === 'claim') {
    save('brief.json', json)
    console.log(json.job.name, json.job.state, json.seeds.length, '条线索已写入 brief.json')
  } else if (action === 'lookup') {
    save('lookup.json', json)
    console.log('已写入 lookup.json，匹配公告', json.notices.length, '条，挖掘资料', json.findings.length, '条')
  } else console.log('回执', json.id, json.state, '线索', json.count, '工程', json.works, '外部资料', json.findings)
}
main().catch(e => { console.error(e.message); process.exitCode = 1 })
