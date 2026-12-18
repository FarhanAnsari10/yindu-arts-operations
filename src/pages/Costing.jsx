import { useEffect, useMemo, useState } from 'react'
import { Calculator, Check, Download, FileSpreadsheet, Layers, Loader2, Pencil, Plus, RotateCcw, Save, Search, Trash2, X } from 'lucide-react'
import { apiGetModelContext } from '../lib/api.js'
import { exportRowsToExcel } from '../lib/excel.js'
import { fmtDate, fmtINR, useStore } from '../lib/store.jsx'
import { ModelSelector } from '../components/ModelPicker.jsx'
import { Badge, ConfirmDialog, EmptyState, Field, PageHeader, StatCard, btnGhost, btnPrimary, btnSmall, inputCls } from '../components/ui.jsx'

const METHODS = [
  { id: 'per_piece', label: 'Per-Piece Costing', hint: 'Quantity × piece rate + material & overhead' },
  { id: 'per_hour', label: 'Per-Hour Costing', hint: 'Production hours × hourly rate + material' },
  { id: 'hourly_labour', label: 'Hourly Labour Charges', hint: 'Karigar labour hours × hourly labour rate + material' },
  { id: 'quantity_based', label: 'Quantity-Based Costing', hint: 'Batch quantity pricing with materials & adjustments' },
  { id: 'hybrid', label: 'Combined / All Inputs', hint: 'Piece + machine hours + labour hours + custom charges' },
]

function emptyForm(userName = '', modelNo = '') {
  return {
    id: null,
    costing_code: '',
    model_no: modelNo || '',
    order_code: '',
    title: '',
    status: 'Estimated',
    method: 'per_piece',
    quantity: 1,
    rate_per_piece: 0,
    hours: 0,
    hourly_rate: 0,
    labour_hours: 0,
    labour_hourly_rate: 0,
    material_cost: 0,
    additional_labour_cost: 0,
    operational_cost: 0,
    custom_charges: [],
    adjustment_amount: 0,
    costing_by: userName || '',
    notes: '',
    sync_to_model: false,
  }
}

