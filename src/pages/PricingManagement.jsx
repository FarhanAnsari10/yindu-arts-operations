import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowDown, ArrowUp, Columns3, Download, History, IndianRupee, Loader2, Pencil, Plus, RotateCcw, Save, Search, Trash2 } from 'lucide-react'
import {
  apiCreatePricing,
  apiDeletePricing,
  apiDownloadPricingExport,
  apiFetchPricing,
  apiFetchRemarksBatch,
  apiSaveCustomFields,
  apiUpdatePricing,
} from '../lib/api.js'
import { useUnsavedChanges } from '../lib/navigation.jsx'
import { fmtDate, fmtDateTime, fmtINR, todayISO, useStore } from '../lib/store.jsx'
import { ModelSelector } from '../components/ModelPicker.jsx'
import { RemarksButton, RemarksModal } from '../components/RemarksPanel.jsx'
import { Badge, ConfirmDialog, EmptyState, Field, Modal, PageHeader, StatCard, btnGhost, btnPrimary, btnSmall, inputCls } from '../components/ui.jsx'

export const PRICING_UNITS = [
  'Per Piece',
  'Per Metre',
  'Per Pair',
  'Per Set',
  'Per Kilogram',
  'Per Gram',
  'Per Roll',
  'Per Yard',
  'Per Dozen',
  'Custom Units',
]

const emptyPricing = () => ({
  id: null,
  pricing_code: '',
  model_no: '',
  product_image_url: '',
  rate: 0,
  quantity: 1,
  factory_name: '',
  work_type: '',
  price_date: todayISO(),
  unit: 'Per Piece',
  custom_unit: '',
  remarks: '',
  extra_cols: {},
})

