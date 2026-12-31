import { isValidElement, lazy, Suspense, useId, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type ReactNode } from 'react'
import type { Parent, PhrasingContent, Root, RootContent } from 'mdast'
import {
  ArrowDownToLine, Bold, Code, Columns2, Download, ExternalLink, Eye, FileText,
  Heading1, Heading2, Heading3, Image as ImageIcon, Italic, Link2, List, ListOrdered,
  LoaderCircle, Paperclip, Pencil, Quote, Redo2, Sparkles, Strikethrough, Table2, Type, Undo2,
} from 'lucide-react'
import { appUrl } from '../basePath'
import { Alert, Button, type RichTextEditorHandle } from '../ui'
import { MediaPreviewDialog } from '../MediaPreviewDialog'
import { ImageZoomStage, ImageZoomToolbar, useImageZoom } from '../ImageZoomStage'
import { Btn } from './controls'
import { previewURL } from './model'

const Markdown=lazy(()=>import('react-markdown'))
const RichTextEditor=lazy(()=>import('@arc/rich-text-editor/rich-text-editor').then(m=>({default:m.RichTextEditor})))

export const REQUIREMENT_MD_TEMPLATE = [
  '## 为什么做',
  '',
  '说明业务背景、当前痛点以及要解决的核心问题。',
  '',
  '- 核心目标 1',
  '- 核心目标 2',
  '',
  '## 改什么',
  '',
  '### 1. 核心变更',
  '',
  '描述主要流程、权限边界或数据规则。',
  '',
  '| 场景 | 操作条件 | 界面反馈 | 预期结果 |',
  '| --- | --- | --- | --- |',
  '| 正常路径 | 按预期输入并提交 | 提示操作成功 | 数据与关联记录同步更新 |',
  '| 异常边界 | 缺项或无权限操作 | 展示明确原因提示 | 阻止写入并保留原输入 |',
  '',
  '### 2. 边界与兼容',
  '',
  '补充历史数据兼容、降级处理或注意事项。',
].join('\n')

const ALLOWED_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'])
const ALLOWED_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif'])
const ALLOWED_FILE_EXTS = new Set([
  'html', 'htm', 'md', 'markdown', 'txt', 'csv', 'json', 'pdf',
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'zip',
])
const MAX_INLINE_FILE_BYTES = 20 * 1024 * 1024
const IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/avif,.png,.jpg,.jpeg,.webp,.gif,.avif'
const FILE_ACCEPT = '.html,.htm,.md,.markdown,.txt,.csv,.json,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip'
const ALLOWED_ELEMENTS = [
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'p', 'pre', 'code', 'strong', 'em', 'blockquote',
  'ul', 'ol', 'li', 'br', 'hr', 'del',
  'a', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
]

function isProjectAttachmentUrl(src: string | undefined, projectId: string): boolean {
  if (!src || !projectId) return false
  const lower = src.toLowerCase()
  const base = `/api/projects/${projectId.toLowerCase()}/`
  const prefixes = [`${base}attachments/`, `${base}media/`]
  const matched = prefixes.find(p => lower.startsWith(p))
  if (!matched) return false
  const rest = lower.slice(matched.length)
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(rest)
}

function splitParagraphLines(nodes: PhrasingContent[]): PhrasingContent[][] {
  const lines: PhrasingContent[][] = [[]]
  for (const node of nodes) {
    if (node.type === 'break') {
      lines.push([])
    } else if (node.type === 'text') {
      const parts = node.value.split(/\r?\n/)
      parts.forEach((part, idx) => {
        if (idx > 0) lines.push([])
        if (part) lines[lines.length - 1].push({ type: 'text', value: part })
      })
    } else {
      lines[lines.length - 1].push(node)
    }
  }
  return lines
}

function linePlainText(nodes: PhrasingContent[]): string | null {
  let out = ''
  for (const node of nodes) {
    if (node.type !== 'text') return null
    out += node.value
  }
  return out
}

function hasUnescapedPipe(nodes: PhrasingContent[]): boolean {
  return nodes.some(node => node.type === 'text' && /(^|[^\\])\|/.test(node.value))
}

function splitUnescapedPipes(text: string): string[] {
  const parts: string[] = []
  let current = ''
  for (let i = 0; i < text.length; i++) {
    if (text[i] === '\\' && text[i + 1] === '|') {
      current += '|'
      i++
    } else if (text[i] === '|') {
      parts.push(current)
      current = ''
    } else {
      current += text[i]
    }
  }
  parts.push(current)
  return parts
}

function trimCellNodes(nodes: PhrasingContent[]): PhrasingContent[] {
  const copy = nodes.map(n => n.type === 'text' ? { ...n } : n)
  while (copy.length && copy[0].type === 'text') {
    copy[0].value = copy[0].value.replace(/^\s+/, '')
    if (!copy[0].value) copy.shift()
    else break
  }
  while (copy.length && copy[copy.length - 1].type === 'text') {
    const last = copy[copy.length - 1]
    if (last.type === 'text') {
      last.value = last.value.replace(/\s+$/, '')
      if (!last.value) copy.pop()
      else break
    }
  }
  return copy
}

function splitTableRow(nodes: PhrasingContent[]): PhrasingContent[][] {
  const cells: PhrasingContent[][] = [[]]
  for (const node of nodes) {
    if (node.type === 'text') {
      const parts = splitUnescapedPipes(node.value)
      parts.forEach((part, idx) => {
        if (idx > 0) cells.push([])
        if (part) cells[cells.length - 1].push({ type: 'text', value: part })
      })
    } else {
      cells[cells.length - 1].push(node)
    }
  }
  const trimmed = cells.map(trimCellNodes)
  if (trimmed.length > 1 && trimmed[0].length === 0) trimmed.shift()
  if (trimmed.length > 1 && trimmed[trimmed.length - 1].length === 0) trimmed.pop()
  return trimmed
}

