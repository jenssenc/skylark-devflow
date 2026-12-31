import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { RotateCcw, ZoomIn, ZoomOut } from 'lucide-react'
import { Button } from './ui'
import './image-zoom.css'

const MIN_SCALE = 0.5
const MAX_SCALE = 6
const STEP_RATIO = 1.25

interface ViewState {
  scale: number
  x: number
  y: number
}

const INITIAL_VIEW: ViewState = { scale: 1, x: 0, y: 0 }

export interface ImageZoomControls {
  scale: number
  percent: number
  isDefault: boolean
  canZoomIn: boolean
  canZoomOut: boolean
  zoomIn: () => void
  zoomOut: () => void
  reset: () => void
}

export function useImageZoom(resetKey: string, enabled = true) {
  const [view, setView] = useState<ViewState>(INITIAL_VIEW)
  const [dragging, setDragging] = useState(false)
  const [stageEl, setStageEl] = useState<HTMLDivElement | null>(null)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const imgRef = useRef<HTMLImageElement>(null)
  const viewRef = useRef(view)
  viewRef.current = view

  const attachStage = useCallback((node: HTMLDivElement | null) => {
    stageRef.current = node
    setStageEl(node)
  }, [])

  const dragRef = useRef<{
    pointerId: number
    startX: number
    startY: number
    originX: number
    originY: number
  } | null>(null)

  const clampOffset = useCallback((scale: number, x: number, y: number): ViewState => {
    const clampedScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.round(scale * 1000) / 1000))
    if (clampedScale <= 1) return { scale: clampedScale, x: 0, y: 0 }
    const stage = stageRef.current
    const img = imgRef.current
    if (!stage || !img || !img.offsetWidth || !img.offsetHeight) {
      return { scale: clampedScale, x, y }
    }
    const stageW = stage.clientWidth
    const stageH = stage.clientHeight
    const baseW = img.offsetWidth
    const baseH = img.offsetHeight
    const scaledW = baseW * clampedScale
    const scaledH = baseH * clampedScale
    // Allow full edge-to-edge panning when larger than viewport, plus gentle panning for smaller images zoomed in.
    const maxX = scaledW > stageW
      ? (scaledW - stageW) / 2 + 24
      : Math.min(stageW * 0.25, (baseW * (clampedScale - 1)) / 2)
    const maxY = scaledH > stageH
      ? (scaledH - stageH) / 2 + 24
      : Math.min(stageH * 0.25, (baseH * (clampedScale - 1)) / 2)
    return {
      scale: clampedScale,
      x: Math.max(-maxX, Math.min(maxX, x)),
      y: Math.max(-maxY, Math.min(maxY, y)),
    }
  }, [])

  const zoomAt = useCallback((nextScaleRaw: number, cx = 0, cy = 0) => {
    setView(prev => {
      const nextScale = Math.max(MIN_SCALE, Math.min(MAX_SCALE, Math.round(nextScaleRaw * 1000) / 1000))
      if (nextScale <= 1) return { scale: nextScale, x: 0, y: 0 }
      const ratio = nextScale / prev.scale
      const nextX = cx - (cx - prev.x) * ratio
      const nextY = cy - (cy - prev.y) * ratio
      return clampOffset(nextScale, nextX, nextY)
    })
  }, [clampOffset])

  const zoomIn = useCallback(() => {
    setView(prev => {
      const target = Math.min(MAX_SCALE, prev.scale * STEP_RATIO)
      const ratio = target / prev.scale
      return clampOffset(target, prev.x * ratio, prev.y * ratio)
    })
  }, [clampOffset])

  const zoomOut = useCallback(() => {
    setView(prev => {
      const target = Math.max(MIN_SCALE, prev.scale / STEP_RATIO)
      if (target <= 1) return { scale: target, x: 0, y: 0 }
      const ratio = target / prev.scale
      return clampOffset(target, prev.x * ratio, prev.y * ratio)
    })
  }, [clampOffset])

  const reset = useCallback(() => {
    dragRef.current = null
    setDragging(false)
    setView(INITIAL_VIEW)
  }, [])

  // Reset zoom & pan whenever switching to a different image
  useEffect(() => {
    reset()
  }, [resetKey, reset])

  // Non-passive wheel listener so zooming never scrolls the page underneath
  useEffect(() => {
    if (!enabled || !stageEl) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      event.stopPropagation()
      const rect = stageEl.getBoundingClientRect()
      const cx = event.clientX - (rect.left + rect.width / 2)
      const cy = event.clientY - (rect.top + rect.height / 2)
      const raw = event.deltaMode === 1
        ? event.deltaY * 32
        : event.deltaMode === 2
          ? event.deltaY * 400
          : event.deltaY
      const clampedDelta = Math.max(-180, Math.min(180, raw))
      const factor = Math.exp(-clampedDelta * 0.0022)
      zoomAt(viewRef.current.scale * factor, cx, cy)
    }
    stageEl.addEventListener('wheel', onWheel, { passive: false })
    return () => stageEl.removeEventListener('wheel', onWheel)
  }, [enabled, stageEl, zoomAt])

  // Keyboard shortcuts: +, -, 0
  useEffect(() => {
    if (!enabled) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
      if (event.key === '+' || event.key === '=') {
        event.preventDefault()
        zoomIn()
      } else if (event.key === '-' || event.key === '_') {
        event.preventDefault()
        zoomOut()
      } else if (event.key === '0') {
        event.preventDefault()
        reset()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [enabled, zoomIn, zoomOut, reset])

  const onPointerDown = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || viewRef.current.scale <= 1) return
    event.preventDefault()
    try { event.currentTarget.setPointerCapture(event.pointerId) } catch { /* ignore */ }
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: viewRef.current.x,
      originY: viewRef.current.y,
    }
    setDragging(true)
  }, [])

  const onPointerMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const dx = event.clientX - drag.startX
    const dy = event.clientY - drag.startY
    setView(prev => clampOffset(prev.scale, drag.originX + dx, drag.originY + dy))
  }, [clampOffset])

  const endDrag = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    try { event.currentTarget.releasePointerCapture(event.pointerId) } catch { /* ignore */ }
    dragRef.current = null
    setDragging(false)
  }, [])

  const onDoubleClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const stage = stageRef.current
    if (!stage) return
    if (viewRef.current.scale > 1.05) {
      reset()
      return
    }
    const rect = stage.getBoundingClientRect()
    const cx = event.clientX - (rect.left + rect.width / 2)
    const cy = event.clientY - (rect.top + rect.height / 2)
    zoomAt(2.5, cx, cy)
  }, [reset, zoomAt])

  const percent = Math.round(view.scale * 100)
  const controls: ImageZoomControls = {
    scale: view.scale,
    percent,
    isDefault: percent === 100 && view.x === 0 && view.y === 0,
    canZoomIn: view.scale < MAX_SCALE - 0.001,
    canZoomOut: view.scale > MIN_SCALE + 0.001,
    zoomIn,
    zoomOut,
    reset,
  }

  return {
    view,
    dragging,
    attachStage,
    imgRef,
    controls,
    stageHandlers: {
      onPointerDown,
      onPointerMove,
      onPointerUp: endDrag,
      onPointerCancel: endDrag,
      onDoubleClick,
    },
  }
}

