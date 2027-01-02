import { forwardRef, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type CSSProperties, type InputHTMLAttributes, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { CalendarDays, ChevronDown, Clock3 } from 'lucide-react'
import { Calendar } from '@arc/calendar/calendar'
import dateStyles from '@arc/date-picker/date-picker.module.css'
import timeStyles from '@arc/time-picker/time-picker.module.css'
import { motionTokens } from '@/lib/motion-tokens'

export interface DateTimeFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type'> {
  label: string
  description?: string
  error?: string
  mode: 'date' | 'datetime'
  /** A date cell can save on selection without submitting partially typed dates. */
  pickerOnly?: boolean
}

const pad = (n: number) => String(n).padStart(2, '0')
const formatDateKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const monthStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), 1)
const clampMonth = (candidate: Date, minDate?: Date, maxDate?: Date) => {
  const m = monthStart(candidate)
  if (minDate && m < monthStart(minDate)) return monthStart(minDate)
  if (maxDate && m > monthStart(maxDate)) return monthStart(maxDate)
  return m
}

function parseDatePart(raw?: string | number | readonly string[]): Date | undefined {
  if (typeof raw !== 'string') return undefined
  const m = raw.trim().match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/)
  if (!m) return undefined
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3])
  const dt = new Date(y, mo - 1, d)
  if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return undefined
  return dt
}

function parseTimePart(raw?: string | number | readonly string[]): string {
  if (typeof raw !== 'string') return ''
  const m = raw.trim().match(/[T\s](\d{1,2}):(\d{1,2})/)
  if (!m) return ''
  const h = Number(m[1]), mi = Number(m[2])
  if (h < 0 || h > 23 || mi < 0 || mi > 59) return ''
  return `${pad(h)}:${pad(mi)}`
}

function toCanonical(raw: string, mode: 'date' | 'datetime'): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  const dt = parseDatePart(trimmed)
  if (!dt) return trimmed
  const dateStr = formatDateKey(dt)
  if (mode === 'date') return dateStr
  const timeStr = parseTimePart(trimmed)
  return timeStr ? `${dateStr}T${timeStr}` : `${dateStr}T00:00`
}

function toDisplay(canonical: string, mode: 'date' | 'datetime'): string {
  if (!canonical) return ''
  const dt = parseDatePart(canonical)
  if (!dt) return canonical
  const dateStr = formatDateKey(dt)
  if (mode === 'date') return dateStr
  const timeStr = parseTimePart(canonical)
  return timeStr ? `${dateStr} ${timeStr}` : dateStr
}

function defaultBeijingTimeFor(picked: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(new Date())
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? ''
  const todayStr = `${get('year')}-${get('month')}-${get('day')}`
  if (formatDateKey(picked) === todayStr) {
    const nextHour = Math.min(23, Number(get('hour')) + 1)
    return nextHour >= 23 ? '23:59' : `${pad(nextHour)}:00`
  }
  return '18:00'
}

const TIME_OPTIONS = Array.from({ length: 96 }, (_, i) => {
  const mins = i * 15
  return `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`
})

function computePopoverStyle(anchor: HTMLElement, panelWidth: number, estimatedHeight: number, host: HTMLElement): CSSProperties {
  const rect = anchor.getBoundingClientRect()
  const vw = window.innerWidth
  const vh = window.innerHeight
  const width = Math.min(panelWidth, vw - 24)
  const spaceBelow = vh - rect.bottom - 16
  const spaceAbove = rect.top - 16
  const openAbove = spaceBelow < estimatedHeight && spaceAbove > spaceBelow
  const top = openAbove ? Math.max(12, rect.top - Math.min(estimatedHeight, spaceAbove) - 8) : Math.min(vh - 12, rect.bottom + 8)
  const left = Math.max(12, Math.min(rect.left, vw - width - 12))
  const maxHeight = Math.max(180, openAbove ? spaceAbove - 8 : spaceBelow - 8)

  // If the dialog host currently has a CSS transform, fixed children position relative to it.
  let offsetLeft = 0
  let offsetTop = 0
  if (host !== document.body) {
    const cs = getComputedStyle(host)
    if (cs.transform && cs.transform !== 'none') {
      const hr = host.getBoundingClientRect()
      offsetLeft = hr.left
      offsetTop = hr.top
    }
  }
  return {
    position: 'fixed',
    zIndex: 1200,
    top: top - offsetTop,
    left: left - offsetLeft,
    width,
    maxHeight,
    right: 'auto',
    bottom: 'auto',
  }
}

