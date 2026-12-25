import { useId, useRef, useState, type ClipboardEvent, type DragEvent } from 'react'
import Markdown from 'react-markdown'
import type { Parent, PhrasingContent, Root, RootContent } from 'mdast'
import { ArrowDownToLine, Download, ExternalLink, FileText, Image as ImageIcon, LoaderCircle, Paperclip } from 'lucide-react'
import { appUrl } from '../basePath'
import { Dialog, DialogContent, Segmented } from '../ui'
import { Btn } from './controls'
import { previewURL } from './model'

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
  const expectedPrefix = `/api/projects/${projectId.toLowerCase()}/attachments/`
  const lower = src.toLowerCase()
  if (!lower.startsWith(expectedPrefix)) return false
  const rest = lower.slice(expectedPrefix.length)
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
              next.push(joinLinesToParagraph(buffer))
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
                  children: headerCells.map(cell => ({ type: 'tableCell', children: cell })),
                }]
                i += 2
                while (i < lines.length && hasUnescapedPipe(lines[i])) {
                  const rowCells = splitTableRow(lines[i])
                  const padded = Array.from({ length: align.length }, (_, col) => rowCells[col] ?? [])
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

export function RequirementMarkdown({
  text,
  projectId,
  compact = false,
}: {
  text: string
  projectId: string
  compact?: boolean
}) {
  const [previewImg, setPreviewImg] = useState<{ src: string; alt: string } | null>(null)
  return <>
    <div className={`work-md${compact ? ' is-compact' : ''}`}>
      <Markdown
        remarkPlugins={[remarkGfmLite]}
        allowedElements={ALLOWED_ELEMENTS}
        unwrapDisallowed
        components={{
          h1: 'h2',
          h4: 'h4',
          h5: 'h4',
          h6: 'h4',
          table: ({ children }) => <div className="tableScroll work-md-table"><table className="data rules">{children}</table></div>,
          a: ({ href, children }) => {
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
    </div>
    {previewImg && <Dialog open onOpenChange={open => { if (!open) setPreviewImg(null) }}>
      <DialogContent aria-describedby={undefined} title={previewImg.alt} className="modal work-md-lightbox">
        <div className="work-md-lightbox-meta row wrap">
          <small>需求配图</small>
          <span className="grow" />
          <a className="link" href={previewImg.src} target="_blank" rel="noopener noreferrer"><ExternalLink size={14} aria-hidden />新窗口打开</a>
          <a className="link" href={`${previewImg.src}?download=1`} download={previewImg.alt}><Download size={14} aria-hidden />下载</a>
        </div>
        <div className="work-md-lightbox-stage">
          <img src={previewImg.src} alt={previewImg.alt} />
        </div>
      </DialogContent>
    </Dialog>}
  </>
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

async function uploadInlineAttachment(projectId: string, file: File): Promise<{ name: string; url: string }> {
  const res = await fetch(appUrl(`/api/projects/${encodeURIComponent(projectId)}/attachments`), {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-File-Name': encodeURIComponent(file.name || 'attachment'),
      ...(file.type ? { 'X-File-Type': file.type } : {}),
    },
    body: file,
  })
  const data = await res.json().catch(() => null)
  if (!res.ok || !data?.url) throw new Error(data?.error || '文件上传失败，请重试')
  return { name: data.name || file.name, url: data.url }
}

function escapeAlt(name: string) {
  return name.replace(/[\[\]\r\n]/g, ' ').trim() || '文件'
}

export function RequirementMarkdownEditor({
  projectId,
  value,
  onChange,
  onUploadingChange,
}: {
  projectId: string
  value: string
  onChange: (next: string) => void
  onUploadingChange?: (uploading: boolean) => void
}) {
  const inputId = useId()
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const imageInputRef = useRef<HTMLInputElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const latestValue = useRef(value)
  latestValue.current = value
  const uploadCount = useRef(0)
  const seqRef = useRef(1)
  const dragDepth = useRef(0)
  const [mode, setMode] = useState<'edit' | 'preview'>('edit')
  const [dragging, setDragging] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [hint, setHint] = useState<{ tone: 'info' | 'error'; text: string } | null>(null)

  const setLatest = (next: string) => {
    latestValue.current = next
    onChange(next)
  }

  function insertAtCursor(snippet: string) {
    const el = textareaRef.current
    const current = latestValue.current
    if (el && mode === 'edit') {
      const start = el.selectionStart ?? current.length
      const end = el.selectionEnd ?? current.length
      const before = current.slice(0, start)
      const after = current.slice(end)
      const needLead = before.length > 0 && !before.endsWith('\n')
      const needTrail = after.length > 0 && !after.startsWith('\n')
      const inserted = `${needLead ? '\n' : ''}${snippet}${needTrail ? '\n' : ''}`
      const next = before + inserted + after
      setLatest(next)
      const pos = before.length + inserted.length
      requestAnimationFrame(() => {
        el.focus()
        el.setSelectionRange(pos, pos)
      })
    } else {
      const next = current.trim() ? `${current.replace(/\s+$/, '')}\n\n${snippet}` : snippet
      setLatest(next)
    }
  }

  function applyTemplate() {
    setMode('edit')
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

  async function uploadAndInsertFiles(rawFiles: File[]) {
    if (!projectId || !rawFiles.length) return
    setHint(null)
    const valid: { file: File; kind: 'image' | 'file' }[] = []
    let lastError = ''
    for (const raw of rawFiles) {
      const checked = validateInlineUpload(raw)
      if ('error' in checked) {
        lastError = checked.error
        continue
      }
      const file = checked.kind === 'image' ? normalizeImageFile(raw, seqRef.current++) : raw
      valid.push({ file, kind: checked.kind })
    }
    if (lastError) setHint({ tone: 'error', text: lastError })
    if (!valid.length) return

    setMode('edit')
    const jobs = valid.map(({ file, kind }) => {
      const prefix = kind === 'image' ? '!' : ''
      const token = `${prefix}[正在上传 ${escapeAlt(file.name)}…](#uploading-${seqRef.current++})`
      return { file, kind, token }
    })
    insertAtCursor(jobs.map(j => j.token).join('\n'))

    uploadCount.current += jobs.length
    setUploading(true)
    onUploadingChange?.(true)
    try {
      await Promise.all(jobs.map(async ({ file, kind, token }) => {
        try {
          const saved = await uploadInlineAttachment(projectId, file)
          const markdown = kind === 'image'
            ? `![${escapeAlt(saved.name)}](${saved.url})`
            : `[${escapeAlt(saved.name)}](${saved.url})`
          setLatest(latestValue.current.replace(token, markdown))
        } catch (err: any) {
          setLatest(latestValue.current.replace(token + '\n', '').replace('\n' + token, '').replace(token, ''))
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

  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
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
    const files = Array.from(event.dataTransfer?.files ?? [])
    if (files.length) void uploadAndInsertFiles(files)
  }

  return <div className="work-md-editor">
    <div className="work-md-bar">
      <div className="row">
        <label htmlFor={inputId} className="work-md-label">需求说明</label>
        <Segmented
          label="正文视图模式"
          className="segments work-md-seg"
          options={[{ value: 'edit', label: '编辑' }, { value: 'preview', label: '预览' }]}
          value={mode}
          onValueChange={v => setMode(v === 'preview' ? 'preview' : 'edit')}
        />
      </div>
      <div className="row work-md-tools">
        <Btn size="sm" icon={FileText} onClick={applyTemplate}>一键填入模板</Btn>
        {projectId && <Btn size="sm" icon={ImageIcon} disabled={uploading} onClick={() => imageInputRef.current?.click()}>插入图片</Btn>}
        {projectId && <Btn size="sm" icon={Paperclip} disabled={uploading} onClick={() => fileInputRef.current?.click()}>插入文件</Btn>}
      </div>
    </div>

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

    <input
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
    />

    <div
      className={`work-md-surface${dragging ? ' dragging' : ''}`}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {mode === 'edit'
        ? <textarea
            ref={textareaRef}
            id={inputId}
            className="work-md-textarea"
            rows={7}
            placeholder="支持 Markdown（标题、列表、表格、代码）。可直接粘贴（Ctrl/⌘ + V）或拖入图片、HTML 原型与文档，也可点击「一键填入模板」。"
            value={value}
            onChange={e => setLatest(e.target.value)}
            onPaste={handlePaste}
          />
        : <div className="work-md-preview" role="region" aria-label="需求说明预览">
            {value.trim()
              ? <RequirementMarkdown text={value} projectId={projectId} />
              : <span className="muted">尚未填写需求说明，可切换到「编辑」输入 Markdown 或点击「一键填入模板」。</span>}
          </div>}
      {dragging && <div className="work-md-drop-hint" aria-hidden="true">松开鼠标上传并插入正文</div>}
    </div>

    <div className="work-md-foot">
      {uploading
        ? <small className="work-md-uploading"><LoaderCircle size={13} className="work-spin" aria-hidden />正在上传文件并插入正文…</small>
        : hint
          ? <small className={hint.tone === 'error' ? 'red' : 'muted'} role={hint.tone === 'error' ? 'alert' : 'status'}>{hint.text}</small>
          : <small>支持 Markdown 排版 · 粘贴或拖入图片、HTML 原型、TXT 等文件自动插入下载标签</small>}
    </div>
  </div>
}
