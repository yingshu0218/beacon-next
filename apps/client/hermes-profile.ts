import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { taskTools } from './dsh-manual.mjs'
import { atomic } from './updates.ts'

export const hermesProfile='beacon-worker'
const plugin='beacon-execution'

// 只在专用 profile 内创建，不改默认配置、模型、凭据和项目目录。
export function configureHermes(component:string,folder:string,root=join(process.env.LOCALAPPDATA||'', 'hermes'),create=false){
  const profile=join(root,'profiles',hermesProfile)
  const dir=join(profile,'plugins',plugin)
  const marker=join(dir,'.beacon-managed')
  if(!existsSync(marker)){
    if(!create)return false
    if(existsSync(profile))throw Error('Hermes 的 beacon-worker 已被占用，已保留原配置')
    mkdirSync(join(root,'profiles'),{recursive:true})
    mkdirSync(profile)
    mkdirSync(dir,{recursive:true})
    writeFileSync(join(profile,'config.yaml'),'plugins:\n  enabled: [beacon-execution]\nplatform_toolsets:\n  cli: [beacon]\ntools:\n  tool_search:\n    enabled: "off"\n',{flag:'wx'})
    writeFileSync(marker,'1',{flag:'wx'})
  }
  const source=JSON.parse(readFileSync(join(component,'hermes-plugin.json'),'utf8')).source
  const put=(name:string,value:string)=>{
    const path=join(dir,name)
    if(existsSync(path)&&readFileSync(path,'utf8')===value)return
    const tmp=path+'.'+crypto.randomUUID()+'.tmp'
    writeFileSync(tmp,value,{mode:0o600,flag:'wx'})
    renameSync(tmp,path)
  }
  atomic(join(dir,'beacon.json'),{folder,bridge:join(component,'beacon-task-mcp.cjs'),tools:taskTools})
  put('__init__.py',source)
  put('plugin.yaml',JSON.stringify({name:plugin,version:'1.0.0',description:'Beacon execution tools',
    provides_tools:taskTools.map(t=>t.name),provides_hooks:['pre_api_request','post_api_request']}))
  return true
}
