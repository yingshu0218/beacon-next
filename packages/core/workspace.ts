// 可在 Windows 和 macOS 上使用的相对路径。实际根目录只由执行电脑选择。
export function normalizeWorkDir(input: string) {
  const path = input.trim().normalize('NFC').replaceAll('\\', '/')
  if (!path) return ''
  const parts = path.split('/')
  if (
    path.length > 100 ||
    parts.some(
      (part) =>
        !part ||
        part !== part.trim() ||
        part.startsWith('.') ||
        part.endsWith('.') ||
        /[<>:"|?*\x00-\x1f\x7f]/.test(part) ||
        /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(\.|$)/i.test(part),
    )
  )
    throw Error('请填写根目录下的相对路径，例如「运营/线索整理」，不能使用盘符、上级目录或系统保留名')
  return path
}

export function taskDirectory(task: { id: string; workDir?: string }) {
  return normalizeWorkDir(task.workDir || '') || 'tasks/' + task.id
}

export function overlaps(a: string, b: string) {
  const left = a.toLowerCase() + '/'
  const right = b.toLowerCase() + '/'
  return left.startsWith(right) || right.startsWith(left)
}

export type Workspace = Readonly<{
  cwd: string
  runDir: string
  taskId: string
  orderId: string
  attemptId: string
}>