function parseAlignRow(nodes: PhrasingContent[]): ('left' | 'right' | 'center' | null)[] | null {
  const text = linePlainText(nodes)
  if (!text) return null
  const trimmed = text.trim()
  if (!trimmed.includes('|')) return null
  const stripped = trimmed.replace(/^\|/, '').replace(/\|$/, '')
  const cols = stripped.split('|').map(c => c.trim())
  if (!cols.length) return null
  const align: ('left' | 'right' | 'center' | null)[] = []
  for (const col of cols) {
    if (!/^:?-{3,}:?$/.test(col)) return null
    const left = col.startsWith(':')
    const right = col.endsWith(':')
    align.push(left && right ? 'center' : right ? 'right' : left ? 'left' : null)
  }
  return align
}

function joinLinesToParagraph(lines: PhrasingContent[][]): RootContent {
  const children: PhrasingContent[] = []
  lines.forEach((line, idx) => {
    if (idx > 0) children.push({ type: 'text', value: '\n' })
    children.push(...line)
  })
  return { type: 'paragraph', children }
}

function transformStrikethrough(nodes: PhrasingContent[]): PhrasingContent[] {
  const out: PhrasingContent[] = []
  for (const node of nodes) {
    if (node.type === 'text' && node.value.includes('~~')) {
      const re = /~~([^~\n]+?)~~/g
      let last = 0
      let match: RegExpExecArray | null
      while ((match = re.exec(node.value)) !== null) {
        if (match.index > last) out.push({ type: 'text', value: node.value.slice(last, match.index) })
        out.push({ type: 'delete', children: [{ type: 'text', value: match[1] }] })
        last = match.index + match[0].length
      }
      if (last < node.value.length) out.push({ type: 'text', value: node.value.slice(last) })
    } else if ('children' in node && Array.isArray((node as Parent).children)) {
      out.push({ ...node, children: transformStrikethrough((node as Parent).children as PhrasingContent[]) } as PhrasingContent)
    } else {
      out.push(node)
    }
  }
  return out
}

function transformInlineHtmlBreaks(nodes: PhrasingContent[]): PhrasingContent[] {
  const out: PhrasingContent[] = []
  for (const node of nodes) {
    if (node.type === 'html' && /^<br\s*\/?>$/i.test(node.value.trim())) {
      out.push({ type: 'break' })
    } else if (node.type === 'text' && /<br\s*\/?>/i.test(node.value)) {
      const parts = node.value.split(/<br\s*\/?>/gi)
      parts.forEach((part, idx) => {
        if (idx > 0) out.push({ type: 'break' })
        if (part) out.push({ type: 'text', value: part })
      })
    } else if ('children' in node && Array.isArray((node as Parent).children)) {
      out.push({ ...node, children: transformInlineHtmlBreaks((node as Parent).children as PhrasingContent[]) } as PhrasingContent)
    } else {
      out.push(node)
    }
  }
  return out
}

function remarkGfmLite() {
  return (tree: Root) => {
    const visitContainer = (parent: { children?: any[] }) => {
      if (!Array.isArray(parent.children)) return
      const next: any[] = []
      for (const node of parent.children) {
        if (node.type === 'paragraph' && Array.isArray(node.children)) {
          const lines = splitParagraphLines(transformStrikethrough(node.children))
          let i = 0
          let buffer: PhrasingContent[][] = []
          const flush = () => {
            if (buffer.length) {
              const p = joinLinesToParagraph(buffer)
              if (p.type === 'paragraph') p.children = transformInlineHtmlBreaks(p.children)
              next.push(p)
              buffer = []
            }
          }
          while (i < lines.length) {
            const align = i + 1 < lines.length && hasUnescapedPipe(lines[i]) ? parseAlignRow(lines[i + 1]) : null
            if (align) {
              const headerCells = splitTableRow(lines[i])
              if (headerCells.length === align.length && headerCells.length > 0) {
                flush()
                const rows: any[] = [{
                  type: 'tableRow',
                  children: headerCells.map(cell => ({ type: 'tableCell', children: transformInlineHtmlBreaks(cell) })),
                }]
                i += 2
                while (i < lines.length && hasUnescapedPipe(lines[i])) {
                  const rowCells = splitTableRow(lines[i])
                  const padded = Array.from({ length: align.length }, (_, col) => transformInlineHtmlBreaks(rowCells[col] ?? []))
                  rows.push({
                    type: 'tableRow',
                    children: padded.map(cell => ({ type: 'tableCell', children: cell })),
                  })
                  i++
                }
                next.push({ type: 'table', align, children: rows })
                continue
              }
            }
            buffer.push(lines[i])
            i++
          }
          flush()
          continue
        }
        if (node.type === 'listItem' && Array.isArray(node.children) && node.children[0]?.type === 'paragraph') {
          const first = node.children[0].children?.[0]
          if (first?.type === 'text') {
            const taskMatch = /^\[([ xX])\]\s+/.exec(first.value)
            if (taskMatch) {
              first.value = first.value.slice(taskMatch[0].length)
              node.data = { ...node.data, hProperties: { ...(node.data?.hProperties ?? {}), 'data-task': taskMatch[1].toLowerCase() === 'x' ? 'done' : 'todo' } }
            }
          }
        }
        if (node.type === 'heading' && Array.isArray(node.children)) {
          node.children = transformStrikethrough(node.children)
        }
        visitContainer(node)
        next.push(node)
      }
      parent.children = next
    }
    visitContainer(tree)
  }
}

