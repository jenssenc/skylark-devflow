import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { Dialog, DialogContent } from './ui'

export function MediaPreviewDialog({ title, className, onClose, children }: {
  title: string
  className: string
  onClose: () => void
  children: ReactNode
}) {
  const opener = useRef<HTMLElement | null>(null)
  const panel = useRef<HTMLElement | null>(null)

  // Radix registers its top layer in a passive effect. Escape can otherwise
  // dismiss the editor underneath a preview that has just been mounted.
  useLayoutEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing ||
          panel.current?.getAttribute('aria-hidden') === 'true') return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', escape, true)
    return () => window.removeEventListener('keydown', escape, true)
  }, [onClose])

  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent aria-describedby={undefined} title={title} className={className}
      onOpenAutoFocus={event => {
        if (event.target instanceof HTMLElement) panel.current = event.target
        if (document.activeElement instanceof HTMLElement) opener.current = document.activeElement
      }}
      onCloseAutoFocus={event => {
        event.preventDefault()
        const trigger = opener.current
        if (trigger?.isConnected && document.activeElement === document.body) {
          trigger.focus({ preventScroll: true })
        }
      }}>
      {children}
    </DialogContent>
  </Dialog>
}
