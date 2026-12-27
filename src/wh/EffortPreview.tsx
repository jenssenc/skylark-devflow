import { lazy, Suspense, useState, type ReactNode } from 'react'
import { Clock3 } from 'lucide-react'
import { Dialog, DialogContent } from '../ui'
import { Btn } from '../work/controls'
import '../../docs/UXD-前端设计与工作体验/设计稿/设计源文件/工时.css'

const Summary = lazy(() => import('./DetailEstimate').then(module => ({ default: module.EffortSummary })))

export function EffortPreview({ reqId, onClose }: { reqId: string; onClose: () => void }) {
  const [trigger] = useState(() => document.activeElement)
  return (
    <Dialog open onOpenChange={open => { if (!open) onClose() }}>
      <DialogContent title="需求投入" className="modal whQuick" aria-describedby={undefined}
        onCloseAutoFocus={event => {
          if (trigger instanceof HTMLElement && trigger.isConnected) {
            event.preventDefault()
            trigger.focus({ preventScroll: true })
          }
        }}>
        <div className="wh whQuickBody">
          <Suspense fallback={<div role="status">正在读取需求投入…</div>}>
            <Summary reqId={reqId} />
          </Suspense>
        </div>
        <div className="footer row"><span className="grow" /><Btn onClick={onClose}>关闭</Btn></div>
      </DialogContent>
    </Dialog>
  )
}

export function EffortLink({ reqId, children }: { reqId: string; children?: ReactNode }) {
  const [visible, setVisible] = useState(false)
  return <>
    <button type="button" className="link" aria-haspopup="dialog" onClick={() => setVisible(true)}>
      {children ?? <><Clock3 size={14} aria-hidden />投入</>}
    </button>
    {visible && <EffortPreview reqId={reqId} onClose={() => setVisible(false)} />}
  </>
}