export const DateTimeField = forwardRef<HTMLInputElement, DateTimeFieldProps>(function DateTimeField(
  {
    label,
    description,
    error,
    mode,
    pickerOnly,
    id,
    name,
    value: controlledValue,
    defaultValue,
    onChange,
    required,
    disabled,
    min,
    max,
    placeholder,
    className,
    readOnly,
    ...rest
  },
  forwardedRef,
) {
  const generatedId = useId()
  const controlId = id ?? generatedId
  const hintId = description ? `${controlId}-description` : undefined
  const errorId = error ? `${controlId}-error` : undefined
  const describedBy = [rest['aria-describedby'], hintId, errorId].filter(Boolean).join(' ') || undefined

  const isControlled = controlledValue !== undefined
  const [internal, setInternal] = useState(() => (typeof defaultValue === 'string' ? defaultValue : ''))
  const canonical = isControlled ? (typeof controlledValue === 'string' ? controlledValue : '') : internal

  const [editingText, setEditingText] = useState<string | null>(null)
  const [calOpen, setCalOpen] = useState(false)
  const [timeOpen, setTimeOpen] = useState(false)
  const [calStyle, setCalStyle] = useState<CSSProperties>({})
  const [timeStyle, setTimeStyle] = useState<CSSProperties>({})

  const rootRef = useRef<HTMLDivElement>(null)
  const dateTriggerRef = useRef<HTMLDivElement>(null)
  const timeTriggerRef = useRef<HTMLButtonElement>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const calPopoverRef = useRef<HTMLElement>(null)
  const timeMenuRef = useRef<HTMLElement>(null)
  const closeTimer = useRef<number | undefined>(undefined)

  const minDate = useMemo(() => parseDatePart(min), [min])
  const maxDate = useMemo(() => parseDatePart(max), [max])
  const parsedDate = useMemo(() => parseDatePart(canonical), [canonical])
  const parsedTime = useMemo(() => parseTimePart(canonical), [canonical])
  const [month, setMonth] = useState(() => clampMonth(parsedDate ?? new Date(), minDate, maxDate))

  const reduce = useReducedMotion() ?? false
  const { spring, duration, ease } = motionTokens
  const instant = { duration: duration.instant }

  const zhFormatter = useMemo(
    () => new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' }),
    [],
  )

  const setRefs = (node: HTMLInputElement | null) => {
    inputRef.current = node
    if (typeof forwardedRef === 'function') forwardedRef(node)
    else if (forwardedRef) forwardedRef.current = node
  }

  const emitValue = (nextCanonical: string) => {
    if (!isControlled) setInternal(nextCanonical)
    if (onChange) {
      const target = {
        value: nextCanonical,
        name: name ?? '',
      } as EventTarget & HTMLInputElement
      onChange({ target, currentTarget: target } as ChangeEvent<HTMLInputElement>)
    }
  }

  const portalHost = () => rootRef.current?.closest<HTMLElement>('[role="dialog"]') ?? document.body

  const measureCalStyle = () =>
    dateTriggerRef.current ? computePopoverStyle(dateTriggerRef.current, 320, 390, portalHost()) : {}

  const measureTimeStyle = () =>
    timeTriggerRef.current
      ? computePopoverStyle(
          timeTriggerRef.current,
          Math.max(128, timeTriggerRef.current.getBoundingClientRect().width),
          252,
          portalHost(),
        )
      : {}

  const reposition = () => {
    if (calOpen && dateTriggerRef.current) setCalStyle(measureCalStyle())
    if (timeOpen && timeTriggerRef.current) setTimeStyle(measureTimeStyle())
  }

  useLayoutEffect(() => {
    if (!calOpen && !timeOpen) return
    reposition()
    const onScroll = (e: Event) => {
      const target = e.target as Node | null
      if (target && (calPopoverRef.current?.contains(target) || timeMenuRef.current?.contains(target))) return
      reposition()
    }
    window.addEventListener('resize', reposition)
    window.addEventListener('scroll', onScroll, true)
    return () => {
      window.removeEventListener('resize', reposition)
      window.removeEventListener('scroll', onScroll, true)
    }
  }, [calOpen, timeOpen])

  // Center selected time in UIArc time menu on open
  useLayoutEffect(() => {
    if (!timeOpen || !timeMenuRef.current) return
    const active = timeMenuRef.current.querySelector<HTMLElement>('[aria-selected="true"]')
    if (!active) return
    const menu = timeMenuRef.current
    menu.scrollTop = Math.max(0, active.offsetTop - (menu.clientHeight - active.offsetHeight) / 2)
  }, [timeOpen])

  // Close popovers on outside click or Escape (without closing parent Dialog)
  useEffect(() => {
    if (!calOpen && !timeOpen) return
    const onPointerDown = (e: PointerEvent | FocusEvent) => {
      const target = e.target as Node
      if (
        rootRef.current?.contains(target) ||
        calPopoverRef.current?.contains(target) ||
        timeMenuRef.current?.contains(target)
      ) {
        return
      }
      window.clearTimeout(closeTimer.current)
      setCalOpen(false)
      setTimeOpen(false)
    }
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        window.clearTimeout(closeTimer.current)
        if (calOpen) {
          setCalOpen(false)
          inputRef.current?.focus({ preventScroll: true })
        }
        if (timeOpen) {
          setTimeOpen(false)
          timeTriggerRef.current?.focus({ preventScroll: true })
        }
      }
    }
    document.addEventListener('focusin', onPointerDown, true)
    document.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('focusin', onPointerDown, true)
      document.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [calOpen, timeOpen])

  useEffect(() => () => window.clearTimeout(closeTimer.current), [])

  const openCalendar = () => {
    if (disabled || readOnly) return
    window.clearTimeout(closeTimer.current)
    setTimeOpen(false)
    setMonth(clampMonth(parsedDate ?? new Date(), minDate, maxDate))
    setCalStyle(measureCalStyle())
    setCalOpen(true)
  }

  const pickDate = (date: Date | undefined) => {
    if (disabled || readOnly) return
    window.clearTimeout(closeTimer.current)
    setEditingText(null)
    if (!date) {
      emitValue('')
      setCalOpen(false)
      return
    }
    const dateStr = formatDateKey(date)
    if (mode === 'date') {
      emitValue(dateStr)
    } else {
      const nextTime = parsedTime || defaultBeijingTimeFor(date)
      emitValue(`${dateStr}T${nextTime}`)
    }
    if (reduce) setCalOpen(false)
    else closeTimer.current = window.setTimeout(() => setCalOpen(false), 180)
  }

  const pickTime = (nextTime: string) => {
    if (disabled || readOnly) return
    setEditingText(null)
    const baseDate = parsedDate ?? new Date()
    emitValue(`${formatDateKey(baseDate)}T${nextTime}`)
    setTimeOpen(false)
    timeTriggerRef.current?.focus({ preventScroll: true })
  }

  const handleInputChange = (e: ChangeEvent<HTMLInputElement>) => {
    const raw = e.target.value
    setEditingText(raw)
    if (!raw.trim()) {
      emitValue('')
      return
    }
    const dt = parseDatePart(raw)
    if (dt) {
      if (mode === 'date') {
        emitValue(formatDateKey(dt))
      } else {
        const tm = parseTimePart(raw)
        if (tm) emitValue(`${formatDateKey(dt)}T${tm}`)
      }
    }
  }

  const handleInputBlur = () => {
    if (editingText === null) return
    const next = toCanonical(editingText, mode)
    setEditingText(null)
    if (next !== canonical) emitValue(next)
  }

  const handleInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if ((e.key === 'ArrowDown' || pickerOnly && (e.key === 'Enter' || e.key === ' ')) && !calOpen) {
      e.preventDefault()
      openCalendar()
    }
  }

  const shownInput = editingText !== null ? editingText : toDisplay(canonical, mode)
  const today = formatDateKey(new Date())
  const fallbackPlaceholder = placeholder || (mode === 'date' ? '选择日期' : '选择日期与时间')

  return (
    <div className={[dateStyles.field, 'df-dt-field', className].filter(Boolean).join(' ')} ref={rootRef}>
      <label className={dateStyles.label} htmlFor={controlId}>{label}</label>
      <div className="df-dt-row">
        <div
          ref={dateTriggerRef}
          className={[dateStyles.trigger, 'df-dt-trigger'].join(' ')}
          data-open={calOpen || undefined}
          aria-expanded={calOpen}
          aria-disabled={disabled || undefined}
          onClick={() => {
            if (disabled || readOnly) return
            if (calOpen) setCalOpen(false)
            else openCalendar()
          }}
        >
          <CalendarDays size={16} strokeWidth={1.75} aria-hidden="true" />
          <input
            {...rest}
            ref={setRefs}
            id={controlId}
            type="text"
            autoComplete="off"
            spellCheck={false}
            required={required}
            disabled={disabled}
            readOnly={readOnly || pickerOnly}
            aria-invalid={error ? true : rest['aria-invalid']}
            aria-describedby={describedBy}
            className="df-dt-input"
            placeholder={fallbackPlaceholder}
            value={shownInput}
            onChange={handleInputChange}
            onBlur={handleInputBlur}
            onKeyDown={handleInputKeyDown}
          />
          <ChevronDown className={dateStyles.chevron} size={16} strokeWidth={1.75} aria-hidden="true" />
        </div>

        {mode === 'datetime' && (
          <button
            ref={timeTriggerRef}
            type="button"
            disabled={disabled || readOnly}
            aria-label={`${label} 时间`}
            aria-haspopup="listbox"
            aria-expanded={timeOpen}
            className={[timeStyles.trigger, 'df-dt-time'].join(' ')}
            onClick={() => {
              if (disabled || readOnly) return
              setCalOpen(false)
              if (timeOpen) {
                setTimeOpen(false)
              } else {
                setTimeStyle(measureTimeStyle())
                setTimeOpen(true)
              }
            }}
          >
            <Clock3 size={16} strokeWidth={1.75} aria-hidden="true" />
            <span className={parsedTime ? timeStyles.value : timeStyles.placeholder}>
              {parsedTime || '时间'}
            </span>
            <ChevronDown className={timeStyles.chevron} size={16} strokeWidth={1.75} aria-hidden="true" />
          </button>
        )}
      </div>

      {name && <input type="hidden" name={name} value={canonical} />}
      {description && <span id={hintId} className={dateStyles.description}>{description}</span>}
      {error && <span id={errorId} className="df-dt-error" role="alert">{error}</span>}

      {typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {calOpen && (
              <motion.aside
                ref={calPopoverRef}
                className={[dateStyles.popover, 'df-dt-popover'].join(' ')}
                role="region"
                aria-label={`${label} 日历`}
                style={calStyle}
                initial={reduce ? { opacity: 0 } : { opacity: 0, y: -6, scale: 0.96 }}
                animate={{ opacity: 1, y: 0, scale: 1, transition: reduce ? instant : { ...spring.snappy, opacity: { duration: duration.fast, ease: ease.enter } } }}
                exit={{ opacity: 0, ...(reduce ? {} : { y: -4, scale: 0.98 }), transition: { duration: 0.14, ease: ease.standard } }}
              >
                <Calendar
                  value={parsedDate}
                  onChange={pickDate}
                  month={month}
                  onMonthChange={setMonth}
                  minDate={minDate}
                  maxDate={maxDate}
                  locale="zh-CN"
                  showToday={(!minDate || formatDateKey(minDate) <= today) && (!maxDate || formatDateKey(maxDate) >= today)}
                />
                <div className={dateStyles.footer}>
                  <button type="button" onClick={() => pickDate(undefined)} disabled={!parsedDate || disabled}>
                    清空
                  </button>
                  <span className={dateStyles.status}>
                    <span>{parsedDate ? `已选 ${zhFormatter.format(parsedDate)}` : '请选择日期'}</span>
                  </span>
                </div>
              </motion.aside>
            )}
          </AnimatePresence>,
          portalHost(),
        )}

      {mode === 'datetime' &&
        typeof document !== 'undefined' &&
        createPortal(
          <AnimatePresence>
            {timeOpen && (
              <motion.aside
                ref={timeMenuRef}
                className={[timeStyles.menu, 'df-dt-time-menu'].join(' ')}
                role="listbox"
                aria-label={`${label} 时间选项`}
                style={timeStyle}
                initial={reduce ? { opacity: 0 } : { opacity: 0, y: -6, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1, transition: reduce ? instant : { ...spring.snappy, opacity: { duration: duration.fast, ease: ease.enter } } }}
                exit={{ opacity: 0, ...(reduce ? {} : { y: -4, scale: 0.98 }), transition: { duration: 0.13, ease: ease.standard } }}
              >
                {TIME_OPTIONS.map(opt => {
                  const selected = opt === parsedTime
                  return (
                    <button
                      key={opt}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      data-active={selected || undefined}
                      className={timeStyles.option}
                      onClick={() => pickTime(opt)}
                    >
                      {opt}
                      {selected && <span className={timeStyles.dot} aria-hidden="true" />}
                    </button>
                  )
                })}
              </motion.aside>
            )}
          </AnimatePresence>,
          portalHost(),
        )}
    </div>
  )
})
