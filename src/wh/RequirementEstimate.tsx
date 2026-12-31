import { useEffect, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Clock3 } from 'lucide-react'
import { Alert, Input } from '../ui'
import { useDevflow } from '../client'
import { Btn, Link, Reference, Sheet } from '../work/controls'
import { useWork } from '../work/context'
import { canSplit, ref, scheduled } from '../work/model'
import { executionHeld } from '../work/relations'
import { TestDateChoices } from '../work/TestDateField'
import type { EstimateTarget } from '../workHours'
import { canWh, fmtNum, personDayValue, qs, rawJson, whMutate } from './api'
import { axes, personalAxis, workAxis, taskShare, type PlanData, type PlanResult, type PlanRow } from './plan'
import { QuickHoursModal } from './QuickEntryModal'
import './inline.css'

const ESTIMATE_PRESETS = [0.5, 1, 2, 3, 5]
const MAX_ESTIMATE_DAYS = 1095

function sumAxis(entries?: Record<string, number>): number {
  if (!entries) return 0
  return Object.values(entries).reduce((sum, n) => sum + Math.round(Number(n) * 100), 0) / 100
}

function useRequirementPlan(enabled: boolean) {
  const { project, user, projectRevision } = useDevflow()
  const active = Boolean(
    enabled &&
      project?.id &&
      user?.id &&
      user.workHours?.installed &&
      user.workHours.enabled &&
      user.workHours.planning !== false &&
      (canWh(user, 'wh_log') || canWh(user, 'wh_summary')),
  )
  const client = useQueryClient()
  const queryKey = ['wh', 'plan', user?.id, project?.id]
  const query = useQuery({
    queryKey,
    enabled: active,
    staleTime: 0,
    queryFn: ({ signal }) =>
      rawJson<PlanData>('/wh/plan' + qs({ projectId: project!.id, expectedActorId: user!.id }), undefined, signal),
    retry: false,
  })
  useEffect(() => {
    if (!active) return
    const current = client.getQueryData<PlanData>(queryKey)
    if (current && current.revision < projectRevision) void query.refetch()
  }, [active, client, projectRevision, query.refetch, query.data?.revision])
  return { active, query }
}

