import { useMemo, useState } from 'react'
import { CalendarDays, Download, PackageCheck, Plus, Shirt, Trash2, Truck } from 'lucide-react'
import { exportRowsToExcel } from '../lib/excel.js'
import DispatchCalendar from './DispatchCalendar.jsx'
import { dispatchedQty, fmtDate, orderStatus, todayISO, useStore } from '../lib/store.jsx'
import { Badge, EmptyState, Field, Modal, PageHeader, StatCard, btnGhost, btnPrimary, btnSmall, inputCls, statusTone } from '../components/ui.jsx'

export default function Orders({ tab, setTab, go }) {
  const { db, addOrder, deleteOrder, addDispatch, can, currentUser } = useStore()
  const [showOrder, setShowOrder] = useState(false)
  const [dispatchFor, setDispatchFor] = useState(null) // orderId or '' for picker
  const [dForm, setDForm] = useState({ orderId: '', qty: '', date: todayISO(), note: '' })
  const [dError, setDError] = useState('')
  const [oForm, setOForm] = useState({ modelNo: '', customer: '', location: '', requiredQty: '', orderDate: todayISO(), notes: '' })
  const [filterOrder, setFilterOrder] = useState('All')
  const writable = can('orders:write')

  const enriched = useMemo(() => db.orders.map((o) => {
    const done = dispatchedQty(o.id, db.dispatches)
    return { ...o, done, pending: Math.max(0, Number(o.requiredQty) - done), status: orderStatus(o, db.dispatches), model: db.models.find((m) => m.modelNo === o.modelNo) }
  }).sort((a, b) => b.orderDate.localeCompare(a.orderDate)), [db])

  const totals = useMemo(() => ({
    required: enriched.reduce((s, o) => s + Number(o.requiredQty || 0), 0),
    done: enriched.reduce((s, o) => s + o.done, 0),
    pending: enriched.reduce((s, o) => s + o.pending, 0),
    completed: enriched.filter((o) => o.status === 'Completed').length,
  }), [enriched])

  const openDispatch = (orderId = '') => {
    const o = enriched.find((x) => x.id === orderId)
    setDForm({ orderId, qty: '', date: todayISO(), note: '' }); setDError(''); setDispatchFor(o ? orderId : '')
  }
  const submitDispatch = (e) => {
    e.preventDefault()
    const err = addDispatch(dForm.orderId, dForm.qty, dForm.date, dForm.note)
    if (err) setDError(err); else setDispatchFor(null)
  }
  const submitOrder = (e) => {
    e.preventDefault()
    if (!oForm.modelNo.trim() || !(Number(oForm.requiredQty) > 0)) return
    addOrder(oForm); setShowOrder(false); setOForm({ modelNo: '', customer: '', location: '', requiredQty: '', orderDate: todayISO(), notes: '' })
  }
  const activeDispatchOrder = enriched.find((o) => o.id === dForm.orderId)

  const exportFiltered = () => {
    if (tab === 'dispatch') {
      exportRowsToExcel(dispatchRows.map((d) => ({ 'Dispatch Date': d.date, Order: d.orderId, 'Model No': d.order?.modelNo || '', Item: d.order?.item || '', Qty: d.qty, 'Recorded By': d.by || '', Note: d.note || '' })), 'Material Dispatches', 'yindu-dispatches.xlsx')
    } else {
      exportRowsToExcel(enriched.map((o) => ({ Order: o.id, 'Model No': o.modelNo, Item: o.item, Customer: o.customer, Location: o.location, 'Order Date': o.orderDate, Required: o.requiredQty, Dispatched: o.done, Pending: o.pending, Status: o.status })), 'Orders', 'yindu-orders.xlsx')
    }
  }

  const dispatchRows = useMemo(() => db.dispatches
    .filter((d) => filterOrder === 'All' || d.orderId === filterOrder)
    .map((d) => ({ ...d, order: db.orders.find((o) => o.id === d.orderId) }))
    .sort((a, b) => b.date.localeCompare(a.date)), [db, filterOrder])

  return (
    <>
      <PageHeader
        eyebrow="Production · Material Dispatch"
        title={tab === 'calendar' ? 'Dispatch Calendar' : tab === 'dispatch' ? 'Dispatch register' : 'Orders & Material Dispatches'}
        sub="Required quantities vs dispatched quantities are tracked live — status turns Completed automatically when dispatched reaches required. Dispatches cannot exceed the pending quantity."
        actions={<>
          <button className={btnGhost} onClick={exportFiltered}><Download size={14} /> Export Filtered</button>
          {writable && <button className={btnGhost} onClick={() => openDispatch('')}><Truck size={14} /> Record dispatch</button>}
          {writable && <button className={btnPrimary} onClick={() => setShowOrder(true)}><Plus size={15} /> Create Order</button>}
        </>}
      />

      <div className="mb-5 flex gap-1.5" role="tablist" aria-label="Orders or dispatch">
        {[['orders', `Orders (${enriched.length})`, Shirt], ['dispatch', `Material Dispatches (${db.dispatches.length})`, Truck], ['calendar', 'Dispatch Calendar', CalendarDays]].map(([k, label, Icon]) => (
          <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)} className={`flex items-center gap-2 rounded-xl px-4 py-2.5 text-[11px] font-semibold transition ${tab === k ? 'bg-ink text-white shadow-sm' : 'border border-line bg-white/70 text-muted hover:bg-white'}`}><Icon size={13} /> {label}</button>
        ))}
      </div>

      <section className="mb-6 grid grid-cols-2 gap-3 xl:grid-cols-4 xl:gap-4">
        <StatCard label="Required quantity" value={totals.required.toLocaleString('en-IN')} hint="pieces across all orders" icon={Shirt} accent="clay" index={1} />
        <StatCard label="Dispatched" value={totals.done.toLocaleString('en-IN')} hint={`${db.dispatches.length} dispatch record(s)`} icon={Truck} accent="sage" index={2} />
        <StatCard label="Pending quantity" value={totals.pending.toLocaleString('en-IN')} hint="Still to dispatch" icon={PackageCheck} accent="gold" index={3} />
        <StatCard label="Completed orders" value={`${totals.completed} / ${enriched.length}`} hint={currentUser ? `Signed in as ${currentUser.name}` : ''} icon={PackageCheck} accent="blue" index={4} />
      </section>

      {tab === 'calendar' ? (
        <DispatchCalendar go={go} setTab={setTab} />
      ) : tab === 'orders' ? (
        enriched.length ? (
          <section className="panel overflow-hidden">
            <div className="overflow-x-auto">
              <table className="tbl min-w-[920px]">
                <thead><tr><th>Order</th><th>Model</th><th>Customer</th><th>Order date</th><th>Required</th><th>Dispatched</th><th>Pending</th><th className="min-w-[150px]">Progress</th><th>Status</th><th className="!text-right">Action</th></tr></thead>
                <tbody>
                  {enriched.map((o) => (
                    <tr key={o.id}>
                      <td><span className="font-mono text-[10px] font-semibold text-clay">{o.id}</span>{o.notes && <span className="block max-w-[150px] truncate text-[9px] text-muted">{o.notes}</span>}</td>
                      <td>
                        <div className="flex items-center gap-2.5">
                          {o.model ? <img src={o.model.photos[0]} alt="" className="h-9 w-12 rounded-lg object-cover" /> : <span className="flex h-9 w-12 items-center justify-center rounded-lg bg-[#efe9e0] font-mono text-[8px]">no photo</span>}
                          <span><span className="block font-mono text-[10px] font-semibold">{o.modelNo}</span><span className="block max-w-[170px] truncate text-[10px] text-[#80776e]">{o.item}</span></span>
                        </div>
                      </td>
                      <td><div className="whitespace-nowrap text-[11px] font-medium">{o.customer || '—'}</div>{o.location && <div className="text-[9px] text-muted">{o.location}</div>}</td>
                      <td className="whitespace-nowrap">{fmtDate(o.orderDate)}</td>
                      <td className="font-mono text-[11px]">{o.requiredQty}</td>
                      <td className="font-mono text-[11px] font-semibold text-sage">{o.done}</td>
                      <td className="font-mono text-[11px] font-semibold text-[#ab7a2d]">{o.pending}</td>
                      <td>
                        <div className="h-1.5 w-[130px] overflow-hidden rounded-full bg-[#efe9e0]"><div className={`h-full rounded-full ${o.status === 'Completed' ? 'bg-sage' : 'bg-clay'}`} style={{ width: `${o.requiredQty ? Math.min(100, (o.done / o.requiredQty) * 100) : 0}%` }} /></div>
                        <div className="mt-1 font-mono text-[9px] text-muted">{o.requiredQty ? Math.round((o.done / o.requiredQty) * 100) : 0}%</div>
                      </td>
                      <td><Badge tone={statusTone(o.status)}>{o.status}</Badge></td>
                      <td>
                        <div className="flex justify-end gap-1.5">
                          {o.model && <button className={btnSmall} onClick={() => go('catalogue', { openModelNo: o.modelNo })}>Model</button>}
                          {writable && o.pending > 0 && <button className={btnSmall} onClick={() => openDispatch(o.id)}><Truck size={12} /> Dispatch</button>}
                          {writable && <button aria-label={`Delete ${o.id}`} className="flex h-8 w-8 items-center justify-center rounded-lg text-[#a49b92] transition hover:bg-[#f9e9e4] hover:text-[#ba6245]" onClick={() => window.confirm(`Delete order ${o.id} and its dispatch records?`) && deleteOrder(o.id)}><Trash2 size={13} /></button>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ) : <EmptyState icon={Shirt} title="No production orders yet" sub="Create your first order, or import a workbook with the “also create production orders” option in Excel Manager." action={writable && <button className={btnPrimary} onClick={() => setShowOrder(true)}><Plus size={14} /> New order</button>} />
      ) : (
        <section className="panel overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-4 pt-5 sm:px-6">
            <div><h2 className="font-display text-[18px]">Material dispatches</h2><p className="mt-0.5 text-[10px] text-muted">Every dispatch updates its order’s dispatched quantity immediately.</p></div>
            <select className="inp !w-[220px]" value={filterOrder} onChange={(e) => setFilterOrder(e.target.value)} aria-label="Filter dispatches by order">
              <option value="All">All orders</option>
              {db.orders.map((o) => <option key={o.id} value={o.id}>{o.id} · {o.modelNo}</option>)}
            </select>
          </div>
          {dispatchRows.length ? (
            <div className="overflow-x-auto border-t border-line/70">
              <table className="tbl min-w-[760px]">
                <thead><tr><th>Dispatch date</th><th>Order</th><th>Model</th><th>Qty dispatched</th><th>Recorded by</th><th>Note</th></tr></thead>
                <tbody>
                  {dispatchRows.map((d) => (
                    <tr key={d.id}>
                      <td className="whitespace-nowrap">{fmtDate(d.date)}</td>
                      <td className="font-mono text-[10px] font-semibold text-clay">{d.orderId}</td>
                      <td><span className="font-mono text-[10px]">{d.order?.modelNo || '—'}</span><span className="block max-w-[180px] truncate text-[10px] text-[#80776e]">{d.order?.item || ''}</span></td>
                      <td className="font-mono text-[11px] font-semibold text-sage">{d.qty} pcs</td>
                      <td>{d.by || '—'}</td>
                      <td className="max-w-[220px] truncate text-[#80776e]">{d.note || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : <EmptyState icon={Truck} title="No dispatches recorded" sub="Record a dispatch against an order to start tracking dispatched vs pending quantities." />}
        </section>
      )}

      {showOrder && (
        <Modal title="Create production order" sub="Required quantity drives dispatched / pending / completed tracking." onClose={() => setShowOrder(false)}>
          <form onSubmit={submitOrder} className="grid gap-4 sm:grid-cols-2">
            <Field label="Model number *">
              <input required className={inputCls} list="model-nos" value={oForm.modelNo} onChange={(e) => setOForm({ ...oForm, modelNo: e.target.value })} placeholder="Pick or type YN-…" />
              <datalist id="model-nos">{db.models.map((m) => <option key={m.id} value={m.modelNo}>{m.name}</option>)}</datalist>
            </Field>
            <Field label="Required quantity (pcs) *"><input required type="number" min="1" className={inputCls} value={oForm.requiredQty} onChange={(e) => setOForm({ ...oForm, requiredQty: e.target.value })} /></Field>
            <Field label="Customer / party"><input className={inputCls} value={oForm.customer} onChange={(e) => setOForm({ ...oForm, customer: e.target.value })} /></Field>
            <Field label="Location"><input className={inputCls} value={oForm.location} onChange={(e) => setOForm({ ...oForm, location: e.target.value })} /></Field>
            <Field label="Order date"><input type="date" className={inputCls} value={oForm.orderDate} onChange={(e) => setOForm({ ...oForm, orderDate: e.target.value })} /></Field>
            <Field label="Notes"><input className={inputCls} value={oForm.notes} onChange={(e) => setOForm({ ...oForm, notes: e.target.value })} /></Field>
            <div className="flex justify-end gap-2 sm:col-span-2">
              <button type="button" className={btnGhost} onClick={() => setShowOrder(false)}>Cancel</button>
              <button className={btnPrimary}>Create order</button>
            </div>
          </form>
        </Modal>
      )}

      {dispatchFor !== null && (
        <Modal title="Record material dispatch" sub={activeDispatchOrder ? `${activeDispatchOrder.id} · ${activeDispatchOrder.modelNo} · ${activeDispatchOrder.pending} pcs pending` : 'Choose the order being dispatched against.'} onClose={() => setDispatchFor(null)}>
          <form onSubmit={submitDispatch} className="grid gap-4 sm:grid-cols-2">
            <Field label="Order *" className="sm:col-span-2">
              <select required className={inputCls} value={dForm.orderId} onChange={(e) => setDForm({ ...dForm, orderId: e.target.value })}>
                <option value="">Select order…</option>
                {enriched.filter((o) => o.pending > 0).map((o) => <option key={o.id} value={o.id}>{o.id} · {o.modelNo} — {o.pending} pcs pending</option>)}
              </select>
            </Field>
            <Field label={`Quantity dispatched (pcs)${activeDispatchOrder ? ` — max ${activeDispatchOrder.pending}` : ''}`}> <input required type="number" min="1" max={activeDispatchOrder?.pending} className={inputCls} value={dForm.qty} onChange={(e) => setDForm({ ...dForm, qty: e.target.value })} /></Field>
            <Field label="Dispatch date"><input type="date" className={inputCls} value={dForm.date} onChange={(e) => setDForm({ ...dForm, date: e.target.value })} /></Field>
            <Field label="Note (courier, vehicle, carton…)" className="sm:col-span-2"><input className={inputCls} value={dForm.note} onChange={(e) => setDForm({ ...dForm, note: e.target.value })} /></Field>
            {dError && <p className="rounded-lg bg-[#f9e9e4] px-3 py-2 text-[11px] font-medium text-[#ba6245] sm:col-span-2">{dError}</p>}
            <div className="flex justify-end gap-2 sm:col-span-2">
              <button type="button" className={btnGhost} onClick={() => setDispatchFor(null)}>Cancel</button>
              <button className={btnPrimary}><Truck size={14} /> Record dispatch</button>
            </div>
          </form>
        </Modal>
      )}
    </>
  )
}
