import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Download, ExternalLink, Film, Image as ImageIcon, Play } from 'lucide-react'
import { appUrl } from '../basePath'
import { FileDropzone, formatFileSize, type FileDropzoneItem } from '../ui'
import { MediaPreviewDialog } from '../MediaPreviewDialog'
import { ImageZoomStage, ImageZoomToolbar, useImageZoom } from '../ImageZoomStage'
import { useDevflow } from '../client'
import { Btn } from './common'
import type { BugMedia } from './model'

export const MAX_IMAGE_BYTES = 15 * 1024 * 1024
export const MAX_VIDEO_BYTES = 50 * 1024 * 1024
export const MAX_BUG_MEDIA_FILES = 10
export const ACCEPT_BUG_MEDIA = 'image/png,image/jpeg,image/webp,image/gif,image/avif,video/mp4,video/webm,video/quicktime,video/ogg,.png,.jpg,.jpeg,.webp,.gif,.avif,.mp4,.webm,.mov,.ogv'

const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'])
const VIDEO_MIMES = new Set(['video/mp4', 'video/webm', 'video/quicktime', 'video/ogg'])
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif'])
const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'ogv'])

export function mediaUrl(projectId: string, mediaId: string, download = false) {
  return appUrl(`/api/projects/${encodeURIComponent(projectId)}/media/${encodeURIComponent(mediaId)}${download ? '?download=1' : ''}`)
}

export function validateBugMediaFile(file: File): string | undefined {
  const mime = file.type.split(';')[0].trim().toLowerCase()
  const ext = file.name.toLowerCase().split('.').pop() ?? ''
  if (mime === 'image/svg+xml' || ext === 'svg') {
    return '暂不支持 SVG 矢量图，请上传 PNG/JPG/WebP/GIF/AVIF 或常见视频'
  }
  const isImage = IMAGE_MIMES.has(mime) || (!mime && IMAGE_EXTS.has(ext))
  const isVideo = VIDEO_MIMES.has(mime) || (!mime && VIDEO_EXTS.has(ext))
  if (!isImage && !isVideo) {
    return '仅支持常见图片（PNG/JPG/WebP/GIF/AVIF）或视频（MP4/WebM/MOV/OGG）'
  }
  if (!file.size) return '上传文件不能为空'
  if (isImage && file.size > MAX_IMAGE_BYTES) return '图片大小不能超过 15 MB'
  if (isVideo && file.size > MAX_VIDEO_BYTES) return '视频大小不能超过 50 MB'
  return undefined
}

function uploadBugMedia(
  projectId: string,
  file: File,
  options: { onProgress: (percent: number) => void; signal: AbortSignal },
): Promise<BugMedia> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    const abort = () => {
      xhr.abort()
      reject(new DOMException('Aborted', 'AbortError'))
    }
    if (options.signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'))
      return
    }
    options.signal.addEventListener('abort', abort, { once: true })
    xhr.open('POST', appUrl(`/api/projects/${encodeURIComponent(projectId)}/media`), true)
    xhr.withCredentials = true
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream')
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name || 'media'))
    xhr.upload.onprogress = event => {
      if (event.lengthComputable && event.total > 0) {
        options.onProgress(Math.min(99, Math.round((event.loaded / event.total) * 100)))
      }
    }
    xhr.onload = () => {
      options.signal.removeEventListener('abort', abort)
      let payload: any = null
      try { payload = JSON.parse(xhr.responseText) } catch { /* ignore */ }
      if (xhr.status >= 200 && xhr.status < 300 && payload?.id) {
        options.onProgress(100)
        resolve(payload as BugMedia)
      } else {
        reject(new Error(payload?.error || '上传失败，请重试'))
      }
    }
    xhr.onerror = () => {
      options.signal.removeEventListener('abort', abort)
      reject(new Error('网络中断，上传失败'))
    }
    xhr.send(file)
  })
}

function deleteUnattachedMedia(projectId: string, mediaId: string) {
  void fetch(mediaUrl(projectId, mediaId), { method: 'DELETE', credentials: 'same-origin' }).catch(() => {})
}

type PreviewMedia = {
  id: string
  name: string
  kind: 'image' | 'video'
  size: number
  src: string
  downloadHref?: string
}

