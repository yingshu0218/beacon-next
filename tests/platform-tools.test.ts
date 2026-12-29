import '../packages/runtime/task-tools.ts'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {dyComments,legacyDyComments,xhsComments,dyCommentMessages,xhsCommentMessages} from '../packages/runtime/comment-tools.ts'
import {followProof,messageProof,searchScope} from '../packages/runtime/mutual-tools.ts'
import {chatReply,secondSentence} from '../packages/core/recruitment.ts'
import type {Order} from '../packages/core/model.ts'
import {reviewChoice} from '../packages/runtime/tender-research.ts'
import {proofSchema} from '../packages/core/operations.ts'
import {notSubmitted} from '../packages/runtime/ego.ts'

test('留言和私信均现场生成，旧单保留原编号授权',()=>{
  const base={commentId:'123',reason:'有明确需求'}
  const generated={...base,text:'请问您方便的时间？'}
  assert.throws(()=>legacyDyComments.comment.schema.parse(generated))
  assert.throws(()=>dyComments.comment.schema.parse({...base,template:0}))
  assert.throws(()=>dyComments.comment.schema.parse({...generated,template:1}))
  assert.throws(()=>dyComments.comment.schema.parse({...base,template:1}))
  assert.ok(legacyDyComments.comment.schema.parse({...base,template:1}))
  for(const op of [dyComments.comment,xhsComments.comment,dyCommentMessages.message,xhsCommentMessages.message]) {
    assert.ok(op.schema.parse(generated))
    for(const text of ['','a\nb','a'.repeat(301)]) assert.throws(()=>op.schema.parse({...base,text}))
  }
  assert.ok(!dyComments.message&&!xhsComments.message&&!dyCommentMessages.follow&&!dyCommentMessages.comment)
  assert.ok(xhsCommentMessages.follow&&!xhsCommentMessages.comment)
})
test('关注结果不明仅做一次读取，已确认和申请中不重复触发',async()=>{
  let reads=0
  const verify=async()=>{reads++;return {target:'u',after:'unknown'}}
  for(const [after,result] of [['followed','confirmed'],['unfollowed','failed'],['requested','requested']])
    assert.equal((await followProof('u',{target:'u',after},verify)).result,result)
  assert.equal(reads,0)
  assert.equal((await followProof('u',{target:'v',after:'followed'},verify)).result,'unknown')
  assert.equal(reads,1)
})
test('不同目标、拒收、缺失回执和草稿都不能作为发送成功',()=>{
  const ok={target:'a',sent:true,message_id:'123',message_text:'你好'}
  assert.equal(messageProof(ok,'a','你好').result,'confirmed')
  for(const fields of [{target:'b'},{message_id:''},{rejected:true},{uncertain:true},{message_text:'不同内容'},{needs_check:true}])
    assert.notEqual(messageProof({...ok,...fields},'a','你好').result,'confirmed')
  assert.ok(!notSubmitted({mayHaveSubmitted:true,beforeSubmit:true}))
  assert.throws(()=>proofSchema.parse({...ok,result:'confirmed'}))
})
test('搜索限定和招聘授权不由工具自行放宽',()=>{
  const o={policy:{limits:{keywords:['行业']}}} as Order
  assert.throws(()=>searchScope(o,'扩大范围'))
  assert.throws(()=>secondSentence({companies:{A:'企业'}},'A'))
  assert.match(secondSentence({companies:{A:'企业'},allowFollowUp:true},'A'),/企业/)
  assert.equal(chatReply({reply:'固定'},{text:'改写'}),'固定')
  assert.equal(chatReply({contentMode:'pool',replies:['原文']},{template:1}),'原文')
  assert.throws(()=>chatReply({contentMode:'context'},{text:'保证录用'}))
})
test('公告研判只可选定范围内的来源，禁止自行指定任意地址',()=>{
  assert.ok(reviewChoice.parse({op:'read',index:0}))
  assert.throws(()=>reviewChoice.parse({op:'read',index:20}))
  assert.throws(()=>reviewChoice.parse({op:'related',index:0,url:'https://example.com'}))
})
