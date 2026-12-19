import { useEffect, useId, useRef, useState } from 'react'
import { AlertTriangle, ArrowLeft, X } from 'lucide-react'
import { useNavigation } from '../lib/navigation.jsx'

export const inputCls = 'inp'
export const btnPrimary =
  'inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 text-[12.5px] font-semibold text-white shadow-sm transition duration-150 hover:bg-orange-600 active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-50'
export const btnGhost =
  'inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-3.5 text-[12.5px] font-medium text-slate-700 shadow-sm transition duration-150 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-50'
export const btnSmall =
  'inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 text-[11.5px] font-medium text-slate-600 shadow-sm transition duration-150 hover:border-slate-300 hover:bg-slate-50 hover:text-slate-900 active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-50'
export const btnDanger =
  'inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 text-[12.5px] font-semibold text-rose-700 transition duration-150 hover:bg-rose-100 active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-50'
export const btnDangerSolid =
  'inline-flex h-10 items-center justify-center gap-2 rounded-xl bg-rose-600 px-4 text-[12.5px] font-semibold text-white shadow-sm transition duration-150 hover:bg-rose-700 active:scale-[0.985] disabled:cursor-not-allowed disabled:opacity-50'

export function PageHeader({ eyebrow, title, sub, actions, showBack = true, onBack, backLabel }) {
  const nav = useNavigation()
  const handleBack = onBack || nav.goBack
  const shouldShowBack = showBack && (Boolean(onBack) || nav.canGoBack)
  const resolvedLabel = backLabel || nav.previousLabel || 'Back'
  return (
    <div className="mb-5 flex flex-col gap-3.5 animate-in sm:mb-7 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between sm:gap-4">
      <div className="min-w-0 flex-1">
        <div className="mb-2 flex flex-wrap items-center gap-2">
          {shouldShowBack && (
            <button
              type="button"
              onClick={handleBack}
              aria-label={`Back to ${resolvedLabel}`}
              title={`Back to ${resolvedLabel}`}
              className="inline-flex h-8 items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 text-[11.5px] font-semibold text-slate-700 shadow-sm transition hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700 active:scale-[0.98]"
            >
              <ArrowLeft size={13} aria-hidden="true" />
              <span>{resolvedLabel}</span>
            </button>
          )}
          {eyebrow && (
            <div className="inline-flex max-w-full flex-wrap items-center gap-2 rounded-full border border-orange-200/80 bg-orange-50/90 px-3 py-1 text-[10.5px] font-bold uppercase tracking-[0.14em] text-orange-700">
              <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-orange-500" aria-hidden="true" />
              <span>{eyebrow}</span>
            </div>
          )}
        </div>
        <h1 className="font-display text-[clamp(1.375rem,1.05rem+1.6vw,2rem)] leading-[1.15] tracking-[-0.03em] text-slate-900">
          {title}
        </h1>
        {sub && (
          <p className="mt-2 max-w-[700px] text-[13px] leading-relaxed text-slate-600 sm:text-[13.5px]">
            {sub}
          </p>
        )}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">{actions}</div>}
    </div>
  )
}

export function Badge({ children, tone = 'stone', dot = false }) {
  const tones = {
    stone: 'bg-slate-100 text-slate-700 border-slate-200',
    sage: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    clay: 'bg-orange-50 text-orange-700 border-orange-200',
    gold: 'bg-amber-50 text-amber-800 border-amber-200',
    blue: 'bg-sky-50 text-sky-700 border-sky-200',
    rose: 'bg-rose-50 text-rose-700 border-rose-200',
  }
  const dots = {
    stone: 'bg-slate-500',
    sage: 'bg-emerald-500',
    clay: 'bg-orange-500',
    gold: 'bg-amber-500',
    blue: 'bg-sky-500',
    rose: 'bg-rose-500',
  }
  return (
    <span
      className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 py-0.5 text-[11px] font-semibold leading-tight ${tones[tone] || tones.stone}`}
    >
      {dot && <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dots[tone] || dots.stone}`} aria-hidden="true" />}
      {children}
    </span>
  )
}

export const statusTone = (s) =>
  ({
    Completed: 'sage',
    Approved: 'sage',
    Active: 'sage',
    'Partially dispatched': 'gold',
    Pending: 'gold',
    Rejected: 'rose',
    Inactive: 'rose',
  }[s] || 'stone')

export function StatCard({ label, value, hint, icon: Icon, accent = 'clay', index, onClick }) {
  const barColor = {
    clay: 'bg-gradient-to-r from-orange-500 to-amber-500',
    sage: 'bg-gradient-to-r from-emerald-500 to-teal-500',
    blue: 'bg-gradient-to-r from-sky-500 to-indigo-500',
    gold: 'bg-gradient-to-r from-amber-500 to-yellow-500',
    rose: 'bg-gradient-to-r from-rose-500 to-pink-500',
  }[accent] || 'bg-orange-500'

  const content = (
    <>
      <span className={`absolute inset-x-0 top-0 h-[3px] ${barColor}`} aria-hidden="true" />
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 text-[11.5px] font-semibold text-slate-600 sm:text-[12px]">{label}</div>
        <div className={`metric-icon icon-${accent} shrink-0`} aria-hidden="true">
          <Icon size={17} strokeWidth={2} />
        </div>
      </div>
      <div className="metric-value mt-2.5 font-display leading-none tracking-[-0.035em] text-slate-900 tabular-nums sm:mt-3">
        {value}
      </div>
      {hint && <div className="mt-2 break-words text-[11px] text-slate-500 sm:mt-2.5 sm:text-[11.5px]">{hint}</div>}
      {index != null && <div className="sr-only">{index}</div>}
    </>
  )

  if (onClick) {
    return (
      <button type="button" onClick={onClick} className="metric-card animate-in text-left cursor-pointer">
        {content}
      </button>
    )
  }

  return <article className="metric-card animate-in">{content}</article>
}

