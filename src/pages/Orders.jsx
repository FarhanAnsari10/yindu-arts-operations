import { useMemo, useState } from 'react'
import { CalendarDays, Download, PackageCheck, Plus, RotateCcw, Search, Shirt, Trash2, Truck, X } from 'lucide-react'
import { exportRowsToExcel } from '../lib/excel.js'
import DispatchCalendar from './DispatchCalendar.jsx'
import { dispatchedQty, fmtDate, orderStatus, todayISO, useStore } from '../lib/store.jsx'
import { Badge, ConfirmDialog, EmptyState, Field, Modal, PageHeader, StatCard, btnGhost, btnPrimary, btnSmall, inputCls, statusTone } from '../components/ui.jsx'

const ORDER_STATUSES = ['All', 'Pending', 'Partially dispatched', 'Completed']

export default function Orders({ tab, setTab, go }) {
  const { db, addOrder, deleteOrder, addDispatch, can, currentUser } = useStore()
  const [showOrder, setShowOrder] = useState(false)
  const [dispatchFor, setDispatchFor] = useState(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState('')
  const [dForm, setDForm] = useState({ orderId: '', qty: '', date: todayISO(), note: '' })
  const [dError, setDError] = useState('')
  const [oForm, setOForm] = useState({ modelNo: '', customer: '', location: '', requiredQty: '', orderDate: todayISO(), notes: '' })
  const [filterOrder, setFilterOrder] = useState('All')
  const [orderSearch, setOrderSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('All')
  const writable = can('orders:write')

  const enriched = useMemo(
    () =>
      db.orders
        .map((o) => {
          const done = dispatchedQty(o.id, db.dispatches)
          return {
            ...o,
            done,
            pending: Math.max(0, Number(o.requiredQty) - done),
            status: orderStatus(o, db.dispatches),
            model: db.models.find((m) => m.modelNo === o.modelNo),
          }
        })
        .sort((a, b) => b.orderDate.localeCompare(a.orderDate)),
    [db],
  )

  const filteredOrders = useMemo(() => {
    const q = orderSearch.trim().toLowerCase()
    return enriched.filter((o) => {
      if (statusFilter !== 'All' && o.status !== statusFilter) return false
      if (q && !`${o.id} ${o.modelNo} ${o.item || ''} ${o.customer || ''} ${o.location || ''} ${o.notes || ''}`.toLowerCase().includes(q)) {
        return false
      }
      return true
    })
  }, [enriched, orderSearch, statusFilter])

  const totals = useMemo(
    () => ({
      required: enriched.reduce((s, o) => s + Number(o.requiredQty || 0), 0),
      done: enriched.reduce((s, o) => s + o.done, 0),
      pending: enriched.reduce((s, o) => s + o.pending, 0),
      completed: enriched.filter((o) => o.status === 'Completed').length,
    }),
    [enriched],
  )

  const openDispatch = (orderId = '') => {
    const o = enriched.find((x) => x.id === orderId)
    setDForm({ orderId, qty: '', date: todayISO(), note: '' })
    setDError('')
    setDispatchFor(o ? orderId : '')
  }

  const submitDispatch = (e) => {
    e.preventDefault()
    const err = addDispatch(dForm.orderId, dForm.qty, dForm.date, dForm.note)
    if (err) setDError(err)
    else setDispatchFor(null)
  }

  const submitOrder = (e) => {
    e.preventDefault()
    if (!oForm.modelNo.trim() || !(Number(oForm.requiredQty) > 0)) return
    addOrder(oForm)
    setShowOrder(false)
    setOForm({ modelNo: '', customer: '', location: '', requiredQty: '', orderDate: todayISO(), notes: '' })
  }

  const activeDispatchOrder = enriched.find((o) => o.id === dForm.orderId)

  const dispatchRows = useMemo(
    () =>
      db.dispatches
        .filter((d) => filterOrder === 'All' || d.orderId === filterOrder)
        .map((d) => ({ ...d, order: db.orders.find((o) => o.id === d.orderId) }))
        .sort((a, b) => b.date.localeCompare(a.date)),
    [db, filterOrder],
  )

  const exportFiltered = () => {
    if (tab === 'dispatch') {
      exportRowsToExcel(
        dispatchRows.map((d) => ({
          'Dispatch Date': d.date,
          Order: d.orderId,
          'Model No': d.order?.modelNo || '',
          Item: d.order?.item || '',
          Qty: d.qty,
          'Recorded By': d.by || '',
          Note: d.note || '',
        })),
        'Material Dispatches',
        'yindu-dispatches.xlsx',
      )
    } else {
      exportRowsToExcel(
        filteredOrders.map((o) => ({
          Order: o.id,
          'Model No': o.modelNo,
          Item: o.item,
          Customer: o.customer,
          Location: o.location,
          'Order Date': o.orderDate,
          Required: o.requiredQty,
          Dispatched: o.done,
          Pending: o.pending,
          Status: o.status,
        })),
        'Orders',
        'yindu-orders.xlsx',
      )
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="Production · Material Dispatch"
        title={tab === 'calendar' ? 'Dispatch Calendar' : tab === 'dispatch' ? 'Dispatch register' : 'Orders & Material Dispatches'}
        sub="Required quantities vs dispatched quantities are tracked live — status turns Completed automatically when all pieces are dispatched."
        actions={
          <>
            <button type="button" className={btnGhost} onClick={exportFiltered}>
              <Download size={14} /> Export {tab === 'dispatch' ? 'Dispatches' : 'Filtered'}
            </button>
            {writable && (
              <button type="button" className={btnGhost} onClick={() => openDispatch('')}>
                <Truck size={14} /> Record dispatch
              </button>
            )}
            {writable && (
              <button type="button" className={btnPrimary} onClick={() => setShowOrder(true)}>
                <Plus size={15} /> Create Order
              </button>
            )}
          </>
        }
      />

      <div className="mb-6 flex w-full flex-wrap gap-1 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-sm sm:inline-flex sm:w-auto" role="tablist" aria-label="Orders or dispatch">
        {[
          ['orders', `Orders (${enriched.length})`, Shirt],
          ['dispatch', `Material Dispatches (${db.dispatches.length})`, Truck],
          ['calendar', 'Dispatch Calendar', CalendarDays],
        ].map(([k, label, Icon]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={tab === k}
            onClick={() => setTab(k)}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-[12px] font-semibold transition ${
              tab === k
                ? 'bg-slate-900 text-white shadow-sm'
                : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <Icon size={14} /> {label}
          </button>
        ))}
      </div>

      <section className="mb-6 grid grid-cols-1 gap-3.5 min-[360px]:grid-cols-2 xl:grid-cols-4 xl:gap-4">
        <StatCard label="Required quantity" value={totals.required.toLocaleString('en-IN')} hint="Pieces across all orders" icon={Shirt} accent="clay" index={1} />
        <StatCard label="Dispatched" value={totals.done.toLocaleString('en-IN')} hint={`${db.dispatches.length} dispatch record(s)`} icon={Truck} accent="sage" index={2} />
        <StatCard label="Pending quantity" value={totals.pending.toLocaleString('en-IN')} hint="Remaining to dispatch" icon={PackageCheck} accent="gold" index={3} />
        <StatCard label="Completed orders" value={`${totals.completed} / ${enriched.length}`} hint={currentUser ? `Signed in as ${currentUser.name}` : ''} icon={PackageCheck} accent="blue" index={4} />
      </section>

      {tab === 'calendar' ? (
        <DispatchCalendar go={go} setTab={setTab} />
      ) : tab === 'orders' ? (
        enriched.length ? (
          <section className="panel overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-5 py-4 sm:px-6">
              <div className="inline-flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1" role="tablist" aria-label="Filter orders by status">
                {ORDER_STATUSES.map((st) => (
                  <button
                    key={st}
                    type="button"
                    role="tab"
                    aria-selected={statusFilter === st}
                    onClick={() => setStatusFilter(st)}
                    className={`rounded-lg px-3 py-1.5 text-[11.5px] font-semibold transition ${
                      statusFilter === st ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {st}
                  </button>
                ))}
              </div>
              <div className="flex h-9 w-full items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 focus-within:border-orange-500 focus-within:bg-white focus-within:ring-4 focus-within:ring-orange-500/15 sm:w-[270px]">
                <Search size={14} className="shrink-0 text-slate-400" aria-hidden="true" />
                <input
                  type="search"
                  aria-label="Search orders"
                  value={orderSearch}
                  onChange={(e) => setOrderSearch(e.target.value)}
                  placeholder="Search order, model, or customer…"
                  className="w-full border-0 bg-transparent p-0 text-[12.5px] text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-0"
                />
                {orderSearch && (
                  <button type="button" aria-label="Clear order search" onClick={() => setOrderSearch('')} className="text-slate-400 hover:text-slate-700">
                    <X size={13} />
                  </button>
                )}
              </div>
            </div>

            {filteredOrders.length ? (
              <>
                <div className="divide-y divide-slate-200 md:hidden">
                  {filteredOrders.map((o) => {
                    const pct = o.requiredQty ? Math.round((o.done / o.requiredQty) * 100) : 0
                    return (
                      <article key={o.id} className="p-4">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-3">
                            {o.model ? (
                              <img src={o.model.photos[0]} alt="" className="h-12 w-14 shrink-0 rounded-lg bg-slate-50 object-contain p-0.5 ring-1 ring-slate-200" />
                            ) : (
                              <span className="flex h-12 w-14 shrink-0 items-center justify-center rounded-lg bg-slate-100 font-mono text-[9px] text-slate-500">
                                no photo
                              </span>
                            )}
                            <div className="min-w-0">
                              <div className="font-mono text-[11px] font-bold text-orange-600">{o.id} · {o.modelNo}</div>
                              <div className="truncate text-[13px] font-semibold text-slate-900">{o.customer || o.item || '—'}</div>
                              <div className="truncate text-[11px] text-slate-500">
                                {fmtDate(o.orderDate)}{o.location ? ` · ${o.location}` : ''}
                              </div>
                            </div>
                          </div>
                          <Badge tone={statusTone(o.status)} dot>{o.status}</Badge>
                        </div>

                        <div className="mt-3 flex items-center justify-between gap-2 text-[11.5px]">
                          <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono tabular-nums">
                            <span>Req: <strong>{o.requiredQty}</strong></span>
                            <span className="text-emerald-700">Sent: <strong>{o.done}</strong></span>
                            <span className="text-amber-700">Pend: <strong>{o.pending}</strong></span>
                          </div>
                          <span className="font-mono text-[11px] font-bold text-slate-600 tabular-nums">{pct}%</span>
                        </div>
                        <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-slate-200">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${o.status === 'Completed' ? 'bg-emerald-500' : 'bg-orange-500'}`}
                            style={{ width: `${Math.min(100, pct)}%` }}
                          />
                        </div>

                        <div className="mt-3 flex flex-wrap justify-end gap-1.5">
                          {o.model && (
                            <button type="button" className={btnSmall} onClick={() => go('model-detail', { modelNo: o.modelNo })}>
                              Model
                            </button>
                          )}
                          {writable && o.pending > 0 && (
                            <button type="button" className={btnSmall} onClick={() => openDispatch(o.id)}>
                              <Truck size={12} /> Dispatch
                            </button>
                          )}
                          {writable && (
                            <button
                              type="button"
                              aria-label={`Delete ${o.id}`}
                              className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-400 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                              onClick={() => setConfirmDeleteId(o.id)}
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                        </div>
                      </article>
                    )
                  })}
                </div>
                <div className="table-wrapper hidden md:block" tabIndex={0} role="region" aria-label="Production orders table">
                <table className="tbl min-w-[960px]">
                  <thead>
                    <tr>
                      <th scope="col">Order</th>
                      <th scope="col">Model</th>
                      <th scope="col">Customer</th>
                      <th scope="col">Order date</th>
                      <th scope="col">Required</th>
                      <th scope="col">Dispatched</th>
                      <th scope="col">Pending</th>
                      <th scope="col" className="min-w-[160px]">Progress</th>
                      <th scope="col">Status</th>
                      <th scope="col" className="!text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredOrders.map((o) => {
                      const pct = o.requiredQty ? Math.round((o.done / o.requiredQty) * 100) : 0
                      return (
                        <tr key={o.id}>
                          <td>
                            <span className="font-mono text-[11.5px] font-bold text-orange-600">{o.id}</span>
                            {o.notes && <span className="mt-0.5 block max-w-[160px] truncate text-[11px] text-slate-500">{o.notes}</span>}
                          </td>
                          <td>
                            <div className="flex items-center gap-3">
                              {o.model ? (
                                <img src={o.model.photos[0]} alt="" className="h-11 w-14 rounded-lg bg-slate-50 object-contain p-0.5 ring-1 ring-slate-200" />
                              ) : (
                                <span className="flex h-10 w-14 items-center justify-center rounded-lg bg-slate-100 font-mono text-[9px] text-slate-500">
                                  no photo
                                </span>
                              )}
                              <span>
                                <span className="block font-mono text-[11.5px] font-bold text-slate-900">{o.modelNo}</span>
                                <span className="block max-w-[180px] truncate text-[11.5px] text-slate-600">{o.item}</span>
                              </span>
                            </div>
                          </td>
                          <td>
                            <div className="whitespace-nowrap text-[12.5px] font-semibold text-slate-900">{o.customer || '—'}</div>
                            {o.location && <div className="text-[11px] text-slate-500">{o.location}</div>}
                          </td>
                          <td className="whitespace-nowrap text-[12px] text-slate-600">{fmtDate(o.orderDate)}</td>
                          <td className="font-mono text-[12px] font-medium tabular-nums">{o.requiredQty}</td>
                          <td className="font-mono text-[12px] font-bold text-emerald-600 tabular-nums">{o.done}</td>
                          <td className="font-mono text-[12px] font-bold text-amber-700 tabular-nums">{o.pending}</td>
                          <td>
                            <div className="flex items-center gap-2">
                              <div className="h-2 w-[110px] overflow-hidden rounded-full bg-slate-200">
                                <div
                                  className={`h-full rounded-full transition-all duration-300 ${o.status === 'Completed' ? 'bg-emerald-500' : 'bg-orange-500'}`}
                                  style={{ width: `${Math.min(100, pct)}%` }}
                                />
                              </div>
                              <span className="font-mono text-[11px] font-bold text-slate-600 tabular-nums">{pct}%</span>
                            </div>
                          </td>
                          <td>
                            <Badge tone={statusTone(o.status)} dot>
                              {o.status}
                            </Badge>
                          </td>
                          <td>
                            <div className="flex justify-end gap-1.5">
                              {o.model && (
                                <button type="button" className={btnSmall} onClick={() => go('model-detail', { modelNo: o.modelNo })}>
                                  Model
                                </button>
                              )}
                              {writable && o.pending > 0 && (
                                <button type="button" className={btnSmall} onClick={() => openDispatch(o.id)}>
                                  <Truck size={12} /> Dispatch
                                </button>
                              )}
                              {writable && (
                                <button
                                  type="button"
                                  aria-label={`Delete ${o.id}`}
                                  title={`Delete ${o.id}`}
                                  className="flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-slate-400 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                                  onClick={() => setConfirmDeleteId(o.id)}
                                >
                                  <Trash2 size={14} />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              </>
            ) : (
              <div className="px-6 py-12 text-center">
                <p className="text-[13.5px] font-semibold text-slate-900">No matching orders</p>
                <p className="mt-1 text-[12px] text-slate-500">Try clearing your search or status filter.</p>
                <button
                  type="button"
                  className={`${btnSmall} mt-3`}
                  onClick={() => {
                    setOrderSearch('')
                    setStatusFilter('All')
                  }}
                >
                  <RotateCcw size={12} /> Reset filters
                </button>
              </div>
            )}
          </section>
        ) : (
          <EmptyState
            icon={Shirt}
            title="No production orders yet"
            sub="Create your first order, or import a workbook with the “also create production orders” option in Excel Manager."
            action={
              writable && (
                <button type="button" className={btnPrimary} onClick={() => setShowOrder(true)}>
                  <Plus size={14} /> New order
                </button>
              )
            }
          />
        )
      ) : (
        <section className="panel overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-4 pt-5 sm:px-6">
            <div>
              <h2 className="font-display text-[19px] text-slate-900">Material dispatches</h2>
              <p className="mt-0.5 text-[12px] text-slate-500">Every dispatch updates its order’s dispatched quantity immediately.</p>
            </div>
            <select
              className="inp w-full sm:!w-[230px]"
              value={filterOrder}
              onChange={(e) => setFilterOrder(e.target.value)}
              aria-label="Filter dispatches by order"
            >
              <option value="All">All orders</option>
              {db.orders.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.id} · {o.modelNo}
                </option>
              ))}
            </select>
          </div>
          {dispatchRows.length ? (
            <>
              <div className="divide-y divide-slate-200 border-t border-slate-200 md:hidden">
                {dispatchRows.map((d) => (
                  <article key={d.id} className="p-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[12px] font-bold text-orange-600">{d.orderId}</span>
                      <Badge tone="sage" dot>{d.qty} pcs</Badge>
                    </div>
                    <div className="mt-1 text-[13px] font-semibold text-slate-900">
                      <span className="font-mono">{d.order?.modelNo || '—'}</span>
                      {d.order?.item ? <span className="font-normal text-slate-600"> · {d.order.item}</span> : null}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-slate-500">
                      <span>{fmtDate(d.date)} · {d.by || '—'}</span>
                      {d.note && <span className="truncate">{d.note}</span>}
                    </div>
                  </article>
                ))}
              </div>
              <div className="table-wrapper hidden border-t border-slate-200 md:block" tabIndex={0} role="region" aria-label="Material dispatches table">
              <table className="tbl min-w-[760px]">
                <thead>
                  <tr>
                    <th scope="col">Dispatch date</th>
                    <th scope="col">Order</th>
                    <th scope="col">Model</th>
                    <th scope="col">Qty dispatched</th>
                    <th scope="col">Recorded by</th>
                    <th scope="col">Note</th>
                  </tr>
                </thead>
                <tbody>
                  {dispatchRows.map((d) => (
                    <tr key={d.id}>
                      <td className="whitespace-nowrap text-slate-600">{fmtDate(d.date)}</td>
                      <td className="font-mono text-[11.5px] font-bold text-orange-600">{d.orderId}</td>
                      <td>
                        <span className="font-mono text-[11.5px] font-bold text-slate-900">{d.order?.modelNo || '—'}</span>
                        <span className="block max-w-[200px] truncate text-[11.5px] text-slate-500">{d.order?.item || ''}</span>
                      </td>
                      <td>
                        <Badge tone="sage" dot>
                          {d.qty} pcs
                        </Badge>
                      </td>
                      <td className="font-medium text-slate-800">{d.by || '—'}</td>
                      <td className="max-w-[240px] truncate text-slate-600">{d.note || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            </>
          ) : (
            <EmptyState
              icon={Truck}
              title="No dispatches recorded"
              sub="Record a dispatch against an order to start tracking dispatched vs pending quantities."
            />
          )}
        </section>
      )}

      {showOrder && (
        <Modal
          title="Create production order"
          sub="Required quantity drives dispatched / pending / completed tracking."
          onClose={() => setShowOrder(false)}
        >
          <form onSubmit={submitOrder} className="grid gap-4 sm:grid-cols-2">
            <Field label="Model number *">
              <input
                required
                autoFocus
                className={inputCls}
                list="model-nos"
                value={oForm.modelNo}
                onChange={(e) => setOForm({ ...oForm, modelNo: e.target.value })}
                placeholder="Pick or type YN-…"
              />
              <datalist id="model-nos">
                {db.models.map((m) => (
                  <option key={m.id} value={m.modelNo}>
                    {m.name}
                  </option>
                ))}
              </datalist>
            </Field>
            <Field label="Required quantity (pcs) *">
              <input
                required
                type="number"
                min="1"
                className={inputCls}
                value={oForm.requiredQty}
                onChange={(e) => setOForm({ ...oForm, requiredQty: e.target.value })}
              />
            </Field>
            <Field label="Customer / party">
              <input className={inputCls} value={oForm.customer} onChange={(e) => setOForm({ ...oForm, customer: e.target.value })} />
            </Field>
            <Field label="Location">
              <input className={inputCls} value={oForm.location} onChange={(e) => setOForm({ ...oForm, location: e.target.value })} />
            </Field>
            <Field label="Order date">
              <input type="date" className={inputCls} value={oForm.orderDate} onChange={(e) => setOForm({ ...oForm, orderDate: e.target.value })} />
            </Field>
            <Field label="Notes">
              <input className={inputCls} value={oForm.notes} onChange={(e) => setOForm({ ...oForm, notes: e.target.value })} />
            </Field>
            <div className="flex flex-wrap justify-end gap-2 pt-2 sm:col-span-2">
              <button type="button" className={btnGhost} onClick={() => setShowOrder(false)}>
                Cancel
              </button>
              <button type="submit" className={btnPrimary}>Create order</button>
            </div>
          </form>
        </Modal>
      )}

      {dispatchFor !== null && (
        <Modal
          title="Record material dispatch"
          sub={
            activeDispatchOrder
              ? `${activeDispatchOrder.id} · ${activeDispatchOrder.modelNo} · ${activeDispatchOrder.pending} pcs pending`
              : 'Choose the order being dispatched against.'
          }
          onClose={() => setDispatchFor(null)}
        >
          <form onSubmit={submitDispatch} className="grid gap-4 sm:grid-cols-2">
            <Field label="Order *" className="sm:col-span-2">
              <select
                required
                autoFocus
                className={inputCls}
                value={dForm.orderId}
                onChange={(e) => {
                  setDForm({ ...dForm, orderId: e.target.value })
                  if (dError) setDError('')
                }}
              >
                <option value="">Select order…</option>
                {enriched
                  .filter((o) => o.pending > 0)
                  .map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.id} · {o.modelNo} ({o.customer || o.item}) — {o.pending} pcs pending
                    </option>
                  ))}
              </select>
            </Field>

            {activeDispatchOrder && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-[12px] sm:col-span-2">
                <div className="flex items-center justify-between text-slate-600">
                  <span>Order progress</span>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {activeDispatchOrder.done} / {activeDispatchOrder.requiredQty} pcs dispatched
                  </span>
                </div>
                <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-200">
                  <div
                    className="h-full rounded-full bg-emerald-500 transition-all"
                    style={{
                      width: `${Math.min(100, Math.round((activeDispatchOrder.done / Math.max(1, activeDispatchOrder.requiredQty)) * 100))}%`,
                    }}
                  />
                </div>
              </div>
            )}

            <Field label={`Quantity dispatched (pcs)${activeDispatchOrder ? ` — max ${activeDispatchOrder.pending}` : ''}`}>
              <input
                required
                type="number"
                min="1"
                max={activeDispatchOrder?.pending}
                className={inputCls}
                value={dForm.qty}
                onChange={(e) => {
                  setDForm({ ...dForm, qty: e.target.value })
                  if (dError) setDError('')
                }}
              />
            </Field>
            <Field label="Dispatch date">
              <input type="date" className={inputCls} value={dForm.date} onChange={(e) => setDForm({ ...dForm, date: e.target.value })} />
            </Field>
            <Field label="Note (courier, vehicle, carton…)" className="sm:col-span-2">
              <input className={inputCls} value={dForm.note} onChange={(e) => setDForm({ ...dForm, note: e.target.value })} />
            </Field>
            {dError && (
              <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12px] font-medium text-rose-700 sm:col-span-2">
                {dError}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2 pt-2 sm:col-span-2">
              <button type="button" className={btnGhost} onClick={() => setDispatchFor(null)}>
                Cancel
              </button>
              <button type="submit" className={btnPrimary}>
                <Truck size={14} /> Record dispatch
              </button>
            </div>
          </form>
        </Modal>
      )}

      {confirmDeleteId && (
        <ConfirmDialog
          title={`Delete order ${confirmDeleteId}?`}
          message={`This will delete order ${confirmDeleteId} and all dispatch records associated with it. This action cannot be undone.`}
          confirmLabel="Delete order"
          onConfirm={() => deleteOrder(confirmDeleteId)}
          onClose={() => setConfirmDeleteId('')}
        />
      )}
    </>
  )
}
