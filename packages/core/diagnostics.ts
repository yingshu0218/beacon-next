import type { Platform } from './model.ts'

// 网络协议只传枚举和完成步数，页面标题、账号和异常原文不进入回执。
export const diagnosticNames = {
  environment: '环境检测',
  browser: '浏览器验收',
  account: '账号核验',
} as const
export const diagnosticSteps = {
  environment: ['组件验签和文件校验', '隔离执行器自测', '刷新本机服务', '检测 Ego Profile'],
  browser: ['组件验签和文件校验', '确认 Profile', '打开隔离页', '定位并输入', '回读和清空', '关闭测试空间'],
  account: ['组件验签和文件校验', '确认 Profile', '打开平台首页', '核对绑定账号', '关闭测试空间'],
} as const
export const diagnosticErrors = {
  package: '组件校验失败，请切换到上一个可用版本并检查安装文件。',
  runner: '隔离自测未通过，请核对执行器版本并回滚组件。',
  profile: '未找到指定的浏览器环境，请启动 Ego，完成引导后重新检测。',
  ego: 'Ego 未返回有效回执，请检查程序路径、运行状态和任务空间。',
  page: '未能确认目标页，请检查网络和页面是否可访问。',
  input: '输入框定位或输入失败，请检查浏览器是否允许操作。',
  readback: '输入内容回读或清空失败，请在本机检查输入环境。',
  login: '需要登录或人工验证，请在对应的 Ego Profile 内完成后再核验。',
  mismatch: '当前账号与项目绑定不符，请检查设备、Profile 和账号标识。',
  unknown: '未能确认账号，请检查页面是否加载完整及平台账号入口。',
  close: '测试空间未确认关闭，请在本机核对该空间。',
  expired: '已超时，请确认设备在线且没有其他任务。',
  changed: '版本、授权范围或项目绑定已变化，请重新检测。',
  interrupted: '检测已中断，请检查设备状态后重试。',
} as const
export type DiagnosticKind = keyof typeof diagnosticNames
export type DiagnosticError = keyof typeof diagnosticErrors
export type DiagnosticReceipt = { id: string; passed: number; error?: DiagnosticError }
export type Diagnostic = DiagnosticReceipt & {
  kind: DiagnosticKind
  automatic: boolean
  version: string
  profile?: string
  projectId?: string
  platform?: Platform
  created: number
  updated: number
  deadline: number
  status: 'queued' | 'running' | 'done' | 'failed'
}
export type DiagnosticRequest = Pick<Diagnostic, 'id' | 'kind' | 'version' | 'profile' | 'platform'> & {
  remaining: number
  expected?: string
}
export const pendingCheck = (c: Diagnostic) => c.status === 'queued' || c.status === 'running'
export const publicInterval = 60_000
