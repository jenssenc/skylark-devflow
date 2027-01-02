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
      // The date picker is a separate button inside each card. Keep keyboard drag on the group.
      const card = '"data-lifted": i || void 0, role: "button", tabIndex: 0'
      const pressed = '"aria-pressed": i || void 0'
      const restore = 'let eN = e => scheduleFrame('
      if (![card, pressed, restore].every(part => code.includes(part))) throw new Error('Kanban card keyboard contract changed')
      return code.replace('className: A().columnName, children: e.name','className: A().columnName, children: business.renderHeader(e)')
        // Drag cancellation may re-mount the card. Don't take focus back after Tab or a click.
        .replace(restore, `const restoreCardFocus = callback => {
          const origin = document.activeElement
          scheduleFrame(() => {
            if (document.activeElement === origin || document.activeElement === document.body) callback()
          })
        }; let eN = e => restoreCardFocus(`)
        .replace(card, '"data-lifted": i || void 0, role: "group", tabIndex: 0')
        .replace('className: A().count, "aria-label": e.limit', 'className: A().count, role: "img", "aria-label": e.limit')
        .replace(pressed, '"aria-keyshortcuts": i ? "Enter Space Escape ArrowUp ArrowDown ArrowLeft ArrowRight" : "Enter Space", "aria-description": i ? "已拿起，方向键移动，回车或空格键放下，Esc 取消" : "回车键查看需求，空格键拿起"')
        .replace('children: [u, (0, n.jsx)(c.N, { initial: !1, children: m ?', 'children: [u, u.length ? null : business.renderEmpty(), (0, n.jsx)(c.N, { initial: !1, children: m ?')
    }
  },{
    name:'local-design-locale', enforce:'pre',
    resolveId(id,importer){ if(id==='../../app/locale' && importer?.endsWith('/kanban-board/KanbanBridge.tsx')) return resolve('src/app/locale.ts') },
    transform(code,id){if(id.endsWith('.tsx')&&id.includes('/ui-arc/')) return code
      .replaceAll('Clear search','清除搜索')
      .replaceAll('Close dialog','关闭弹窗')
      .replaceAll('Dismiss notification','关闭通知')
      .replaceAll('aria-label="Previous month"','aria-label="上个月"')
      .replaceAll('aria-label="Next month"','aria-label="下个月"')
      .replaceAll('`Today, ${','`今天，${')
      .replaceAll(': "Today"}',': "今天"}')
      .replaceAll('onClick={goToToday}>Today</button>','onClick={goToToday}>今天</button>')
      .replaceAll('placeholder = "Select a date"','placeholder = "选择日期"')
      .replaceAll('placeholder = "Select a time"','placeholder = "选择时间"')
      .replaceAll('>Clear</button>','>清空</button>')
      .replaceAll('`Selected ${','`已选 ${')
      .replaceAll(': "Choose a day"',': "请选择日期"')
      .replaceAll('<span>Uploading ','<span>上传中 ')
      .replaceAll('<span>Uploaded</span>','<span>已上传</span>')
      .replaceAll('"Upload failed"','"上传失败"')
      .replaceAll('>Failed: </span>','>失败：</span>')
      .replaceAll('>Retry</span>','>重试</span>')
      .replaceAll('title="Retry"','title="重试"')
      .replaceAll('title="Remove"','title="移除"')
      .replaceAll('`Retry ${item.name}`','`重试 ${item.name}`')
      .replaceAll('`Remove ${item.name}`','`移除 ${item.name}`')
      .replaceAll('`Uploading ${item.name}`','`正在上传 ${item.name}`')
      .replaceAll('`File is larger than ${formatFileSize(maxSize!)}`','`文件超过上限 ${formatFileSize(maxSize!)}`')
      .replaceAll('`${list[0].name} is not an accepted file type.`','`不支持的文件格式：${list[0].name}`')
      .replaceAll('"Some files were not added because their type is not accepted."','"部分文件格式不支持，已跳过。"')
      .replaceAll('`You can add up to ${maxFiles} ${maxFiles === 1 ? "file" : "files"}.`','`最多上传 ${maxFiles} 个文件。`')
      .replaceAll('aria-label="Files"','aria-label="已添加文件"')}
  }],
  resolve:{alias:{'@/lib/motion-tokens':resolve(arc+'motion-tokens.ts'),'@/lib/usePrefersReducedMotion':resolve(admin+'lib/usePrefersReducedMotion.ts'),'@/registry/components':resolve(arc+'components'),'@admin':resolve(admin),'@arc':resolve(arc+'components'),'@rental-os/platform-contracts':resolve('vendor/zelo/radii.ts'),'next/image':resolve('src/image.ts')}},
  define:{'process.env.NODE_ENV':JSON.stringify('production')},
  build:{outDir:'docs/UXD-前端设计与工作体验/设计稿/设计源文件/资源',emptyOutDir:false,lib:{entry:'src/design-ui.ts',name:'DevFlowUI',formats:['iife'],fileName:()=> 'zelo-ui.js',cssFileName:'zelo-ui'}}
})
