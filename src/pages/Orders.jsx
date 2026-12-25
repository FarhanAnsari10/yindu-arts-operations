import { useEffect, useMemo, useRef, useState } from 'react'
import { ClipboardList, Download, Loader2, PackageCheck, Pencil, Plus, RotateCcw, Search, Shirt, Trash2, Truck, X } from 'lucide-react'
import { apiDownloadDispatchesExport, apiDownloadOrdersExport, apiFetchRemarksBatch } from '../lib/api.js'
import { exportRowsToExcel } from '../lib/excel.js'
import { ORDER_UNITS, dispatchedQty, fmtDate, fmtINR, orderStatus, orderUnit, todayISO, useStore } from '../lib/store.jsx'
import { ModelSelector } from '../components/ModelPicker.jsx'
import { RemarksButton, RemarksModal } from '../components/RemarksPanel.jsx'
import { Badge, ConfirmDialog, EmptyState, Field, Modal, PageHeader, StatCard, btnGhost, btnPrimary, btnSmall, inputCls, statusTone } from '../components/ui.jsx'

const ORDER_STATUSES = ['All', 'Pending', 'Partially dispatched', 'Completed']

const UNIT_LABELS = {
  pcs: 'Pieces (pcs)',
  pairs: 'Pairs',
  meters: 'Meters',
  sets: 'Sets',
}

const emptyOrderForm = () => ({
  modelNo: '',
  item: '',
  customer: '',
  location: '',
  requiredQty: '',
  unit: 'pcs',
  orderDate: todayISO(),
  dispatchDate: '',
  deliveryDate: '',
  notes: '',
})

function parsePositiveQty(raw) {
  const cleaned = String(raw ?? '').replace(/,/g, '').trim()
  if (!cleaned || !/^\d+(\.\d+)?$/.test(cleaned)) return NaN
  const n = Number(cleaned)
  return Number.isFinite(n) && n > 0 ? n : NaN
}

function fmtQty(value, unit = 'pcs') {
  const n = Number(value || 0)
  const formatted = Number.isInteger(n) ? n.toLocaleString('en-IN') : n.toLocaleString('en-IN', { maximumFractionDigits: 4 })
  return `${formatted} ${unit || 'pcs'}`
}

