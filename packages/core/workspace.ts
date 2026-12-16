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

export function taskDirectory(task: { id: string; workDir?: string; autoWorkDir?: string }) {
  return normalizeWorkDir(task.workDir || task.autoWorkDir || '') || 'tasks/' + task.id
}

// 在保存时固定可读路径。两端使用相同的文件名规则，重命名不会搬动已创建的目录。
function directoryName(value: string) {
  const cleaned = value.normalize('NFC').replace(/[<>:"|?*\\/\x00-\x1f\x7f]/g, '_')
  const name =
    Array.from(cleaned)
      .slice(0, 36)
      .join('')
      .replace(/^[. ]+|[. ]+$/g, '')
      .trim() || '_'
  try {
    return normalizeWorkDir(name)
  } catch {
    return '_' + name
  }
}

export function projectTaskDirectory(
  project: { id: string; name: string },
  name: string,
  occupied: { projectId: string; path: string; automatic: boolean }[],
) {
  const root = occupied.find((row) => row.automatic && row.projectId === project.id)?.path.split('/')[0]
  const base = directoryName(project.name)
  const leaf = directoryName(name)
  const groups = new Set(
    occupied
      .filter((row) => row.projectId !== project.id || !row.path.includes('/'))
      .map((row) => row.path.split('/')[0].toLowerCase()),
  )
  groups.add('tasks')
  let group = root || base
  if (!root) for (let n = 2; groups.has(group.toLowerCase()); n++) group = base + ' (' + n + ')'
  const prefix = group + '/' + leaf
  let path = prefix
  for (let n = 2; occupied.some((row) => overlaps(row.path, path)); n++) path = prefix + ' (' + n + ')'
  return normalizeWorkDir(path)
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
