import {contactParties,type BusinessContact,type ContactParty} from '../../packages/core/tender-mining'
import './tender-contact.css'

export function PartyBadge({party='unknown'}:{party?:ContactParty}){
  return <span className={'contact-party '+party}>{contactParties[party]}</span>
}

export function ContactFields({contact:c,compact=false,shared=c?.projectPhones}:{contact?:BusinessContact;compact?:boolean;shared?:string[]}){
  const alias=c?.person&&/^(?:[\u4e00-\u9fff]{1,3}(?:先生|女士|老师|经理|主任|师傅|总|工)|.*[*某×].*)$/.test(c.person)?c.person:''
  const fields=[
    ['姓名',alias?'':c?.person],['职务',c?.position],['手机',c?.mobile],['地址',c?.address],
  ]
  return <span className={'business-fields'+(compact?' compact':'')}>
    {fields.map(([label,value])=><span key={label}>
      <span className="business-label">{label}</span>
      <span className={value?'business-value':'business-empty'} title={value||undefined}>
        {value||'暂无'}{label==='姓名'&&alias&&<span className="business-value">（{alias}）</span>}
      </span>
    </span>)}
    {!!shared?.length&&<span className="business-shared"><span className="business-label">项目共用手机</span>
      <span>{shared.join('、')}</span>
    </span>}
    {compact&&!c?.mobile&&c?.channel&&/^0[\d -]+$/.test(c.channel)&&
      <span className="business-shared"><span className="business-label">办公座机</span><span>{c.channel}</span></span>}
  </span>
}