export function markdownPlainSummary(text?: string): string {
  if (!text) return ''
  return text
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, (_, alt) => alt ? `[图片:${alt}]` : '[图片]')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*\|?\s*:?-{3,}:?(?:\s*\|\s*:?-{3,}:?)+\s*\|?\s*$/gm, ' ')
    .replace(/[`*_~>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

export function markdownFirstPlainLine(text?: string): string {
  if (!text) return ''
  for (const rawLine of text.split(/\r?\n/)) {
    const cleaned = rawLine
      .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ')
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/^\s*#{1,6}\s+/, '')
      .replace(/^\s*(?:>\s*)+/, '')
      .replace(/^\s*(?:[-*+]|\d+\.)\s+(?:\[[ xX]\]\s+)?/, '')
      .replace(/^\s*\|?\s*:?-{3,}:?(?:\s*\|\s*:?-{3,}:?)+\s*\|?\s*$/, '')
      .replace(/^\s*```.*$/, '')
      .replace(/[`*_~]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (cleaned) return cleaned
  }
  return ''
}

function downloadHtmlSnippet(source: string) {
  const doc = /^\s*<!doctype|^\s*<html[\s>]/i.test(source)
    ? source
    : `<!doctype html>\n<html lang="zh-CN">\n<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>HTML 原型预览</title></head>\n<body>\n${source}\n</body>\n</html>`
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([doc], { type: 'text/html;charset=utf-8' }))
  a.download = '原型预览.html'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

function HtmlCodeBlock({ code, children }: { code: string; children: ReactNode }) {
  const [preview, setPreview] = useState(false)
  return <div className="work-md-html-box">
    <div className="work-md-html-head">
      <span>HTML 原型片段</span>
      <div className="row">
        <Button type="button" variant="ghost" size="sm" className="work-md-tpl-btn" onClick={() => setPreview(v => !v)}>
          {preview ? <Code size={13} aria-hidden /> : <Eye size={13} aria-hidden />}
          {preview ? '查看源码' : '沙盒预览'}
        </Button>
        <Button type="button" variant="ghost" size="sm" className="work-md-tpl-btn" onClick={() => downloadHtmlSnippet(code)}>
          <Download size={13} aria-hidden />
          下载 HTML
        </Button>
      </div>
    </div>
    {preview
      ? <iframe className="work-md-html-frame" sandbox="" srcDoc={code} title="HTML 沙盒预览" />
      : <pre>{children}</pre>}
  </div>
}

type InlineMark={start:number;end:number;content:ReactNode}

function inlineMarks(marks:InlineMark[],source:string){
  return function markDiscussion(){
    return (tree:Root)=>{
      // Both the Markdown tree and mark ranges follow the original UTF-16
      // offsets. Skip earlier ranges once, including marks in links or code.
      let first=0
      function walk(parent:Parent){
        const children:RootContent[]=[]
        for(const node of parent.children){
          if(node.type==='text'&&node.position){
            const from=node.position.start.offset??0,to=node.position.end.offset??from
            let cursor=0
            while(first<marks.length&&marks[first].end<=from)first++
            for(let index=first;index<marks.length&&marks[index].start<to;index++){
              const mark=marks[index]
              if(mark.start<from||mark.end>to)continue
              const label=source.slice(mark.start,mark.end)
              const offset=mark.start-from
              const found=node.value.slice(offset,offset+label.length)===label?offset:node.value.indexOf(label,cursor)
              if(found<cursor)continue
              if(found>cursor)children.push({type:'text',value:node.value.slice(cursor,found)})
              children.push({type:'link',url:'#discussion-'+mark.start,children:[{type:'text',value:label}],
                data:{hProperties:{'data-discussion-mark':String(index)}}})
              cursor=found+label.length
            }
            if(cursor){
              if(cursor<node.value.length)children.push({type:'text',value:node.value.slice(cursor)})
              continue
            }
          }
          if('children' in node&&node.type!=='link'&&node.type!=='linkReference')walk(node)
          children.push(node)
        }
        parent.children=children
      }
      walk(tree)
    }
  }
}

export function RequirementMarkdown({
  text,
  projectId,
  compact = false,
  discussionMarks,
  bodyLinks,
}: {
  text: string
  projectId: string
  compact?: boolean
  discussionMarks?: InlineMark[]
  bodyLinks?: InlineMark[]
}) {
  const [previewImg, setPreviewImg] = useState<{ src: string; alt: string } | null>(null)
  const marks=discussionMarks??bodyLinks
  // Keep the clicked image button mounted so focus can return to it.
  const body = useMemo(() => (
      <Markdown
        remarkPlugins={marks?.length?[inlineMarks(marks,text),remarkGfmLite]:[remarkGfmLite]}
        allowedElements={ALLOWED_ELEMENTS}
        unwrapDisallowed
        components={{
          h1: 'h2',
          h4: 'h4',
          h5: 'h4',
          h6: 'h4',
          pre: ({ children }) => {
            if (isValidElement<{ className?: string; children?: ReactNode }>(children)) {
              const cls = String(children.props.className ?? '')
              if (/\blanguage-html?\b/i.test(cls)) {
                const raw = typeof children.props.children === 'string'
                  ? children.props.children
                  : Array.isArray(children.props.children)
                    ? children.props.children.map(x => (typeof x === 'string' ? x : '')).join('')
                    : ''
                if (raw.trim()) return <HtmlCodeBlock code={raw}>{children}</HtmlCodeBlock>
              }
            }
            return <pre>{children}</pre>
          },
          table: ({ children }) => <div className="tableScroll work-md-table"><table className="data rules">{children}</table></div>,
          a: ({ href, children, node }) => {
            const index=node?.properties['data-discussion-mark']
            if(marks&&index!=null)return <>{marks[Number(index)]?.content??children}</>
            if (isProjectAttachmentUrl(href, projectId)) {
              return <a
                className="work-md-file-chip"
                href={`${appUrl(href!)}?download=1`}
                download
                title="点击下载文件"
              >
                <ArrowDownToLine size={13} aria-hidden />
                <span>{children}</span>
              </a>
            }
            const safe = href ? previewURL(href) : ''
            if (!safe) return <span>{children}</span>
            return <a className="link" href={safe} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">{children}</a>
          },
          img: ({ src, alt }) => {
            const label = alt?.trim() || '图片'
            if (!isProjectAttachmentUrl(src, projectId)) {
              return <span className="work-md-img-blocked">[{label}]</span>
            }
            const resolvedSrc = appUrl(src!)
            return <button
              type="button"
              className="work-md-img-btn"
              onClick={() => setPreviewImg({ src: resolvedSrc, alt: label })}
              aria-label={`查看大图 ${label}`}
            >
              <img src={resolvedSrc} alt={label} loading="lazy" />
            </button>
          },
        }}
      >{text}</Markdown>
  ), [text, projectId, marks])
  return <>
    <div className={`work-md${compact ? ' is-compact' : ''}`}><Suspense fallback={<span aria-busy="true" role="status">正在读取正文…</span>}>{body}</Suspense></div>
    {previewImg && <MarkdownImageLightbox
      src={previewImg.src}
      alt={previewImg.alt}
      label={discussionMarks ? '讨论配图' : '需求配图'}
      onClose={() => setPreviewImg(null)}
    />}
  </>
}

function MarkdownImageLightbox({
  src,
  alt,
  label,
  onClose,
}: {
  src: string
  alt: string
  label: string
  onClose: () => void
}) {
  const zoom = useImageZoom(src, true)
  return <MediaPreviewDialog title={alt} className="modal work-md-lightbox df-image-dialog" onClose={onClose}>
      <div className="work-md-lightbox-meta row wrap">
        <small>{label}</small>
        <span className="grow" />
        <ImageZoomToolbar controls={zoom.controls} />
        <a className="link" href={src} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} aria-hidden />新窗口打开</a>
        <a className="link" href={`${src}?download=1`} download={alt}><Download size={14} aria-hidden />下载</a>
      </div>
      <ImageZoomStage src={src} alt={alt} stageClassName="work-md-lightbox-stage" zoom={zoom} />
  </MediaPreviewDialog>
}

function normalizeImageFile(file: File, seq: number): File {
  const generic = !file.name || /^(image|blob|clipboard|screenshot)\.[a-z0-9]+$/i.test(file.name) || file.name === 'blob'
  if (!generic) return file
  const d = new Date()
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`
  const ext = (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '') || 'png'
  return new File([file], `截图-${stamp}-${seq}.${ext}`, { type: file.type || 'image/png', lastModified: Date.now() + seq })
}

function isImageFile(file: File): boolean {
  const mime = file.type.split(';')[0].trim().toLowerCase()
  const ext = file.name.toLowerCase().split('.').pop() ?? ''
  return ALLOWED_IMAGE_MIMES.has(mime) || (!mime && ALLOWED_IMAGE_EXTS.has(ext))
}

function validateInlineUpload(file: File): { kind: 'image' | 'file' } | { error: string } {
  const mime = file.type.split(';')[0].trim().toLowerCase()
  const ext = file.name.toLowerCase().split('.').pop() ?? ''
  if (mime === 'image/svg+xml' || ext === 'svg' || mime.includes('javascript') || ext === 'js' || ext === 'mjs') {
    return { error: '为保障安全，暂不支持 SVG 或脚本文件' }
  }
  if (!file.size) return { error: '上传文件为空' }
  if (file.size > MAX_INLINE_FILE_BYTES) return { error: '单个文件大小不能超过 20 MB' }
  if (isImageFile(file)) return { kind: 'image' }
  if (ALLOWED_FILE_EXTS.has(ext)) return { kind: 'file' }
  return { error: '不支持该文件类型，正文可插入常见图片或 HTML 原型 / TXT / MD / PDF / Office / ZIP 文件' }
}

export async function uploadInlineAttachment(
  projectId: string,
  file: File,
  target: 'attachments' | 'media' | 'discussion' = 'attachments',
): Promise<{ id?: string; name: string; url: string }> {
  const endpoint = target === 'media'
    ? appUrl(`/api/projects/${encodeURIComponent(projectId)}/media`)
    : appUrl(`/api/projects/${encodeURIComponent(projectId)}/attachments`)
  const res = await fetch(endpoint, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': target === 'media' ? (file.type || 'application/octet-stream') : 'application/octet-stream',
      'X-File-Name': encodeURIComponent(file.name || 'attachment'),
      ...(target !== 'media' && file.type ? { 'X-File-Type': file.type } : {}),
      ...(target === 'discussion' ? { 'X-Attachment-Purpose':'discussion' } : {}),
    },
    body: file,
  })
  const data = await res.json().catch(() => null)
  if (target === 'media') {
    if (!res.ok || !data?.id) throw new Error(data?.error || '图片上传失败，请重试')
    return { id: data.id, name: data.name || file.name, url: `/api/projects/${projectId}/media/${data.id}` }
  }
  if (!res.ok || !data?.url) throw new Error(data?.error || '文件上传失败，请重试')
  return { id: data.id, name: data.name || file.name, url: data.url }
}