export default function Costing({ go, initialModelNo = '' }) {
  const { db, costings, materials, currentUser, saveCosting, deleteCosting, refreshCostings, can, showToast } = useStore()
  const [form, setForm] = useState(() => emptyForm(currentUser?.name || '', initialModelNo))
  const [modelCtx, setModelCtx] = useState(null)
  const [saving, setSaving] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(null)

  // Historical filters
  const [q, setQ] = useState('')
  const [statusFilter, setStatusFilter] = useState('All')
  const [methodFilter, setMethodFilter] = useState('All')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')

  const canWrite = can('catalogue:write')
  const canDelete = can('orders:write')

  useEffect(() => {
    refreshCostings()
  }, [refreshCostings])

  useEffect(() => {
    if (!initialModelNo) return
    setForm((prev) => ({ ...prev, model_no: initialModelNo }))
    apiGetModelContext(initialModelNo)
      .then((ctx) => applyContextToForm(ctx, true))
      .catch(() => {})
  }, [initialModelNo]) // eslint-disable-line react-hooks/exhaustive-deps

  const applyContextToForm = (ctx, autoFillFields = true) => {
    setModelCtx(ctx || null)
    if (!ctx?.model) return
    const m = ctx.model
    const latest = ctx.latest_costing
    const firstOrder = ctx.orders?.[0]
    const bomMatSum = (ctx.material_requirements || []).reduce((sum, r) => {
      const mat = materials.find((x) => x.id === r.material_id || x.name.toLowerCase() === String(r.material_name || '').toLowerCase())
      return sum + Number(r.required_qty || 0) * Number(mat?.unit_cost || 0)
    }, 0)

    setForm((prev) => {
      if (!autoFillFields) return { ...prev, model_no: m.modelNo }
      return {
        ...prev,
        model_no: m.modelNo,
        title: prev.title || `${m.modelNo} · ${m.name}`,
        order_code: prev.order_code || firstOrder?.order_code || '',
        quantity: prev.id ? prev.quantity : Number(firstOrder?.required_qty || latest?.quantity || 1),
        rate_per_piece: prev.rate_per_piece || Number(latest?.rate_per_piece || m.cost || 0),
        material_cost: prev.material_cost || Number(latest?.material_cost || (bomMatSum > 0 ? Math.round(bomMatSum * 100) / 100 : 0)),
        additional_labour_cost: prev.additional_labour_cost || Number(latest?.additional_labour_cost || 0),
        operational_cost: prev.operational_cost || Number(latest?.operational_cost || 0),
      }
    })
  }

  const liveCalc = useMemo(() => {
    const qty = Math.max(0, Number(form.quantity) || 0)
    const pieceTotal = qty * Math.max(0, Number(form.rate_per_piece) || 0)
    const hourTotal = Math.max(0, Number(form.hours) || 0) * Math.max(0, Number(form.hourly_rate) || 0)
    const labourHourTotal = Math.max(0, Number(form.labour_hours) || 0) * Math.max(0, Number(form.labour_hourly_rate) || 0)
    const matCost = Math.max(0, Number(form.material_cost) || 0)
    const addLabour = Math.max(0, Number(form.additional_labour_cost) || 0)
    const opCost = Math.max(0, Number(form.operational_cost) || 0)
    const customTotal = (form.custom_charges || []).reduce((s, c) => s + (Number(c.amount) || 0), 0)
    const adj = Number(form.adjustment_amount) || 0
    const totalCost = Math.round((pieceTotal + hourTotal + labourHourTotal + matCost + addLabour + opCost + customTotal + adj) * 100) / 100
    const denom = qty > 0 ? qty : 1
    const costPerPiece = Math.round((totalCost / denom) * 100) / 100
    return { pieceTotal, hourTotal, labourHourTotal, customTotal, totalCost, costPerPiece }
  }, [form])

  const filteredHistory = useMemo(() => {
    const cleanQ = q.trim().toLowerCase()
    return costings.filter((c) => {
      if (statusFilter !== 'All' && c.status !== statusFilter) return false
      if (methodFilter !== 'All' && c.method !== methodFilter) return false
      const dt = (c.updated_at || c.created_at || '').slice(0, 10)
      if (fromDate && (!dt || dt < fromDate)) return false
      if (toDate && (!dt || dt > toDate)) return false
      if (cleanQ && !`${c.costing_code} ${c.model_no} ${c.order_code} ${c.title} ${c.costing_by} ${c.notes}`.toLowerCase().includes(cleanQ)) {
        return false
      }
      return true
    })
  }, [costings, q, statusFilter, methodFilter, fromDate, toDate])

  const summary = useMemo(() => {
    const confirmed = costings.filter((c) => c.status === 'Confirmed')
    const estimated = costings.filter((c) => c.status === 'Estimated')
    const avgPerPc = costings.length ? Math.round(costings.reduce((s, c) => s + Number(c.cost_per_piece || 0), 0) / costings.length) : 0
    return { total: costings.length, confirmed: confirmed.length, estimated: estimated.length, avgPerPc }
  }, [costings])

  const handleSave = async (e) => {
    e.preventDefault()
    if (!canWrite) return
    setSaving(true)
    try {
      const payload = {
        ...form,
        quantity: Number(form.quantity || 1),
        rate_per_piece: Number(form.rate_per_piece || 0),
        hours: Number(form.hours || 0),
        hourly_rate: Number(form.hourly_rate || 0),
        labour_hours: Number(form.labour_hours || 0),
        labour_hourly_rate: Number(form.labour_hourly_rate || 0),
        material_cost: Number(form.material_cost || 0),
        additional_labour_cost: Number(form.additional_labour_cost || 0),
        operational_cost: Number(form.operational_cost || 0),
        adjustment_amount: Number(form.adjustment_amount || 0),
        custom_charges: (form.custom_charges || []).map((c) => ({ label: c.label || 'Custom Charge', amount: Number(c.amount || 0) })),
      }
      const saved = await saveCosting(payload, form.id)
      setForm({ ...emptyForm(currentUser?.name || '', ''), ...saved, custom_charges: saved.custom_charges || [], sync_to_model: false })
    } catch (err) {
      showToast(err?.message || 'Could not save costing sheet.')
    } finally {
      setSaving(false)
    }
  }

  const loadIntoCalculator = (c) => {
    setForm({
      ...c,
      custom_charges: Array.isArray(c.custom_charges) ? c.custom_charges : [],
      sync_to_model: false,
    })
    if (c.model_no) {
      apiGetModelContext(c.model_no).then(setModelCtx).catch(() => {})
    }
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const addCustomRow = () => {
    setForm((prev) => ({
      ...prev,
      custom_charges: [...(prev.custom_charges || []), { label: '', amount: 0 }],
    }))
  }

  const updateCustomRow = (idx, key, val) => {
    setForm((prev) => ({
      ...prev,
      custom_charges: (prev.custom_charges || []).map((row, i) => (i === idx ? { ...row, [key]: val } : row)),
    }))
  }

  const removeCustomRow = (idx) => {
    setForm((prev) => ({
      ...prev,
      custom_charges: (prev.custom_charges || []).filter((_, i) => i !== idx),
    }))
  }

  const exportCostings = () => {
    exportRowsToExcel(
      filteredHistory.map((c) => ({
        Code: c.costing_code,
        'Model No': c.model_no,
        Order: c.order_code,
        Title: c.title,
        Method: c.method,
        Status: c.status,
        Qty: c.quantity,
        'Rate / Pc': c.rate_per_piece,
        Hours: c.hours,
        'Hourly Rate': c.hourly_rate,
        'Labour Hrs': c.labour_hours,
        'Labour Rate': c.labour_hourly_rate,
        'Material Cost': c.material_cost,
        'Add. Labour': c.additional_labour_cost,
        'Operational Cost': c.operational_cost,
        Adjustment: c.adjustment_amount,
        'Total Cost': c.total_cost,
        'Cost / Piece': c.cost_per_piece,
        'Costing By': c.costing_by,
        Updated: (c.updated_at || '').slice(0, 10),
      })),
      'Costings',
      'yindu-costing-history.xlsx',
    )
  }

  const activeModel = modelCtx?.model || db.models.find((m) => m.modelNo === form.model_no)

  return (
    <>
      <PageHeader
        eyebrow="Costing & Margin Control"
        title="Advanced Costing Calculator"
        sub="Calculate per-piece, per-hour, hourly labour, quantity-based, material, and custom costing adjustments. Link records to models & orders with Estimated or Confirmed history."
        actions={
          <>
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
                }}
              >
                <Plus size={14} /> New Calculation
              </button>
            )}
          </>
        }
      />

      <section className="mb-6 grid grid-cols-1 gap-3.5 min-[360px]:grid-cols-2 xl:grid-cols-4 xl:gap-4">
        <StatCard label="Costing Sheets" value={summary.total} hint="Saved in database" icon={FileSpreadsheet} accent="clay" index={1} />
        <StatCard label="Confirmed Costings" value={summary.confirmed} hint="Finalized production rates" icon={Check} accent="sage" index={2} onClick={() => setStatusFilter('Confirmed')} />
        <StatCard label="Estimated Costings" value={summary.estimated} hint="Pending final confirmation" icon={Calculator} accent="gold" index={3} onClick={() => setStatusFilter('Estimated')} />
        <StatCard label="Avg. Cost / Piece" value={fmtINR(summary.avgPerPc)} hint="Across recorded models" icon={Layers} accent="blue" index={4} />
      </section>

      <form onSubmit={handleSave} className="mb-6 grid items-start gap-5 xl:grid-cols-[1.65fr_1fr]">
        <section className="panel space-y-5 p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="font-display text-[20px] text-slate-900">
                  {form.id ? `Editing ${form.costing_code}` : 'Inbuilt Costing Calculator'}
                </h2>
                <Badge tone={form.status === 'Confirmed' ? 'sage' : 'gold'} dot>
                  {form.status}
                </Badge>
              </div>
              <p className="mt-0.5 text-[12px] text-slate-500">Select a model by number or AI Image Search to auto-fill details, materials, and order quantities.</p>
            </div>
            {form.id && (
              <button
                type="button"
                className={btnSmall}
                onClick={() => {
                  setForm(emptyForm(currentUser?.name || '', ''))
                  setModelCtx(null)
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
                onChange={(val) => setForm((p) => ({ ...p, model_no: val }))}
                onSelectContext={(ctx) => applyContextToForm(ctx, true)}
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
                    {activeModel.category} · Maker: {activeModel.maker || '—'} · Catalogue Rate: {fmtINR(activeModel.cost)}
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
                onChange={(e) => setForm({ ...form, title: e.target.value })}
                placeholder="e.g. Dec Batch Bridal Border Costing"
              />
            </Field>
            <Field label="Link Order (optional)">
              <select
                className={inputCls}
                value={form.order_code}
                onChange={(e) => {
                  const oc = e.target.value
                  const matched = db.orders.find((o) => o.id === oc || o.orderCode === oc)
                  setForm((p) => ({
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
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {METHODS.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setForm({ ...form, method: m.id })}
                  className={`rounded-xl border p-2.5 text-left transition ${
                    form.method === m.id
                      ? 'border-orange-500 bg-orange-50/70 ring-2 ring-orange-500/15'
                      : 'border-slate-200 bg-white hover:border-slate-300'
                  }`}
                >
                  <div className="text-[12px] font-bold text-slate-900">{m.label}</div>
                  <div className="mt-0.5 text-[10.5px] text-slate-500">{m.hint}</div>
                </button>
              ))}
            </div>
          </div>

          <div className="grid gap-3.5 border-t border-slate-100 pt-4 sm:grid-cols-3">
            <Field label="Quantity (Pieces) *">
              <input
                type="number"
                min="0"
                step="any"
                required
                className={`${inputCls} font-mono`}
                value={form.quantity}
                onChange={(e) => setForm({ ...form, quantity: e.target.value })}
              />
            </Field>
            <Field label="Per-Piece Rate (₹)">
              <input
                type="number"
                min="0"
                step="any"
                className={`${inputCls} font-mono`}
                value={form.rate_per_piece}
                onChange={(e) => setForm({ ...form, rate_per_piece: e.target.value })}
              />
            </Field>
            <Field label="Material Cost (₹)">
              <input
                type="number"
                min="0"
                step="any"
                className={`${inputCls} font-mono`}
                value={form.material_cost}
                onChange={(e) => setForm({ ...form, material_cost: e.target.value })}
              />
            </Field>

            <Field label="Per-Hour Duration (hrs)">
              <input
                type="number"
                min="0"
                step="any"
                className={`${inputCls} font-mono`}
                value={form.hours}
                onChange={(e) => setForm({ ...form, hours: e.target.value })}
              />
            </Field>
            <Field label="Hourly Rate (₹/hr)">
              <input
                type="number"
                min="0"
                step="any"
                className={`${inputCls} font-mono`}
                value={form.hourly_rate}
                onChange={(e) => setForm({ ...form, hourly_rate: e.target.value })}
              />
            </Field>
            <Field label="Operational Charges (₹)">
              <input
                type="number"
                min="0"
                step="any"
                className={`${inputCls} font-mono`}
                value={form.operational_cost}
                onChange={(e) => setForm({ ...form, operational_cost: e.target.value })}
              />
            </Field>

            <Field label="Labour Hours (hrs)">
              <input
                type="number"
                min="0"
                step="any"
                className={`${inputCls} font-mono`}
                value={form.labour_hours}
                onChange={(e) => setForm({ ...form, labour_hours: e.target.value })}
              />
            </Field>
            <Field label="Labour Hourly Rate (₹/hr)">
              <input
                type="number"
                min="0"
                step="any"
                className={`${inputCls} font-mono`}
                value={form.labour_hourly_rate}
                onChange={(e) => setForm({ ...form, labour_hourly_rate: e.target.value })}
              />
            </Field>
            <Field label="Additional Labour Cost (₹)">
              <input
                type="number"
                min="0"
                step="any"
                className={`${inputCls} font-mono`}
                value={form.additional_labour_cost}
                onChange={(e) => setForm({ ...form, additional_labour_cost: e.target.value })}
              />
            </Field>
          </div>

          <div className="space-y-2.5 border-t border-slate-100 pt-4">
            <div className="flex items-center justify-between">
              <span className="lbl !mb-0">Custom Charges</span>
              <button type="button" className={btnSmall} onClick={addCustomRow}>
                <Plus size={12} /> Add Custom Charge
              </button>
            </div>
            {(form.custom_charges || []).length > 0 ? (
              <div className="space-y-2">
                {form.custom_charges.map((row, idx) => (
                  <div key={idx} className="flex items-center gap-2">
                    <input
                      type="text"
                      className={`${inputCls} flex-1`}
                      placeholder="Charge label (e.g. Dyeing, Finishing, Embroidery framing)"
                      value={row.label}
                      onChange={(e) => updateCustomRow(idx, 'label', e.target.value)}
                    />
                    <input
                      type="number"
                      step="any"
                      className={`${inputCls} w-32 font-mono`}
                      placeholder="Amount ₹"
                      value={row.amount}
                      onChange={(e) => updateCustomRow(idx, 'amount', e.target.value)}
                    />
                    <button
                      type="button"
                      onClick={() => removeCustomRow(idx)}
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 text-slate-500 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600"
                      aria-label="Remove charge"
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[11.5px] text-slate-500">No custom charges added. Click "Add Custom Charge" for extra dyeing, framing, QC, or courier adjustments.</p>
            )}
          </div>

          <div className="grid gap-3.5 border-t border-slate-100 pt-4 sm:grid-cols-3">
            <Field label="Adjustments (+/- ₹)">
              <input
                type="number"
                step="any"
                className={`${inputCls} font-mono`}
                value={form.adjustment_amount}
                onChange={(e) => setForm({ ...form, adjustment_amount: e.target.value })}
                placeholder="0"
              />
            </Field>
            <Field label="Costing Status">
              <select className={inputCls} value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                <option value="Estimated">Estimated</option>
                <option value="Confirmed">Confirmed</option>
              </select>
            </Field>
            <Field label="Costing By">
              <input
                className={inputCls}
                value={form.costing_by}
                onChange={(e) => setForm({ ...form, costing_by: e.target.value })}
                placeholder="Person name"
              />
            </Field>
            <Field label="Costing Notes" className="sm:col-span-3">
              <textarea
                className={inputCls}
                rows={2}
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                placeholder="Supplier quotes, stitch density assumptions, or buyer pricing notes…"
              />
            </Field>
          </div>
        </section>

        <aside className="space-y-4 xl:sticky xl:top-24">
          <section className="dark-card rounded-[20px] p-5 text-white sm:p-6">
            <div className="text-[10.5px] font-bold uppercase tracking-[0.18em] text-orange-400">Live Cost Breakdown</div>
            <div className="mt-4 space-y-2.5 text-[12.5px]">
              <div className="flex justify-between text-slate-300">
                <span>Piece calculation ({form.quantity || 0} × {fmtINR(form.rate_per_piece)})</span>
                <span className="font-mono font-semibold text-white">{fmtINR(liveCalc.pieceTotal)}</span>
              </div>
              <div className="flex justify-between text-slate-300">
                <span>Per-hour charges ({form.hours || 0}h × {fmtINR(form.hourly_rate)})</span>
                <span className="font-mono font-semibold text-white">{fmtINR(liveCalc.hourTotal)}</span>
              </div>
              <div className="flex justify-between text-slate-300">
                <span>Hourly labour ({form.labour_hours || 0}h × {fmtINR(form.labour_hourly_rate)})</span>
                <span className="font-mono font-semibold text-white">{fmtINR(liveCalc.labourHourTotal)}</span>
              </div>
              <div className="flex justify-between text-slate-300">
                <span>Material + Add. labour + Ops</span>
                <span className="font-mono font-semibold text-white">
                  {fmtINR(Number(form.material_cost || 0) + Number(form.additional_labour_cost || 0) + Number(form.operational_cost || 0))}
                </span>
              </div>
              <div className="flex justify-between text-slate-300">
                <span>Custom charges &amp; adjustment</span>
                <span className="font-mono font-semibold text-white">{fmtINR(liveCalc.customTotal + Number(form.adjustment_amount || 0))}</span>
              </div>
            </div>

            <div className="mt-5 border-t border-white/15 pt-4">
              <div className="flex items-baseline justify-between">
                <span className="text-[12px] font-semibold uppercase tracking-wider text-slate-300">Total Cost</span>
                <span className="font-display text-[28px] text-white tabular-nums">{fmtINR(liveCalc.totalCost)}</span>
              </div>
              <div className="mt-2 flex items-baseline justify-between rounded-xl bg-white/10 px-3.5 py-2.5">
                <span className="text-[12px] font-semibold text-orange-300">Cost Per Piece</span>
                <span className="font-mono text-[20px] font-bold text-orange-300 tabular-nums">{fmtINR(liveCalc.costPerPiece)}</span>
              </div>
            </div>

            {form.model_no && (
              <label className="mt-4 flex cursor-pointer items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3 py-2.5 text-[12px] text-slate-200">
                <input
                  type="checkbox"
                  className="h-4 w-4 rounded border-slate-400 text-orange-500"
                  checked={form.sync_to_model}
                  onChange={(e) => setForm({ ...form, sync_to_model: e.target.checked })}
                />
                Update {form.model_no} model unit cost to {fmtINR(liveCalc.costPerPiece)}
              </label>
            )}

            <button type="submit" disabled={!canWrite || saving} className={`${btnPrimary} mt-5 w-full justify-center !h-12 !text-[13px]`}>
              {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
              {saving ? 'Saving Costing…' : form.id ? 'Update Costing Record' : 'Save Costing Record'}
            </button>
          </section>
        </aside>
      </form>

      <section className="panel overflow-hidden">
        <div className="px-5 pb-4 pt-5 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-[20px] text-slate-900">Historical Costing Records ({filteredHistory.length})</h2>
              <p className="mt-0.5 text-[12px] text-slate-500">Click Edit on any row to reload its rates, quantities, and custom charges into the calculator.</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  className="inp !h-9 !w-48 !pl-8 !text-[12px]"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Model, code, order, person…"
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
              <input type="date" className="inp !h-9 !w-auto !text-[12px]" value={fromDate} onChange={(e) => setFromDate(e.target.value)} title="From date" />
              <input type="date" className="inp !h-9 !w-auto !text-[12px]" value={toDate} onChange={(e) => setToDate(e.target.value)} title="To date" />
            </div>
          </div>
        </div>

        {filteredHistory.length ? (
          <div className="table-wrapper" tabIndex={0} role="region" aria-label="Historical costings table">
            <table className="tbl min-w-[920px]">
              <thead>
                <tr>
                  <th scope="col">Code</th>
                  <th scope="col">Model / Order</th>
                  <th scope="col">Method</th>
                  <th scope="col">Qty</th>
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
                    <td className="text-[12px] text-slate-600">{METHODS.find((m) => m.id === c.method)?.label || c.method}</td>
                    <td className="font-mono tabular-nums">{c.quantity}</td>
                    <td className="font-mono font-bold text-slate-900 tabular-nums">{fmtINR(c.total_cost)}</td>
                    <td className="font-mono font-bold text-orange-700 tabular-nums">{fmtINR(c.cost_per_piece)}</td>
                    <td>
                      <Badge tone={c.status === 'Confirmed' ? 'sage' : 'gold'} dot>{c.status}</Badge>
                    </td>
                    <td className="text-[12px] text-slate-600">{c.costing_by || c.updated_by_name || '—'}</td>
                    <td className="whitespace-nowrap text-[12px] text-slate-500">{fmtDate((c.updated_at || c.created_at || '').slice(0, 10))}</td>
                    <td className="!text-right">
                      <span className="inline-flex items-center gap-1.5">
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
          <EmptyState icon={Calculator} title="No costing sheets found" sub="Use the inbuilt calculator above to create and save estimated or confirmed model costings." />
        )}
      </section>

      {confirmDelete && (
        <ConfirmDialog
          title={`Delete costing ${confirmDelete.costing_code}?`}
          message={`Remove "${confirmDelete.title}" permanently from costing history?`}
          confirmLabel="Delete"
          onConfirm={async () => {
            await deleteCosting(confirmDelete.id)
            if (form.id === confirmDelete.id) setForm(emptyForm(currentUser?.name || '', ''))
            setConfirmDelete(null)
          }}
          onClose={() => setConfirmDelete(null)}
        />
      )}
    </>
  )
}
