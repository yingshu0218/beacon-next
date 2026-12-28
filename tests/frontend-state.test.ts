import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { DeviceEnvironment } from '../apps/web/resources.tsx'
import { metricDisplay, quantity } from '../apps/web/ui.tsx'
import { recoveryLimit, type Device, type Order } from '../packages/core/model.ts'

test('评论预演计量已读作品，实发按确认发送，互关按主页与关注分别计量', () => {
  for (const kind of ['dy_comment','xhs_leads','dy_comment_dm','xhs_comment_dm','xhs_mutual','dy_mutual']) {
    const o={task:{kind},write:false,stats:{read:5,sent:2,followed:3}} as unknown as Order
    const mutual=kind.endsWith('_mutual')
    assert.equal(quantity(o),5)
    assert.deepEqual(metricDisplay(o),{label:mutual?'已读主页':'已读作品',unit:'个'})
    o.write=true
    assert.equal(quantity(o),mutual?3:2)
    assert.deepEqual(metricDisplay(o),{label:mutual?'新增关注':kind.endsWith('_dm')?'成功私信':'成功留言',unit:mutual?'人':'条'})
  }
  assert.equal(recoveryLimit({}),3)
  for(const maxRecoveries of [0,1,2]) assert.equal(recoveryLimit({policy:{limits:{maxRecoveries}}} as Order),maxRecoveries)
})

test('设备可选服务不误报，授权、断开、失效和工作目录异常保持可见',()=>{
  const device={env:{Hermes:'仅收单，未调用','模型接口':'未调用','招投标研判':'未开启','WorkBuddy 接单':'未接入',
    'Ego Browser':'未检测到 Profile',授权:'未授权',本机:'连接已断开',登录:'已过期',工作根目录:'不可用，请检查目录和权限',
    'DSH 自动调用':'默认模型不可用',账号:'执行时核对'}} as unknown as Device
  const html=renderToStaticMarkup(createElement(DeviceEnvironment,{device}))
  const [visible,optional]=html.split('<details>')
  assert.equal(visible.match(/class="warn"/g)?.length,6)
  assert.match(optional,/仅收单，未调用/)
  assert.match(optional,/可选功能（4）/)
  assert.doesNotMatch(optional,/class="warn"/)
})

test('客户端区分授权窗口、执行阶段、待核实与历史，进度只展示一次轮次',()=>{
  const view=runInNewContext(readFileSync('apps/client/ui.js','utf8')+'\n;({inboxState,progressText})',{
    document:{getElementById:()=>({}),querySelectorAll:()=>[]},
    window:{beacon:()=>new Promise(()=>{})},setInterval:()=>{},
  })
  const base={name:'测试',workspace:{orderId:'a'},protocol:2,guides:{},round:2,start:1,deadline:Date.now()+60000,
    available:true,goal:{completed:2,remaining:3,target:5}}
  const state=(changes:object)=>view.inboxState({...base,...changes})
  assert.equal(state({}).claimable,true)
  assert.equal(state({available:false}).claimable,false)
  assert.equal(state({start:Date.now()+1000}).claimable,false)
  assert.equal(state({manual:{phase:'running'}}).claimable,false)
  for(const row of [{deadline:1},{manual:{phase:'finished',orderStatus:'done'}},{protocol:undefined}]){
    assert.equal(state(row).archive,true)
    assert.equal(state(row).claimable,false)
  }
  const manual={phase:'failed',orderStatus:'review',stats:{sent:2,invitations:1,pendingQuota:1,unresolved:1}}
  assert.equal(state({manual}).text,'待核实')
  assert.equal(state({manual}).archive,false)
  assert.match(state({manual:{...manual,stats:{uncertain:1}}}).text,/提交待核对.*请勿重复提交/)
  const progress=view.progressText({...base,manual})
  assert.equal(progress.match(/第 2 轮/g)?.length,1)
  assert.match(progress,/已发送 2.*待处置首信 1.*未决占用 1/)
  assert.doesNotMatch(progress,/sent|invitations|pendingQuota|undefined|NaN/)
  assert.equal(state({manual:{phase:'finished',orderStatus:'waiting'},nextAttempt:'next'}).claimable,true)
})
