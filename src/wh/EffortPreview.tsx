import { lazy, Suspense, useState, type ReactNode } from 'react'
import { Clock3 } from 'lucide-react'
import { Dialog, DialogContent } from '../ui'
import { useDevflow } from '../client'
import { Btn } from '../work/controls'
import type { EstimateTarget } from '../workHours'
import { canWh } from './api'
import { QuickHoursModal } from './QuickEntryModal'
import { RequirementEstimateModal } from './RequirementEstimate'
import '../../docs/UXD-前端设计与工作体验/设计稿/设计源文件/工时.css'

const Summary = lazy(() => import('./DetailEstimate').then(module => ({ default: module.EffortSummary })))

export function EffortPreview({ reqId, req, onClose }: { reqId: string; req?: EstimateTarget; onClose: () => void }) {
  const { user, data } = useDevflow()
  const [trigger] = useState(() => document.activeElement)
  const [subModal, setSubModal] = useState<'estimate' | 'actual' | null>(null)
  const resolvedReq: EstimateTarget | undefined =
    req ??
    (() => {
      const found = data.requirements.find(r => r.id === reqId)
      return found ? { id: found.id, title: found.title, ends: found.ends } : undefined
    })()
  const canLog = canWh(user, 'wh_log')
  const canPlan = canLog && user?.workHours?.planning !== false

  if (subModal === 'estimate' && resolvedReq) {
    return <RequirementEstimateModal req={resolvedReq} close={() => setSubModal(null)} />
  }
  if (subModal === 'actual' && resolvedReq) {
    return (
      <QuickHoursModal
        target={{ targetKind: 'requirement', targetId: resolvedReq.id, title: resolvedReq.title, reqId: resolvedReq.id,
          defaultKind: data.requirements.find(item => item.id === resolvedReq.id)?.version ? '需求开发' : '需求分析' }}
        close={() => setSubModal(null)}
      />
    )
  }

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
        <div className="footer row wrap">
          {canPlan && resolvedReq && <Btn onClick={() => setSubModal('estimate')}>修改预估</Btn>}
          {canLog && resolvedReq && <Btn onClick={() => setSubModal('actual')}>补记实际工时</Btn>}
          <span className="grow" />
          <Btn onClick={onClose}>关闭</Btn>
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function EffortLink({ reqId, req, children }: { reqId: string; req?: EstimateTarget; children?: ReactNode }) {
  const [visible, setVisible] = useState(false)
  return <>
    <button type="button" className="link" aria-haspopup="dialog" onClick={() => setVisible(true)}>
      {children ?? <><Clock3 size={14} aria-hidden />投入</>}
    </button>
    {visible && <EffortPreview reqId={reqId} req={req} onClose={() => setVisible(false)} />}
  </>
}