export function ImageZoomToolbar({ controls }: { controls: ImageZoomControls }) {
  return (
    <div className="df-zoom-controls" role="group" aria-label="图片缩放控制">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="iconbtn df-zoom-btn"
        aria-label="缩小"
        title="缩小（-）"
        disabled={!controls.canZoomOut}
        onClick={controls.zoomOut}
      >
        <ZoomOut size={15} aria-hidden="true" />
      </Button>
      <button
        type="button"
        className="df-zoom-readout"
        title="重置为适应窗口（0）"
        aria-label={`当前缩放 ${controls.percent}%，点击重置`}
        onClick={controls.reset}
      >
        {controls.percent}%
      </button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="iconbtn df-zoom-btn"
        aria-label="放大"
        title="放大（+）"
        disabled={!controls.canZoomIn}
        onClick={controls.zoomIn}
      >
        <ZoomIn size={15} aria-hidden="true" />
      </Button>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="df-zoom-reset"
        aria-label="适应窗口"
        title="重置缩放与位置（0）"
        disabled={controls.isDefault}
        onClick={controls.reset}
      >
        <RotateCcw size={13} aria-hidden="true" />
        适应窗口
      </Button>
    </div>
  )
}

export function ImageZoomStage({
  src,
  alt,
  stageClassName,
  imgClassName,
  zoom,
  children,
}: {
  src: string
  alt: string
  stageClassName?: string
  imgClassName?: string
  zoom: ReturnType<typeof useImageZoom>
  children?: ReactNode
}) {
  const { view, dragging, attachStage, imgRef, stageHandlers } = zoom
  const pannable = view.scale > 1
  const stageCls = [
    stageClassName,
    'df-zoom-stage',
    pannable ? 'is-pannable' : '',
    dragging ? 'is-dragging' : '',
  ].filter(Boolean).join(' ')
  const imgCls = [imgClassName, 'df-zoom-img'].filter(Boolean).join(' ')

  return (
    <div
      ref={attachStage}
      className={stageCls}
      data-zoom-scale={Math.round(view.scale * 100)}
      data-zoom-x={Math.round(view.x)}
      data-zoom-y={Math.round(view.y)}
      {...stageHandlers}
    >
      <img
        ref={imgRef}
        src={src}
        alt={alt}
        draggable={false}
        className={imgCls}
        style={{ transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.scale})` }}
      />
      {children}
      <div className="df-zoom-hint" aria-hidden="true">
        {pannable ? '滚轮缩放 · 按住拖动查看 · 双击还原' : '滚轮缩放 · 双击放大'}
      </div>
    </div>
  )
}