function escapeAlt(name: string) {
  return name.replace(/[\[\]\r\n]/g, ' ').trim() || '文件'
}

export function RequirementMarkdownEditor({
  projectId,
  value,
  onChange,
  onUploadingChange,
  label = '需求说明',
  name,
  required = false,
  placeholder = '输入需求正文，支持 Markdown…（可直接粘贴或拖入图片、HTML 原型与文档）',
  showTemplate = true,
  allowFiles = true,
  uploadTarget = 'attachments',
  delegateMedia = false,
  compact = false,
  documentLinks,
  discussion,
}: {
  projectId: string
  value: string
  onChange: (next: string) => void
  onUploadingChange?: (uploading: boolean) => void
  label?: string
  name?: string
  required?: boolean
  placeholder?: string
  showTemplate?: boolean
  allowFiles?: boolean
  uploadTarget?: 'attachments' | 'media'
  /** The enclosing dialog owns pasted and dropped files, including inline images. */
  delegateMedia?: boolean
  compact?: boolean
  documentLinks?: {
    actions:ReactNode
    picker:ReactNode
    preview:ReactNode
    input:(attach:(area:HTMLTextAreaElement|null)=>void,props:{id:string,'aria-label':string,name?:string,placeholder:string})=>ReactNode
  }
  discussion?: {
    mode:'edit'|'split'|'preview'
    setMode:(mode:'edit'|'split'|'preview')=>void
    input:(attach:(area:HTMLTextAreaElement|null)=>void)=>ReactNode
    preview:ReactNode
    actions:ReactNode
    disabled:boolean
    resolve:(token:string,replacement:string)=>void
  }
}) {
  const inputId = useId()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const richRef = useRef<RichTextEditorHandle>(null)
  const richReady = useRef(false)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const latestValue = useRef(value)
  latestValue.current = value
  const uploadCount = useRef(0)
  const seqRef = useRef(1)
  const dragDepth = useRef(0)
  const [formMode, setFormMode] = useState<'edit' | 'split' | 'rich' | 'preview'>(() =>
    discussion || (typeof window !== 'undefined' && window.innerWidth <= 860) ? 'edit' : 'split',
  )
  const mode = discussion?.mode ?? formMode
  const [richHistory, setRichHistory] = useState({ canUndo: false, canRedo: false })
  const [formatting,setFormatting]=useState(false)
  const [dragging, setDragging] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [hint, setHint] = useState<{ tone: 'info' | 'error'; text: string } | null>(null)

  const setLatest = (next: string) => {
    latestValue.current = next
    onChange(next)
  }

  const hasRichUnsupportedSyntax = /\n\s*\|?\s*:?-{3,}:?\s*\|/.test(value) || /!\[[^\]]*\]\([^)]+\)/.test(value)

  function switchMode(next: 'edit' | 'split' | 'rich' | 'preview') {
    if (next === 'rich') richReady.current = false
    if (discussion && next !== 'rich') discussion.setMode(next)
    else setFormMode(next)
  }

  function ensureMarkdownEditableMode() {
    if (mode === 'preview' || mode === 'rich') {
      switchMode(discussion || (typeof window !== 'undefined' && window.innerWidth <= 860) ? 'edit' : 'split')
    }
  }

  function insertAtCursor(snippet: string) {
    const el = textareaRef.current
    const current = latestValue.current
    if (el && (mode === 'edit' || mode === 'split')) {
      const start = el.selectionStart ?? current.length
      const end = el.selectionEnd ?? current.length
      const before = current.slice(0, start)
      const after = current.slice(end)
      const needLead = before.length > 0 && !before.endsWith('\n')
      const needTrail = after.length > 0 && !after.startsWith('\n')
      const inserted = `${needLead ? '\n' : ''}${snippet}${needTrail ? '\n' : ''}`
      el.setRangeText(inserted, start, end, 'end')
      setLatest(el.value)
      el.focus()
    } else {
      const next = current.trim() ? `${current.replace(/\s+$/, '')}\n\n${snippet}` : snippet
      setLatest(next)
    }
  }

  function wrapSelection(prefix: string, suffix: string, placeholder: string) {
    ensureMarkdownEditableMode()
    const el = textareaRef.current
    const current = latestValue.current
    if (!el || mode === 'preview' || mode === 'rich') {
      insertAtCursor(`${prefix}${placeholder}${suffix}`)
      return
    }
    const start = el.selectionStart ?? current.length
    const end = el.selectionEnd ?? current.length
    const selected = current.slice(start, end) || placeholder
    const next = current.slice(0, start) + prefix + selected + suffix + current.slice(end)
    setLatest(next)
    const selStart = start + prefix.length
    const selEnd = selStart + selected.length
    requestAnimationFrame(() => {
      el.focus()
      el.setSelectionRange(selStart, selEnd)
    })
  }

  function prefixLine(prefix: string, placeholder: string) {
    ensureMarkdownEditableMode()
    const el = textareaRef.current
    const current = latestValue.current
    if (!el || mode === 'preview' || mode === 'rich') {
      insertAtCursor(`${prefix}${placeholder}`)
      return
    }
    const start = el.selectionStart ?? current.length
    const end = el.selectionEnd ?? current.length
    const lineStart = current.lastIndexOf('\n', Math.max(0, start - 1)) + 1
    const selected = current.slice(start, end)
    if (!selected) {
      const lineEnd = current.indexOf('\n', start)
      const actualEnd = lineEnd === -1 ? current.length : lineEnd
      const existing = current.slice(lineStart, actualEnd)
      if (!existing.trim()) {
        const next = current.slice(0, lineStart) + prefix + placeholder + current.slice(actualEnd)
        setLatest(next)
        const s = lineStart + prefix.length
        requestAnimationFrame(() => { el.focus(); el.setSelectionRange(s, s + placeholder.length) })
        return
      }
      const next = current.slice(0, lineStart) + prefix + existing + current.slice(actualEnd)
      setLatest(next)
      const pos = start + prefix.length
      requestAnimationFrame(() => { el.focus(); el.setSelectionRange(pos, pos) })
      return
    }
    const lines = selected.split('\n').map((l, idx) => `${prefix === '1. ' ? `${idx + 1}. ` : prefix}${l}`).join('\n')
    const next = current.slice(0, start) + lines + current.slice(end)
    setLatest(next)
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(start, start + lines.length) })
  }

  function insertTable() {
    ensureMarkdownEditableMode()
    insertAtCursor('| 列 1 | 列 2 | 列 3 |\n| --- | --- | --- |\n| 内容 | 内容 | 内容 |')
  }

  function applyTemplate() {
    ensureMarkdownEditableMode()
    const current = latestValue.current
    if (!current.trim()) {
      setLatest(REQUIREMENT_MD_TEMPLATE)
      setHint({ tone: 'info', text: '已填入需求模板，可直接按章节补充内容' })
    } else {
      setLatest(`${current.replace(/\s+$/, '')}\n\n${REQUIREMENT_MD_TEMPLATE}`)
      setHint({ tone: 'info', text: '已在现有说明末尾追加需求模板' })
    }
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  function handleTextareaKeyDown(event: React.KeyboardEvent) {
    if (event.nativeEvent.isComposing) return
    const mod = event.metaKey || event.ctrlKey
    if (!mod) return
    const key = event.key.toLowerCase()
    if (key === 'b' && !event.shiftKey) {
      event.preventDefault(); wrapSelection('**', '**', '加粗文字')
    } else if (key === 'i' && !event.shiftKey) {
      event.preventDefault(); wrapSelection('*', '*', '斜体文字')
    } else if (key === 'x' && event.shiftKey) {
      event.preventDefault(); wrapSelection('~~', '~~', '删除文字')
    } else if (key === 'e' && !event.shiftKey) {
      event.preventDefault(); wrapSelection('`', '`', 'code')
    } else if (key === 'k' && !event.shiftKey) {
      event.preventDefault(); wrapSelection('[', '](https://)', '链接说明')
    }
  }

  // Resolve only this upload. The author may have moved the caret, selected
  // another paragraph or removed the placeholder while the file was in flight.
  function resolveUpload(token: string, markdown: string) {
    if(discussion){
      discussion.resolve(token,markdown)
      return
    }
    const current = latestValue.current
    let start = current.indexOf(token)
    if (start < 0) return
    let end = start + token.length
    if (!markdown) {
      if (current[end] === '\n') end++
      else if (current[start - 1] === '\n') start--
    }
    const el = textareaRef.current
    if (el && el.value === current) {
      const offset = (pos: number) => pos <= start ? pos : start + markdown.length + Math.max(0, pos - end)
      const from = offset(el.selectionStart), to = offset(el.selectionEnd), direction = el.selectionDirection
      el.setRangeText(markdown, start, end)
      el.setSelectionRange(from, to, direction)
      setLatest(el.value)
    } else {
      setLatest(current.slice(0, start) + markdown + current.slice(end))
    }
  }

  async function uploadAndInsertFiles(rawFiles: File[]) {
    if (!projectId || !rawFiles.length || discussion?.disabled) return
    setHint(null)
    const valid: { file: File; kind: 'image' | 'file' }[] = []
    let lastError = ''
    for (const raw of rawFiles) {
      const checked = validateInlineUpload(raw)
      if ('error' in checked) {
        lastError = checked.error
        continue
      }
      if (!allowFiles && checked.kind === 'file') {
        lastError = '此处仅支持插入图片（PNG/JPG/WebP/GIF/AVIF）'
        continue
      }
      const file = checked.kind === 'image' ? normalizeImageFile(raw, seqRef.current++) : raw
      valid.push({ file, kind: checked.kind })
    }
    if (lastError) setHint({ tone: 'error', text: lastError })
    if (!valid.length) return

    ensureMarkdownEditableMode()
    const jobs = valid.map(({ file, kind }) => {
      const prefix = kind === 'image' ? '!' : ''
      const token = `${prefix}[正在上传 ${escapeAlt(file.name)}…](#uploading-${crypto.randomUUID()})`
      return { file, kind, token }
    })
    insertAtCursor(jobs.map(j => j.token).join('\n'))

    uploadCount.current += jobs.length
    setUploading(true)
    onUploadingChange?.(true)
    try {
      await Promise.all(jobs.map(async ({ file, kind, token }) => {
        try {
          const saved = await uploadInlineAttachment(projectId, file, discussion?'discussion':uploadTarget)
          const markdown = kind === 'image'
            ? `![${escapeAlt(saved.name)}](${saved.url})`
            : `[${escapeAlt(saved.name)}](${saved.url})`
          resolveUpload(token, markdown)
        } catch (err: any) {
          resolveUpload(token, '')
          setHint({ tone: 'error', text: err?.message || '文件上传失败，请重试' })
        } finally {
          uploadCount.current = Math.max(0, uploadCount.current - 1)
          const busy = uploadCount.current > 0
          setUploading(busy)
          onUploadingChange?.(busy)
        }
      }))
    } finally {
      const busy = uploadCount.current > 0
      setUploading(busy)
      onUploadingChange?.(busy)
    }
  }

  function handlePaste(event: ClipboardEvent) {
    const dt = event.clipboardData
    if (!dt) return
    const files: File[] = []
    if (dt.items?.length) {
      for (const item of Array.from(dt.items)) {
        if (item.kind !== 'file') continue
        const file = item.getAsFile()
        if (file) files.push(file)
      }
    }
    if (!files.length && dt.files?.length) files.push(...Array.from(dt.files))
    if (!files.length) return
    if (delegateMedia) return
    event.preventDefault()
    void uploadAndInsertFiles(files)
  }

  const carriesFiles = (event: DragEvent) => Array.from(event.dataTransfer?.types ?? []).includes('Files')

  function handleDragEnter(event: DragEvent) {
    if (!carriesFiles(event)) return
    event.preventDefault()
    dragDepth.current += 1
    setDragging(true)
  }

  function handleDragOver(event: DragEvent) {
    if (!carriesFiles(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }

  function handleDragLeave(event: DragEvent) {
    if (!carriesFiles(event)) return
    event.preventDefault()
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (!dragDepth.current) setDragging(false)
  }

  function handleDrop(event: DragEvent) {
    if (!carriesFiles(event)) return
    event.preventDefault()
    dragDepth.current = 0
    setDragging(false)
    if (delegateMedia) return
    const files = Array.from(event.dataTransfer?.files ?? [])
    if (files.length) void uploadAndInsertFiles(files)
  }

  const toolBtn = (label: string, title: string, icon: React.ReactNode, onClick: () => void, opts?: { active?: boolean; disabled?: boolean }) => (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      className={`work-md-tbtn${opts?.active ? ' on' : ''}`}
      title={title}
      aria-label={label}
      aria-pressed={opts?.active}
      disabled={discussion?.disabled||opts?.disabled}
      onMouseDown={discussion?event=>event.preventDefault():undefined}
      onClick={onClick}
    >{icon}</Button>
  )

  return <div className={`work-md-editor${compact ? ' is-compact' : ''}${documentLinks?' with-links':''}`}>
    {name && (mode === 'preview' || mode === 'rich') && <input type="hidden" name={name} value={value} />}
    <div className="work-md-toolbar" role="toolbar" aria-label="文本格式工具栏">
      <div className="work-md-fmt-group">
        {documentLinks&&<div className="discussion-tools" onClickCapture={ensureMarkdownEditableMode}>{documentLinks.actions}</div>}
        {discussion&&<div className="discussion-tools" onClickCapture={()=>{if(mode==='preview')switchMode('edit')}}>{discussion.actions}</div>}
        {discussion&&toolBtn('文本格式','显示 Markdown 格式工具',<Type size={15}/>,()=>setFormatting(current=>!current),{active:formatting})}
        {(!discussion||formatting)&&(mode === 'rich'
          ? <>
              {toolBtn('撤销', '撤销 (⌘Z)', <Undo2 size={15} aria-hidden />, () => richRef.current?.undo(), { disabled: !richHistory.canUndo })}
              {toolBtn('重做', '重做 (⌘⇧Z)', <Redo2 size={15} aria-hidden />, () => richRef.current?.redo(), { disabled: !richHistory.canRedo })}
              <span className="work-md-rich-tip">选中文字浮现样式条，行首输入 <code>/</code> 插入标题、列表、引用或代码块</span>
            </>
          : <>
              {toolBtn('粗体', '粗体 (⌘B)', <Bold size={15} aria-hidden />, () => wrapSelection('**', '**', '加粗文字'))}
              {toolBtn('斜体', '斜体 (⌘I)', <Italic size={15} aria-hidden />, () => wrapSelection('*', '*', '斜体文字'))}
              {toolBtn('删除线', '删除线 (⌘⇧X)', <Strikethrough size={15} aria-hidden />, () => wrapSelection('~~', '~~', '删除文字'))}
              {toolBtn(discussion||documentLinks?'引用文字':'引用', '引用文字', <Quote size={15} aria-hidden />, () => prefixLine('> ', '引用内容'))}
              {toolBtn('一级标题', '一级标题', <Heading1 size={15} aria-hidden />, () => prefixLine('# ', '标题'))}
              {toolBtn('二级标题', '二级标题', <Heading2 size={15} aria-hidden />, () => prefixLine('## ', '二级标题'))}
              {toolBtn('三级标题', '三级标题', <Heading3 size={15} aria-hidden />, () => prefixLine('### ', '三级标题'))}
              {toolBtn('无序列表', '无序列表', <List size={15} aria-hidden />, () => prefixLine('- ', '列表项'))}
              {toolBtn('有序列表', '有序列表', <ListOrdered size={15} aria-hidden />, () => prefixLine('1. ', '列表项'))}
              {toolBtn('插入链接', '插入链接 (⌘K)', <Link2 size={15} aria-hidden />, () => wrapSelection('[', '](https://)', '链接说明'))}
              {toolBtn('行内代码', '行内代码 (⌘E)', <Code size={15} aria-hidden />, () => wrapSelection('`', '`', 'code'))}
              {toolBtn('插入表格', '插入表格', <Table2 size={15} aria-hidden />, insertTable)}
            </>)}
        {showTemplate && <><span className="work-md-sep" aria-hidden="true" /><Btn size="sm" variant="ghost" icon={FileText} className="work-md-tpl-btn" onClick={applyTemplate}>一键填入模板</Btn></>}
      </div>
      <div className="work-md-view-group">
        {projectId && toolBtn('插入图片', '插入图片', <ImageIcon size={15} aria-hidden />, () => imageInputRef.current?.click(), { disabled: uploading })}
        {projectId && allowFiles && toolBtn('插入文件', '插入文件（HTML 原型 / TXT / MD / PDF / ZIP 等）', <Paperclip size={15} aria-hidden />, () => fileInputRef.current?.click(), { disabled: uploading })}
        <span className="work-md-sep" aria-hidden="true" />
        {toolBtn('编辑', '仅编辑（Markdown）', <Pencil size={15} aria-hidden />, () => switchMode('edit'), { active: mode === 'edit' })}
        {toolBtn('分栏', '左右分栏实时预览', <Columns2 size={15} aria-hidden />, () => switchMode('split'), { active: mode === 'split' })}
        {!discussion&&toolBtn('富文本', '所见即所得富文本编辑（UIArc）', <Sparkles size={15} aria-hidden />, () => switchMode('rich'), { active: mode === 'rich' })}
        {toolBtn('预览', '仅预览', <Eye size={15} aria-hidden />, () => switchMode('preview'), { active: mode === 'preview' })}
      </div>
    </div>

    {documentLinks?.picker}
    <input
      ref={imageInputRef}
      type="file"
      className="work-sr-input"
      accept={IMAGE_ACCEPT}
      multiple
      tabIndex={-1}
      aria-hidden="true"
      onChange={e => {
        if (e.target.files?.length) void uploadAndInsertFiles(Array.from(e.target.files))
        e.target.value = ''
      }}
    />

    {allowFiles && <input
      ref={fileInputRef}
      type="file"
      className="work-sr-input"
      accept={FILE_ACCEPT}
      multiple
      tabIndex={-1}
      aria-label="正文插入文件"
      onChange={e => {
        if (e.target.files?.length) void uploadAndInsertFiles(Array.from(e.target.files))
        e.target.value = ''
      }}
    />}

    {mode === 'rich' && hasRichUnsupportedSyntax && (
      <div className="work-md-rich-warn">
        <Alert tone="info" title="当前正文含表格或内嵌图片">
          富文本模式专注纯文字与基础排版，修改会简化表格与内嵌图片；如需保留完整表格与图片，建议切回「分栏预览」。
        </Alert>
      </div>
    )}

    <div
      className={`work-md-surface is-${mode}${dragging ? ' dragging' : ''}`}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {mode === 'rich'
        ? <div className="work-md-pane work-md-pane-rich">
            <Suspense fallback={<span role="status">正在载入编辑器…</span>}><RichTextEditor
              ref={richRef}
              aria-label={label}
              defaultMarkdown={value}
              placeholder="输入正文，选中文字设置样式，输入 / 插入区块…"
              blockHint="输入 / 插入标题、列表、引用或代码块"
              onHistoryChange={setRichHistory}
              onChange={next => {
                if (!richReady.current) { richReady.current = true; return }
                setLatest(next.markdown)
              }}
            /></Suspense>
          </div>
        : <>
            {(mode !== 'preview'||discussion) && <div className="work-md-pane work-md-pane-edit" style={mode==='preview'?{display:'none'}:undefined}>
              {discussion?<div className="discussion-write" onKeyDown={handleTextareaKeyDown} onPaste={handlePaste}>
                {discussion.input(area=>{textareaRef.current=area})}
              </div>:documentLinks?<div className="work-body-input" onKeyDown={handleTextareaKeyDown} onPaste={handlePaste}>
                {documentLinks.input(area=>{
                  textareaRef.current=area
                  if(area){area.required=required;area.classList.add('work-md-textarea')}
                },{id:inputId,'aria-label':label,name,placeholder})}
              </div>:<><label htmlFor={inputId} className="work-sr-input">{label}</label>
              <textarea
                ref={textareaRef}
                id={inputId}
                name={name}
                required={required}
                className="work-md-textarea"
                rows={compact ? 8 : 12}
                placeholder={placeholder}
                value={value}
                onChange={e => setLatest(e.target.value)}
                onKeyDown={handleTextareaKeyDown}
                onPaste={handlePaste}
              /></>}
            </div>}
            {mode !== 'edit' && <div className="work-md-pane work-md-preview" role="region" aria-label={mode === 'preview' ? label + '预览' : '正文实时预览'}>
              {value.trim()
                ? discussion?.preview??documentLinks?.preview??<RequirementMarkdown text={value} projectId={projectId} />
                : <span className="muted">正文预览</span>}
            </div>}
          </>}
      {dragging && <div className="work-md-drop-hint" aria-hidden="true">松开鼠标上传并插入正文</div>}
    </div>

    {(uploading || hint) && <div className="work-md-foot">
      {uploading
        ? <small className="work-md-uploading"><LoaderCircle size={13} className="work-spin" aria-hidden />正在上传文件并插入正文…</small>
        : hint
          ? <small className={hint.tone === 'error' ? 'red' : 'muted'} role={hint.tone === 'error' ? 'alert' : 'status'}>{hint.text}</small>
          : null}
    </div>}
  </div>
}
