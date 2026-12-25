import {useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent} from 'react'
import {FileText, Link2, LoaderCircle, Plus, Trash2, Upload, X} from 'lucide-react'
import {appUrl} from '../basePath'
import {Alert, Input} from '../ui'
import {Btn} from './controls'
import {formatBytes, isLocalAttachmentUrl, previewURL, type Attachment} from './model'

const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
const MAX_ATTACHMENTS = 32
const ACCEPT_ATTR = '.html,.htm,.md,.markdown,.txt,.csv,.json,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip,.png,.jpg,.jpeg,.gif,.webp,.avif'

type UploadingItem = { key: string; name: string; size: number; progress: number; error?: string }

function uploadFile(projectId: string, file: File, onProgress: (pct: number) => void): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', appUrl(`/api/projects/${encodeURIComponent(projectId)}/attachments`), true)
    xhr.withCredentials = true
    xhr.setRequestHeader('Content-Type', 'application/octet-stream')
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name || 'attachment'))
    if (file.type) xhr.setRequestHeader('X-File-Type', file.type)
    xhr.upload.onprogress = e => {
      if (e.lengthComputable && e.total > 0) onProgress(Math.min(99, Math.round((e.loaded / e.total) * 100)))
    }
    xhr.onload = () => {
      let body: any = null
      try { body = JSON.parse(xhr.responseText) } catch {}
      if (xhr.status >= 200 && xhr.status < 300 && body?.url) {
        resolve(body as Attachment)
      } else {
        reject(new Error(body?.error || '上传失败，请重试'))
      }
    }
    xhr.onerror = () => reject(new Error('网络异常，上传中断'))
    xhr.send(file)
  })
}

function removeDraftAttachment(projectId: string, attachmentId: string) {
  void fetch(appUrl(`/api/projects/${encodeURIComponent(projectId)}/attachments/${encodeURIComponent(attachmentId)}`), {
    method: 'DELETE',
    credentials: 'same-origin',
  }).catch(() => {})
}

export function CriteriaEditor({rows, onChange}: {rows: string[]; onChange: (next: string[]) => void}) {
  const inputRefs = useRef<(HTMLInputElement | null)[]>([])
  const list = rows.length ? rows : ['']
  const filledCount = list.filter(s => s.trim()).length

  function update(index: number, value: string) {
    const next = [...list]
    next[index] = value
    onChange(next)
  }

  function addRow(afterIndex = list.length - 1) {
    if (list.length >= 64) return
    const next = [...list]
    next.splice(afterIndex + 1, 0, '')
    onChange(next)
    requestAnimationFrame(() => inputRefs.current[afterIndex + 1]?.focus())
  }

  function removeRow(index: number) {
    if (list.length <= 1) {
      onChange([''])
      return
    }
    onChange(list.filter((_, i) => i !== index))
  }

  function onKeyDown(index: number, e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault()
      if (list[index].trim()) addRow(index)
    }
  }

  function onPaste(index: number, e: ClipboardEvent<HTMLInputElement>) {
    const text = e.clipboardData.getData('text')
    if (!/\r?\n/.test(text)) return
    const parts = text.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
    if (parts.length <= 1) return
    e.preventDefault()
    const next = [...list]
    const current = next[index].trim()
    const merged = current ? [current, ...parts] : parts
    next.splice(index, 1, ...merged)
    onChange(next.slice(0, 64))
  }

  return <div className="work-req-section">
    <div className="work-req-section-head">
      <div className="row">
        <b>验收条款</b>
        <small>{filledCount ? filledCount + ' 条' : '可选 · 支持回车新增或多行粘贴'}</small>
      </div>
      <Btn size="sm" icon={Plus} onClick={() => addRow()}>添加条款</Btn>
    </div>
    <div className="work-criteria-list">
      {list.map((value, i) => <div key={i} className="work-criteria-row">
        <span className="work-criteria-num" aria-hidden="true">{i + 1}</span>
        <input
          ref={el => { inputRefs.current[i] = el }}
          type="text"
          className="work-criteria-input"
          aria-label={i === 0 ? '验收条款' : '验收条款 ' + (i + 1)}
          placeholder={i === 0 ? '例如：仅导出当前有权限查看的列，按回车添加下一条' : '补充一条可核验的验收条件'}
          value={value}
          onChange={e => update(i, e.target.value)}
          onKeyDown={e => onKeyDown(i, e)}
          onPaste={e => onPaste(i, e)}
        />
        {(list.length > 1 || value.trim()) && <button
          type="button"
          className="work-row-remove"
          aria-label={'删除第 ' + (i + 1) + ' 条验收条款'}
          onClick={() => removeRow(i)}
        ><X size={14} aria-hidden/></button>}
      </div>)}
    </div>
  </div>
}

