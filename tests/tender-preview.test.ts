import {test} from 'node:test'
import assert from 'node:assert/strict'
import {contactSummary,topicPreview} from '../apps/web/daily-preview.ts'
import {dailyFocus,type DailyContact} from '../packages/core/tender-daily.ts'

const agency:DailyContact={party:'agency',company:'代理单位',role:'项目联系人',person:'陈工',projectPhones:['13000000000'],links:[]}
const winner:DailyContact={party:'winner',company:'施工单位',role:'项目经理',person:'王工',links:[]}
const buyer:DailyContact={party:'buyer',company:'采购单位',role:'采购人',person:'林先生',links:[]}
const candidate:DailyContact={...winner,party:'candidate',company:'候选单位'}
test('按结构化阶段选择首选方，候选不算中标，代理始终排在详情最后',()=>{
  const list=[agency,candidate,winner,buyer]
  for(const stage of ['candidate','notice','plan','intent','failed','subcontract'] as const){
    const view=contactSummary(dailyFocus(stage,list),list)
    assert.equal(view.primary,buyer)
    assert.equal(view.ordered.at(-1),agency)
    assert.deepEqual(view.shared,[])
  }
  for(const stage of ['award','contract','progress','acceptance'] as const){
    const view=contactSummary(dailyFocus(stage,list),list)
    assert.equal(view.primary,winner)
    assert.equal(view.ordered[0],winner)
    assert.equal(view.ordered.at(-1),agency)
  }
  assert.equal(contactSummary(dailyFocus('award',list,{disputed:true}),list).primary,buyer)
  assert.equal(list[0],agency)
})
test('缺联系人时保留该方单位，不借用另一方或同名代理的电话',()=>{
  const list=[agency,candidate,buyer]
  const focus=dailyFocus('award',list,{winner:'施工单位'})
  assert.equal(focus.company,'施工单位')
  assert.equal(focus.primaryIndex,null)
  assert.equal(contactSummary(focus,list).primary,undefined)
  assert.equal(dailyFocus('candidate',[agency,candidate]).primaryIndex,null)
  const conflict=[{...agency,company:winner.company},winner,{...winner,person:'黄工',mobile:'13000000001'}]
  const summary=contactSummary(dailyFocus('award',conflict),conflict)
  assert.equal(summary.primary?.person,'黄工')
  assert.equal(summary.more,1)
  assert.deepEqual(summary.shared,[])
})

test('谈什么保留规格和数量，无明确主题时保留第一句',()=>{
  assert.equal(topicPreview('核实采购时点，围绕400m波形护栏的安装配套对接；待确认交期。'),'400 米波形护栏的安装配套')
  assert.equal(topicPreview('围绕钢管立柱23.846吨的交货计划沟通，数量以签收为准。'),'钢管立柱23.846吨的交货计划')
  assert.equal(topicPreview('先确认旧板是否利旧。核对图纸。'),'先确认旧板是否利旧')
  assert.equal(topicPreview('范围未定，待查采购清单'),'范围未定，待查采购清单')
})
