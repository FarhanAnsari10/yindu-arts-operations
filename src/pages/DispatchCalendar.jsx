import { useMemo, useState } from 'react'
import { ChevronLeft, ChevronRight, Truck } from 'lucide-react'
import { fmtDate, useStore } from '../lib/store.jsx'
import { Badge, btnGhost, btnSmall } from '../components/ui.jsx'

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']

export default function DispatchCalendar({ go, setTab }) {
  const { db } = useStore()
  const now = new Date()
  const [cursor, setCursor] = useState({ y: now.getFullYear(), m: now.getMonth() })
  const [selected, setSelected] = useState(now.toISOString().slice(0, 10))
  const [windowFilter, setWindowFilter] = useState('dispatch') // dispatch | all

  const cells = useMemo(() => {
    const first = new Date(cursor.y, cursor.m, 1)
    const offset = (first.getDay() + 6) % 7 // Monday start
    const days = new Date(cursor.y, cursor.m + 1, 0).getDate()
    return [...Array(offset).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)]
  }, [cursor])

  const byDate = useMemo(() => {
    const map = new Map()
    const push = (iso, kind, item) => { if (!iso) return; if (!map.has(iso)) map.set(iso, { dispatch: [], order: [] }); map.get(iso)[kind].push(item) }
    for (const d of db.dispatches) push(d.date, 'dispatch', d)
    for (const o of db.orders) push(o.orderDate, 'order', o)
    return map
  }, [db])

  const isoOf = (day) => `${cursor.y}-${String(cursor.m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  const move = (delta) => setCursor((c) => { const d = new Date(c.y, c.m + delta, 1); return { y: d.getFullYear(), m: d.getMonth() } })
  const sel = byDate.get(selected) || { dispatch: [], order: [] }
  const monthLabel = new Date(cursor.y, cursor.m, 1).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
  const todayISO = now.toISOString().slice(0, 10)

  return (
    <div className="grid items-start gap-4 xl:grid-cols-[1.35fr_1fr]">
      <section className="panel p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-[19px]">{monthLabel}</h2>
            <p className="mt-0.5 text-[10px] text-muted">
              <span className="mr-3"><span className="mr-1 inline-block h-2 w-2 rounded-full bg-clay" />Dispatches</span>
              {windowFilter === 'all' && <span><span className="mr-1 inline-block h-2 w-2 rounded-full bg-sage" />Order dates</span>}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button className={btnSmall} onClick={() => setCursor({ y: now.getFullYear(), m: now.getMonth() })}>Today</button>
            <button className="flex h-8 w-8 items-center justify-center rounded-lg border border-line bg-white/70 hover:bg-white" aria-label="Previous month" onClick={() => move(-1)}><ChevronLeft size={15} /></button>
            <button className="flex h-8 w-8 items-center justify-center rounded-lg border border-line bg-white/70 hover:bg-white" aria-label="Next month" onClick={() => move(1)}><ChevronRight size={15} /></button>
          </div>
        </div>

        <div className="mb-4 mt-4 flex flex-wrap items-center gap-1.5">
          <span className="mr-1 text-[9px] font-semibold uppercase tracking-[.12em] text-[#a49b92]">Filter by Dispatch Window</span>
          {[['dispatch', 'Dispatch Date'], ['all', 'All Dates']].map(([k, label]) => (
            <button key={k} onClick={() => setWindowFilter(k)} className={`rounded-full px-3 py-1.5 text-[10px] font-semibold transition ${windowFilter === k ? 'bg-ink text-white' : 'border border-line bg-white/70 text-muted hover:bg-white'}`}>{label}</button>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-1 text-center">
          {WEEKDAYS.map((d) => <div key={d} className="py-1.5 font-mono text-[9px] font-semibold uppercase text-[#a49b92]">{d}</div>)}
          {cells.map((day, i) => {
            if (!day) return <div key={`x${i}`} />
            const iso = isoOf(day)
            const entry = byDate.get(iso)
            const dCount = entry?.dispatch.length || 0
            const oCount = entry?.order.length || 0
            const isSel = iso === selected
            const isToday = iso === todayISO
            return (
              <button key={iso} onClick={() => setSelected(iso)} aria-pressed={isSel}
                className={`relative flex aspect-square flex-col items-center justify-center rounded-xl border text-[12px] transition ${isSel ? 'border-clay bg-[#fdf3ec] shadow-sm' : 'border-line/60 bg-white/60 hover:border-clay/50 hover:bg-white'}`}>
                <span className={`font-semibold ${isToday ? 'text-clay' : ''}`}>{day}</span>
                <span className="mt-0.5 flex h-3 items-center gap-1">
                  {dCount > 0 && <span className="flex items-center gap-0.5 rounded-full bg-clay px-1.5 py-px font-mono text-[8px] font-bold text-white">{dCount > 1 ? dCount : ''}<Truck size={8} /></span>}
                  {windowFilter === 'all' && oCount > 0 && <span className="h-1.5 w-1.5 rounded-full bg-sage" title={`${oCount} order(s)`} />}
                </span>
                {isToday && <span className="absolute right-1.5 top-1.5 h-1.5 w-1.5 rounded-full bg-sage" />}
              </button>
            )
          })}
        </div>
      </section>

      <section className="space-y-4">
        <div className="panel p-5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="font-display text-[16px]">{fmtDate(selected)}</h3>
              <p className="mt-0.5 text-[10px] text-muted">{sel.dispatch.length} dispatch(es){windowFilter === 'all' ? ` · ${sel.order.length} order(s)` : ''} on this day</p>
            </div>
            {setTab && <button className={btnGhost} style={{ height: 32 }} onClick={() => setTab('dispatch')}>View Records</button>}
          </div>

          {sel.dispatch.length ? (
            <ul className="mt-4 space-y-2.5">
              {sel.dispatch.map((d) => {
                const o = db.orders.find((x) => x.id === d.orderId)
                return (
                  <li key={d.id} className="flex items-center gap-3 rounded-xl border border-line/70 bg-[#fbfaf8] px-3 py-2.5">
                    <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#fbefe5] text-clay"><Truck size={14} /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[11px] font-semibold">{d.orderId} · {o?.modelNo || ''} — {o?.item || ''}</span>
                      <span className="block truncate text-[9px] text-muted">{d.by || '—'}{d.note ? ` · ${d.note}` : ''}</span>
                    </span>
                    <Badge tone="clay">{d.qty} pcs</Badge>
                  </li>
                )
              })}
            </ul>
          ) : <p className="mt-3 text-[11px] text-muted">No dispatches on {fmtDate(selected)}. Pick a day with a truck badge, or record one from Orders.</p>}

          {windowFilter === 'all' && sel.order.length > 0 && (
            <div className="mt-4 border-t border-line/70 pt-3">
              <div className="text-[9px] font-semibold uppercase tracking-[.12em] text-[#a49b92]">Orders placed</div>
              <ul className="mt-2 space-y-1.5">
                {sel.order.map((o) => <li key={o.id} className="flex items-center justify-between text-[11px]"><span className="font-mono font-semibold text-clay">{o.id} · {o.modelNo}</span><span className="text-muted">{o.requiredQty} pcs · {o.customer || ''}</span></li>)}
              </ul>
            </div>
          )}
        </div>

        <div className="panel p-5">
          <h3 className="font-display text-[16px]">This month at a glance</h3>
          <dl className="mt-3 grid grid-cols-3 gap-3 text-center">
            <div className="rounded-xl bg-[#fbfaf8] py-3"><dd className="font-display text-[20px]">{db.dispatches.filter((d) => (d.date || '').startsWith(`${cursor.y}-${String(cursor.m + 1).padStart(2, '0')}`)).length}</dd><dt className="text-[9px] uppercase tracking-wide text-muted">Dispatches</dt></div>
            <div className="rounded-xl bg-[#fbfaf8] py-3"><dd className="font-display text-[20px]">{db.dispatches.filter((d) => (d.date || '').startsWith(`${cursor.y}-${String(cursor.m + 1).padStart(2, '0')}`)).reduce((s, d) => s + Number(d.qty || 0), 0)}</dd><dt className="text-[9px] uppercase tracking-wide text-muted">Pcs sent</dt></div>
            <div className="rounded-xl bg-[#fbfaf8] py-3"><dd className="font-display text-[20px]">{db.orders.filter((o) => (o.orderDate || '').startsWith(`${cursor.y}-${String(cursor.m + 1).padStart(2, '0')}`)).length}</dd><dt className="text-[9px] uppercase tracking-wide text-muted">New orders</dt></div>
          </dl>
          <button className={`${btnGhost} mt-4 w-full justify-center`} onClick={() => go('orders')}>Open Orders &amp; Dispatches</button>
        </div>
      </section>
    </div>
  )
}
