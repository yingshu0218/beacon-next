import {test} from 'node:test'
import assert from 'node:assert/strict'
import {contactPreview,contactSummary,topicPreview} from '../apps/web/daily-preview.ts'

test('首选单位按全称匹配，不将代理机构的手机套给候选方，保留候选身份',()=>{
  const agency={company:'建设公司代理中心',role:'代理',person:'陈工',mobile:'13000000000',links:[]}
  const manager={company:'建设公司',role:'拟派项目经理',person:'陈工',links:[]}
  const target='建设公司（第一中标候选人，拟派项目经理陈工）；建设公司代理中心'
  assert.equal(contactSummary(target,[agency]).primary,undefined)
  assert.deepEqual(contactSummary(target,[agency,manager]),{name:'建设公司',role:'第一中标候选人',primary:manager})
})

test('每日推荐速览保留机构名、主要联系人和候选身份，区分括号内说明与下一家单位',()=>{
  assert.deepEqual(contactPreview('建设（福建）有限公司（第一中标候选人，拟派项目经理林工；直联待查）；代理单位王经理'),
    {name:'建设（福建）有限公司',role:'第一中标候选人 · 拟派项目经理林工'})
  assert.deepEqual(contactPreview('交通中心（采购联系人陈工、李工，渠道见公告）；实施单位采购部'),
    {name:'交通中心',role:'采购联系人陈工、李工'})
  assert.deepEqual(contactPreview('材料采购部（东区）'),{name:'材料采购部（东区）',role:''})
  assert.equal(contactPreview('项目负责人待核实').name,'项目负责人待核实')
})
test('谈什么保留规格和数量，无明确主题时保留第一句',()=>{
  assert.equal(topicPreview('核实采购时点，围绕400m波形护栏的安装配套对接；待确认交期。'),'400 米波形护栏的安装配套')
  assert.equal(topicPreview('围绕钢管立柱23.846吨的交货计划沟通，数量以签收为准。'),'钢管立柱23.846吨的交货计划')
  assert.equal(topicPreview('先确认旧板是否利旧。核对图纸。'),'先确认旧板是否利旧')
  assert.equal(topicPreview('范围未定，待查采购清单'),'范围未定，待查采购清单')
})
