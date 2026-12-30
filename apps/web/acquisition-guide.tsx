import { Copy, Download } from 'lucide-react'
import { useApp } from './ui'

const skill = '/skills/beacon-acquisition/SKILL.md'

export function AcquisitionGuide({ projectId, dy, dm = false }: { projectId?: string; dy: boolean; dm?: boolean }) {
  const { notify } = useApp()
  const platform = dy ? '抖音' : '小红书'
  const taskName = dy?'评论区获客':dm ? '评论区私信获客' : '评论区留言获客'
  const endpoint = location.origin + '/mcp'
  async function copy() {
    const instruction = [
      projectId
        ? '请用 beacon-acquisition 继续配置' + platform + taskName + '项目，先用 beacon_project_get 读取 projectId ' +
          projectId +
          '。'
        : '请用 beacon-acquisition 引导我新建一个' + platform + taskName + '项目。先问我的业务和服务范围。',
      '使用 Beacon 管理 MCP ' + endpoint + '，若未安装 Skill，请先阅读 ' + location.origin + skill + '。',
      dy?'使用统一模板 dy_comment，选择 dyChannels 为 comment、dm、comment_dm 或 dm_comment。按渠道设置目标和单作品上限，默认单作品留言 3 人、私信 10 人。筛选要求 criteria、留言参考 replyHint 和私信参考 message 可选。Agent 根据项目与评论判断客户和生成正文。'
          : dm ? '模板为 xhs_comment_dm。可填客户筛选要求 criteria 和私信语义参考 message。未限定检索时 Agent 自主选词，区分企业买方与同行推广。结合原评说明己方真实业务并邀请回复。先拟好首信并预审，再申请关注。先核对主页关注状态，已关注仅接续本单已确认新增关注的待发首信，其他跳过。未关注先关注并回读确认后再私信。仅发首信。'
            : '模板为 xhs_leads。可填客户筛选要求 criteria 和留言语义参考 replyHint。未限定检索时 Agent 自主选词。企业买方可入选，排除推广。只在原评下介绍本项目能满足需求的业务，邀请在站内继续沟通，不替同行答疑。',
      '只保存我确认的配置，不绑定账号、不下发任务、不发消息。',
      '无法连接时整理成可手填的字段并说明未保存。',
    ].join('\n')
    try {
      await navigator.clipboard.writeText(instruction)
      notify('已复制，粘贴到 AI 对话中即可开始')
    } catch {
      window.prompt('请复制到 AI 对话', instruction)
    }
  }

  return (
    <div className="stack guide">
      <h3>{projectId ? '用 AI 补齐配置' : '用 AI 开始'}</h3>
      <p>将指令发给 Codex、Hermes 或 WorkBuddy，确认任务类型、搜索词和项目资料后再保存。</p>
      <button className="primary" onClick={copy}>
        <Copy />
        复制 AI 引导指令
      </button>
      <details>
        <summary>接入管理 MCP 与下载 Skill</summary>
        <p>在 AI 工具中连接下方中台地址。未接入时也可复制 AI 整理的内容手动填写。</p>
        <code>{endpoint}</code>
        <a className="btn" href={skill} download="SKILL.md">
          <Download />
          下载获客 Skill
        </a>
      </details>
    </div>
  )
}
