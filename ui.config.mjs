import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'node:path'
import { kanbanBoardAdapter } from './vendor/zelo/packages/platform-admin/config/kanbanBoardAdapter.ts'
const pkg = 'vendor/zelo/packages/', arc = pkg+'ui-arc/vendor/registry/', admin = pkg+'platform-admin/src/'
export default defineConfig({
  publicDir: false,
  plugins:[react(),kanbanBoardAdapter(),{
    name:'devflow-column-slots', enforce:'pre',
    transform(code,id) {
      if (!id.endsWith('/kanban-board/archive/reference-runtime.js')) return;
      return code.replace('className: A().columnName, children: e.name','className: A().columnName, children: business.renderHeader(e)')
        .replace('children: [u, (0, n.jsx)(c.N, { initial: !1, children: m ?', 'children: [u, u.length ? null : business.renderEmpty(), (0, n.jsx)(c.N, { initial: !1, children: m ?')
    }
  },{
    name:'local-design-locale', enforce:'pre',
    resolveId(id,importer){ if(id==='../../app/locale' && importer?.endsWith('/kanban-board/KanbanBridge.tsx')) return resolve('src/app/locale.ts') },
    transform(code,id){if(id.endsWith('.tsx')&&id.includes('/ui-arc/')) return code.replaceAll('Clear search','清除搜索').replaceAll('Close dialog','关闭弹窗').replaceAll('Dismiss notification','关闭通知')}
  }],
  resolve:{alias:{'@/lib/motion-tokens':resolve(arc+'motion-tokens.ts'),'@/lib/usePrefersReducedMotion':resolve(admin+'lib/usePrefersReducedMotion.ts'),'@admin':resolve(admin),'@arc':resolve(arc+'components'),'@rental-os/platform-contracts':resolve('vendor/zelo/radii.ts'),'next/image':resolve('src/image.ts')}},
  define:{'process.env.NODE_ENV':JSON.stringify('production')},
  build:{outDir:'docs/UXD-前端设计与工作体验/设计稿/设计源文件/资源',emptyOutDir:false,lib:{entry:'src/ui.tsx',name:'DevFlowUI',formats:['iife'],fileName:()=> 'zelo-ui.js',cssFileName:'zelo-ui'}}
})
