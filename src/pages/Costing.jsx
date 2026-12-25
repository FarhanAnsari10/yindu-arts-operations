import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  Calculator,
  Check,
  Clock,
  Download,
  FileSpreadsheet,
  FolderTree,
  Layers,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import { apiDownloadCostingsExport, apiFetchRemarksBatch, apiFetchWorkCategories, apiGetModelContext } from '../lib/api.js'
import { exportRowsToExcel } from '../lib/excel.js'
import { useUnsavedChanges } from '../lib/navigation.jsx'
import { fmtDate, useStore } from '../lib/store.jsx'
import { ModelSelector } from '../components/ModelPicker.jsx'
import { RemarksButton, RemarksModal } from '../components/RemarksPanel.jsx'
import {
  WorkCategoryCostingEditor,
  WorkCategoryManagerModal,
  computeWorkItemTotals,
  fmtMoney,
} from '../components/WorkCategoryCosting.jsx'
import { Badge, ConfirmDialog, EmptyState, Field, PageHeader, StatCard, btnGhost, btnPrimary, btnSmall, inputCls } from '../components/ui.jsx'

const METHODS = [
  { id: 'per_hour', label: 'Per-Hour Costing', hint: '((Hours × 60) + Minutes) / 60 × Hourly Rate' },
  { id: 'per_minute', label: 'Per-Minute Costing', hint: 'Total minutes × per-minute or hourly rate' },
  { id: 'per_piece', label: 'Per-Piece Costing', hint: 'Quantity × piece rate + material & charges' },
  { id: 'quantity_based', label: 'Quantity-Based Costing', hint: 'Batch qty pricing with material & adjustments' },
  { id: 'material_based', label: 'Material-Based Costing', hint: 'Material cost + additional charges + optional labour' },
  { id: 'labour_based', label: 'Labour-Based Costing', hint: 'Karigar hours & minutes × hourly rate' },
  { id: 'hourly_labour', label: 'Hourly Labour Charges', hint: 'Dedicated artisan hourly/minute labour charges' },
  { id: 'hybrid', label: 'Combined / All Inputs', hint: 'Time + Piece + Work Categories + Custom Charges' },
]

function emptyForm(userName = '', modelNo = '') {
  return {
    id: null,
    costing_code: '',
    version: null,
    model_no: modelNo || '',
    order_code: '',
    title: '',
    status: 'Estimated',
    method: 'per_hour',
    quantity: 1,
    rate_per_piece: 0,
    hours: 0,
    minutes: 0,
    hourly_rate: 0,
    per_minute_rate: 0,
    labour_hours: 0,
    labour_minutes: 0,
    labour_hourly_rate: 0,
    material_cost: 0,
    additional_labour_cost: 0,
    additional_charges: 0,
    operational_cost: 0,
    custom_charges: [],
    work_items: [],
    adjustment_amount: 0,
    costing_by: userName || '',
    notes: '',
    sync_to_model: false,
    sync_work_categories_to_model: true,
  }
}