export function BugMediaField({
  label = '截图或录屏',
  compact = false,
  media,
  onMediaChange,
  onUploadingChange,
  onInlineImage,
  onRemoveImage,
  preserveInitial = false,
}: {
  label?: string
  compact?: boolean
  media: BugMedia[]
  onMediaChange: (media: BugMedia[]) => void
  onUploadingChange?: (uploading: boolean) => void
  onInlineImage?: (saved: BugMedia) => void
  onRemoveImage?: (saved: BugMedia) => void
  preserveInitial?: boolean
}) {
  const { project } = useDevflow()
  const projectId = project?.id ?? ''
  // Cancelling a handoff remounts this control. Restore the saved rows and
  // their order from the same draft used for submitting the repair.
  const [initial] = useState(() => media.map(m => ({
    ...m, status: 'uploaded' as const, preview: mediaUrl(projectId, m.id),
  })))
  const initialIds = useRef(new Set(initial.map(m => m.id)))
  const uploadedMap = useRef(new Map(initial.map(m => [m.id, m] as [string, BugMedia])))
  const inlineFiles = useRef(new WeakSet<File>())
  const orderRef = useRef(initial.map(m => m.id))
  const uploadingIds = useRef(new Set<string>())
  const [previewItem, setPreviewItem] = useState<PreviewMedia | null>(null)

  const syncMedia = useCallback(() => {
    const saved = orderRef.current.map(id => uploadedMap.current.get(id)).filter((m): m is BugMedia => !!m)
    onMediaChange(saved)
  }, [onMediaChange])

  const syncUploading = useCallback(() => {
    onUploadingChange?.(uploadingIds.current.size > 0)
  }, [onUploadingChange])

  useEffect(() => () => {
    onUploadingChange?.(false)
  }, [onUploadingChange])

  const handleUpload = useCallback(async (item: FileDropzoneItem, options: { onProgress: (percent: number) => void; signal: AbortSignal }) => {
    if (!item.file || !projectId) throw new Error('项目上下文不可用，请刷新后重试')
    if (!orderRef.current.includes(item.id)) orderRef.current.push(item.id)
    uploadingIds.current.add(item.id)
    syncUploading()
    try {
      const saved = await uploadBugMedia(projectId, item.file, options)
      if (options.signal.aborted) return
      uploadedMap.current.set(item.id, saved)
      syncMedia()
      if (saved.kind === 'image' && inlineFiles.current.has(item.file)) onInlineImage?.(saved)
    } finally {
      uploadingIds.current.delete(item.id)
      syncUploading()
    }
  }, [projectId, syncMedia, syncUploading, onInlineImage])

  const handleRemove = useCallback((item: FileDropzoneItem) => {
    uploadingIds.current.delete(item.id)
    syncUploading()
    orderRef.current = orderRef.current.filter(id => id !== item.id)
    const saved = uploadedMap.current.get(item.id)
    if (saved) {
      uploadedMap.current.delete(item.id)
      syncMedia()
      if (saved.kind === 'image') onRemoveImage?.(saved)
      if (projectId && !(preserveInitial && initialIds.current.has(saved.id))) deleteUnattachedMedia(projectId, saved.id)
    }
  }, [projectId, syncMedia, syncUploading, onRemoveImage, preserveInitial])

  const handlePreview = useCallback((item: FileDropzoneItem) => {
    const saved = uploadedMap.current.get(item.id)
    const mime = saved?.mime ?? item.mime ?? item.file?.type ?? ''
    const kind: 'image' | 'video' = saved?.kind ?? (mime.startsWith('video/') ? 'video' : 'image')
    const src = saved && projectId ? mediaUrl(projectId, saved.id) : item.preview
    if (!src) return
    setPreviewItem({
      id: saved?.id ?? item.id,
      name: saved?.name ?? item.name,
      kind,
      size: saved?.size ?? item.size,
      src,
      downloadHref: saved && projectId ? mediaUrl(projectId, saved.id, true) : undefined,
    })
  }, [projectId])

  return <div className={`bug-media-field${compact ? ' is-compact' : ''}`}>
    <div className="bug-media-head">
      <span className="bug-media-label">{label}</span>
      <small>{media.length ? `已上传 ${media.length} / ${MAX_BUG_MEDIA_FILES}` : '可选 · 支持粘贴与拖拽'}</small>
    </div>
    <FileDropzone
      defaultItems={initial}
      accept={ACCEPT_BUG_MEDIA}
      multiple
      maxFiles={MAX_BUG_MEDIA_FILES}
      maxSize={MAX_VIDEO_BYTES}
      pasteScope="dialog"
      onDialogFiles={(files, target) => {
        if (onInlineImage && target instanceof Element && target.closest('.work-md-surface')) {
          files.forEach(file => inlineFiles.current.add(file))
        }
      }}
      compactAt={compact ? 0 : 1}
      label={compact ? '添加截图或录屏' : '拖拽、点击选择或直接粘贴截图 / 录屏'}
      description={compact ? '支持拖拽图片/视频至此，或按 Ctrl/⌘ + V 粘贴' : '在弹窗内任意位置按 Ctrl/⌘ + V 可直接粘贴剪贴板截图'}
      note="图片 ≤ 15 MB（PNG/JPG/WebP/GIF/AVIF），视频 ≤ 50 MB（MP4/WebM/MOV/OGG），最多 10 个"
      dropLabel="松开鼠标开始上传"
      validateFile={validateBugMediaFile}
      onUpload={handleUpload}
      onItemRemove={handleRemove}
      onItemPreview={handlePreview}
    />
    {previewItem && <BugMediaLightbox items={[previewItem]} index={0} onIndexChange={() => {}} onClose={() => setPreviewItem(null)} />}
  </div>
}

