import { defineConfig } from "vite"
import { standardFor } from "../../packages/runtime/standard.ts"

const dyGuide = standardFor('douyin_comment')!
export default defineConfig({
  // 仅嵌入本规范的动作说明，不把其他平台的动作库或可执行脚本打进中台。
  define: { BEACON_DY_ACTIONS: JSON.stringify(dyGuide.actions.map(({ id, name, method, check, stop }) =>
    ({ id, name, method, check, stop }))) },
  server: {proxy: {"/douyin-comments.md":"http://127.0.0.1:9601","/api/":"http://127.0.0.1:9601","/downloads":"http://127.0.0.1:9601"}},
  build: {outDir:"../../dist/web", emptyOutDir:true}
})