export function Field({ label, hint, children, className = '' }) {
  return (
    <label className={`block ${className}`}>
      <span className="lbl">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-slate-500">{hint}</span>}
    </label>
  )
}

export function Modal({ title, sub, onClose, children, wide }) {
  const dialogRef = useRef(null)
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  const titleId = useId()

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (!dialog.open) {
      dialog.showModal()
    }
    const onDialogClose = () => {
      dialog.returnValue = ''
      onCloseRef.current?.()
    }
    dialog.addEventListener('close', onDialogClose)

    let cleanupOutside
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const outside = (e) => {
        const r = dialog.getBoundingClientRect()
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom
      }
      let pressedOutside = false
      const onDown = (e) => { pressedOutside = outside(e) }
      const onUp = (e) => { if (pressedOutside && outside(e)) dialog.close() }
      dialog.addEventListener('pointerdown', onDown)
      dialog.addEventListener('pointerup', onUp)
      cleanupOutside = () => {
        dialog.removeEventListener('pointerdown', onDown)
        dialog.removeEventListener('pointerup', onUp)
      }
    }

    return () => {
      dialog.removeEventListener('close', onDialogClose)
      cleanupOutside?.()
      if (dialog.open) dialog.close()
    }
  }, [])

  return (
    <dialog
      ref={dialogRef}
      closedby="any"
      aria-labelledby={titleId}
      className={`erp-dialog ${wide ? 'max-w-3xl' : 'max-w-lg'}`}
    >
      <div className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-slate-200 bg-white/95 px-4 py-3.5 backdrop-blur-md sm:gap-4 sm:px-6 sm:py-4">
        <div className="min-w-0">
          <h1 id={titleId} className="font-display text-[17px] leading-tight text-slate-900 sm:text-[19px]">
            {title}
          </h1>
          {sub && <p className="mt-1 text-[12px] text-slate-500 sm:text-[12.5px]">{sub}</p>}
        </div>
        <button
          type="button"
          onClick={() => dialogRef.current?.close()}
          aria-label="Close dialog"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 transition hover:bg-slate-100 hover:text-slate-900"
        >
          <X size={17} />
        </button>
      </div>
      <div className="px-4 py-4 sm:px-6 sm:py-5">{children}</div>
    </dialog>
  )
}

export function ConfirmDialog({ title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', danger = true, onConfirm, onClose }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const handleConfirm = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      await Promise.resolve(onConfirm?.())
      onClose?.()
    } catch (err) {
      setError(err?.message || 'Action failed. Please try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={title} onClose={() => { if (!busy) onClose?.() }}>
      <div className="flex items-start gap-3.5">
        <span
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${
            danger ? 'border-rose-200 bg-rose-50 text-rose-600' : 'border-amber-200 bg-amber-50 text-amber-600'
          }`}
          aria-hidden="true"
        >
          <AlertTriangle size={18} />
        </span>
        <p className="pt-0.5 text-[13.5px] leading-relaxed text-slate-600">{message}</p>
      </div>
      {error && (
        <p className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12px] font-medium text-rose-700" role="alert">
          {error}
        </p>
      )}
      <div className="mt-6 flex flex-wrap justify-end gap-2.5">
        <button type="button" autoFocus disabled={busy} className={btnGhost} onClick={onClose}>
          {cancelLabel}
        </button>
        <button
          type="button"
          disabled={busy}
          className={danger ? btnDangerSolid : btnPrimary}
          onClick={handleConfirm}
        >
          {busy ? 'Working…' : confirmLabel}
        </button>
      </div>
    </Modal>
  )
}

export function EmptyState({ icon: Icon, title, sub, action }) {
  return (
    <div className="panel px-4 py-10 text-center sm:px-6 sm:py-12">
      {Icon && (
        <div
          className="mx-auto mb-3.5 flex h-12 w-12 items-center justify-center rounded-2xl border border-orange-200 bg-orange-50 text-orange-600"
          aria-hidden="true"
        >
          <Icon size={20} />
        </div>
      )}
      <div className="text-[14.5px] font-semibold text-slate-900">{title}</div>
      {sub && (
        <p className="mx-auto mt-1.5 max-w-[440px] text-[12.5px] leading-relaxed text-slate-500">
          {sub}
        </p>
      )}
      {action && <div className="mt-5 flex justify-center">{action}</div>}
    </div>
  )
}

export const initialsOf = (name = '') =>
  name
    .split(' ')
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase()
export const avatarCls = (tint = 'sage') => `avatar avatar-${tint}`
