// 保留桌面连接器路径，复用通用协议和当前项目工作目录。
process.argv[3]='WorkBuddy'
require('./beacon-task-mcp.cjs')
