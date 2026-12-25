import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  CheckCircle2,
  ClipboardList,
  Download,
  History,
  Loader2,
  MessageSquarePlus,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Search,
  Trash2,
  Truck,
} from 'lucide-react'
import {
  apiCreateDispatch,
  apiCreateFollowUp,
  apiCreateOrder,
  apiDeleteFollowUp,
  apiDeleteOrder,
  apiDownloadOrderTracingExport,
  apiFetchOrderTracing,
  apiFetchRemarksBatch,
  apiUpdateFollowUp,
  apiUpdateOrder,
} from '../lib/api.js'
import { useUnsavedChanges } from '../lib/navigation.jsx'
import { ORDER_UNITS, fmtDate, fmtINR, todayISO, useStore } from '../lib/store.jsx'
import { ModelSelector } from '../components/ModelPicker.jsx'
import { RemarksButton, RemarksModal } from '../components/RemarksPanel.jsx'
import { Badge, ConfirmDialog, EmptyState, Field, Modal, PageHeader, StatCard, btnGhost, btnPrimary, btnSmall, inputCls } from '../components/ui.jsx'

export const ORDER_STATUSES = [
  'Order Placed',
  'Order Confirmed',
  'In Production',
  'Production Pending',
  'Awaiting Material',
  'Sample Pending',
  'Sample Approved',
  'Ready for Dispatch',
  'Partially Dispatched',
  'Dispatched to Client',
  'Delivered',
  'Completed',
  'On Hold',
  'Cancelled',
]

function toneForStatus(st) {
  if (['Completed', 'Delivered', 'Sample Approved', 'Dispatched to Client'].includes(st)) return 'sage'
  if (['Cancelled'].includes(st)) return 'rose'
  if (['On Hold', 'Production Pending', 'Awaiting Material', 'Sample Pending', 'Partially Dispatched'].includes(st)) return 'gold'
  if (['In Production', 'Order Confirmed', 'Ready for Dispatch'].includes(st)) return 'blue'
  return 'stone'
}

const emptyOrder = (userName = '') => ({
  id: null,
  order_code: '',
  model_no: '',
  item: '',
  customer: '',
  factory_name: '',
  location: '',
  order_date: todayISO(),
  required_qty: 1,
  unit: 'pcs',
  order_rate: 0,
  expected_completion_date: '',
  delivery_date: '',
  order_placed_by: userName || '',
  assigned_employee: '',
  status: 'Order Placed',
  notes: '',
})

const emptyFollowUp = (userName = '') => ({
  id: null,
  follow_up_date: todayISO(),
  employee_name: userName || '',
  contact: '',
  details: '',
  current_progress: '',
  pending_work: '',
  next_follow_up_date: '',
  remarks: '',
  status: '',
})