export default function Costing({ go, initialModelNo = '' }) {
  const { db, backend, costings, materials, currentUser, saveCosting, deleteCosting, refreshCostings, can, showToast } = useStore()
  const [form, setForm] = useState(() => emptyForm(currentUser?.name || '', initialModelNo))
  const [dirty, setDirty] = useState(false)
  const [modelCtx, setModelCtx] = useState(null)
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(null)
  const [catTree, setCatTree] = useState([])
  const [catManagerOpen, setCatManagerOpen] = useState(false)
  const [historyTab, setHistoryTab] = useState('records') // records | grouped
  const [remarkTarget, setRemarkTarget] = useState(null)
  const [remarkCounts, setRemarkCounts] = useState({})

  // Historical filters
  const [q, setQ] = useState('')
  const [statusFilter, setStatusFilter] = useState('All')
  const [methodFilter, setMethodFilter] = useState('All')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')

  const canWrite = can('catalogue:write')
  const canDelete = can('orders:write')
  const isOnline = backend?.status === 'online'

  useUnsavedChanges(dirty, 'Costing Calculator')

  const updateForm = (updater) => {
    setDirty(true)
    setForm((prev) => (typeof updater === 'function' ? updater(prev) : { ...prev, ...updater }))
  }

  const loadCategories = useCallback(async () => {
    if (!isOnline) return
    try {
      const res = await apiFetchWorkCategories(true)
      setCatTree(res.tree || [])
    } catch { /* ignore */ }
  }, [isOnline])

  useEffect(() => {
    refreshCostings()
    loadCategories()
  }, [refreshCostings, loadCategories])

  const loadRemarkCounts = useCallback(async () => {
    if (!isOnline || !costings.length) return
    try {
      const res = await apiFetchRemarksBatch('costing', costings.map((c) => c.id))
      setRemarkCounts(res.counts || {})
    } catch { /* ignore */ }
  }, [isOnline, costings])

  useEffect(() => {
    loadRemarkCounts()
  }, [loadRemarkCounts])

  const applyContextToForm = useCallback((ctx, autoFillFields = true) => {
    setModelCtx(ctx || null)
    if (!ctx?.model) return
    const m = ctx.model
    const latest = ctx.latest_costing
    const firstOrder = ctx.orders?.[0]
    const bomMatSum = (ctx.material_requirements || []).reduce((sum, r) => {
      const mat = materials.find((x) => x.id === r.material_id || x.name.toLowerCase() === String(r.material_name || '').toLowerCase())
      return sum + Number(r.required_qty || 0) * Number(mat?.unit_cost || 0)
    }, 0)

    const ctxWorkItems = (ctx.work_categories || []).map((wc, i) => ({
      ...wc,
      _key: `ctx-wc-${wc.id || i}`,
    }))

    setForm((prev) => {
      if (!autoFillFields) return { ...prev, model_no: m.modelNo }
      return {
        ...prev,
        model_no: m.modelNo,
        title: prev.title || `${m.modelNo} · ${m.name}`,
        order_code: prev.order_code || firstOrder?.order_code || '',
        quantity: prev.id ? prev.quantity : Number(firstOrder?.required_qty || latest?.quantity || 1),
        rate_per_piece: prev.rate_per_piece || Number(latest?.rate_per_piece || m.cost || 0),
        hours: prev.hours || Number(latest?.hours || 0),
        minutes: prev.minutes || Number(latest?.minutes || 0),
        hourly_rate: prev.hourly_rate || Number(latest?.hourly_rate || 0),
        material_cost: prev.material_cost || Number(latest?.material_cost || (bomMatSum > 0 ? Math.round(bomMatSum * 100) / 100 : 0)),
        additional_charges: prev.additional_charges || Number(latest?.additional_charges || 0),
        additional_labour_cost: prev.additional_labour_cost || Number(latest?.additional_labour_cost || 0),
        operational_cost: prev.operational_cost || Number(latest?.operational_cost || 0),
        work_items: prev.work_items.length ? prev.work_items : ctxWorkItems,
      }
    })
  }, [materials])

  useEffect(() => {
    if (!initialModelNo) return
    setForm((prev) => ({ ...prev, model_no: initialModelNo }))
    apiGetModelContext(initialModelNo)
      .then((ctx) => applyContextToForm(ctx, true))
      .catch(() => {})
  }, [initialModelNo]) // eslint-disable-line react-hooks/exhaustive-deps

  // Live automatic calculation using exact required formula:
  // Labour Cost = ((Hours * 60) + Minutes) / 60 * Hourly Rate
  // Total Cost = Labour Cost + Material Cost + Additional Charges
  const liveCalc = useMemo(() => {
    const qty = Math.max(0, Number(form.quantity) || 0)
    const hours = Math.max(0, Number(form.hours) || 0)
    const minutes = Math.max(0, Number(form.minutes) || 0)
    const hourlyRate = Math.max(0, Number(form.hourly_rate) || 0)
    const perMinuteRate = Math.max(0, Number(form.per_minute_rate) || 0)

    const totalMinutes = (hours * 60) + minutes
    const timeLabourCost =
      hourlyRate > 0
        ? (totalMinutes / 60) * hourlyRate
        : perMinuteRate > 0
          ? totalMinutes * perMinuteRate
          : 0

    const lHours = Math.max(0, Number(form.labour_hours) || 0)
    const lMins = Math.max(0, Number(form.labour_minutes) || 0)
    const lRate = Math.max(0, Number(form.labour_hourly_rate) || 0)
    const karigarTotalMinutes = (lHours * 60) + lMins
    const karigarLabourCost = (karigarTotalMinutes / 60) * lRate

    const pieceTotal = qty * Math.max(0, Number(form.rate_per_piece) || 0)
    const matCost = Math.max(0, Number(form.material_cost) || 0)
    const addLabour = Math.max(0, Number(form.additional_labour_cost) || 0)
    const addCharges = Math.max(0, Number(form.additional_charges) || 0)
    const opCost = Math.max(0, Number(form.operational_cost) || 0)
    const customTotal = (form.custom_charges || []).reduce((s, c) => s + (Number(c.amount) || 0), 0)

    const wiTotals = (form.work_items || []).reduce(
      (acc, wi) => {
        const c = computeWorkItemTotals(wi)
        acc.labour += c.labourCost
        acc.material += c.materialCost
        acc.additional += c.additionalCharges
        acc.total += c.totalCost
        return acc
      },
      { labour: 0, material: 0, additional: 0, total: 0 },
    )

    const adj = Number(form.adjustment_amount) || 0
    const subtotalCost = Math.round((pieceTotal + timeLabourCost + karigarLabourCost + matCost + addLabour + addCharges + opCost + customTotal + wiTotals.total) * 100) / 100
    const totalCost = Math.round((subtotalCost + adj) * 100) / 100
    const denom = qty > 0 ? qty : 1
    const costPerPiece = Math.round((totalCost / denom) * 100) / 100

    return {
      totalMinutes,
      timeLabourCost: Math.round(timeLabourCost * 100) / 100,
      karigarLabourCost: Math.round(karigarLabourCost * 100) / 100,
      pieceTotal: Math.round(pieceTotal * 100) / 100,
      matCost: Math.round(matCost * 100) / 100,
      addTotal: Math.round((addCharges + opCost + customTotal + addLabour) * 100) / 100,
      customTotal: Math.round(customTotal * 100) / 100,
      wiTotals,
      subtotalCost,
      totalCost,
      costPerPiece,
    }
  }, [form])

  const filteredHistory = useMemo(() => {
    const cleanQ = q.trim().toLowerCase()
    return costings.filter((c) => {
      if (statusFilter !== 'All' && c.status !== statusFilter) return false
      if (methodFilter !== 'All' && c.method !== methodFilter) return false
      const dt = (c.updated_at || c.created_at || '').slice(0, 10)
      if (fromDate && (!dt || dt < fromDate)) return false
      if (toDate && (!dt || dt > toDate)) return false
      const wiText = (c.work_items || []).map((w) => `${w.main_category} ${w.subcategory} ${w.work_type}`).join(' ')
      if (cleanQ && !`${c.costing_code} ${c.model_no} ${c.order_code} ${c.title} ${c.costing_by} ${c.notes} ${wiText}`.toLowerCase().includes(cleanQ)) {
        return false
      }
      return true
    })
  }, [costings, q, statusFilter, methodFilter, fromDate, toDate])

  const groupedByModel = useMemo(() => {
    const map = new Map()
    for (const c of filteredHistory) {
      const key = c.model_no || 'UNASSIGNED'
      if (!map.has(key)) {
        map.set(key, { model_no: c.model_no || 'Unassigned', entries: [], subtotal: 0, grandTotal: 0, confirmed: 0, estimated: 0 })
      }
      const g = map.get(key)
      g.entries.push(c)
      g.subtotal += Number(c.subtotal_cost ?? c.total_cost ?? 0)
      g.grandTotal += Number(c.total_cost ?? 0)
      if (c.status === 'Confirmed') g.confirmed += 1
      else g.estimated += 1
    }
    return [...map.values()]
  }, [filteredHistory])

  const summary = useMemo(() => {
    const confirmed = costings.filter((c) => c.status === 'Confirmed')
    const estimated = costings.filter((c) => c.status === 'Estimated')
    const avgPerPc = costings.length ? Math.round((costings.reduce((s, c) => s + Number(c.cost_per_piece || 0), 0) / costings.length) * 100) / 100 : 0
    return { total: costings.length, confirmed: confirmed.length, estimated: estimated.length, avgPerPc }
  }, [costings])

  const handleSave = async (e) => {
    e.preventDefault()
    if (!canWrite) return
    setSaving(true)
    try {
      const payload = {
        ...form,
        expected_version: form.id && form.version ? form.version : undefined,
        quantity: Number(form.quantity || 1),
        rate_per_piece: Number(form.rate_per_piece || 0),
        hours: Number(form.hours || 0),
        minutes: Number(form.minutes || 0),
        hourly_rate: Number(form.hourly_rate || 0),
        per_minute_rate: Number(form.per_minute_rate || 0),
        labour_hours: Number(form.labour_hours || 0),
        labour_minutes: Number(form.labour_minutes || 0),
        labour_hourly_rate: Number(form.labour_hourly_rate || 0),
        material_cost: Number(form.material_cost || 0),
        additional_labour_cost: Number(form.additional_labour_cost || 0),
        additional_charges: Number(form.additional_charges || 0),
        operational_cost: Number(form.operational_cost || 0),
        adjustment_amount: Number(form.adjustment_amount || 0),
        custom_charges: (form.custom_charges || []).map((c) => ({ label: c.label || 'Custom Charge', amount: Number(c.amount || 0) })),
        work_items: (form.work_items || []).map(({ _key, ...rest }) => ({
          ...rest,
          hours: Number(rest.hours || 0),
          minutes: Number(rest.minutes || 0),
          hourly_rate: Number(rest.hourly_rate || 0),
          per_minute_rate: Number(rest.per_minute_rate || 0),
          quantity: Number(rest.quantity || 1),
          rate_per_piece: Number(rest.rate_per_piece || 0),
          material_cost: Number(rest.material_cost || 0),
          additional_charges: Number(rest.additional_charges || 0),
        })),
      }
      const saved = await saveCosting(payload, form.id)
      setForm({
        ...emptyForm(currentUser?.name || '', ''),
        ...saved,
        custom_charges: saved.custom_charges || [],
        work_items: (saved.work_items || []).map((w, i) => ({ ...w, _key: `saved-${w.id || i}` })),
        sync_to_model: false,
      })
      setDirty(false)
    } catch (err) {
      showToast(err?.message || 'Could not save costing sheet.')
    } finally {
      setSaving(false)
    }
  }

  const loadIntoCalculator = (c) => {
    setForm({
      ...emptyForm(currentUser?.name || '', ''),
      ...c,
      custom_charges: Array.isArray(c.custom_charges) ? c.custom_charges : [],
      work_items: Array.isArray(c.work_items) ? c.work_items.map((w, i) => ({ ...w, _key: `loaded-${w.id || i}` })) : [],
      sync_to_model: false,
      sync_work_categories_to_model: false,
    })
    setDirty(false)
    if (c.model_no) {
      apiGetModelContext(c.model_no).then(setModelCtx).catch(() => {})
    }
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const addCustomRow = () => {
    updateForm((prev) => ({
      ...prev,
      custom_charges: [...(prev.custom_charges || []), { label: '', amount: 0 }],
    }))
  }

  const exportCostings = async () => {
    try {
      if (isOnline) {
        await apiDownloadCostingsExport({
          q: q.trim() || undefined,
          status: statusFilter !== 'All' ? statusFilter : undefined,
          method: methodFilter !== 'All' ? methodFilter : undefined,
          from: fromDate || undefined,
          to: toDate || undefined,
          includeImages: true,
        })
        showToast('Exported Costing History with embedded images')
        return
      }
      exportRowsToExcel(
        filteredHistory.map((c) => ({
          Code: c.costing_code,
          'Model No': c.model_no,
          Order: c.order_code,
          Title: c.title,
          Method: c.method,
          Status: c.status,
          Hours: c.hours,
          Minutes: c.minutes || 0,
          'Hourly Rate': c.hourly_rate,
          'Labour Cost': c.labour_cost || 0,
          'Material Cost': c.material_cost,
          'Add. Charges': c.additional_charges || 0,
          'Work Items': (c.work_items || []).map((w) => `${w.work_type || w.subcategory}: ₹${w.total_cost}`).join('; '),
          Qty: c.quantity,
          'Rate / Pc': c.rate_per_piece,
          'Total Cost': c.total_cost,
          'Cost / Piece': c.cost_per_piece,
          'Costing By': c.costing_by,
          Remarks: c.notes || '',
          Updated: (c.updated_at || '').slice(0, 10),
        })),
        'Costings',
        'yindu-costing-history.xlsx',
      )
    } catch (err) {
      showToast(err?.message || 'Could not export costings.')
    }
  }

  const activeModel = modelCtx?.model || db.models.find((m) => m.modelNo === form.model_no)

  return (
    <>
      <PageHeader
        eyebrow="Time-Based Costing · Embroidery Categories"
        title="Advanced Costing Calculator"
        sub="Automatic time-based labour formula: ((Hours × 60) + Minutes) / 60 × Hourly Rate + Material Cost + Additional Charges. Supports hierarchical embroidery work categories and multiple costing entries per model."
        actions={
          <>
            <button type="button" className={btnGhost} onClick={() => setCatManagerOpen(true)}>
              <FolderTree size={14} /> Work Categories
            </button>
            <button type="button" className={btnGhost} disabled={!filteredHistory.length} onClick={exportCostings}>
              <Download size={14} /> Export History
            </button>
            {form.id && (
              <button
                type="button"
                className={btnPrimary}
                onClick={() => {
                  setForm(emptyForm(currentUser?.name || '', ''))
                  setModelCtx(null)
                  setDirty(false)
                }}
              >
                <Plus size={14} /> New Calculation
              </button>
            )}
          </>
        }
      />

      <section className="mb-6 grid grid-cols-1 gap-3.5 min-[360px]:grid-cols-2 xl:grid-cols-4 xl:gap-4">
        <StatCard label="Costing Entries" value={summary.total} hint="Saved in database" icon={FileSpreadsheet} accent="clay" index={1} />
        <StatCard label="Confirmed Costings" value={summary.confirmed} hint="Finalized production rates" icon={Check} accent="sage" index={2} onClick={() => setStatusFilter('Confirmed')} />
        <StatCard label="Estimated Costings" value={summary.estimated} hint="Pending final confirmation" icon={Calculator} accent="gold" index={3} onClick={() => setStatusFilter('Estimated')} />
        <StatCard label="Avg. Cost / Piece" value={fmtMoney(summary.avgPerPc)} hint="Across recorded entries" icon={Layers} accent="blue" index={4} />
      </section>

      <form onSubmit={handleSave} className="mb-6 grid items-start gap-5 xl:grid-cols-[1.68fr_1fr]">
        <section className="panel space-y-5 p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-[20px] text-slate-900">
                  {form.id ? `Editing ${form.costing_code}` : 'Time-Based Costing Calculator'}
                </h2>
                <Badge tone={form.status === 'Confirmed' ? 'sage' : 'gold'} dot>
                  {form.status}
                </Badge>
                {dirty && <Badge tone="clay">Unsaved changes</Badge>}
              </div>
              <p className="mt-0.5 text-[12px] text-slate-500">
                Select a model by number or AI Image Search to auto-fill photos, work categories, materials, and orders.
              </p>
            </div>
            {form.id && (
              <button
                type="button"
                className={btnSmall}
                onClick={() => {
                  setForm(emptyForm(currentUser?.name || '', ''))
                  setModelCtx(null)
                  setDirty(false)
                }}
              >
                <RotateCcw size={12} /> Clear / New
              </button>
            )}
          </div>

          <div className="grid gap-3.5 sm:grid-cols-2">
            <Field label="Model selection (Auto-fill & AI Image Search)" className="sm:col-span-2">
              <ModelSelector
                value={form.model_no}
                onChange={(val) => updateForm((p) => ({ ...p, model_no: val }))}
                onSelectContext={(ctx) => {
                  setDirty(true)
                  applyContextToForm(ctx, true)
                }}
                placeholder="Type model no, name, or click AI Photo…"
              />
            </Field>

            {activeModel && (
              <div className="sm:col-span-2 flex flex-wrap items-center gap-3 rounded-2xl border border-orange-200/80 bg-orange-50/50 p-3">
                <img
                  src={activeModel.thumbPhotos?.[0] || activeModel.photos?.[0]}
                  alt={activeModel.name}
                  className="h-14 w-16 rounded-xl bg-white object-contain p-0.5 ring-1 ring-slate-200"
                />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-[12px] font-bold text-orange-700">{activeModel.modelNo}</span>
                    <span className="text-[13px] font-semibold text-slate-900">{activeModel.name}</span>
                  </div>
                  <div className="mt-0.5 text-[11.5px] text-slate-600">
                    {activeModel.category} · Maker: {activeModel.maker || '—'} · Unit Cost: {fmtMoney(activeModel.cost)}
                    {modelCtx?.orders?.length ? ` · ${modelCtx.orders.length} order(s)` : ''}
                    {modelCtx?.material_requirements?.length ? ` · ${modelCtx.material_requirements.length} BOM item(s)` : ''}
                  </div>
                </div>
                <button type="button" className={btnSmall} onClick={() => go('model-detail', { modelNo: activeModel.modelNo, model: activeModel })}>
                  Inspect Model →
                </button>
              </div>
            )}

            <Field label="Costing Title">
              <input
                className={inputCls}
                value={form.title}
                onChange={(e) => updateForm({ title: e.target.value })}
                placeholder="e.g. 3D Floral Organza Appliqué Costing"
              />
            </Field>
            <Field label="Link Order (optional)">
              <select
                className={inputCls}
                value={form.order_code}
                onChange={(e) => {
                  const oc = e.target.value
                  const matched = db.orders.find((o) => o.id === oc || o.orderCode === oc)
                  updateForm((p) => ({
                    ...p,
                    order_code: oc,
                    quantity: matched?.requiredQty ? Number(matched.requiredQty) : p.quantity,
                    model_no: p.model_no || matched?.modelNo || '',
                  }))
                }}
              >
                <option value="">No specific order</option>
                {db.orders.map((o) => (
                  <option key={o.id} value={o.orderCode || o.id}>
                    {o.id} · {o.modelNo} · {o.customer || o.item} ({o.requiredQty} pcs)
                  </option>
                ))}
              </select>
            </Field>
          </div>

          <div className="border-t border-slate-100 pt-4">
            <span className="lbl">Costing Method</span>
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
              {METHODS.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => updateForm({ method: m.id })}
                  className={`rounded-xl border p-2.5 text-left transition ${
                    form.method === m.id
                      ? 'border-orange-500 bg-orange-50/70 ring-2 ring-orange-500/15'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="text-[11.5px] font-bold text-slate-900">{m.label}</div>
                  <div className="mt-0.5 text-[10px] leading-snug text-slate-500">{m.hint}</div>
                </button>
              ))}
            </div>
          </div>

          {/* Primary Time-Based Calculation Panel */}
          <div className="rounded-2xl border border-orange-200/80 bg-gradient-to-br from-orange-50/60 via-white to-amber-50/40 p-4 space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Clock size={15} className="text-orange-600" />
                <span className="text-[12.5px] font-bold text-slate-900">Time-Based Automatic Labour Calculation</span>
              </div>
              <span className="rounded-lg bg-white px-2.5 py-1 font-mono text-[10.5px] font-semibold text-orange-700 ring-1 ring-orange-200">
                Labour = ((Hrs × 60) + Min) ÷ 60 × Rate
              </span>
            </div>

            <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
              <Field label="Hours">
                <input
                  type="number"
                  min="0"
                  step="any"
                  className={`${inputCls} !bg-white font-mono`}
                  value={form.hours}
                  onChange={(e) => updateForm({ hours: e.target.value })}
                  placeholder="0"
                />
              </Field>
              <Field label="Minutes">
                <input
                  type="number"
                  min="0"
                  step="any"
                  className={`${inputCls} !bg-white font-mono`}
                  value={form.minutes}
                  onChange={(e) => updateForm({ minutes: e.target.value })}
                  placeholder="0"
                />
              </Field>
              <Field label="Hourly Rate (₹/hr)">
                <input
                  type="number"
                  min="0"
                  step="any"
                  className={`${inputCls} !bg-white font-mono`}
                  value={form.hourly_rate}
                  onChange={(e) => updateForm({ hourly_rate: e.target.value })}
                  placeholder="0"
                />
              </Field>
              <Field label="Material Cost (₹)">
                <input
                  type="number"
                  min="0"
                  step="any"
                  className={`${inputCls} !bg-white font-mono`}
                  value={form.material_cost}
                  onChange={(e) => updateForm({ material_cost: e.target.value })}
                  placeholder="0"
                />
              </Field>
              <Field label="Additional Charges (₹)" className="col-span-2 sm:col-span-1">
                <input
                  type="number"
                  min="0"
                  step="any"
                  className={`${inputCls} !bg-white font-mono`}
                  value={form.additional_charges}
                  onChange={(e) => updateForm({ additional_charges: e.target.value })}
                  placeholder="0"
                />
              </Field>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-orange-200/70 bg-white px-3.5 py-2 text-[12px]">
              <span className="font-mono text-slate-600">
                (({Number(form.hours) || 0} × 60) + {Number(form.minutes) || 0}) ÷ 60 × {fmtMoney(form.hourly_rate)} ={' '}
                <strong className="text-slate-900">{fmtMoney(liveCalc.timeLabourCost)}</strong>
                <span className="mx-1.5 text-slate-300">|</span>
                Material: <strong className="text-slate-900">{fmtMoney(form.material_cost)}</strong>
              </span>
              <span className="font-mono text-[13px] font-bold text-orange-700">
                Labour + Material + Add.: {fmtMoney(liveCalc.timeLabourCost + liveCalc.matCost + Number(form.additional_charges || 0))}
              </span>
            </div>
          </div>

          {/* Quantity / Per-Piece / Per-Minute / Additional Karigar Inputs */}
          <div className="grid gap-3.5 sm:grid-cols-3">
            <Field label="Quantity (Pieces) *">
              <input
                type="number"
                min="0"
                step="any"
                required
                className={`${inputCls} font-mono`}
                value={form.quantity}
                onChange={(e) => updateForm({ quantity: e.target.value })}
              />
            </Field>
            <Field label="Per-Piece Rate (₹)">
              <input
                type="number"
                min="0"
                step="any"
                className={`${inputCls} font-mono`}
                value={form.rate_per_piece}
                onChange={(e) => updateForm({ rate_per_piece: e.target.value })}
              />
            </Field>
            <Field label="Per-Minute Rate (₹/min, optional)">
              <input
                type="number"
                min="0"
                step="any"
                className={`${inputCls} font-mono`}
                value={form.per_minute_rate}
                onChange={(e) => updateForm({ per_minute_rate: e.target.value })}
              />
            </Field>
            <Field label="Extra Karigar Hours">
              <input
                type="number"
                min="0"
                step="any"
                className={`${inputCls} font-mono`}
                value={form.labour_hours}
                onChange={(e) => updateForm({ labour_hours: e.target.value })}
              />
            </Field>
            <Field label="Extra Karigar Minutes">
              <input
                type="number"
                min="0"
                step="any"
                className={`${inputCls} font-mono`}
                value={form.labour_minutes}
                onChange={(e) => updateForm({ labour_minutes: e.target.value })}
              />
            </Field>
            <Field label="Extra Karigar Rate (₹/hr)">
              <input
                type="number"
                min="0"
                step="any"
                className={`${inputCls} font-mono`}
                value={form.labour_hourly_rate}
                onChange={(e) => updateForm({ labour_hourly_rate: e.target.value })}
              />
            </Field>
            <Field label="Additional Labour (₹)">
              <input
                type="number"
                min="0"
                step="any"
                className={`${inputCls} font-mono`}
                value={form.additional_labour_cost}
                onChange={(e) => updateForm({ additional_labour_cost: e.target.value })}
              />
            </Field>
            <Field label="Operational Cost (₹)">
              <input
                type="number"
                min="0"
                step="any"
                className={`${inputCls} font-mono`}
                value={form.operational_cost}
                onChange={(e) => updateForm({ operational_cost: e.target.value })}
              />
            </Field>
            <Field label="Adjustments (+/- ₹)">
              <input
                type="number"
                step="any"
                className={`${inputCls} font-mono`}
                value={form.adjustment_amount}
                onChange={(e) => updateForm({ adjustment_amount: e.target.value })}
              />
            </Field>
          </div>

          {/* Hierarchical Embroidery & Work Categories Breakdown */}
          <div className="border-t border-slate-100 pt-4">
            <WorkCategoryCostingEditor
              items={form.work_items}
              onChange={(items) => updateForm({ work_items: items })}
              tree={catTree}
              readOnly={!canWrite}
              onManageCategories={() => setCatManagerOpen(true)}
            />
          </div>

          {/* Custom Additional Charges */}
          <div className="space-y-2.5 border-t border-slate-100 pt-4">
            <div className="flex items-center justify-between">
              <span className="lbl !mb-0">Custom Additional Charges</span>
              <button type="button" className={btnSmall} onClick={addCustomRow}>
                <Plus size={12} /> Add Custom Charge
              </button>
            </div>
            {(form.custom_charges || []).length > 0 && (
              <div className="space-y-2">
                {form.custom_charges.map((row, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <input
                      type="text"
                      className={`${inputCls} flex-1`}
                      placeholder="Charge label (e.g. Dyeing, Finishing, Framing)"
                      value={row.label}
                      onChange={(e) =>
                        updateForm((prev) => ({
                          ...prev,
                          custom_charges: prev.custom_charges.map((r, i) => (i === idx ? { ...r, label: e.target.value } : r)),
                        }))
                      }
                    />
                    <input
                      type="number"
                      step="any"
                      className={`${inputCls} w-32 font-mono`}
                      placeholder="Amount ₹"
                      value={row.amount}
                      onChange={(e) =>
                        updateForm((prev) => ({
                          ...prev,
                          custom_charges: prev.custom_charges.map((r, i) => (i === idx ? { ...r, amount: e.target.value } : r)),
                        }))
                      }
                    />
                    <button
                      type="button"
                      onClick={() =>
                        updateForm((prev) => ({
                          ...prev,
                          custom_charges: prev.custom_charges.filter((_, i) => i !== idx),
                        }))
                      }
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 text-slate-500 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600"
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="grid gap-3.5 border-t border-slate-100 pt-4 sm:grid-cols-2">
            <Field label="Costing Status">
              <select className={inputCls} value={form.status} onChange={(e) => updateForm({ status: e.target.value })}>
                <option value="Estimated">Estimated</option>
                <option value="Confirmed">Confirmed</option>
              </select>
            </Field>
            <Field label="Costing By">
              <input
                className={inputCls}
                value={form.costing_by}
                onChange={(e) => updateForm({ costing_by: e.target.value })}
                placeholder="Person name"
              />
            </Field>
            <Field label="Costing Remarks / Notes" className="sm:col-span-2">
              <textarea
                className={inputCls}
                rows={2}
                value={form.notes}
                onChange={(e) => updateForm({ notes: e.target.value })}
                placeholder="Supplier quotes, stitch density assumptions, or buyer pricing remarks…"
              />
            </Field>
          </div>
        </section>

        <aside className="space-y-4 xl:sticky xl:top-24">
          <section className="dark-card rounded-[20px] p-5 text-white sm:p-6">
            <div className="text-[10.5px] font-bold uppercase tracking-[0.18em] text-orange-400">Live Cost Breakdown</div>
            <div className="mt-4 space-y-2.5 text-[12.5px]">
              <div className="flex justify-between text-slate-300">
                <span>Time labour ({form.hours || 0}h {form.minutes || 0}m @ {fmtMoney(form.hourly_rate)}/hr)</span>
                <span className="font-mono font-semibold text-white">{fmtMoney(liveCalc.timeLabourCost)}</span>
              </div>
              <div className="flex justify-between text-slate-300">
                <span>Material cost</span>
                <span className="font-mono font-semibold text-white">{fmtMoney(liveCalc.matCost)}</span>
              </div>
              <div className="flex justify-between text-slate-300">
                <span>Piece calc ({form.quantity || 0} × {fmtMoney(form.rate_per_piece)})</span>
                <span className="font-mono font-semibold text-white">{fmtMoney(liveCalc.pieceTotal)}</span>
              </div>
              {liveCalc.karigarLabourCost > 0 && (
                <div className="flex justify-between text-slate-300">
                  <span>Extra karigar labour</span>
                  <span className="font-mono font-semibold text-white">{fmtMoney(liveCalc.karigarLabourCost)}</span>
                </div>
              )}
              <div className="flex justify-between text-slate-300">
                <span>Add. charges, ops &amp; custom</span>
                <span className="font-mono font-semibold text-white">{fmtMoney(liveCalc.addTotal)}</span>
              </div>
              {form.work_items.length > 0 && (
                <div className="flex justify-between text-orange-200">
                  <span>Work categories ({form.work_items.length} item{form.work_items.length === 1 ? '' : 's'})</span>
                  <span className="font-mono font-semibold text-orange-200">{fmtMoney(liveCalc.wiTotals.total)}</span>
                </div>
              )}
              {Number(form.adjustment_amount || 0) !== 0 && (
                <div className="flex justify-between text-slate-300">
                  <span>Adjustment</span>
                  <span className="font-mono font-semibold text-white">{fmtMoney(form.adjustment_amount)}</span>
                </div>
              )}
            </div>

            <div className="mt-5 border-t border-white/15 pt-4">
              <div className="flex items-baseline justify-between text-[12px] text-slate-300">
                <span>Subtotal</span>
                <span className="font-mono font-semibold text-white">{fmtMoney(liveCalc.subtotalCost)}</span>
              </div>
              <div className="mt-1.5 flex items-baseline justify-between">
                <span className="text-[12px] font-semibold uppercase tracking-wider text-slate-200">Grand Total</span>
                <span className="font-display text-[28px] text-white tabular-nums">{fmtMoney(liveCalc.totalCost)}</span>
              </div>
              <div className="mt-2.5 flex items-baseline justify-between rounded-xl bg-white/10 px-3.5 py-2.5">
                <span className="text-[12px] font-semibold text-orange-300">Cost Per Piece</span>
                <span className="font-mono text-[20px] font-bold text-orange-300 tabular-nums">{fmtMoney(liveCalc.costPerPiece)}</span>
              </div>
            </div>

            {form.model_no && (
              <div className="mt-4 space-y-2">
                <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-[11.5px] text-slate-200">
                  <input
                    type="checkbox"
                    className="h-4 w-4 rounded border-slate-400 text-orange-500"
                    checked={form.sync_to_model}
                    onChange={(e) => updateForm({ sync_to_model: e.target.checked })}
                  />
                  Update {form.model_no} unit cost to {fmtMoney(liveCalc.costPerPiece)}
                </label>
                {form.work_items.length > 0 && (
                  <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-[11.5px] text-slate-200">
                    <input
                      type="checkbox"
                      className="h-4 w-4 rounded border-slate-400 text-orange-500"
                      checked={form.sync_work_categories_to_model}
                      onChange={(e) => updateForm({ sync_work_categories_to_model: e.target.checked })}
                    />
                    Save work categories to {form.model_no}
                  </label>
                )}
              </div>
            )}

            <button type="submit" disabled={!canWrite || saving} className={`${btnPrimary} mt-5 w-full justify-center !h-12 !text-[13px]`}>
              {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
              {saving ? 'Saving Costing…' : form.id ? 'Update Costing Record' : 'Save Costing Record'}
            </button>
          </section>
        </aside>
      </form>

      <section className="panel overflow-hidden">
        <div className="space-y-3 px-5 pb-4 pt-5 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-[20px] text-slate-900">Historical Costing Records ({filteredHistory.length})</h2>
              <p className="mt-0.5 text-[12px] text-slate-500">View individual entries or group by model to see subtotals &amp; grand totals across multiple entries.</p>
            </div>
            <div className="inline-flex rounded-xl bg-slate-100 p-1">
              <button
                type="button"
                onClick={() => setHistoryTab('records')}
                className={`rounded-lg px-3 py-1.5 text-[12px] font-semibold transition ${historyTab === 'records' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'}`}
              >
                All Entries ({filteredHistory.length})
              </button>
              <button
                type="button"
                onClick={() => setHistoryTab('grouped')}
                className={`rounded-lg px-3 py-1.5 text-[12px] font-semibold transition ${historyTab === 'grouped' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'}`}
              >
                Grouped by Model ({groupedByModel.length})
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                className="inp !h-9 !w-52 !pl-8 !text-[12px]"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Model, work type, code, person…"
              />
            </div>
            <select className="inp !h-9 !w-auto !text-[12px]" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
              <option value="All">All statuses</option>
              <option value="Estimated">Estimated</option>
              <option value="Confirmed">Confirmed</option>
            </select>
            <select className="inp !h-9 !w-auto !text-[12px]" value={methodFilter} onChange={(e) => setMethodFilter(e.target.value)}>
              <option value="All">All methods</option>
              {METHODS.map((m) => (
                <option key={m.id} value={m.id}>{m.label}</option>
              ))}
            </select>
            <input type="date" className="inp !h-9 !w-auto !text-[12px]" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
            <input type="date" className="inp !h-9 !w-auto !text-[12px]" value={toDate} onChange={(e) => setToDate(e.target.value)} />
          </div>
        </div>

        {historyTab === 'grouped' ? (
          groupedByModel.length ? (
            <div className="divide-y divide-slate-200 border-t border-slate-200">
              {groupedByModel.map((g) => (
                <div key={g.model_no} className="px-5 py-4 sm:px-6">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-[13px] font-bold text-orange-700">{g.model_no}</span>
                      <Badge tone="stone">{g.entries.length} entr{g.entries.length === 1 ? 'y' : 'ies'}</Badge>
                      {g.confirmed > 0 && <Badge tone="sage">{g.confirmed} Confirmed</Badge>}
                      {g.estimated > 0 && <Badge tone="gold">{g.estimated} Estimated</Badge>}
                    </div>
                    <div className="font-mono text-[14px] font-bold text-slate-900">
                      Grand Total: {fmtMoney(g.grandTotal)}
                    </div>
                  </div>
                  <div className="mt-2.5 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {g.entries.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => loadIntoCalculator(c)}
                        className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-left transition hover:border-orange-400 hover:bg-orange-50/40"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[11px] font-bold text-slate-900">{c.costing_code}</span>
                          <Badge tone={c.status === 'Confirmed' ? 'sage' : 'gold'}>{c.status}</Badge>
                        </div>
                        <div className="mt-0.5 truncate text-[12px] font-semibold text-slate-800">{c.title}</div>
                        <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500">
                          <span>{c.work_items?.length ? `${c.work_items.length} work types` : METHODS.find((m) => m.id === c.method)?.label}</span>
                          <span className="font-mono font-bold text-orange-700">{fmtMoney(c.total_cost)}</span>
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <EmptyState icon={Calculator} title="No costing records found" sub="Adjust your filters or save a costing calculation above." />
          )
        ) : filteredHistory.length ? (
          <div className="table-wrapper" tabIndex={0} role="region" aria-label="Historical costings table">
            <table className="tbl min-w-[980px]">
              <thead>
                <tr>
                  <th scope="col">Code</th>
                  <th scope="col">Model / Order</th>
                  <th scope="col">Time &amp; Work Types</th>
                  <th scope="col">Method</th>
                  <th scope="col">Total Cost</th>
                  <th scope="col">Cost / Pc</th>
                  <th scope="col">Status</th>
                  <th scope="col">Costing By</th>
                  <th scope="col">Updated</th>
                  <th scope="col" className="!text-right">Action</th>
                </tr>
              </thead>
              <tbody>
                {filteredHistory.map((c) => (
                  <tr key={c.id}>
                    <td className="font-mono text-[11.5px] font-bold text-slate-900">{c.costing_code}</td>
                    <td>
                      <div className="font-semibold text-slate-900">{c.title}</div>
                      <div className="font-mono text-[11px] text-slate-500">
                        {c.model_no || 'No model'} {c.order_code ? `· ${c.order_code}` : ''}
                      </div>
                    </td>
                    <td className="text-[11.5px] text-slate-600">
                      {(c.hours > 0 || c.minutes > 0) && (
                        <div className="font-mono text-slate-800">{c.hours}h {c.minutes || 0}m @ {fmtMoney(c.hourly_rate)}/hr</div>
                      )}
                      {c.work_items?.length > 0 && (
                        <div className="truncate max-w-[200px] text-orange-700">
                          {c.work_items.map((w) => w.work_type || w.subcategory).filter(Boolean).join(', ')}
                        </div>
                      )}
                      {!(c.hours > 0 || c.minutes > 0) && !c.work_items?.length && '—'}
                    </td>
                    <td className="text-[12px] text-slate-600">{METHODS.find((m) => m.id === c.method)?.label || c.method}</td>
                    <td className="font-mono font-bold text-slate-900 tabular-nums">{fmtMoney(c.total_cost)}</td>
                    <td className="font-mono font-bold text-orange-700 tabular-nums">{fmtMoney(c.cost_per_piece)}</td>
                    <td>
                      <Badge tone={c.status === 'Confirmed' ? 'sage' : 'gold'} dot>{c.status}</Badge>
                    </td>
                    <td className="text-[12px] text-slate-600">{c.costing_by || c.updated_by_name || '—'}</td>
                    <td className="whitespace-nowrap text-[12px] text-slate-500">{fmtDate((c.updated_at || c.created_at || '').slice(0, 10))}</td>
                    <td className="!text-right">
                      <span className="inline-flex items-center gap-1.5">
                        <RemarksButton count={remarkCounts[String(c.id)] || 0} onClick={() => setRemarkTarget(c)} />
                        {canWrite && (
                          <button type="button" className={btnSmall} onClick={() => loadIntoCalculator(c)}>
                            <Pencil size={12} /> Edit
                          </button>
                        )}
                        {canDelete && (
                          <button
                            type="button"
                            className={`${btnSmall} hover:!border-rose-300 hover:!bg-rose-50 hover:!text-rose-700`}
                            onClick={() => setConfirmDelete(c)}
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
          <EmptyState icon={Calculator} title="No costing sheets found" sub="Use the time-based calculator above to create and save estimated or confirmed model costings." />
        )}
      </section>

      <WorkCategoryManagerModal
        open={catManagerOpen}
        onClose={() => setCatManagerOpen(false)}
        tree={catTree}
        onReload={loadCategories}
      />

      <RemarksModal
        open={Boolean(remarkTarget)}
        entityType="costing"
        entityId={remarkTarget?.id}
        entityLabel={remarkTarget ? `${remarkTarget.costing_code} · ${remarkTarget.title}` : ''}
        title={remarkTarget ? `Costing Remarks · ${remarkTarget.costing_code}` : 'Costing Remarks'}
        onClose={() => {
          setRemarkTarget(null)
          loadRemarkCounts()
        }}
      />

      {confirmDelete && (
        <ConfirmDialog
          title={`Move costing ${confirmDelete.costing_code} to Recycle Bin?`}
          message={`"${confirmDelete.title}" will be moved to Recently Deleted (Recycle Bin) and can be restored within 30 days.`}
          confirmLabel="Delete"
          onConfirm={async () => {
            await deleteCosting(confirmDelete.id)
            if (form.id === confirmDelete.id) {
              setForm(emptyForm(currentUser?.name || '', ''))
              setDirty(false)
            }
            setConfirmDelete(null)
          }}
          onClose={() => setConfirmDelete(null)}
        />
      )}
    </>
  )
}