export function BugMediaGallery({ items, compact = false }: { items?: BugMedia[]; compact?: boolean }) {
  const { project } = useDevflow()
  const projectId = project?.id ?? ''
  const [activeIndex, setActiveIndex] = useState<number | null>(null)
  const list = useMemo<PreviewMedia[]>(() => {
    if (!items?.length || !projectId) return []
    return items.map(m => ({
      id: m.id,
      name: m.name,
      kind: m.kind,
      size: m.size,
      src: mediaUrl(projectId, m.id),
      downloadHref: mediaUrl(projectId, m.id, true),
    }))
  }, [items, projectId])

  if (!list.length) return null
  return <>
    <div className={`bug-media-grid${compact ? ' is-compact' : ''}`}>
      {list.map((item, index) => <button
        key={item.id}
        type="button"
        className="bug-media-card"
        onClick={() => setActiveIndex(index)}
        aria-label={`查看${item.kind === 'video' ? '视频' : '图片'} ${item.name}`}
      >
        <span className="bug-media-thumb">
          {item.kind === 'video'
            ? <><video src={`${item.src}#t=0.1`} muted playsInline preload="metadata" /><span className="bug-media-play" aria-hidden="true"><Play size={14} fill="currentColor" /></span><span className="bug-media-tag"><Film size={11} aria-hidden="true" />视频</span></>
            : <img src={item.src} alt={item.name} loading="lazy" />}
        </span>
        <span className="bug-media-caption">
          <span className="bug-media-name" title={item.name}>{item.name}</span>
          <small>{formatFileSize(item.size)}</small>
        </span>
      </button>)}
    </div>
    {activeIndex !== null && <BugMediaLightbox items={list} index={activeIndex} onIndexChange={setActiveIndex} onClose={() => setActiveIndex(null)} />}
  </>
}

function BugMediaLightbox({
  items,
  index,
  onIndexChange,
  onClose,
}: {
  items: PreviewMedia[]
  index: number
  onIndexChange: (next: number) => void
  onClose: () => void
}) {
  const item = items[index] ?? items[0]
  const multi = items.length > 1
  const isImage = Boolean(item && item.kind !== 'video')
  const zoom = useImageZoom(item?.id ?? '', isImage)

  useEffect(() => {
    if (!multi) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'ArrowLeft') {
        event.preventDefault()
        onIndexChange((index - 1 + items.length) % items.length)
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        onIndexChange((index + 1) % items.length)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [index, items.length, multi, onIndexChange])

  if (!item) return null
  return <MediaPreviewDialog title={item.name} className="modal bug-lightbox df-image-dialog" onClose={onClose}>
      <div className="bug-lightbox-meta row wrap">
        <span className="row">
          {item.kind === 'video' ? <Film size={14} aria-hidden="true" /> : <ImageIcon size={14} aria-hidden="true" />}
          <small>{item.kind === 'video' ? '视频' : '图片'} · {formatFileSize(item.size)}{multi ? ` · ${index + 1} / ${items.length}` : ''}</small>
        </span>
        <span className="grow" />
        {isImage && <ImageZoomToolbar controls={zoom.controls} />}
        <a className="link bug-lightbox-action" href={item.src} target="_blank" rel="noreferrer"><ExternalLink size={14} aria-hidden="true" />新窗口打开</a>
        {item.downloadHref && <a className="link bug-lightbox-action" href={item.downloadHref} download={item.name}><Download size={14} aria-hidden="true" />下载</a>}
      </div>
      {item.kind === 'video'
        ? <div className="bug-lightbox-stage">
            <video key={item.id} src={item.src} controls autoPlay playsInline preload="metadata" className="bug-lightbox-media" />
          </div>
        : <ImageZoomStage
            key={item.id}
            src={item.src}
            alt={item.name}
            stageClassName="bug-lightbox-stage"
            imgClassName="bug-lightbox-media"
            zoom={zoom}
          />}
      {multi && <div className="bug-lightbox-nav row">
        <Btn size="sm" icon={ChevronLeft} onClick={() => onIndexChange((index - 1 + items.length) % items.length)}>上一个</Btn>
        <small>{index + 1} / {items.length}</small>
        <Btn size="sm" icon={ChevronRight} onClick={() => onIndexChange((index + 1) % items.length)}>下一个</Btn>
      </div>}
  </MediaPreviewDialog>
}