export function AttachmentEditor({
  projectId,
  items,
  onChange,
  onUploadingChange,
  onPendingLinkChange,
}: {
  projectId: string
  items: Attachment[]
  onChange: (next: Attachment[]) => void
  onUploadingChange: (uploading: boolean) => void
  onPendingLinkChange?: (pending: boolean) => void
}) {
  const fileInput = useRef<HTMLInputElement>(null)
  const itemsRef = useRef(items)
  itemsRef.current = items
  const uploadedIds = useRef(new Set<string>())
  const [uploads, setUploads] = useState<UploadingItem[]>([])
  const [dragging, setDragging] = useState(false)
  const [addingLink, setAddingLink] = useState(false)
  const [linkName, setLinkName] = useState('')
  const [linkUrl, setLinkUrl] = useState('')
  const [linkError, setLinkError] = useState('')

  useEffect(() => {
    onUploadingChange(uploads.some(u => !u.error))
  }, [uploads, onUploadingChange])

  function updateLinkOpen(open: boolean) {
    setAddingLink(open)
    if (!open) {
      setLinkName(''); setLinkUrl(''); setLinkError('')
      onPendingLinkChange?.(false)
    }
  }

  async function handleFiles(fileList: FileList | File[]) {
    const files = Array.from(fileList)
    if (!files.length) return
    const activeUploads = uploads.filter(u => !u.error).length
    let remaining = MAX_ATTACHMENTS - itemsRef.current.length - activeUploads
    for (const file of files) {
      const key = crypto.randomUUID()
      if (remaining <= 0) {
        setUploads(prev => [...prev, { key, name: file.name, size: file.size, progress: 0, error: '单个需求最多关联 32 个附件' }])
        break
      }
      if (file.size <= 0) {
        setUploads(prev => [...prev, { key, name: file.name, size: 0, progress: 0, error: '不能上传空文件' }])
        continue
      }
      if (file.size > MAX_ATTACHMENT_BYTES) {
        setUploads(prev => [...prev, { key, name: file.name, size: file.size, progress: 0, error: '超过 20 MB 上限' }])
        continue
      }
      remaining--
      setUploads(prev => [...prev, { key, name: file.name, size: file.size, progress: 5 }])
      try {
        const saved = await uploadFile(projectId, file, progress => {
          setUploads(prev => prev.map(u => u.key === key ? { ...u, progress } : u))
        })
        if (saved.id) uploadedIds.current.add(saved.id)
        const nextItems = [...itemsRef.current, saved]
        itemsRef.current = nextItems
        onChange(nextItems)
        setUploads(prev => prev.filter(u => u.key !== key))
      } catch (err: any) {
        setUploads(prev => prev.map(u => u.key === key ? { ...u, error: err?.message || '上传失败' } : u))
      }
    }
  }

  function removeItem(index: number) {
    const target = items[index]
    if (target?.id && uploadedIds.current.has(target.id)) {
      uploadedIds.current.delete(target.id)
      removeDraftAttachment(projectId, target.id)
    }
    onChange(items.filter((_, i) => i !== index))
  }

  function confirmLink() {
    const name = linkName.trim()
    const rawUrl = linkUrl.trim()
    if (!name) { setLinkError('请填写附件名称'); return }
    const valid = previewURL(rawUrl)
    if (!valid) { setLinkError('请填写有效的 HTTPS 链接'); return }
    if (items.length >= MAX_ATTACHMENTS) { setLinkError('单个需求最多关联 32 个附件'); return }
    onChange([...items, { name, url: valid }])
    updateLinkOpen(false)
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault()
    setDragging(false)
    if (e.dataTransfer?.files?.length) void handleFiles(e.dataTransfer.files)
  }

  return <div className="work-req-section">
    <div className="work-req-section-head">
      <div className="row">
        <b>需求附件</b>
        <small>{items.length ? `已添加 ${items.length} / ${MAX_ATTACHMENTS}` : '可选 · 支持上传本地文件或外部链接'}</small>
      </div>
      <div className="row">
        <Btn size="sm" icon={Upload} onClick={() => fileInput.current?.click()}>上传文件</Btn>
        <Btn size="sm" icon={Link2} onClick={() => updateLinkOpen(!addingLink)}>添加外链</Btn>
      </div>
    </div>

    <input
      ref={fileInput}
      type="file"
      multiple
      accept={ACCEPT_ATTR}
      className="work-sr-input"
      aria-label="上传需求附件"
      onChange={e => {
        if (e.target.files?.length) void handleFiles(e.target.files)
        e.target.value = ''
      }}
    />

    <div
      className={'work-attach-drop' + (dragging ? ' dragging' : '')}
      onDragOver={e => { e.preventDefault(); setDragging(true) }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      <Upload size={15} aria-hidden/>
      <span>拖拽文件到此处，或点击「上传文件」</span>
      <small>支持 HTML 原型、Markdown、TXT、PDF、Word/Excel/PPT、图片、ZIP，单个最大 20 MB</small>
    </div>

    {addingLink && <div className="work-link-editor">
      <div className="pair">
        <Input
          label="附件名称"
          placeholder="例如：接口文档"
          value={linkName}
          onChange={e => {
            setLinkName(e.target.value); setLinkError('')
            onPendingLinkChange?.(!!(e.target.value.trim() || linkUrl.trim()))
          }}
        />
        <Input
          label="链接地址"
          type="url"
          placeholder="https://"
          value={linkUrl}
          onChange={e => {
            setLinkUrl(e.target.value); setLinkError('')
            onPendingLinkChange?.(!!(linkName.trim() || e.target.value.trim()))
          }}
        />
      </div>
      {linkError && <Alert tone="danger" title={linkError}/>}
      <div className="row">
        <Btn size="sm" variant="primary" onClick={confirmLink}>确认添加</Btn>
        <Btn size="sm" onClick={() => updateLinkOpen(false)}>取消</Btn>
      </div>
    </div>}

    {(items.length > 0 || uploads.length > 0) && <div className="work-attach-list">
      {items.map((item, i) => {
        const local = isLocalAttachmentUrl(item.url)
        const size = formatBytes(item.size)
        return <div key={item.id ?? item.url + '-' + i} className="work-attach-item">
          {local ? <FileText size={15} className="work-attach-icon" aria-hidden/> : <Link2 size={15} className="work-attach-icon" aria-hidden/>}
          <div className="work-attach-meta">
            {local
              ? <a href={appUrl(item.url)} download={item.name}>{item.name}</a>
              : <a href={previewURL(item.url) || '#'} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">{item.name}</a>}
            <small>{local ? (size ? '本地文件 · ' + size : '本地文件') : item.url}</small>
          </div>
          <button
            type="button"
            className="work-row-remove"
            aria-label={'移除附件 ' + item.name}
            onClick={() => removeItem(i)}
          ><Trash2 size={14} aria-hidden/></button>
        </div>
      })}
      {uploads.map(u => <div key={u.key} className={'work-attach-item' + (u.error ? ' has-error' : '')}>
        {u.error ? <FileText size={15} className="work-attach-icon" aria-hidden/> : <LoaderCircle size={15} className="work-spin work-attach-icon" aria-hidden/>}
        <div className="work-attach-meta">
          <span>{u.name}</span>
          <small>{u.error ? u.error : `上传中 ${u.progress}%${u.size ? ' · ' + formatBytes(u.size) : ''}`}</small>
        </div>
        {u.error && <button
          type="button"
          className="work-row-remove"
          aria-label={'关闭提示 ' + u.name}
          onClick={() => setUploads(prev => prev.filter(x => x.key !== u.key))}
        ><X size={14} aria-hidden/></button>}
      </div>)}
    </div>}
  </div>
}