export default function PricingManagement({ go, initialModelNo = '' }) {
  const { backend, can, showToast } = useStore()
  const isOnline = backend?.status === 'online'
  const canRead = can('pricing:read')
  const canWrite = can('pricing:write')

  const [items, setItems] = useState([])
  const [customCols, setCustomCols] = useState([])
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [formOpen, setFormOpen] = useState(false)
  const [form, setForm] = useState(emptyPricing)
  const [existingForModel, setExistingForModel] = useState([])
  const [dirty, setDirty] = useState(false)

  // Filters
  const [q, setQ] = useState(initialModelNo || '')
  const [factoryFilter, setFactoryFilter] = useState('')
  const [workTypeFilter, setWorkTypeFilter] = useState('')
  const [unitFilter, setUnitFilter] = useState('All')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')

  const [historyTarget, setHistoryTarget] = useState(null)
  const [remarkTarget, setRemarkTarget] = useState(null)
  const [remarkCounts, setRemarkCounts] = useState({})
  const [confirmDelete, setConfirmDelete] = useState(null)
  const [colModalOpen, setColModalOpen] = useState(false)
  const [colDrafts, setColDrafts] = useState([])
  const [newColLabel, setNewColLabel] = useState('')
  const [newColType, setNewColType] = useState('text')
  const [exporting, setExporting] = useState(false)

  useUnsavedChanges(formOpen && dirty, 'Pricing Management')

  const loadData = useCallback(async () => {
    if (!isOnline || !canRead) return
    setLoading(true)
    try {
      const res = await apiFetchPricing({
        q: q.trim() || undefined,
        factoryName: factoryFilter.trim() || undefined,
        workType: workTypeFilter.trim() || undefined,
        unit: unitFilter !== 'All' ? unitFilter : undefined,
        from: fromDate || undefined,
        to: toDate || undefined,
      })
      const list = res.items || []
      setItems(list)
      setCustomCols(res.custom_columns || [])
      if (list.length) {
        apiFetchRemarksBatch('pricing', list.map((x) => x.id))
          .then((b) => setRemarkCounts(b.counts || {}))
          .catch(() => {})
      } else {
        setRemarkCounts({})
      }
    } catch (err) {
      showToast(err?.message || 'Could not load pricing records.')
    } finally {
      setLoading(false)
    }
  }, [isOnline, canRead, q, factoryFilter, workTypeFilter, unitFilter, fromDate, toDate, showToast])

  useEffect(() => {
    const t = setTimeout(loadData, 150)
    return () => clearTimeout(t)
  }, [loadData])

  const stats = useMemo(() => {
    const models = new Set(items.map((i) => i.model_no).filter(Boolean)).size
    const factories = new Set(items.map((i) => i.factory_name).filter(Boolean)).size
    const avg = items.length ? Math.round(items.reduce((s, i) => s + Number(i.rate || 0), 0) / items.length) : 0
    return { total: items.length, models, factories, avg }
  }, [items])

  const liveTotal = useMemo(
    () => Math.round((Number(form.rate) || 0) * (Number(form.quantity) || 0) * 100) / 100,
    [form.rate, form.quantity],
  )

  const handleSave = async (e) => {
    e.preventDefault()
    if (!canWrite) return
    setSaving(true)
    try {
      const payload = {
        ...form,
        rate: Number(form.rate || 0),
        quantity: Number(form.quantity || 1),
      }
      if (form.id) {
        const res = await apiUpdatePricing(form.id, payload)
        showToast(`Updated ${res.pricing.pricing_code}`)
      } else {
        const res = await apiCreatePricing(payload)
        showToast(`Added ${res.pricing.pricing_code}`)
      }
      setDirty(false)
      setFormOpen(false)
      await loadData()
    } catch (err) {
      showToast(err?.message || 'Could not save pricing entry.')
    } finally {
      setSaving(false)
    }
  }

  const handleSaveCols = async (nextCols) => {
    try {
      const res = await apiSaveCustomFields('pricing_records', nextCols)
      setCustomCols(res.columns || [])
      showToast('Custom columns saved')
    } catch (err) {
      showToast(err?.message || 'Could not save columns.')
    }
  }

  const exportExcel = async () => {
    setExporting(true)
    try {
      await apiDownloadPricingExport({
        q: q.trim() || undefined,
        factoryName: factoryFilter.trim() || undefined,
        workType: workTypeFilter.trim() || undefined,
        unit: unitFilter !== 'All' ? unitFilter : undefined,
        from: fromDate || undefined,
        to: toDate || undefined,
        includeImages: true,
      })
      showToast('Exported Pricing Management with embedded images')
    } catch (err) {
      showToast(err?.message || 'Could not export pricing.')
    } finally {
      setExporting(false)
    }
  }

  if (!canRead) {
    return (
      <>
        <PageHeader eyebrow="Accounts" title="Pricing Management" sub="Access restricted to Owner, Admin, and Accounts Head." />
        <EmptyState icon={IndianRupee} title="Restricted Section" sub="Your account does not have permission to view Pricing Management." />
      </>
    )
  }

  return (
    <>
      <PageHeader
        eyebrow="Factory-Wise & Work-Type Rates"
        title="Pricing Management"
        sub="Manage multiple prices per model, factory-wise and work-type rates, measurement units, custom fields, automatic totals, and price change history."
        actions={
          <>
            <button type="button" className={btnGhost} disabled={!items.length || exporting} onClick={exportExcel}>
              {exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} Export Excel (with Images)
            </button>
            {canWrite && (
              <button type="button" className={btnGhost} onClick={() => { setColDrafts(customCols.map((c) => ({ ...c }))); setColModalOpen(true) }}>
                <Columns3 size={14} /> Custom Fields
              </button>
            )}
            {canWrite && (
              <button
                type="button"
                className={btnPrimary}
                onClick={() => {
                  setForm(emptyPricing())
                  setExistingForModel([])
                  setDirty(false)
                  setFormOpen(true)
                }}
              >
                <Plus size={15} /> Add Price Entry
              </button>
            )}
          </>
        }
      />

      <section className="mb-6 grid grid-cols-1 gap-3.5 min-[360px]:grid-cols-2 xl:grid-cols-4 xl:gap-4">
        <StatCard label="Pricing Entries" value={stats.total} hint="Saved in database" icon={IndianRupee} accent="clay" />
        <StatCard label="Models Priced" value={stats.models} hint="Unique model numbers" icon={Columns3} accent="blue" />
        <StatCard label="Factories" value={stats.factories} hint="Factory-wise rates" icon={History} accent="gold" />
        <StatCard label="Avg. Rate" value={fmtINR(stats.avg)} hint="Across filtered entries" icon={Save} accent="sage" />
      </section>

      <section className="panel mb-5 flex flex-wrap items-center gap-2.5 p-3.5 sm:p-4">
        <div className="relative min-w-[200px] flex-1">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input type="search" className="inp !h-9 w-full !pl-9 !text-[12px]" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search model no, factory, work type, remarks…" />
        </div>
        <input className="inp !h-9 !w-40 !text-[12px]" value={factoryFilter} onChange={(e) => setFactoryFilter(e.target.value)} placeholder="Factory…" />
        <input className="inp !h-9 !w-40 !text-[12px]" value={workTypeFilter} onChange={(e) => setWorkTypeFilter(e.target.value)} placeholder="Work type…" />
        <select className="inp !h-9 !w-auto !text-[12px]" value={unitFilter} onChange={(e) => setUnitFilter(e.target.value)}>
          <option value="All">All units</option>
          {PRICING_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
        </select>
        <input type="date" className="inp !h-9 !w-auto !text-[12px]" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
        <input type="date" className="inp !h-9 !w-auto !text-[12px]" value={toDate} onChange={(e) => setToDate(e.target.value)} />
        {(q || factoryFilter || workTypeFilter || unitFilter !== 'All' || fromDate || toDate) && (
          <button type="button" className={btnSmall} onClick={() => { setQ(''); setFactoryFilter(''); setWorkTypeFilter(''); setUnitFilter('All'); setFromDate(''); setToDate('') }}>
            <RotateCcw size={12} /> Clear
          </button>
        )}
        {loading && <Loader2 size={14} className="animate-spin text-orange-600" />}
      </section>

      <section className="panel overflow-hidden">
        {items.length ? (
          <div className="table-wrapper" tabIndex={0}>
            <table className="tbl min-w-[1160px]">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Model Number</th>
                  <th>Product Image</th>
                  <th>Rate / Price</th>
                  <th>Qty</th>
                  <th>Total</th>
                  <th>Unit</th>
                  <th>Factory Name</th>
                  <th>Work Type</th>
                  <th>Date</th>
                  <th>Remarks</th>
                  {customCols.map((c) => <th key={c.key}>{c.label}</th>)}
                  <th className="!text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((r) => (
                  <tr key={r.id}>
                    <td className="font-mono text-[11px] font-bold text-slate-900">{r.pricing_code}</td>
                    <td>
                      <button type="button" onClick={() => r.model_no && go('model-detail', { modelNo: r.model_no })} className="font-mono text-[12px] font-bold text-orange-700 hover:underline">
                        {r.model_no || '—'}
                      </button>
                    </td>
                    <td>
                      {r.product_image_url ? (
                        <img src={r.product_image_url} alt={r.model_no} loading="lazy" className="h-11 w-12 rounded-lg bg-slate-50 object-contain ring-1 ring-slate-200" />
                      ) : '—'}
                    </td>
                    <td className="font-mono font-bold text-slate-900">{fmtINR(r.rate)}</td>
                    <td className="font-mono">{r.quantity}</td>
                    <td className="font-mono font-bold text-orange-700">{fmtINR(r.total_amount)}</td>
                    <td><Badge tone="stone">{r.effective_unit}</Badge></td>
                    <td className="font-medium text-slate-800">{r.factory_name || '—'}</td>
                    <td>{r.work_type || '—'}</td>
                    <td className="whitespace-nowrap font-mono text-[11.5px]">{fmtDate(r.price_date)}</td>
                    <td className="max-w-[180px] truncate">{r.remarks || '—'}</td>
                    {customCols.map((c) => (
                      <td key={c.key} className="max-w-[140px] truncate">{r.extra_cols?.[c.key] ?? '—'}</td>
                    ))}
                    <td className="!text-right">
                      <span className="inline-flex items-center gap-1">
                        <RemarksButton count={remarkCounts[String(r.id)] || 0} onClick={() => setRemarkTarget(r)} />
                        <button type="button" className={btnSmall} onClick={() => setHistoryTarget(r)} title="Price History">
                          <History size={12} />
                        </button>
                        {canWrite && (
                          <>
                            <button
                              type="button"
                              className={btnSmall}
                              onClick={() => {
                                setForm({ ...emptyPricing(), ...r, extra_cols: { ...(r.extra_cols || {}) } })
                                setExistingForModel(items.filter((x) => x.model_no === r.model_no && x.id !== r.id))
                                setDirty(false)
                                setFormOpen(true)
                              }}
                            >
                              <Pencil size={12} /> Edit
                            </button>
                            <button
                              type="button"
                              className={`${btnSmall} hover:!border-rose-300 hover:!bg-rose-50 hover:!text-rose-700`}
                              onClick={() => setConfirmDelete(r)}
                            >
                              <Trash2 size={12} />
                            </button>
                          </>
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
            icon={IndianRupee}
            title="No pricing entries found"
            sub="Add factory-wise or work-type prices for any model using model number or AI Image Search."
            action={canWrite && <button type="button" className={btnPrimary} onClick={() => { setForm(emptyPricing()); setFormOpen(true) }}><Plus size={14} /> Add Price Entry</button>}
          />
        )}
      </section>

      {formOpen && (
        <Modal
          wide
          title={form.id ? `Edit Pricing ${form.pricing_code}` : 'Add Pricing Entry'}
          sub="Select a model by number or AI Image Search to auto-populate its image and existing pricing records."
          onClose={() => setFormOpen(false)}
        >
          <form onSubmit={handleSave} className="grid gap-3.5 sm:grid-cols-2">
            <Field label="Model Number (Auto-fill & AI Image Search) *" className="sm:col-span-2">
              <ModelSelector
                value={form.model_no}
                onChange={(val) => { setDirty(true); setForm((p) => ({ ...p, model_no: val })) }}
                onSelectContext={(ctx) => {
                  const m = ctx?.model
                  setDirty(true)
                  if (m) {
                    setForm((p) => ({
                      ...p,
                      model_no: m.modelNo,
                      product_image_url: m.thumbPhotos?.[0] || m.photos?.[0] || '',
                      factory_name: p.factory_name || m.maker || '',
                    }))
                  }
                  setExistingForModel(ctx?.pricing_records || [])
                }}
              />
            </Field>

            {form.product_image_url && (
              <div className="sm:col-span-2 flex flex-wrap items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 p-2.5">
                <img src={form.product_image_url} alt={form.model_no} className="h-14 w-16 rounded-lg bg-white object-contain ring-1 ring-slate-200" />
                <div className="min-w-0 flex-1 text-[12px]">
                  <div className="font-mono font-bold text-orange-700">{form.model_no}</div>
                  {existingForModel.length > 0 ? (
                    <div className="mt-0.5 text-[11px] text-slate-600">
                      Existing rates: {existingForModel.slice(0, 3).map((x) => `${fmtINR(x.rate)} (${x.factory_name || x.effective_unit})`).join(' · ')}
                    </div>
                  ) : (
                    <div className="text-[11px] text-slate-500">No previous pricing records for this model</div>
                  )}
                </div>
              </div>
            )}

            <Field label="Rate / Price (₹) *">
              <input required type="number" min="0" step="any" className={`${inputCls} font-mono`} value={form.rate} onChange={(e) => { setDirty(true); setForm({ ...form, rate: e.target.value }) }} />
            </Field>
            <Field label="Quantity">
              <input type="number" min="0" step="any" className={`${inputCls} font-mono`} value={form.quantity} onChange={(e) => { setDirty(true); setForm({ ...form, quantity: e.target.value }) }} />
            </Field>
            <Field label="Measurement Unit">
              <select className={inputCls} value={form.unit} onChange={(e) => { setDirty(true); setForm({ ...form, unit: e.target.value }) }}>
                {PRICING_UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
              </select>
            </Field>
            {form.unit === 'Custom Units' && (
              <Field label="Custom Unit Name *">
                <input required className={inputCls} value={form.custom_unit} onChange={(e) => { setDirty(true); setForm({ ...form, custom_unit: e.target.value }) }} placeholder="e.g. Per Panel" />
              </Field>
            )}
            <Field label="Factory Name">
              <input className={inputCls} value={form.factory_name} onChange={(e) => { setDirty(true); setForm({ ...form, factory_name: e.target.value }) }} />
            </Field>
            <Field label="Work Type (optional)">
              <input className={inputCls} value={form.work_type} onChange={(e) => { setDirty(true); setForm({ ...form, work_type: e.target.value }) }} placeholder="e.g. 3D Floral / Zardozi" />
            </Field>
            <Field label="Date">
              <input type="date" className={inputCls} value={form.price_date} onChange={(e) => { setDirty(true); setForm({ ...form, price_date: e.target.value }) }} />
            </Field>
            <div className="flex flex-col justify-end rounded-xl border border-orange-200 bg-orange-50 px-3 py-2 text-right">
              <span className="text-[10px] font-bold uppercase tracking-wider text-orange-700">Auto-Calculated Total</span>
              <span className="font-mono text-[18px] font-bold text-slate-900">{fmtINR(liveTotal)}</span>
            </div>
            <Field label="Remarks" className="sm:col-span-2">
              <input className={inputCls} value={form.remarks} onChange={(e) => { setDirty(true); setForm({ ...form, remarks: e.target.value }) }} />
            </Field>

            {customCols.map((c) => (
              <Field key={c.key} label={c.label}>
                <input
                  type={c.type === 'date' ? 'date' : c.type === 'number' ? 'number' : 'text'}
                  className={inputCls}
                  value={form.extra_cols?.[c.key] ?? ''}
                  onChange={(e) => {
                    setDirty(true)
                    setForm((p) => ({ ...p, extra_cols: { ...(p.extra_cols || {}), [c.key]: e.target.value } }))
                  }}
                />
              </Field>
            ))}

            <div className="sm:col-span-2 flex justify-end gap-2 border-t border-slate-200 pt-3">
              <button type="button" className={btnGhost} onClick={() => setFormOpen(false)}>Cancel</button>
              <button type="submit" disabled={saving} className={btnPrimary}>
                {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                {form.id ? 'Update Price Entry' : 'Save Price Entry'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {historyTarget && (
        <Modal title={`Price History · ${historyTarget.pricing_code}`} sub={`Model ${historyTarget.model_no || '—'} · ${historyTarget.factory_name || '—'}`} onClose={() => setHistoryTarget(null)}>
          <ol className="max-h-80 space-y-2.5 overflow-y-auto border-l-2 border-slate-200 pl-4">
            {(historyTarget.history || []).map((h, i) => (
              <li key={i} className="relative text-[12px]">
                <span className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-orange-500" />
                <div className="font-semibold text-slate-900">{h.event} <span className="font-normal text-slate-500">by {h.byName} · {fmtDateTime(h.at)}</span></div>
                <div className="font-mono text-[11.5px] text-slate-700">
                  {h.prev_rate != null ? `${fmtINR(h.prev_rate)} → ` : ''}{fmtINR(h.rate)} × {h.quantity} = <strong>{fmtINR(h.total)}</strong> ({h.unit})
                </div>
              </li>
            ))}
          </ol>
        </Modal>
      )}

      <RemarksModal
        open={Boolean(remarkTarget)}
        onClose={() => {
          const prev = remarkTarget
          setRemarkTarget(null)
          if (prev?.id) {
            apiFetchRemarksBatch('pricing', [prev.id]).then((b) => setRemarkCounts((p) => ({ ...p, ...(b.counts || {}) }))).catch(() => {})
          }
        }}
        entityType="pricing"
        entityId={remarkTarget?.id}
        entityLabel={remarkTarget ? `${remarkTarget.pricing_code} · ${remarkTarget.model_no}` : ''}
        title={remarkTarget ? `Pricing Remarks · ${remarkTarget.pricing_code}` : ''}
      />

      {colModalOpen && (
        <Modal title="Custom Columns · Pricing Management" sub="Add, rename, reorder, change types, or remove columns (removed columns move to Recycle Bin)." onClose={() => setColModalOpen(false)}>
          <div className="space-y-4">
            <form
              onSubmit={async (e) => {
                e.preventDefault()
                if (!newColLabel.trim()) return
                const key = newColLabel.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `col_${Date.now()}`
                const next = [...colDrafts, { key, label: newColLabel.trim(), type: newColType }]
                setColDrafts(next)
                await handleSaveCols(next)
                setNewColLabel('')
              }}
              className="flex flex-wrap items-end gap-2"
            >
              <Field label="Field Name *" className="min-w-[160px] flex-1">
                <input required className={inputCls} value={newColLabel} onChange={(e) => setNewColLabel(e.target.value)} placeholder="e.g. GST %, MOQ" />
              </Field>
              <Field label="Type">
                <select className={inputCls} value={newColType} onChange={(e) => setNewColType(e.target.value)}>
                  <option value="text">Text</option>
                  <option value="number">Number</option>
                  <option value="date">Date</option>
                  <option value="currency">Currency</option>
                  <option value="multiline">Multi-line</option>
                </select>
              </Field>
              <button type="submit" className={btnPrimary}><Plus size={14} /> Add</button>
            </form>
            <div className="space-y-2 border-t border-slate-100 pt-3">
              {colDrafts.map((c, idx) => (
                <div key={c.key} className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[12px]">
                  <div className="flex gap-1">
                    <button type="button" disabled={idx === 0} onClick={() => { const n = [...colDrafts]; [n[idx - 1], n[idx]] = [n[idx], n[idx - 1]]; setColDrafts(n) }} className="flex h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white disabled:opacity-35"><ArrowUp size={12} /></button>
                    <button type="button" disabled={idx === colDrafts.length - 1} onClick={() => { const n = [...colDrafts]; [n[idx + 1], n[idx]] = [n[idx], n[idx + 1]]; setColDrafts(n) }} className="flex h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white disabled:opacity-35"><ArrowDown size={12} /></button>
                  </div>
                  <input className="inp !h-8 min-w-[120px] flex-1 !bg-white !text-[12px]" value={c.label} onChange={(e) => setColDrafts((p) => p.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x)))} />
                  <select className="inp !h-8 !w-auto !bg-white !text-[12px]" value={c.type || 'text'} onChange={(e) => setColDrafts((p) => p.map((x, i) => (i === idx ? { ...x, type: e.target.value } : x)))}>
                    <option value="text">Text</option>
                    <option value="number">Number</option>
                    <option value="date">Date</option>
                    <option value="currency">Currency</option>
                    <option value="multiline">Multi-line</option>
                  </select>
                  <button type="button" className={btnSmall} onClick={() => setColDrafts((p) => p.filter((_, i) => i !== idx))}>
                    <Trash2 size={12} />
                  </button>
                </div>
              ))}
              {!colDrafts.length && <p className="text-[12px] text-slate-500">No custom columns added yet.</p>}
            </div>
            <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
              <button type="button" className={btnGhost} onClick={() => setColModalOpen(false)}>Close</button>
              <button type="button" className={btnPrimary} onClick={async () => { await handleSaveCols(colDrafts); setColModalOpen(false) }}>Save Columns</button>
            </div>
          </div>
        </Modal>
      )}

      {confirmDelete && (
        <ConfirmDialog
          title={`Move pricing ${confirmDelete.pricing_code} to Recycle Bin?`}
          message={`Move this price entry for ${confirmDelete.model_no || 'this model'} to Recently Deleted? You can restore it within 30 days.`}
          confirmLabel="Move to Recycle Bin"
          onConfirm={async () => {
            await apiDeletePricing(confirmDelete.id)
            setConfirmDelete(null)
            await loadData()
            showToast('Pricing entry moved to Recently Deleted (Recycle Bin)')
          }}
          onClose={() => setConfirmDelete(null)}
        />
      )}
    </>
  )
}
