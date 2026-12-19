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
  const [windowFilter, setWindowFilter] = useState('dispatch')

  const cells = useMemo(() => {
    const first = new Date(cursor.y, cursor.m, 1)
    const offset = (first.getDay() + 6) % 7
    const days = new Date(cursor.y, cursor.m + 1, 0).getDate()
    return [...Array(offset).fill(null), ...Array.from({ length: days }, (_, i) => i + 1)]
  }, [cursor])

  const byDate = useMemo(() => {
    const map = new Map()
    const push = (iso, kind, item) => {
      if (!iso) return
      if (!map.has(iso)) map.set(iso, { dispatch: [], order: [] })
      map.get(iso)[kind].push(item)
    }
    for (const d of db.dispatches) push(d.date, 'dispatch', d)
    for (const o of db.orders) push(o.orderDate, 'order', o)
    return map
  }, [db])

  const isoOf = (day) => `${cursor.y}-${String(cursor.m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  const move = (delta) =>
    setCursor((c) => {
      const d = new Date(c.y, c.m + delta, 1)
      return { y: d.getFullYear(), m: d.getMonth() }
    })
  const sel = byDate.get(selected) || { dispatch: [], order: [] }
  const monthLabel = new Date(cursor.y, cursor.m, 1).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' })
  const todayISO = now.toISOString().slice(0, 10)
  const monthPrefix = `${cursor.y}-${String(cursor.m + 1).padStart(2, '0')}`

  return (
    <div className="grid items-start gap-5 xl:grid-cols-[1.35fr_1fr]">
      <section className="panel p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-[21px] text-slate-900">{monthLabel}</h2>
            <p className="mt-1 flex flex-wrap items-center gap-4 text-[12px] text-slate-500">
              <span className="inline-flex items-center gap-1.5">
                <span className="h-2.5 w-2.5 rounded-full bg-orange-600" />
                Dispatches
              </span>
              {windowFilter === 'all' && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-2.5 w-2.5 rounded-full bg-emerald-600" />
                  Order dates
                </span>
              )}
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              className={btnSmall}
              onClick={() => {
                setCursor({ y: now.getFullYear(), m: now.getMonth() })
                setSelected(todayISO)
              }}
            >
              Today
            </button>
            <button
              type="button"
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition hover:border-slate-300 hover:text-slate-900"
              aria-label="Previous month"
              onClick={() => move(-1)}
            >
              <ChevronLeft size={15} />
            </button>
            <button
              type="button"
              className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-600 transition hover:border-slate-300 hover:text-slate-900"
              aria-label="Next month"
              onClick={() => move(1)}
            >
              <ChevronRight size={15} />
            </button>
          </div>
        </div>

        <div className="mb-4 mt-4 flex flex-wrap items-center gap-2">
          <span className="mr-1 text-[10.5px] font-bold uppercase tracking-[0.12em] text-slate-500">Show on calendar</span>
          {[
            ['dispatch', 'Dispatches Only'],
            ['all', 'Dispatches & Order Dates'],
          ].map(([k, label]) => (
            <button
              key={k}
              type="button"
              aria-pressed={windowFilter === k}
              onClick={() => setWindowFilter(k)}
              className={`rounded-full px-3.5 py-1.5 text-[11.5px] font-semibold transition ${
                windowFilter === k ? 'bg-slate-900 text-white shadow-sm' : 'border border-slate-200 bg-white text-slate-600 hover:border-slate-300'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="grid grid-cols-7 gap-1 text-center sm:gap-1.5">
          {WEEKDAYS.map((d) => (
            <div key={d} className="py-1.5 font-mono text-[9.5px] font-bold uppercase tracking-wider text-slate-500 sm:py-2 sm:text-[10.5px]">
              {d}
            </div>
          ))}
          {cells.map((day, i) => {
            if (!day) return <div key={`x${i}`} />
            const iso = isoOf(day)
            const entry = byDate.get(iso)
            const dCount = entry?.dispatch.length || 0
            const oCount = entry?.order.length || 0
            const isSel = iso === selected
            const isToday = iso === todayISO
            return (
              <button
                key={iso}
                type="button"
                onClick={() => setSelected(iso)}
                aria-label={`${fmtDate(iso)}${dCount ? `, ${dCount} dispatches` : ''}${oCount ? `, ${oCount} orders` : ''}`}
                aria-pressed={isSel}
                className={`relative flex min-h-[44px] aspect-square flex-col items-center justify-center rounded-lg border p-0.5 text-[11.5px] transition sm:rounded-xl sm:p-1 sm:text-[13px] ${
                  isSel
                    ? 'border-orange-500 bg-orange-50 shadow-sm ring-1 ring-orange-500/30'
                    : isToday
                      ? 'border-emerald-400 bg-emerald-50/70 hover:border-orange-400'
                      : 'border-slate-200 bg-white hover:border-slate-300 hover:bg-slate-50'
                }`}
              >
                <span className={`font-semibold leading-none tabular-nums ${isToday ? 'text-emerald-700' : 'text-slate-900'}`}>{day}</span>
                <span className="mt-0.5 flex h-3 items-center gap-0.5 sm:mt-1 sm:h-3.5 sm:gap-1">
                  {dCount > 0 && (
                    <span className="flex items-center gap-0.5 rounded-full bg-orange-600 px-1 py-px font-mono text-[8px] font-bold text-white sm:px-1.5 sm:text-[9px]">
                      {dCount > 1 ? dCount : ''}
                      <Truck size={8} className="sm:h-[9px] sm:w-[9px]" />
                    </span>
                  )}
                  {windowFilter === 'all' && oCount > 0 && <span className="h-1.5 w-1.5 rounded-full bg-emerald-600" title={`${oCount} order(s)`} />}
                </span>
                {isToday && <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-emerald-500 sm:right-1.5 sm:top-1.5" />}
              </button>
            )
          })}
        </div>
      </section>

      <section className="space-y-4">
        <div className="panel p-5 sm:p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h3 className="font-display text-[18px] text-slate-900">{fmtDate(selected)}</h3>
              <p className="mt-0.5 text-[12px] text-slate-500">
                {sel.dispatch.length} dispatch(es)
                {windowFilter === 'all' ? ` · ${sel.order.length} order(s)` : ''} on this day
              </p>
            </div>
            {setTab && (
              <button type="button" className={btnSmall} onClick={() => setTab('dispatch')}>
                View Register
              </button>
            )}
          </div>

          {sel.dispatch.length ? (
            <ul className="mt-4 space-y-2.5">
              {sel.dispatch.map((d) => {
                const o = db.orders.find((x) => x.id === d.orderId)
                return (
                  <li key={d.id}>
                    <button
                      type="button"
                      onClick={() => (o?.modelNo ? go('model-detail', { modelNo: o.modelNo }) : setTab?.('dispatch'))}
                      className="flex w-full items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-3 text-left transition hover:border-slate-300 hover:bg-white"
                    >
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-orange-200 bg-orange-50 text-orange-600">
                        <Truck size={15} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12.5px] font-semibold text-slate-900">
                          {d.orderId} · {o?.modelNo || ''} — {o?.item || ''}
                        </span>
                        <span className="block truncate text-[11px] text-slate-500">
                          {d.by || '—'}
                          {d.note ? ` · ${d.note}` : ''}
                        </span>
                      </span>
                      <Badge tone="clay">{d.qty} {o?.unit || 'pcs'}</Badge>
                    </button>
                  </li>
                )
              })}
            </ul>
          ) : (
            <p className="mt-4 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-5 text-center text-[12.5px] text-slate-500">
              No dispatches on {fmtDate(selected)}. Pick a day with an orange truck badge to inspect dispatches.
            </p>
          )}

          {windowFilter === 'all' && sel.order.length > 0 && (
            <div className="mt-4 border-t border-slate-200 pt-3.5">
              <div className="text-[10.5px] font-bold uppercase tracking-[0.12em] text-slate-500">Orders placed</div>
              <ul className="mt-2 space-y-2">
                {sel.order.map((o) => (
                  <li key={o.id} className="flex flex-wrap items-center justify-between gap-1 text-[12px]">
                    <button
                      type="button"
                      onClick={() => setTab?.('orders')}
                      className="font-mono font-bold text-orange-600 hover:underline"
                    >
                      {o.id} · {o.modelNo}
                    </button>
                    <span className="text-slate-600">
                      {o.requiredQty} {o.unit || 'pcs'} · {o.customer || ''}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="panel p-5 sm:p-6">
          <h3 className="font-display text-[17px] text-slate-900">This month at a glance</h3>
          <dl className="mt-4 grid grid-cols-3 gap-2 text-center sm:gap-3">
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-1 py-3 sm:py-3.5">
              <dd className="font-display text-[18px] text-slate-900 tabular-nums sm:text-[22px]">
                {db.dispatches.filter((d) => (d.date || '').startsWith(monthPrefix)).length}
              </dd>
              <dt className="mt-1 text-[9.5px] font-bold uppercase tracking-wide text-slate-500 sm:text-[10px]">Dispatches</dt>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-1 py-3 sm:py-3.5">
              <dd className="font-display text-[18px] text-slate-900 tabular-nums sm:text-[22px]">
                {db.dispatches.filter((d) => (d.date || '').startsWith(monthPrefix)).reduce((s, d) => s + Number(d.qty || 0), 0)}
              </dd>
              <dt className="mt-1 text-[9.5px] font-bold uppercase tracking-wide text-slate-500 sm:text-[10px]">Pcs sent</dt>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-1 py-3 sm:py-3.5">
              <dd className="font-display text-[18px] text-slate-900 tabular-nums sm:text-[22px]">
                {db.orders.filter((o) => (o.orderDate || '').startsWith(monthPrefix)).length}
              </dd>
              <dt className="mt-1 text-[9.5px] font-bold uppercase tracking-wide text-slate-500 sm:text-[10px]">New orders</dt>
            </div>
          </dl>
          <button type="button" className={`${btnGhost} mt-4 w-full justify-center`} onClick={() => setTab ? setTab('orders') : go('orders')}>
            Open Orders &amp; Dispatches
          </button>
        </div>
      </section>
    </div>
  )
}