function RequirementEstimateDialog({ req, close }: { req: EstimateTarget; close: () => void }) {
  const { project, user, navigate, notify } = useDevflow()
  const { data, act, execution } = useWork()
  const qc = useQueryClient()
  const { query } = useRequirementPlan(true)
  const actorId = user?.id ?? ''
  const planRow = useMemo(() => query.data?.rows.find(r => r.req === req.id), [query.data?.rows, req.id])
  const legacyEstimate = useMemo(() => query.data?.requirements.find(r => r.id === req.id)?.estimateDays ?? null, [query.data?.requirements, req.id])
  const liveReq = useMemo(() => data.requirements.find(x => x.id === req.id), [data.requirements, req.id])
  const canEdit = Boolean(canWh(user, 'wh_log') && (query.data ? query.data.permissions.log : true))
  const canEditDate = Boolean(
    user &&
      liveReq &&
      scheduled(liveReq) &&
      !liveReq.testSubmittedAt &&
      !['待测试', '已验收', '已上线'].includes(liveReq.stage) &&
      canSplit(user, liveReq) &&
      data.versions.some(v => v.name === liveReq.version && ['进行中', '待发布'].includes(v.state)) &&
      !executionHeld(execution.latest.get('requirement/' + liveReq.id), user.name),
  )
  const [value, setValue] = useState('')
  const [testDate, setTestDate] = useState<string | undefined>(undefined)
  const [seededKey, setSeededKey] = useState('')
  const [logActual, setLogActual] = useState(false)
  const opRef = useRef(crypto.randomUUID())

  const initialMineEntries = useMemo<(number | null)[]>(
    () => axes.map((_, i) => (planRow && actorId in (planRow.entries[i] ?? {}) ? planRow.entries[i][actorId] : null)),
    [planRow, actorId],
  )
  const axis = personalAxis(planRow?.entries, actorId, workAxis(user ?? {}, req.ends, !liveReq?.version))
  const initialMine = initialMineEntries[axis]
  const seedSig = query.data ? `${req.id}:${planRow?.id ?? 'none'}:${planRow?.revision ?? 0}` : ''

  useEffect(() => {
    if (!seedSig || seededKey) return
    setValue(initialMine === null ? '' : String(initialMine))
    setSeededKey(seedSig)
  }, [seedSig, seededKey, initialMine])

  if (logActual) {
    return (
      <QuickHoursModal
        target={{ targetKind: 'requirement', targetId: req.id, title: req.title, reqId: req.id, defaultKind: liveReq?.version ? '需求开发' : '需求分析' }}
        close={close}
      />
    )
  }

  const trimmed = value.trim()
  const parsedVal = trimmed === '' ? null : personDayValue(trimmed)
  const invalid = trimmed !== '' && (parsedVal === null || parsedVal > MAX_ESTIMATE_DAYS)
  const othersTotal = fmtNum((planRow?.entries.reduce((total, shares) => total + sumAxis(shares), 0) ?? 0) - (initialMine ?? 0))
  const mineDays = parsedVal ?? 0
  const grandTotal = fmtNum(mineDays + othersTotal)
  const hasAnyValue = parsedVal !== null || othersTotal > 0
  const validationError = invalid
    ? `请输入 0～${MAX_ESTIMATE_DAYS} 人天，最多保留两位小数`
    : grandTotal > MAX_ESTIMATE_DAYS
      ? `需求预估总计不能超过 ${MAX_ESTIMATE_DAYS} 人天`
      : ''
  const nextEntries = initialMineEntries.slice()
  nextEntries[axis] = parsedVal
  const estimateChanged = nextEntries.some((v, i) => v !== initialMineEntries[i])
  const currentTestDate = liveReq?.expectedTestDate ?? ''
  const plannedDate = testDate ?? currentTestDate
  const dateChanged = canEditDate && testDate !== undefined && testDate !== currentTestDate
  const changed = estimateChanged || dateChanged

  async function submit() {
    if (!project || !user) return
    if (validationError) throw new Error(validationError)
    if (seededKey !== seedSig) throw new Error('预估已更新，请重新打开核对。')
    const parts: string[] = []
    if (estimateChanged) {
      try {
        await whMutate<PlanResult>(
          '/wh/plan',
          {
            projectId: project.id,
            operationId: opRef.current,
            action: 'estimate',
            req: req.id,
            entries: nextEntries,
            before: initialMineEntries,
          },
          user.id,
        )
        opRef.current = crypto.randomUUID()
        await qc.invalidateQueries({ queryKey: ['wh'] })
        parts.push(hasAnyValue ? `预估 ${grandTotal} 人天` : '已清除本人预估')
      } catch (err: any) {
        if (err?.code !== 'OUTCOME_UNKNOWN') opRef.current = crypto.randomUUID()
        throw err
      }
    }
    if (dateChanged && liveReq) {
      await act('requirement.testDate', { ...ref(liveReq), expectedTestDate: plannedDate })
      parts.push(plannedDate ? `预计提测 ${plannedDate}` : '已清除预计提测日')
    }
    if (parts.length) notify(`已保存 ${req.id} · ${parts.join(' · ')}`)
    close()
  }

  const loading = query.isLoading && !query.data

  return (
    <Sheet
      title="预估工时"
      close={close}
      label="保存"
      disabled={loading || !query.data || seededKey !== seedSig || (!canEdit && !canEditDate) || Boolean(validationError) || !changed}
      submit={submit}
      other={
        <div className="row wrap">
          <Link onClick={() => { close(); navigate('wh-plan') }}>工时排期表</Link>
          {canEdit && <Link onClick={() => setLogActual(true)}>补记实际工时</Link>}
        </div>
      }
    >
      <Reference item={{ id: req.id, title: req.title }} />
      {seededKey && seedSig !== seededKey && <Alert tone="warning" title="预估已更新，请重新打开核对" />}
      {query.error && (
        <Alert tone="warning" title="读取已有预估失败">
          {query.error instanceof Error ? query.error.message : '请稍后重试。'}
        </Alert>
      )}
      {!loading && !canEdit && (
        <Alert tone="warning" title="暂无填写权限">
          当前账号仅可查看预估工时，无法修改。
        </Alert>
      )}
      {othersTotal > 0 ? (
        <div className="wh-est-summary">
          <div className="wh-est-total">
            <span>需求预估合计</span>
            <strong>{hasAnyValue ? `${grandTotal} 人天` : '待预估'}</strong>
          </div>
          <div className="wh-est-meta">
            <span>本人本项 {mineDays} 人天</span>
            <span>· 其余投入 {othersTotal} 人天</span>
          </div>
        </div>
      ) : initialMine === null && legacyEstimate !== null ? (
        <div className="wh-est-summary">
          <div className="wh-est-total">
            <span>当前需求预估</span>
            <strong>{fmtNum(legacyEstimate)} 人天</strong>
          </div>
          <div className="wh-est-meta"><span>来自已有估时记录，填写后将以本人预估更新</span></div>
        </div>
      ) : null}
      <div className="fields">
        <Input
          label="本人预估工时（人天）"
          inputMode="decimal"
          placeholder="例如 2 或 3.5"
          value={value}
          disabled={loading || !canEdit}
          onChange={e => setValue(e.target.value)}
          autoFocus
        />
        <div className="row wrap">
          {ESTIMATE_PRESETS.map(step => (
            <Btn
              key={step}
              size="sm"
              variant={trimmed === String(step) ? 'primary' : 'secondary'}
              disabled={loading || !canEdit}
              onClick={() => setValue(String(step))}
            >
              {step} 人天
            </Btn>
          ))}
          {trimmed !== '' && <Link onClick={() => setValue('')}>清空</Link>}
        </div>
        {validationError && <small className="red">{validationError}</small>}
      </div>
      {canEditDate && (
        <div className="wh-est-date">
          <span>预计提测日（选填）</span>
          <TestDateChoices value={plannedDate} choose={setTestDate} disabled={loading} />
        </div>
      )}
      <small>
        只填本人在需求本体上的{axes[axis]}投入。其他岗位和子任务单独合计。
      </small>
    </Sheet>
  )
}

