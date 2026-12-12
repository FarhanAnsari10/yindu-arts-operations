import { X } from 'lucide-react'

export const inputCls = 'inp'
export const btnPrimary = 'flex h-10 items-center gap-2 rounded-xl bg-ink px-4 text-[11px] font-semibold text-white shadow-sm transition hover:bg-clay disabled:cursor-not-allowed disabled:opacity-50'
export const btnGhost = 'flex h-10 items-center gap-2 rounded-xl border border-line bg-white/70 px-3.5 text-[11px] font-medium text-[#655d56] transition hover:bg-white disabled:cursor-not-allowed disabled:opacity-50'
export const btnSmall = 'flex h-8 items-center gap-1.5 rounded-lg border border-line bg-white/70 px-2.5 text-[10px] font-medium text-[#716960] transition hover:bg-white disabled:opacity-50'

export function PageHeader({ eyebrow, title, sub, actions }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4 animate-in">
      <div>
        {eyebrow && <div className="mb-2 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[.19em] text-clay"><span className="h-px w-5 bg-clay" />{eyebrow}</div>}
        <h1 className="font-display text-[30px] leading-tight tracking-[-.03em] sm:text-[34px]">{title}</h1>
        {sub && <p className="mt-1.5 max-w-[640px] text-[12px] leading-relaxed text-[#827970]">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  )
}

export function Badge({ children, tone = 'stone' }) {
  const tones = {
    stone: 'bg-[#f1ece5] text-[#716960]',
    sage: 'bg-[#edf2e9] text-sage',
    clay: 'bg-[#fbefe5] text-clay',
    gold: 'bg-[#fbf1df] text-[#ab7a2d]',
    blue: 'bg-[#eaf0f2] text-[#52707c]',
    rose: 'bg-[#f9e9e4] text-[#ba6245]',
  }
  return <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[9px] font-semibold ${tones[tone] || tones.stone}`}>{children}</span>
}

export const statusTone = (s) => ({
  Completed: 'sage', Approved: 'sage', Active: 'sage',
  'Partially dispatched': 'gold', Pending: 'gold',
  Rejected: 'rose', Inactive: 'rose',
}[s] || 'stone')

export function StatCard({ label, value, hint, icon: Icon, accent = 'clay', index }) {
  return (
    <article className="metric-card animate-in">
      <div className="flex items-start justify-between">
        <div className="text-[10px] font-medium text-[#81786f]">{label}</div>
        <div className={`metric-icon icon-${accent}`}><Icon size={15} strokeWidth={1.8} /></div>
      </div>
      <div className="mt-4 font-display text-[27px] leading-none tracking-[-.04em] sm:text-[30px]">{value}</div>
      {hint && <div className="mt-2 text-[9px] text-[#a0988e]">{hint}</div>}
      {index != null && <div className="sr-only">{index}</div>}
    </article>
  )
}

export function Field({ label, children, className = '' }) {
  return (
    <label className={`block ${className}`}>
      <span className="lbl">{label}</span>
      {children}
    </label>
  )
}

export function Modal({ title, sub, onClose, children, wide }) {
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center p-0 sm:items-center sm:p-6" role="dialog" aria-modal="true" aria-label={title}>
      <button aria-label="Close dialog" onClick={onClose} className="absolute inset-0 bg-ink/45 backdrop-blur-[2px]" />
      <div className={`panel animate-in relative max-h-[92vh] w-full overflow-y-auto shadow-soft ${wide ? 'max-w-3xl' : 'max-w-lg'}`} style={{ borderRadius: 18 }}>
        <div className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-line/80 bg-white/95 px-6 py-4 backdrop-blur">
          <div>
            <h2 className="font-display text-[20px] leading-tight">{title}</h2>
            {sub && <p className="mt-0.5 text-[11px] text-muted">{sub}</p>}
          </div>
          <button onClick={onClose} aria-label="Close" className="rounded-lg p-2 text-muted transition hover:bg-paper"><X size={17} /></button>
        </div>
        <div className="px-6 py-5">{children}</div>
      </div>
    </div>
  )
}

export function EmptyState({ icon: Icon, title, sub, action }) {
  return (
    <div className="panel px-6 py-12 text-center">
      {Icon && <div className="mx-auto mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-[#fbefe5] text-clay"><Icon size={19} /></div>}
      <div className="text-[13px] font-semibold">{title}</div>
      {sub && <p className="mx-auto mt-1 max-w-[420px] text-[11px] leading-relaxed text-muted">{sub}</p>}
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  )
}

export const initialsOf = (name = '') => name.split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase()
export const avatarCls = (tint = 'sage') => `avatar avatar-${tint}`