export default function Orders({ tab, setTab, go }) {
  const { db, backend, addOrder, updateOrder, deleteOrder, addDispatch, can, currentUser, showToast } = useStore()
  const [showOrder, setShowOrder] = useState(false)
  const [editingOrderId, setEditingOrderId] = useState('')
  const [dispatchFor, setDispatchFor] = useState(null)
  const [confirmDeleteId, setConfirmDeleteId] = useState('')
  const [remarkTarget, setRemarkTarget] = useState(null)
  const [remarkCounts, setRemarkCounts] = useState({})
  const [exporting, setExporting] = useState(false)
  const [dForm, setDForm] = useState({ orderId: '', qty: '', date: todayISO(), note: '' })
  const [dError, setDError] = useState('')
  const [oForm, setOForm] = useState(emptyOrderForm)
  const [oError, setOError] = useState('')
  const [oModelPreview, setOModelPreview] = useState(null)
  const [submittingOrder, setSubmittingOrder] = useState(false)
  const [submittingDispatch, setSubmittingDispatch] = useState(false)
  const orderLockRef = useRef(false)
  const dispatchLockRef = useRef(false)
  const autoFilledItemRef = useRef('')
  const [filterOrder, setFilterOrder] = useState('All')
  const [orderSearch, setOrderSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('All')
  const writable = can('orders:write')

  const enriched = useMemo(
    () =>
      db.orders
        .map((o) => {
          const done = dispatchedQty(o.id, db.dispatches)
          const unit = orderUnit(o)
          return {
            ...o,
            unit,
            done,
            pending: Math.max(0, Number((Number(o.requiredQty) - done).toFixed(4))),
            status: orderStatus(o, db.dispatches),
            model: db.models.find((m) => m.modelNo === o.modelNo),
          }
        })
        .sort((a, b) => (b.orderDate || '').localeCompare(a.orderDate || '')),
    [db],
  )

  const hasMixedUnits = useMemo(() => new Set(enriched.map((o) => o.unit)).size > 1, [enriched])
  const commonUnit = useMemo(() => (hasMixedUnits ? 'units' : enriched[0]?.unit || 'pcs'), [enriched, hasMixedUnits])

  const filteredOrders = useMemo(() => {
    const q = orderSearch.trim().toLowerCase()
    return enriched.filter((o) => {
      if (statusFilter !== 'All' && o.status !== statusFilter) return false
      if (q && !`${o.id} ${o.modelNo} ${o.item || ''} ${o.customer || ''} ${o.location || ''} ${o.notes || ''} ${o.unit}`.toLowerCase().includes(q)) {
        return false
      }
      return true
    })
  }, [enriched, orderSearch, statusFilter])

  useEffect(() => {
    if (backend?.status !== 'online' || !db.orders.length) return
    apiFetchRemarksBatch('order', db.orders.map((o) => o.id))
      .then((b) => setRemarkCounts(b.counts || {}))
      .catch(() => {})
  }, [backend?.status, db.orders])

  const totals = useMemo(
    () => ({
      required: enriched.reduce((s, o) => s + Number(o.requiredQty || 0), 0),
      done: enriched.reduce((s, o) => s + o.done, 0),
      pending: enriched.reduce((s, o) => s + o.pending, 0),
      completed: enriched.filter((o) => o.status === 'Completed').length,
    }),
    [enriched],
  )

  const editingOrder = useMemo(
    () => (editingOrderId ? enriched.find((o) => o.id === editingOrderId) || null : null),
    [editingOrderId, enriched],
  )

  const openCreateOrder = () => {
    setEditingOrderId('')
    setOForm(emptyOrderForm())
    setOError('')
    setOModelPreview(null)
    autoFilledItemRef.current = ''
    setShowOrder(true)
  }

  const openEditOrder = (order) => {
    if (!order) return
    setEditingOrderId(order.id)
    setOForm({
      modelNo: order.modelNo || '',
      item: order.item || '',
      customer: order.customer || '',
      location: order.location || '',
      requiredQty: order.requiredQty != null ? String(order.requiredQty) : '',
      unit: order.unit || 'pcs',
      orderDate: order.orderDate || todayISO(),
      dispatchDate: order.dispatchDate || '',
      deliveryDate: order.deliveryDate || '',
      notes: order.notes || '',
    })
    setOError('')
    setOModelPreview(order.model ? { model: order.model } : null)
    autoFilledItemRef.current = order.item || ''
    setShowOrder(true)
  }

  const closeOrderModal = () => {
    if (submittingOrder) return
    setShowOrder(false)
    setEditingOrderId('')
    setOError('')
  }

  const openDispatch = (orderId = '') => {
    const o = enriched.find((x) => x.id === orderId)
    setDForm({ orderId, qty: '', date: todayISO(), note: '' })
    setDError('')
    setDispatchFor(o ? orderId : '')
  }

  const submitDispatch = async (e) => {
    e.preventDefault()
    if (dispatchLockRef.current) return
    if (!dForm.orderId) {
      setDError('Select an order first.')
      return
    }
    const qtyVal = parsePositiveQty(dForm.qty)
    if (!Number.isFinite(qtyVal)) {
      setDError('Enter a valid quantity greater than zero.')
      return
    }
    dispatchLockRef.current = true
    setSubmittingDispatch(true)
    setDError('')
    try {
      const err = await addDispatch(dForm.orderId, qtyVal, dForm.date || todayISO(), dForm.note)
      if (err) setDError(err)
      else setDispatchFor(null)
    } finally {
      dispatchLockRef.current = false
      setSubmittingDispatch(false)
    }
  }

  const submitOrder = async (e) => {
    e.preventDefault()
    if (orderLockRef.current) return
    const modelNo = oForm.modelNo.trim()
    if (!modelNo) {
      setOError('Select or enter a model number.')
      return
    }
    const qtyVal = parsePositiveQty(oForm.requiredQty)
    if (!Number.isFinite(qtyVal)) {
      setOError('Enter a valid positive number for Required quantity.')
      return
    }
    if (editingOrder && qtyVal + 1e-6 < editingOrder.done) {
      setOError(`Required quantity cannot be less than already dispatched (${fmtQty(editingOrder.done, oForm.unit)}).`)
      return
    }
    const payload = {
      ...oForm,
      modelNo,
      requiredQty: qtyVal,
      unit: oForm.unit || 'pcs',
      orderDate: oForm.orderDate || todayISO(),
      dispatchDate: oForm.dispatchDate || '',
      deliveryDate: oForm.deliveryDate || '',
    }
    orderLockRef.current = true
    setSubmittingOrder(true)
    setOError('')
    try {
      if (editingOrderId) {
        await updateOrder(editingOrderId, payload)
      } else {
        await addOrder(payload)
      }
      setShowOrder(false)
      setEditingOrderId('')
      setOForm(emptyOrderForm())
      setOModelPreview(null)
      autoFilledItemRef.current = ''
    } catch (err) {
      const msg = err?.message || (editingOrderId ? 'Could not update order.' : 'Could not create order.')
      setOError(msg)
      showToast(msg)
    } finally {
      orderLockRef.current = false
      setSubmittingOrder(false)
    }
  }

  const activeDispatchOrder = enriched.find((o) => o.id === dForm.orderId)

  const dispatchRows = useMemo(
    () =>
      db.dispatches
        .filter((d) => filterOrder === 'All' || d.orderId === filterOrder)
        .map((d) => ({ ...d, order: db.orders.find((o) => o.id === d.orderId) }))
        .sort((a, b) => (b.date || '').localeCompare(a.date || '')),
    [db, filterOrder],
  )

  const exportFiltered = async () => {
    if (exporting) return
    setExporting(true)
    try {
      if (backend?.status === 'online') {
        if (tab === 'dispatch') {
          await apiDownloadDispatchesExport({ orderCode: filterOrder, includeImages: true })
        } else {
          await apiDownloadOrdersExport({ q: orderSearch.trim() || undefined, status: statusFilter !== 'All' ? statusFilter : undefined, includeImages: true })
        }
        showToast('Exported with embedded model images')
        return
      }
      if (tab === 'dispatch') {
        exportRowsToExcel(
          dispatchRows.map((d) => ({
            'Dispatch Date': d.date,
            Order: d.orderId,
            'Model No': d.order?.modelNo || '',
            Item: d.order?.item || '',
            Qty: d.qty,
            Unit: orderUnit(d.order),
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
            'Delivery Date': o.deliveryDate || '',
            Required: o.requiredQty,
            Unit: o.unit,
            Dispatched: o.done,
            Pending: o.pending,
            Status: o.status,
            Remarks: o.remarks || o.notes || '',
          })),
          'Orders',
          'yindu-orders.xlsx',
        )
      }
    } catch (err) {
      showToast(err?.message || 'Export failed.')
    } finally {
      setExporting(false)
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="Production · Material Dispatch"
        title={tab === 'dispatch' ? 'Client Dispatch Register' : 'Orders & Client Dispatches'}
        sub="Required vs dispatched quantities are tracked live across pcs, pairs, meters, and sets — click Edit to update details or add the delivery date later, and click Dispatch to record sent quantities."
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
              <button type="button" className={btnPrimary} onClick={openCreateOrder}>
                <Plus size={15} /> Create Order
              </button>
            )}
          </>
        }
      />

      <div className="mb-6 flex w-full flex-wrap items-center gap-1 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-sm sm:inline-flex sm:w-auto" role="tablist" aria-label="Orders or dispatch">
        {[
          ['orders', `Orders (${enriched.length})`, Shirt],
          ['dispatch', `Client Dispatches (${db.dispatches.length})`, Truck],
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
        <button
          type="button"
          onClick={() => go('order-tracing')}
          className="inline-flex items-center gap-2 rounded-xl px-4 py-2 text-[12px] font-semibold text-orange-700 transition hover:bg-orange-50"
        >
          <ClipboardList size={14} /> Order Tracing &amp; Follow-Up →
        </button>
      </div>

      <section className="mb-6 grid grid-cols-1 gap-3.5 min-[360px]:grid-cols-2 xl:grid-cols-4 xl:gap-4">
        <StatCard
          label="Required quantity"
          value={totals.required.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
          hint={hasMixedUnits ? 'Combined across mixed units' : `Total ${commonUnit} across all orders`}
          icon={Shirt}
          accent="clay"
          index={1}
        />
        <StatCard
          label="Dispatched"
          value={totals.done.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
          hint={`${db.dispatches.length} dispatch record(s)`}
          icon={Truck}
          accent="sage"
          index={2}
        />
        <StatCard
          label="Pending quantity"
          value={totals.pending.toLocaleString('en-IN', { maximumFractionDigits: 2 })}
          hint={hasMixedUnits ? 'Remaining across mixed units' : `Remaining ${commonUnit} to dispatch`}
          icon={PackageCheck}
          accent="gold"
          index={3}
        />
        <StatCard label="Completed orders" value={`${totals.completed} / ${enriched.length}`} hint={currentUser ? `Signed in as ${currentUser.name}` : ''} icon={PackageCheck} accent="blue" index={4} />
      </section>

      {tab === 'orders' ? (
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

            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-5 py-2.5 text-[11.5px] text-slate-600 sm:px-6">
              <span>
                <strong className="font-semibold text-slate-800">Required</strong> = ordered qty ·{' '}
                <strong className="font-semibold text-emerald-700">Dispatched</strong> = sent so far ·{' '}
                <strong className="font-semibold text-amber-700">Pending</strong> = remaining
              </span>
              {writable && (
                <span>
                  Click <strong className="font-semibold text-slate-800">Edit</strong> to update details/delivery date, or{' '}
                  <strong className="font-semibold text-orange-700">Dispatch</strong> to record sent qty.
                </span>
              )}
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
                                {fmtDate(o.orderDate)}
                                {o.deliveryDate ? ` · Due ${fmtDate(o.deliveryDate)}` : ' · Delivery TBD'}
                                {o.location ? ` · ${o.location}` : ''}
                              </div>
                            </div>
                          </div>
                          <Badge tone={statusTone(o.status)} dot>{o.status}</Badge>
                        </div>

                        <div className="mt-3 flex items-center justify-between gap-2 text-[11.5px]">
                          <div className="flex flex-wrap gap-x-3 gap-y-1 font-mono tabular-nums">
                            <span>Req: <strong>{fmtQty(o.requiredQty, o.unit)}</strong></span>
                            <span className="text-emerald-700">Sent: <strong>{fmtQty(o.done, o.unit)}</strong></span>
                            <span className="text-amber-700">Pend: <strong>{fmtQty(o.pending, o.unit)}</strong></span>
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
                          <RemarksButton count={remarkCounts[String(o.id)] || 0} onClick={() => setRemarkTarget(o)} />
                          {o.model && (
                            <button type="button" className={btnSmall} onClick={() => go('model-detail', { modelNo: o.modelNo })}>
                              Model
                            </button>
                          )}
                          {writable && (
                            <button type="button" className={btnSmall} onClick={() => openEditOrder(o)}>
                              <Pencil size={12} /> Edit
                            </button>
                          )}
                          {writable && o.pending > 0 && (
                            <button
                              type="button"
                              className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-orange-200 bg-orange-50 px-2.5 text-[11.5px] font-semibold text-orange-700 transition hover:bg-orange-100"
                              onClick={() => openDispatch(o.id)}
                            >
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
                      <th scope="col">Dates</th>
                      <th scope="col">Required</th>
                      <th scope="col">Dispatched</th>
                      <th scope="col">Pending</th>
                      <th scope="col" className="min-w-[140px]">Progress</th>
                      <th scope="col">Status</th>
                      <th scope="col" className="sticky right-0 z-10 bg-slate-50 !text-right shadow-[-8px_0_12px_-10px_rgba(15,23,42,0.12)]">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredOrders.map((o) => {
                      const pct = o.requiredQty ? Math.round((o.done / o.requiredQty) * 100) : 0
                      return (
                        <tr key={o.id} className="group">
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
                          <td className="whitespace-nowrap text-[12px] text-slate-600">
                            <div>{fmtDate(o.orderDate)}</div>
                            <div className={`text-[10.5px] ${o.deliveryDate ? 'text-slate-500' : 'text-amber-700'}`}>
                              {o.deliveryDate ? `Due ${fmtDate(o.deliveryDate)}` : 'Delivery TBD'}
                            </div>
                          </td>
                          <td className="whitespace-nowrap font-mono text-[12px] font-medium tabular-nums">{fmtQty(o.requiredQty, o.unit)}</td>
                          <td className="whitespace-nowrap font-mono text-[12px] font-bold text-emerald-600 tabular-nums">{fmtQty(o.done, o.unit)}</td>
                          <td className="whitespace-nowrap font-mono text-[12px] font-bold text-amber-700 tabular-nums">{fmtQty(o.pending, o.unit)}</td>
                          <td>
                            <div className="flex items-center gap-2">
                              <div className="h-2 w-[90px] overflow-hidden rounded-full bg-slate-200">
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
                          <td className="sticky right-0 bg-white shadow-[-8px_0_12px_-10px_rgba(15,23,42,0.12)] group-hover:bg-slate-50">
                            <div className="flex justify-end gap-1.5">
                              <RemarksButton count={remarkCounts[String(o.id)] || 0} onClick={() => setRemarkTarget(o)} />
                              {writable && (
                                <button
                                  type="button"
                                  className={btnSmall}
                                  title="Edit order details, unit, quantity, or delivery date"
                                  onClick={() => openEditOrder(o)}
                                >
                                  <Pencil size={12} /> Edit
                                </button>
                              )}
                              {writable && o.pending > 0 && (
                                <button
                                  type="button"
                                  title="Record sent / remaining quantity"
                                  className="inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border border-orange-200 bg-orange-50 px-2.5 text-[11.5px] font-semibold text-orange-700 transition hover:bg-orange-100"
                                  onClick={() => openDispatch(o.id)}
                                >
                                  <Truck size={12} /> Dispatch
                                </button>
                              )}
                              {o.model && (
                                <button type="button" className={btnSmall} onClick={() => go('model-detail', { modelNo: o.modelNo })}>
                                  Model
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
                <button type="button" className={btnPrimary} onClick={openCreateOrder}>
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
                      <Badge tone="sage" dot>{fmtQty(d.qty, orderUnit(d.order))}</Badge>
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
                          {fmtQty(d.qty, orderUnit(d.order))}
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
          title={editingOrderId ? `Edit order ${editingOrderId}` : 'Create production order'}
          sub={
            editingOrderId
              ? 'Update quantity, unit, customer, notes, or add the delivery date once confirmed with the factory.'
              : 'Select a model by number or AI Image Search to auto-populate details. Delivery date can be added later.'
          }
          onClose={closeOrderModal}
        >
          <form noValidate onSubmit={submitOrder} className="grid gap-4 sm:grid-cols-2">
            <Field label="Model selection (Auto-fill & AI Photo Search) *" className="sm:col-span-2">
              <ModelSelector
                value={oForm.modelNo}
                onChange={(val) => {
                  setOForm((p) => ({ ...p, modelNo: val }))
                  if (oError) setOError('')
                }}
                onSelectModel={(m) => {
                  if (!m) return
                  setOError('')
                  setOForm((p) => {
                    const keepCustomItem = p.item.trim() && p.item.trim() !== autoFilledItemRef.current
                    const nextItem = keepCustomItem ? p.item : (m.name || p.item)
                    if (!keepCustomItem) autoFilledItemRef.current = m.name || ''
                    return { ...p, modelNo: m.modelNo, item: nextItem }
                  })
                }}
                onSelectContext={(ctx) => {
                  const m = ctx?.model
                  setOModelPreview(ctx || null)
                  if (m) {
                    setOForm((p) => {
                      const keepCustomItem = p.item.trim() && p.item.trim() !== autoFilledItemRef.current
                      const nextItem = keepCustomItem ? p.item : (m.name || p.item)
                      if (!keepCustomItem) autoFilledItemRef.current = m.name || ''
                      return {
                        ...p,
                        modelNo: m.modelNo,
                        item: nextItem,
                        customer: p.customer || ctx.orders?.[0]?.customer || '',
                      }
                    })
                  }
                }}
                placeholder="Type model no, name, or click AI Photo…"
              />
            </Field>
            {oModelPreview?.model && (
              <div className="sm:col-span-2 flex items-center gap-3 rounded-xl border border-orange-200 bg-orange-50/50 p-2.5 text-[12px]">
                <img
                  src={oModelPreview.model.thumbPhotos?.[0] || oModelPreview.model.photos?.[0]}
                  alt=""
                  className="h-12 w-12 rounded-lg bg-white object-contain p-0.5 ring-1 ring-slate-200"
                />
                <div className="min-w-0 flex-1">
                  <div className="font-semibold text-slate-900">
                    {oModelPreview.model.modelNo} · {oModelPreview.model.name}
                  </div>
                  <div className="text-[11px] text-slate-600">
                    Cost: {fmtINR(oModelPreview.latest_costing?.cost_per_piece ?? oModelPreview.model.cost)} · BOM items:{' '}
                    {oModelPreview.material_requirements?.length || 0}
                  </div>
                </div>
              </div>
            )}
            <Field label="Item / Design Name" className="sm:col-span-2">
              <input
                className={inputCls}
                value={oForm.item}
                onChange={(e) => {
                  setOForm((p) => ({ ...p, item: e.target.value }))
                }}
                placeholder="Auto-filled from model if left blank"
              />
            </Field>
            <Field
              label="Required quantity *"
              hint={editingOrder && editingOrder.done > 0 ? `Already dispatched: ${fmtQty(editingOrder.done, editingOrder.unit)}` : undefined}
            >
              <input
                type="text"
                inputMode="decimal"
                className={inputCls}
                placeholder="e.g. 100 or 12.5"
                value={oForm.requiredQty}
                onChange={(e) => {
                  setOForm((p) => ({ ...p, requiredQty: e.target.value }))
                  if (oError) setOError('')
                }}
              />
            </Field>
            <Field label="Unit *">
              <select
                className={inputCls}
                value={oForm.unit}
                onChange={(e) => setOForm((p) => ({ ...p, unit: e.target.value }))}
              >
                {ORDER_UNITS.map((u) => (
                  <option key={u} value={u}>
                    {UNIT_LABELS[u] || u}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Customer / party">
              <input className={inputCls} value={oForm.customer} onChange={(e) => setOForm((p) => ({ ...p, customer: e.target.value }))} />
            </Field>
            <Field label="Location">
              <input className={inputCls} value={oForm.location} onChange={(e) => setOForm((p) => ({ ...p, location: e.target.value }))} />
            </Field>
            <Field label="Order date">
              <input type="date" className={inputCls} value={oForm.orderDate} onChange={(e) => setOForm((p) => ({ ...p, orderDate: e.target.value }))} />
            </Field>
            <Field label="Material dispatch date (optional)">
              <div className="flex items-center gap-1.5">
                <input
                  type="date"
                  className={inputCls}
                  value={oForm.dispatchDate}
                  onChange={(e) => setOForm((p) => ({ ...p, dispatchDate: e.target.value }))}
                />
                {oForm.dispatchDate && (
                  <button
                    type="button"
                    aria-label="Clear material dispatch date"
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 text-slate-400 hover:bg-slate-50 hover:text-slate-700"
                    onClick={() => setOForm((p) => ({ ...p, dispatchDate: '' }))}
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
            </Field>
            <Field label="Est. / Conf. delivery date (optional)" hint="Can be added later via Edit after consulting the factory.">
              <div className="flex items-center gap-1.5">
                <input
                  type="date"
                  className={inputCls}
                  value={oForm.deliveryDate}
                  onChange={(e) => setOForm((p) => ({ ...p, deliveryDate: e.target.value }))}
                />
                {oForm.deliveryDate && (
                  <button
                    type="button"
                    aria-label="Clear delivery date"
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 text-slate-400 hover:bg-slate-50 hover:text-slate-700"
                    onClick={() => setOForm((p) => ({ ...p, deliveryDate: '' }))}
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
            </Field>
            <Field label="Remarks / Notes" hint="Saved to historical remarks trail without overwriting previous notes.">
              <input className={inputCls} value={oForm.notes} onChange={(e) => setOForm((p) => ({ ...p, notes: e.target.value }))} placeholder="Enter order remarks…" />
            </Field>
            {oError && (
              <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12px] font-medium text-rose-700 sm:col-span-2">
                {oError}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2 pt-2 sm:col-span-2">
              <button type="button" disabled={submittingOrder} className={btnGhost} onClick={closeOrderModal}>
                Cancel
              </button>
              <button type="submit" disabled={submittingOrder} className={btnPrimary}>
                {submittingOrder && <Loader2 size={14} className="animate-spin" />}
                {submittingOrder
                  ? editingOrderId
                    ? 'Saving…'
                    : 'Creating…'
                  : editingOrderId
                    ? 'Save changes'
                    : 'Create order'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {dispatchFor !== null && (
        <Modal
          title="Record material dispatch"
          sub={
            activeDispatchOrder
              ? `${activeDispatchOrder.id} · ${activeDispatchOrder.modelNo} · ${fmtQty(activeDispatchOrder.pending, activeDispatchOrder.unit)} pending`
              : 'Choose the order being dispatched against.'
          }
          onClose={() => { if (!submittingDispatch) setDispatchFor(null) }}
        >
          <form noValidate onSubmit={submitDispatch} className="grid gap-4 sm:grid-cols-2">
            <Field label="Order *" className="sm:col-span-2">
              <select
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
                      {o.id} · {o.modelNo} ({o.customer || o.item}) — {fmtQty(o.pending, o.unit)} pending
                    </option>
                  ))}
              </select>
            </Field>

            {activeDispatchOrder && (
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-[12px] sm:col-span-2">
                <div className="flex items-center justify-between text-slate-600">
                  <span>Order progress</span>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {fmtQty(activeDispatchOrder.done, activeDispatchOrder.unit)} / {fmtQty(activeDispatchOrder.requiredQty, activeDispatchOrder.unit)} dispatched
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

            <Field
              label={`Quantity dispatched (${activeDispatchOrder?.unit || 'units'})${activeDispatchOrder ? ` — max ${activeDispatchOrder.pending}` : ''}`}
            >
              <input
                type="text"
                inputMode="decimal"
                className={inputCls}
                placeholder="e.g. 25"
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
            <Field label="Remarks / Note (courier, vehicle, carton…)" className="sm:col-span-2">
              <input className={inputCls} value={dForm.note} onChange={(e) => setDForm({ ...dForm, note: e.target.value })} />
            </Field>
            {dError && (
              <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12px] font-medium text-rose-700 sm:col-span-2">
                {dError}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2 pt-2 sm:col-span-2">
              <button type="button" disabled={submittingDispatch} className={btnGhost} onClick={() => setDispatchFor(null)}>
                Cancel
              </button>
              <button type="submit" disabled={submittingDispatch} className={btnPrimary}>
                {submittingDispatch ? <Loader2 size={14} className="animate-spin" /> : <Truck size={14} />}
                {submittingDispatch ? 'Recording…' : 'Record dispatch'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      <RemarksModal
        open={Boolean(remarkTarget)}
        onClose={() => {
          const prev = remarkTarget
          setRemarkTarget(null)
          if (prev?.id) {
            apiFetchRemarksBatch('order', [prev.id]).then((b) => setRemarkCounts((p) => ({ ...p, ...(b.counts || {}) }))).catch(() => {})
          }
        }}
        entityType="order"
        entityId={remarkTarget?.id}
        entityLabel={remarkTarget ? `${remarkTarget.id} · ${remarkTarget.modelNo}` : ''}
        defaultType="update"
        allowedTypes={['general', 'update', 'follow_up', 'dispatch']}
        title={remarkTarget ? `Order Remarks · ${remarkTarget.id}` : ''}
      />

      {confirmDeleteId && (
        <ConfirmDialog
          title={`Move order ${confirmDeleteId} to Recycle Bin?`}
          message={`Move order ${confirmDeleteId} and its dispatch records to Recently Deleted? You can restore them within 30 days.`}
          confirmLabel="Move to Recycle Bin"
          onConfirm={() => deleteOrder(confirmDeleteId)}
          onClose={() => setConfirmDeleteId('')}
        />
      )}
    </>
  )
}
