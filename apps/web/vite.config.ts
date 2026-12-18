import { defineConfig } from "vite"
export default defineConfig({
  server: {proxy: {"/douyin-comments.md":"http://127.0.0.1:9601","/api/":"http://127.0.0.1:9601","/downloads":"http://127.0.0.1:9601"}},
  build: {outDir:"../../dist/web", emptyOutDir:true}
})