export default function OrderTracing({ go }) {
  const { backend, currentUser, refreshOrders, can, showToast } = useStore()
  const isOnline = backend?.status === 'online'
  const canCreate = can('orders:write')
  const canFollowUp = can('orders:followup') || canCreate
  const canDispatch = can('dispatch:write')

  const [orders, setOrders] = useState([])
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)

  // Filters
  const [q, setQ] = useState('')
  const [factoryFilter, setFactoryFilter] = useState('')
  const [clientFilter, setClientFilter] = useState('')
  const [employeeFilter, setEmployeeFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('All')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')

  // Modals
  const [orderModalOpen, setOrderModalOpen] = useState(false)
  const [orderForm, setOrderForm] = useState(() => emptyOrder(currentUser?.name || ''))
  const [orderDirty, setOrderDirty] = useState(false)
  const [selectedOrder, setSelectedOrder] = useState(null) // for follow-up panel
  const [fuForm, setFuForm] = useState(() => emptyFollowUp(currentUser?.name || ''))
  const [fuDirty, setFuDirty] = useState(false)
  const [dispatchOrder, setDispatchOrder] = useState(null)
  const [dispForm, setDispForm] = useState({ qty: '', date: todayISO(), note: '', status: '' })
  const [confirmDelete, setConfirmDelete] = useState(null)
  const [remarkTarget, setRemarkTarget] = useState(null)
  const [remarkCounts, setRemarkCounts] = useState({})
  const [exporting, setExporting] = useState(false)

  useUnsavedChanges((orderModalOpen && orderDirty) || (Boolean(selectedOrder) && fuDirty), 'Order Tracing')

  const loadData = useCallback(async () => {
    if (!isOnline) return
    setLoading(true)
    try {
      const res = await apiFetchOrderTracing({
        q: q.trim() || undefined,
        factoryName: factoryFilter.trim() || undefined,
        customer: clientFilter.trim() || undefined,
        employee: employeeFilter.trim() || undefined,
        status: statusFilter !== 'All' ? statusFilter : undefined,
        from: fromDate || undefined,
        to: toDate || undefined,
      })
      const list = res.items || []
      setOrders(list)
      setSelectedOrder((prev) => (prev ? list.find((x) => x.id === prev.id) || null : null))
      if (list.length) {
        apiFetchRemarksBatch('order', list.map((x) => x.order_code))
          .then((b) => setRemarkCounts(b.counts || {}))
          .catch(() => {})
      } else {
        setRemarkCounts({})
      }
    } catch (err) {
      showToast(err?.message || 'Could not load orders.')
    } finally {
      setLoading(false)
    }
  }, [isOnline, q, factoryFilter, clientFilter, employeeFilter, statusFilter, fromDate, toDate, showToast])

  useEffect(() => {
    const t = setTimeout(loadData, 150)
    return () => clearTimeout(t)
  }, [loadData])

  const stats = useMemo(() => {
    const totalVal = orders.reduce((s, o) => s + Number(o.total_value || 0), 0)
    const active = orders.filter((o) => !['Completed', 'Cancelled', 'Delivered'].includes(o.status)).length
    const followUps = orders.reduce((s, o) => s + Number(o.follow_up_count || 0), 0)
    const ready = orders.filter((o) => o.status === 'Ready for Dispatch' || o.status === 'Partially Dispatched').length
    return { count: orders.length, active, followUps, totalVal, ready }
  }, [orders])

  const liveOrderTotal = useMemo(
    () => Math.round((Number(orderForm.required_qty) || 0) * (Number(orderForm.order_rate) || 0) * 100) / 100,
    [orderForm.required_qty, orderForm.order_rate],
  )

  const handleSaveOrder = async (e) => {
    e.preventDefault()
    setSaving(true)
    try {
      const payload = {
        ...orderForm,
        required_qty: Number(orderForm.required_qty || 1),
        order_rate: Number(orderForm.order_rate || 0),
        total_value: liveOrderTotal,
      }
      if (orderForm.id) {
        await apiUpdateOrder(orderForm.order_code || orderForm.id, payload)
        showToast(`Order ${orderForm.order_code} updated`)
      } else {
        const res = await apiCreateOrder(payload)
        showToast(`Order ${res.order.order_code} placed`)
      }
      setOrderDirty(false)
      setOrderModalOpen(false)
      await Promise.all([loadData(), refreshOrders()])
    } catch (err) {
      showToast(err?.message || 'Could not save order.')
    } finally {
      setSaving(false)
    }
  }

  const handleSaveFollowUp = async (e) => {
    e.preventDefault()
    if (!selectedOrder) return
    setSaving(true)
    try {
      if (fuForm.id) {
        await apiUpdateFollowUp(fuForm.id, fuForm)
        showToast('Follow-up updated')
      } else {
        await apiCreateFollowUp(selectedOrder.order_code, fuForm)
        showToast('Follow-up added')
      }
      setFuForm(emptyFollowUp(currentUser?.name || ''))
      setFuDirty(false)
      await Promise.all([loadData(), refreshOrders()])
    } catch (err) {
      showToast(err?.message || 'Could not save follow-up.')
    } finally {
      setSaving(false)
    }
  }

  const handleDispatch = async (e) => {
    e.preventDefault()
    if (!dispatchOrder) return
    setSaving(true)
    try {
      await apiCreateDispatch({
        order_code: dispatchOrder.order_code,
        qty: Number(dispForm.qty),
        dispatch_date: dispForm.date,
        note: dispForm.note,
        status: dispForm.status || undefined,
      })
      showToast(`Dispatch recorded for ${dispatchOrder.order_code}`)
      setDispatchOrder(null)
      await Promise.all([loadData(), refreshOrders()])
    } catch (err) {
      showToast(err?.message || 'Could not record dispatch.')
    } finally {
      setSaving(false)
    }
  }

  const exportExcel = async () => {
    setExporting(true)
    try {
      await apiDownloadOrderTracingExport({
        q: q.trim() || undefined,
        factoryName: factoryFilter.trim() || undefined,
        customer: clientFilter.trim() || undefined,
        employee: employeeFilter.trim() || undefined,
        status: statusFilter !== 'All' ? statusFilter : undefined,
        from: fromDate || undefined,
        to: toDate || undefined,
        includeImages: true,
      })
      showToast('Exported Order Tracing with embedded model images')
    } catch (err) {
      showToast(err?.message || 'Could not export order tracing.')
    } finally {
      setExporting(false)
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="Order Placement · Follow-Up · Dispatch"
        title="Order Tracing & Order Follow-Up"
        sub="Place and track orders through all 14 statuses, add unlimited follow-up entries per order, and update client dispatches with remaining quantities."
        actions={
          <>
            <button type="button" className={btnGhost} disabled={!orders.length || exporting} onClick={exportExcel}>
              {exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} Export Excel (with Images)
            </button>
            {canCreate && (
              <button
                type="button"
                className={btnPrimary}
                onClick={() => {
                  setOrderForm(emptyOrder(currentUser?.name || ''))
                  setOrderDirty(false)
                  setOrderModalOpen(true)
                }}
              >
                <Plus size={15} /> Place Order
              </button>
            )}
          </>
        }
      />

      <section className="mb-6 grid grid-cols-1 gap-3.5 min-[360px]:grid-cols-2 xl:grid-cols-4 xl:gap-4">
        <StatCard label="Orders Tracked" value={stats.count} hint={`${stats.active} active`} icon={ClipboardList} accent="clay" />
        <StatCard label="Follow-Up Entries" value={stats.followUps} hint="Preserved history" icon={History} accent="blue" />
        <StatCard label="Ready / Partial Dispatch" value={stats.ready} hint="Actionable for dispatch" icon={Truck} accent="gold" />
        <StatCard label="Total Order Value" value={fmtINR(stats.totalVal)} hint="Qty × Rate" icon={CheckCircle2} accent="sage" />
      </section>

      <section className="panel mb-5 grid gap-2.5 p-3.5 sm:grid-cols-2 lg:grid-cols-6 sm:p-4">
        <div className="relative lg:col-span-2">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input type="search" className="inp !h-9 w-full !pl-9 !text-[12px]" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Order no, model no, client, factory…" />
        </div>
        <select className="inp !h-9 !text-[12px]" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
          <option value="All">All 14 statuses</option>
          {ORDER_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <input className="inp !h-9 !text-[12px]" value={factoryFilter} onChange={(e) => setFactoryFilter(e.target.value)} placeholder="Factory name…" />
        <input className="inp !h-9 !text-[12px]" value={clientFilter} onChange={(e) => setClientFilter(e.target.value)} placeholder="Client / party…" />
        <input className="inp !h-9 !text-[12px]" value={employeeFilter} onChange={(e) => setEmployeeFilter(e.target.value)} placeholder="Assigned / placed by…" />
        <div className="flex items-center gap-2 sm:col-span-2 lg:col-span-6">
          <input type="date" className="inp !h-9 !w-auto !text-[12px]" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
          <span className="text-[12px] text-slate-400">to</span>
          <input type="date" className="inp !h-9 !w-auto !text-[12px]" value={toDate} onChange={(e) => setToDate(e.target.value)} />
          {(q || factoryFilter || clientFilter || employeeFilter || statusFilter !== 'All' || fromDate || toDate) && (
            <button type="button" className={btnSmall} onClick={() => { setQ(''); setFactoryFilter(''); setClientFilter(''); setEmployeeFilter(''); setStatusFilter('All'); setFromDate(''); setToDate('') }}>
              <RotateCcw size={12} /> Clear Filters
            </button>
          )}
          {loading && <Loader2 size={14} className="ml-auto animate-spin text-orange-600" />}
        </div>
      </section>

      <section className="panel overflow-hidden">
        {orders.length ? (
          <div className="table-wrapper" tabIndex={0}>
            <table className="tbl min-w-[1460px]">
              <thead>
                <tr>
                  <th>Order No</th>
                  <th>Model</th>
                  <th>Client / Party</th>
                  <th>Factory</th>
                  <th>Placement Date</th>
                  <th>Qty &amp; Unit</th>
                  <th>Rate / Total</th>
                  <th>Dispatched / Rem.</th>
                  <th>Expected Completion</th>
                  <th>Expected Delivery</th>
                  <th>Placed / Assigned</th>
                  <th>Status</th>
                  <th>Follow-Ups</th>
                  <th className="!text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.id}>
                    <td className="font-mono text-[11.5px] font-bold text-slate-900">{o.order_code}</td>
                    <td>
                      <div className="flex items-center gap-2">
                        {o.model_image_url && (
                          <img src={o.model_image_url} alt="" loading="lazy" className="h-10 w-11 rounded bg-slate-50 object-contain ring-1 ring-slate-200" />
                        )}
                        <button type="button" onClick={() => o.model_no && go('model-detail', { modelNo: o.model_no })} className="font-mono text-[12px] font-bold text-orange-700 hover:underline">
                          {o.model_no || '—'}
                        </button>
                      </div>
                    </td>
                    <td className="font-medium text-slate-900">{o.customer || '—'}</td>
                    <td>{o.factory_name || '—'}</td>
                    <td className="whitespace-nowrap font-mono text-[11.5px]">{fmtDate(o.order_date)}</td>
                    <td className="font-mono whitespace-nowrap">{o.required_qty} {o.unit}</td>
                    <td className="whitespace-nowrap">
                      <div className="font-mono text-[11px] text-slate-500">{fmtINR(o.order_rate)}</div>
                      <div className="font-mono text-[12px] font-bold text-slate-900">{fmtINR(o.total_value)}</div>
                    </td>
                    <td className="whitespace-nowrap font-mono text-[11.5px]">
                      <span className="font-semibold text-emerald-700">{o.dispatched_qty}</span> / <span className="font-semibold text-amber-700">{o.remaining_qty}</span> {o.unit}
                    </td>
                    <td className="whitespace-nowrap font-mono text-[11.5px]">{fmtDate(o.expected_completion_date)}</td>
                    <td className="whitespace-nowrap font-mono text-[11.5px]">{fmtDate(o.delivery_date)}</td>
                    <td className="text-[11.5px]">
                      <div className="font-medium text-slate-800">{o.order_placed_by || '—'}</div>
                      <div className="text-slate-500">{o.assigned_employee || 'Unassigned'}</div>
                    </td>
                    <td>
                      <Badge tone={toneForStatus(o.status)} dot>{o.status}</Badge>
                    </td>
                    <td>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedOrder(o)
                          setFuForm(emptyFollowUp(currentUser?.name || ''))
                          setFuDirty(false)
                        }}
                        className={btnSmall}
                      >
                        <MessageSquarePlus size={12} /> {o.follow_up_count} Log{o.follow_up_count === 1 ? '' : 's'}
                      </button>
                    </td>
                    <td className="!text-right">
                      <span className="inline-flex items-center gap-1">
                        <RemarksButton
                          count={remarkCounts[String(o.order_code)] || 0}
                          onClick={() =>
                            setRemarkTarget({
                              entityType: 'order',
                              entityId: o.order_code,
                              entityLabel: `${o.order_code} · ${o.model_no}`,
                              defaultType: 'follow_up',
                              allowedTypes: ['general', 'update', 'follow_up', 'dispatch'],
                              title: `Order Remarks · ${o.order_code}`,
                            })
                          }
                        />
                        {canDispatch && o.remaining_qty > 0 && (
                          <button
                            type="button"
                            className={btnSmall}
                            onClick={() => {
                              setDispatchOrder(o)
                              setDispForm({ qty: '', date: todayISO(), note: '', status: '' })
                            }}
                            title="Client Dispatch"
                          >
                            <Truck size={12} /> Dispatch
                          </button>
                        )}
                        {(canCreate || canFollowUp) && (
                          <button
                            type="button"
                            className={btnSmall}
                            onClick={() => {
                              setOrderForm({ ...emptyOrder(currentUser?.name || ''), ...o })
                              setOrderDirty(false)
                              setOrderModalOpen(true)
                            }}
                          >
                            <Pencil size={12} />
                          </button>
                        )}
                        {canCreate && (
                          <button
                            type="button"
                            className={`${btnSmall} hover:!border-rose-300 hover:!bg-rose-50 hover:!text-rose-700`}
                            onClick={() => setConfirmDelete(o)}
                          >
                            <Trash2 size={12} />
                          </button>
                        )}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            icon={ClipboardList}
            title="No orders match"
            sub="Place a new order or adjust your filters above."
            action={canCreate && <button type="button" className={btnPrimary} onClick={() => { setOrderForm(emptyOrder(currentUser?.name || '')); setOrderModalOpen(true) }}><Plus size={14} /> Place Order</button>}
          />
        )}
      </section>

      {orderModalOpen && (
        <Modal
          wide
          title={orderForm.id ? `Edit Order ${orderForm.order_code}` : 'Place New Order'}
          sub="Select a model by number or AI Image Search to auto-populate details and latest rate."
          onClose={() => setOrderModalOpen(false)}
        >
          <form onSubmit={handleSaveOrder} className="grid gap-3.5 sm:grid-cols-3">
            <Field label="Model Number (Auto-fill & AI Image Search) *" className="sm:col-span-3">
              <ModelSelector
                value={orderForm.model_no}
                onChange={(val) => { setOrderDirty(true); setOrderForm((p) => ({ ...p, model_no: val })) }}
                onSelectContext={(ctx) => {
                  const m = ctx?.model
                  const latestPrice = ctx?.pricing_records?.[0]
                  setOrderDirty(true)
                  if (m) {
                    setOrderForm((p) => ({
                      ...p,
                      model_no: m.modelNo,
                      item: p.item || m.name,
                      order_rate: p.order_rate || latestPrice?.rate || m.cost || 0,
                      factory_name: p.factory_name || latestPrice?.factory_name || m.maker || '',
                    }))
                  }
                }}
              />
            </Field>
            <Field label="Order Number (blank = auto)">
              <input disabled={Boolean(orderForm.id)} className={`${inputCls} font-mono`} value={orderForm.order_code} onChange={(e) => { setOrderDirty(true); setOrderForm({ ...orderForm, order_code: e.target.value }) }} placeholder="Auto OD-…" />
            </Field>
            <Field label="Client / Party Name">
              <input className={inputCls} value={orderForm.customer} onChange={(e) => { setOrderDirty(true); setOrderForm({ ...orderForm, customer: e.target.value }) }} />
            </Field>
            <Field label="Factory Name">
              <input className={inputCls} value={orderForm.factory_name} onChange={(e) => { setOrderDirty(true); setOrderForm({ ...orderForm, factory_name: e.target.value }) }} />
            </Field>
            <Field label="Order Quantity *">
              <input required type="number" min="0.01" step="any" className={`${inputCls} font-mono`} value={orderForm.required_qty} onChange={(e) => { setOrderDirty(true); setOrderForm({ ...orderForm, required_qty: e.target.value }) }} />
            </Field>
            <Field label="Measurement Unit">
              <select className={inputCls} value={orderForm.unit} onChange={(e) => { setOrderDirty(true); setOrderForm({ ...orderForm, unit: e.target.value }) }}>
                {ORDER_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
              </select>
            </Field>
            <Field label="Order Rate (₹)">
              <input type="number" min="0" step="any" className={`${inputCls} font-mono`} value={orderForm.order_rate} onChange={(e) => { setOrderDirty(true); setOrderForm({ ...orderForm, order_rate: e.target.value }) }} />
            </Field>
            <Field label="Order Placement Date">
              <input type="date" className={inputCls} value={orderForm.order_date} onChange={(e) => { setOrderDirty(true); setOrderForm({ ...orderForm, order_date: e.target.value }) }} />
            </Field>
            <Field label="Expected Completion Date">
              <input type="date" className={inputCls} value={orderForm.expected_completion_date} onChange={(e) => { setOrderDirty(true); setOrderForm({ ...orderForm, expected_completion_date: e.target.value }) }} />
            </Field>
            <Field label="Expected Delivery Date">
              <input type="date" className={inputCls} value={orderForm.delivery_date} onChange={(e) => { setOrderDirty(true); setOrderForm({ ...orderForm, delivery_date: e.target.value }) }} />
            </Field>
            <Field label="Order Placed By">
              <input className={inputCls} value={orderForm.order_placed_by} onChange={(e) => { setOrderDirty(true); setOrderForm({ ...orderForm, order_placed_by: e.target.value }) }} />
            </Field>
            <Field label="Assigned Employee">
              <input className={inputCls} value={orderForm.assigned_employee} onChange={(e) => { setOrderDirty(true); setOrderForm({ ...orderForm, assigned_employee: e.target.value }) }} placeholder="e.g. Arshad / Aarti Madam" />
            </Field>
            <Field label="Order Status">
              <select className={inputCls} value={orderForm.status} onChange={(e) => { setOrderDirty(true); setOrderForm({ ...orderForm, status: e.target.value }) }}>
                {ORDER_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </Field>
            <Field label="Remarks" className="sm:col-span-2">
              <input className={inputCls} value={orderForm.notes} onChange={(e) => { setOrderDirty(true); setOrderForm({ ...orderForm, notes: e.target.value }) }} />
            </Field>
            <div className="flex flex-col justify-end rounded-xl border border-orange-200 bg-orange-50 px-3 py-2 text-right">
              <span className="text-[10px] font-bold uppercase tracking-wider text-orange-700">Total Order Value</span>
              <span className="font-mono text-[17px] font-bold text-slate-900">{fmtINR(liveOrderTotal)}</span>
            </div>
            <div className="sm:col-span-3 flex justify-end gap-2 border-t border-slate-200 pt-3">
              <button type="button" className={btnGhost} onClick={() => setOrderModalOpen(false)}>Cancel</button>
              <button type="submit" disabled={saving} className={btnPrimary}>
                {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                {orderForm.id ? 'Update Order' : 'Place Order'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {selectedOrder && (
        <Modal
          wide
          title={`Follow-Ups · ${selectedOrder.order_code} (${selectedOrder.model_no})`}
          sub={`Client: ${selectedOrder.customer || '—'} · Factory: ${selectedOrder.factory_name || '—'} · Status: ${selectedOrder.status}`}
          onClose={() => setSelectedOrder(null)}
        >
          <div className="space-y-5">
            {canFollowUp && (
              <form onSubmit={handleSaveFollowUp} className="grid gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-2">
                <div className="sm:col-span-2 flex items-center justify-between">
                  <span className="text-[13px] font-bold text-slate-900">
                    {fuForm.id ? 'Edit Follow-Up Entry' : 'Add New Follow-Up Entry'}
                  </span>
                  {fuForm.id && (
                    <button type="button" className={btnSmall} onClick={() => { setFuForm(emptyFollowUp(currentUser?.name || '')); setFuDirty(false) }}>
                      Cancel Edit
                    </button>
                  )}
                </div>
                <Field label="Follow-up Date">
                  <input type="date" className={inputCls} value={fuForm.follow_up_date} onChange={(e) => { setFuDirty(true); setFuForm({ ...fuForm, follow_up_date: e.target.value }) }} />
                </Field>
                <Field label="Employee Name">
                  <input className={inputCls} value={fuForm.employee_name} onChange={(e) => { setFuDirty(true); setFuForm({ ...fuForm, employee_name: e.target.value }) }} />
                </Field>
                <Field label="Factory / Party Contact">
                  <input className={inputCls} value={fuForm.contact} onChange={(e) => { setFuDirty(true); setFuForm({ ...fuForm, contact: e.target.value }) }} />
                </Field>
                <Field label="Next Follow-up Date">
                  <input type="date" className={inputCls} value={fuForm.next_follow_up_date} onChange={(e) => { setFuDirty(true); setFuForm({ ...fuForm, next_follow_up_date: e.target.value }) }} />
                </Field>
                <Field label="Current Progress">
                  <input className={inputCls} value={fuForm.current_progress} onChange={(e) => { setFuDirty(true); setFuForm({ ...fuForm, current_progress: e.target.value }) }} placeholder="e.g. 60% embroidery done" />
                </Field>
                <Field label="Pending Work">
                  <input className={inputCls} value={fuForm.pending_work} onChange={(e) => { setFuDirty(true); setFuForm({ ...fuForm, pending_work: e.target.value }) }} placeholder="e.g. Finishing & QC" />
                </Field>
                <Field label="Follow-up Details" className="sm:col-span-2">
                  <textarea rows={2} className={inputCls} value={fuForm.details} onChange={(e) => { setFuDirty(true); setFuForm({ ...fuForm, details: e.target.value }) }} />
                </Field>
                <Field label="Update Order Status (optional)">
                  <select className={inputCls} value={fuForm.status} onChange={(e) => { setFuDirty(true); setFuForm({ ...fuForm, status: e.target.value }) }}>
                    <option value="">Keep current ({selectedOrder.status})</option>
                    {ORDER_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
                  </select>
                </Field>
                <Field label="Remarks">
                  <input className={inputCls} value={fuForm.remarks} onChange={(e) => { setFuDirty(true); setFuForm({ ...fuForm, remarks: e.target.value }) }} />
                </Field>
                <div className="sm:col-span-2 flex justify-end">
                  <button type="submit" disabled={saving} className={btnPrimary}>
                    {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                    {fuForm.id ? 'Update Entry' : 'Add Follow-Up Entry'}
                  </button>
                </div>
              </form>
            )}

            <div className="space-y-2.5">
              <h3 className="text-[12px] font-bold uppercase tracking-wider text-slate-600">
                Follow-Up History ({selectedOrder.follow_ups?.length || 0})
              </h3>
              {(selectedOrder.follow_ups || []).length ? (
                <ol className="max-h-72 space-y-2.5 overflow-y-auto border-l-2 border-slate-200 pl-4">
                  {selectedOrder.follow_ups.map((fu) => (
                    <li key={fu.id} className="relative rounded-xl border border-slate-200 bg-white p-3 text-[12px]">
                      <span className="absolute -left-[21px] top-4 h-2.5 w-2.5 rounded-full bg-orange-500" />
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-semibold text-slate-900">
                          {fmtDate(fu.follow_up_date)} · {fu.employee_name}
                          {fu.contact ? <span className="font-normal text-slate-500"> ({fu.contact})</span> : null}
                        </div>
                        <div className="flex items-center gap-1.5">
                          {fu.next_follow_up_date && <Badge tone="gold">Next: {fmtDate(fu.next_follow_up_date)}</Badge>}
                          <RemarksButton
                            count={fu.remarks ? 1 : 0}
                            label="Remarks"
                            onClick={() =>
                              setRemarkTarget({
                                entityType: 'order_follow_up',
                                entityId: fu.id,
                                entityLabel: `${selectedOrder.order_code} follow-up`,
                                defaultType: 'follow_up',
                                title: `Follow-up Remarks · ${fmtDate(fu.follow_up_date)}`,
                              })
                            }
                          />
                          {canFollowUp && (
                            <button type="button" className={btnSmall} onClick={() => { setFuForm({ ...fu, status: '' }); setFuDirty(false) }}>
                              <Pencil size={11} />
                            </button>
                          )}
                          {canCreate && (
                            <button type="button" className={btnSmall} onClick={async () => { await apiDeleteFollowUp(fu.id); await loadData() }}>
                              <Trash2 size={11} />
                            </button>
                          )}
                        </div>
                      </div>
                      {fu.details && <p className="mt-1 text-slate-700">{fu.details}</p>}
                      <div className="mt-1.5 flex flex-wrap gap-3 text-[11px] text-slate-500">
                        {fu.current_progress && <span>Progress: <strong className="text-slate-800">{fu.current_progress}</strong></span>}
                        {fu.pending_work && <span>Pending: <strong className="text-amber-700">{fu.pending_work}</strong></span>}
                        {fu.remarks && <span>Remarks: {fu.remarks}</span>}
                      </div>
                    </li>
                  ))}
                </ol>
              ) : (
                <p className="text-[12px] text-slate-500">No follow-up entries recorded yet.</p>
              )}
            </div>
          </div>
        </Modal>
      )}

      {dispatchOrder && (
        <Modal
          title={`Client Dispatch · ${dispatchOrder.order_code}`}
          sub={`Model ${dispatchOrder.model_no} · Remaining: ${dispatchOrder.remaining_qty} ${dispatchOrder.unit}`}
          onClose={() => setDispatchOrder(null)}
        >
          <form onSubmit={handleDispatch} className="grid gap-3.5 sm:grid-cols-2">
            <Field label={`Dispatched Qty (${dispatchOrder.unit}) *`}>
              <input required type="number" min="0.01" max={dispatchOrder.remaining_qty} step="any" className={`${inputCls} font-mono`} value={dispForm.qty} onChange={(e) => setDispForm({ ...dispForm, qty: e.target.value })} />
            </Field>
            <Field label="Dispatch Date *">
              <input required type="date" className={inputCls} value={dispForm.date} onChange={(e) => setDispForm({ ...dispForm, date: e.target.value })} />
            </Field>
            <Field label="Update Order Status" className="sm:col-span-2">
              <select className={inputCls} value={dispForm.status} onChange={(e) => setDispForm({ ...dispForm, status: e.target.value })}>
                <option value="">Auto (Partially Dispatched / Dispatched to Client)</option>
                {ORDER_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </Field>
            <Field label="Dispatch Remarks" className="sm:col-span-2">
              <input className={inputCls} value={dispForm.note} onChange={(e) => setDispForm({ ...dispForm, note: e.target.value })} placeholder="Courier, carton count, LR number…" />
            </Field>
            <div className="sm:col-span-2 flex justify-end gap-2">
              <button type="button" className={btnGhost} onClick={() => setDispatchOrder(null)}>Cancel</button>
              <button type="submit" disabled={saving} className={btnPrimary}>Record Dispatch</button>
            </div>
          </form>
        </Modal>
      )}

      <RemarksModal
        open={Boolean(remarkTarget)}
        onClose={() => {
          const prev = remarkTarget
          setRemarkTarget(null)
          if (prev?.entityType === 'order' && prev.entityId) {
            apiFetchRemarksBatch('order', [prev.entityId]).then((b) => setRemarkCounts((p) => ({ ...p, ...(b.counts || {}) }))).catch(() => {})
          }
        }}
        entityType={remarkTarget?.entityType}
        entityId={remarkTarget?.entityId}
        entityLabel={remarkTarget?.entityLabel}
        defaultType={remarkTarget?.defaultType || 'general'}
        allowedTypes={remarkTarget?.allowedTypes || null}
        title={remarkTarget?.title}
      />

      {confirmDelete && (
        <ConfirmDialog
          title={`Move order ${confirmDelete.order_code} to Recycle Bin?`}
          message={`Move ${confirmDelete.order_code} (${confirmDelete.model_no}) and its follow-up logs to Recently Deleted? You can restore them within 30 days.`}
          confirmLabel="Move to Recycle Bin"
          onConfirm={async () => {
            await apiDeleteOrder(confirmDelete.order_code)
            setConfirmDelete(null)
            await Promise.all([loadData(), refreshOrders()])
            showToast('Order moved to Recently Deleted (Recycle Bin)')
          }}
          onClose={() => setConfirmDelete(null)}
        />
      )}
    </>
  )
}