export function RequirementEstimateModal({ req, close }: { req: EstimateTarget | null; close: () => void }) {
  if (!req) return null
  return <RequirementEstimateDialog key={req.id} req={req} close={close} />
}

export function EstimateField({ req }: { req: EstimateTarget }) {
  const { user } = useDevflow()
  const { active, query } = useRequirementPlan(true)
  const [open, setOpen] = useState(false)
  if (!active) return null
  const planRow = query.data?.rows.find(r => r.req === req.id)
  const legacyEstimate = query.data?.requirements.find(r => r.id === req.id)?.estimateDays ?? null
  const hasPlan = planRow?.entries.some(e => e && Object.keys(e).length > 0) ?? false
  const planTotal = fmtNum(axes.reduce((s, _, i) => s + sumAxis(planRow?.entries[i]), 0))
  const hasAny = hasPlan || legacyEstimate !== null
  const total = hasPlan ? planTotal : fmtNum(legacyEstimate ?? 0)
  const canEdit = canWh(user, 'wh_log')
  const label = hasAny ? `${total} 人天` : '待预估'
  return (
    <span className="wh-detail-plan-item">
      <b>预估工时</b>
      {canEdit ? (
        <button
          type="button"
          className="wh-plan-link"
          aria-label={`${req.id} 预估工时 ${label}`}
          title={hasAny ? `当前预估 ${total} 人天（点击修改）` : '点击填写本人的需求预估工时（人天）'}
          onClick={() => setOpen(true)}
        >
          <Clock3 size={14} aria-hidden />
          <span>{label}</span>
        </button>
      ) : (
        <span>{hasAny ? `${total} 人天` : '未估时'}</span>
      )}
      {open && <RequirementEstimateDialog req={req} close={() => setOpen(false)} />}
    </span>
  )
}

export function useClaimEstimate(req: EstimateTarget, enabled: boolean) {
  const { user } = useDevflow()
  const { active, query } = useRequirementPlan(enabled && canWh(user, 'wh_log'))
  const actorId = user?.id ?? ''
  const key = req.taskId ? taskShare(req.taskId, actorId) : actorId
  const row = query.data?.rows.find(item => item.req === req.id)
  const slots = axes.map((_, index) => row?.entries[index]?.[key] ?? null)
  const axis = personalAxis(row?.entries, key, workAxis(user ?? {}, req.ends))
  const [edit, setEdit] = useState<{ raw: string; before: (number | null)[] }>()
  const value = edit?.raw ?? String(slots[axis] ?? '')
  const change = (raw: string) => setEdit({ raw, before: edit?.before ?? slots })
  const personDays = value.trim() ? personDayValue(value) : null
  function validate() {
    if (!active || !edit) return null
    if (value.trim() && (personDays === null || personDays > MAX_ESTIMATE_DAYS)) return '预估工时请填 0～1095 人天，最多保留两位小数'
    if (edit.before.some((previous, index) => previous !== slots[index])) return '其他窗口已修改本人估时，请重新打开核对'
    return null
  }
  const payload = active && edit && personDays !== slots[axis]
    ? { workEstimate: { personDays, before: edit.before } } : {}
  function fields() {
    if (!active) return null
    const error = validate()
    return <div className="wh-claim-est">
      <Input label="预估工时（人天）" inputMode="decimal" placeholder="如 1.5" value={value}
        disabled={!query.data} onChange={event => change(event.target.value)} />
      {error ? <small className="red">{error}</small> : query.error ? <small>读取估时失败，请重新打开补填。</small> :
        <small>{req.taskId ? '只填本人在此子任务上的投入，将自动计入需求。' : '只填本人在需求本体上的投入，不含子任务。'}</small>}
    </div>
  }
  return { validate, payload, fields }
}
