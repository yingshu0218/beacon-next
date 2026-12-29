// 输入前按随单授权区分现场生成正文和旧单编号。原文、焦点和回执仍由页面工具逐次核实。
export function authorizedReply(cfg) {
  if(cfg.op!=='reply_comment' || cfg.armed!==true || cfg.dryRun || cfg.selfUserId!==cfg.accountId ||
      !cfg.expectedAuthor || !(cfg.maxReplies>0 && cfg.perNoteLimit>0)) return false
  const text=cfg.text
  if(typeof text!=='string' || !text.trim() || text!==text.trim() || /[\r\n]/.test(text)) return false
  return cfg.generatedReply===true ? cfg.template===undefined && text.length<=300 :
    Number.isInteger(cfg.template) && cfg.template>0
}
