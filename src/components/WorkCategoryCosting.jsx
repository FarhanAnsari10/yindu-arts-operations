import { useMemo, useState } from 'react'
import { Check, FolderTree, Layers, Loader2, Pencil, Plus, Power, Trash2, X } from 'lucide-react'
import { apiCreateWorkCategory, apiDeleteWorkCategory, apiUpdateWorkCategory } from '../lib/api.js'
import { fmtINR, useStore } from '../lib/store.jsx'
import { Badge, Field, Modal, btnGhost, btnPrimary, btnSmall, inputCls } from './ui.jsx'

/** Exact required formula: Labour Cost = ((Hours * 60) + Minutes) / 60 * Hourly Rate */
export function computeWorkItemTotals(item) {
  const method = String(item.method || 'per_hour').toLowerCase()
  const hours = Math.max(0, Number(item.hours) || 0)
  const minutes = Math.max(0, Number(item.minutes) || 0)
  const hourlyRate = Math.max(0, Number(item.hourly_rate) || 0)
  const perMinuteRate = Math.max(0, Number(item.per_minute_rate) || 0)
  const quantity = Math.max(0, Number(item.quantity ?? 1) || 0)
  const ratePerPiece = Math.max(0, Number(item.rate_per_piece) || 0)
  const materialCost = Math.max(0, Number(item.material_cost) || 0)
  const additionalCharges = Math.max(0, Number(item.additional_charges) || 0)

  const totalMinutes = (hours * 60) + minutes
  let labourCost = 0
  if (method === 'per_minute' && perMinuteRate > 0 && hourlyRate === 0) {
    labourCost = totalMinutes * perMinuteRate
  } else {
    labourCost = (totalMinutes / 60) * hourlyRate
    if (perMinuteRate > 0 && hourlyRate === 0) {
      labourCost = totalMinutes * perMinuteRate
    }
  }
  const pieceCost = ratePerPiece > 0 && quantity > 0 ? quantity * ratePerPiece : 0
  const totalCost = labourCost + pieceCost + materialCost + additionalCharges
  return {
    totalMinutes,
    labourCost: Math.round(labourCost * 100) / 100,
    pieceCost: Math.round(pieceCost * 100) / 100,
    materialCost: Math.round(materialCost * 100) / 100,
    additionalCharges: Math.round(additionalCharges * 100) / 100,
    totalCost: Math.round(totalCost * 100) / 100,
  }
}

export function fmtMoney(val) {
  const n = Number(val || 0)
  return `₹${n.toLocaleString('en-IN', { minimumFractionDigits: n % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`
}

export function blankWorkItem(tree = []) {
  const main = tree[0]
  const sub = main?.children?.[0]
  const wt = sub?.children?.[0]
  return {
    _key: `wi-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    work_category_id: wt?.id || null,
    main_category: main?.name || '',
    subcategory: sub?.name || '',
    work_type: wt?.name || '',
    method: 'per_hour',
    hours: 0,
    minutes: 0,
    hourly_rate: wt?.default_hourly_rate || 0,
    per_minute_rate: 0,
    quantity: 1,
    rate_per_piece: 0,
    material_cost: 0,
    additional_charges: 0,
    notes: '',
  }
}

export function WorkCategoryCostingEditor({
  items = [],
  onChange,
  tree = [],
  readOnly = false,
  onManageCategories,
}) {
  const activeMains = useMemo(() => tree.filter((m) => m.is_active !== false), [tree])

  const totals = useMemo(() => {
    return items.reduce(
      (acc, it) => {
        const c = computeWorkItemTotals(it)
        acc.labour += c.labourCost
        acc.piece += c.pieceCost
        acc.material += c.materialCost
        acc.additional += c.additionalCharges
        acc.total += c.totalCost
        acc.minutes += c.totalMinutes
        return acc
      },
      { labour: 0, piece: 0, material: 0, additional: 0, total: 0, minutes: 0 },
    )
  }, [items])

  const updateRow = (idx, patch) => {
    onChange(items.map((row, i) => (i === idx ? { ...row, ...patch } : row)))
  }

  const removeRow = (idx) => {
    onChange(items.filter((_, i) => i !== idx))
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Layers size={15} className="text-orange-600" />
          <span className="lbl !mb-0">Embroidery &amp; Work Categories Breakdown ({items.length})</span>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onManageCategories && (
            <button type="button" className={btnSmall} onClick={onManageCategories}>
              <FolderTree size={12} /> Manage Categories
            </button>
          )}
          {!readOnly && (
            <button
              type="button"
              className={btnSmall}
              onClick={() => onChange([...items, blankWorkItem(activeMains)])}
            >
              <Plus size={12} /> Add Work Type
            </button>
          )}
        </div>
      </div>

      {items.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50/70 px-4 py-5 text-center text-[12px] text-slate-500">
          No work category entries added yet. Click <strong>Add Work Type</strong> to select from{' '}
          <strong>3D, Floral, Motifs &amp; Appliqué Work</strong> (3D Floral Work / Motif Work) or custom categories with individual hours, minutes, hourly rate, and material costs.
        </div>
      ) : (
        <div className="space-y-2.5">
          {items.map((row, idx) => {
            const mainNode = activeMains.find((m) => m.name === row.main_category) || null
            const subNodes = (mainNode?.children || []).filter((s) => s.is_active !== false)
            const subNode = subNodes.find((s) => s.name === row.subcategory) || null
            const wtNodes = (subNode?.children || []).filter((w) => w.is_active !== false)
            const calc = computeWorkItemTotals(row)
            return (
              <div key={row._key || row.id || idx} className="rounded-2xl border border-slate-200 bg-slate-50/60 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone="clay">#{idx + 1}</Badge>
                    <span className="text-[12px] font-bold text-slate-800">
                      {row.work_type || row.subcategory || row.main_category || 'Select Work Type'}
                    </span>
                    {calc.totalMinutes > 0 && (
                      <span className="font-mono text-[10.5px] text-slate-500">
                        ({Math.floor(calc.totalMinutes / 60)}h {Math.round(calc.totalMinutes % 60)}m)
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[13px] font-bold text-orange-700">
                      {fmtMoney(calc.totalCost)}
                    </span>
                    {!readOnly && (
                      <button
                        type="button"
                        onClick={() => removeRow(idx)}
                        className="flex h-7 w-7 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-600"
                        aria-label="Remove work item"
                      >
                        <X size={13} />
                      </button>
                    )}
                  </div>
                </div>

                <div className="grid gap-2.5 sm:grid-cols-3">
                  <label className="block">
                    <span className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-slate-500">Main Category</span>
                    <select
                      disabled={readOnly}
                      className="inp !h-9 !bg-white !text-[12px]"
                      value={row.main_category || ''}
                      onChange={(e) => {
                        const mName = e.target.value
                        const mObj = activeMains.find((m) => m.name === mName)
                        const sObj = (mObj?.children || []).find((s) => s.is_active !== false)
                        const wObj = (sObj?.children || []).find((w) => w.is_active !== false)
                        updateRow(idx, {
                          main_category: mName,
                          subcategory: sObj?.name || '',
                          work_type: wObj?.name || '',
                          work_category_id: wObj?.id || sObj?.id || mObj?.id || null,
                        })
                      }}
                    >
                      <option value="">Select category…</option>
                      {activeMains.map((m) => (
                        <option key={m.id} value={m.name}>{m.name}</option>
                      ))}
                    </select>
                  </label>

                  <label className="block">
                    <span className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-slate-500">Subcategory</span>
                    <select
                      disabled={readOnly || !subNodes.length}
                      className="inp !h-9 !bg-white !text-[12px]"
                      value={row.subcategory || ''}
                      onChange={(e) => {
                        const sName = e.target.value
                        const sObj = subNodes.find((s) => s.name === sName)
                        const wObj = (sObj?.children || []).find((w) => w.is_active !== false)
                        updateRow(idx, {
                          subcategory: sName,
                          work_type: wObj?.name || '',
                          work_category_id: wObj?.id || sObj?.id || null,
                        })
                      }}
                    >
                      <option value="">{subNodes.length ? 'Select subcategory…' : '—'}</option>
                      {subNodes.map((s) => (
                        <option key={s.id} value={s.name}>{s.name}</option>
                      ))}
                    </select>
                  </label>

                  <label className="block">
                    <span className="mb-1 block text-[10.5px] font-semibold uppercase tracking-wider text-slate-500">Work Type</span>
                    <select
                      disabled={readOnly || !wtNodes.length}
                      className="inp !h-9 !bg-white !text-[12px]"
                      value={row.work_type || ''}
                      onChange={(e) => {
                        const wName = e.target.value
                        const wObj = wtNodes.find((w) => w.name === wName)
                        updateRow(idx, {
                          work_type: wName,
                          work_category_id: wObj?.id || null,
                          hourly_rate: Number(row.hourly_rate) > 0 ? row.hourly_rate : (wObj?.default_hourly_rate || 0),
                        })
                      }}
                    >
                      <option value="">{wtNodes.length ? 'Select work type…' : '—'}</option>
                      {wtNodes.map((w) => (
                        <option key={w.id} value={w.name}>{w.name}</option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-6">
                  <label className="block">
                    <span className="mb-1 block text-[10.5px] font-semibold text-slate-500">Hours</span>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      disabled={readOnly}
                      className="inp !h-9 !bg-white font-mono !text-[12px]"
                      value={row.hours}
                      onChange={(e) => updateRow(idx, { hours: e.target.value })}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[10.5px] font-semibold text-slate-500">Minutes</span>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      disabled={readOnly}
                      className="inp !h-9 !bg-white font-mono !text-[12px]"
                      value={row.minutes}
                      onChange={(e) => updateRow(idx, { minutes: e.target.value })}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[10.5px] font-semibold text-slate-500">Hourly Rate (₹/hr)</span>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      disabled={readOnly}
                      className="inp !h-9 !bg-white font-mono !text-[12px]"
                      value={row.hourly_rate}
                      onChange={(e) => updateRow(idx, { hourly_rate: e.target.value })}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[10.5px] font-semibold text-slate-500">Material Cost (₹)</span>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      disabled={readOnly}
                      className="inp !h-9 !bg-white font-mono !text-[12px]"
                      value={row.material_cost}
                      onChange={(e) => updateRow(idx, { material_cost: e.target.value })}
                    />
                  </label>
                  <label className="block">
                    <span className="mb-1 block text-[10.5px] font-semibold text-slate-500">Add. Charges (₹)</span>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      disabled={readOnly}
                      className="inp !h-9 !bg-white font-mono !text-[12px]"
                      value={row.additional_charges}
                      onChange={(e) => updateRow(idx, { additional_charges: e.target.value })}
                    />
                  </label>
                  <div className="flex flex-col justify-end rounded-xl border border-orange-200 bg-white px-2.5 py-1.5 text-right">
                    <span className="text-[9.5px] font-bold uppercase tracking-wider text-slate-400">Labour / Total</span>
                    <span className="font-mono text-[11px] font-semibold text-slate-600">{fmtMoney(calc.labourCost)}</span>
                    <span className="font-mono text-[12.5px] font-bold text-orange-700">{fmtMoney(calc.totalCost)}</span>
                  </div>
                </div>
              </div>
            )
          })}

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-[12px]">
            <div className="flex flex-wrap items-center gap-3 text-slate-600">
              <span>Time: <strong className="font-mono text-slate-900">{Math.floor(totals.minutes / 60)}h {Math.round(totals.minutes % 60)}m</strong></span>
              <span>Labour: <strong className="font-mono text-slate-900">{fmtMoney(totals.labour)}</strong></span>
              <span>Material: <strong className="font-mono text-slate-900">{fmtMoney(totals.material)}</strong></span>
              <span>Add. Charges: <strong className="font-mono text-slate-900">{fmtMoney(totals.additional)}</strong></span>
            </div>
            <div className="font-mono text-[13.5px] font-bold text-orange-700">
              Work Items Subtotal: {fmtMoney(totals.total)}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export function WorkCategoryManagerModal({ open, onClose, tree = [], onReload }) {
  const { can, showToast } = useStore()
  const canEdit = can('orders:write')
  const [form, setForm] = useState({ name: '', level: 'work_type', parent_id: '', default_hourly_rate: 0 })
  const [saving, setSaving] = useState(false)
  const [editingId, setEditingId] = useState(null)
  const [editName, setEditName] = useState('')
  const [editRate, setEditRate] = useState(0)

  const flatOptions = useMemo(() => {
    const mains = []
    const subs = []
    for (const m of tree) {
      mains.push(m)
      for (const s of m.children || []) {
        subs.push({ ...s, mainName: m.name })
      }
    }
    return { mains, subs }
  }, [tree])

  if (!open) return null

  const handleAdd = async (e) => {
    e.preventDefault()
    if (!form.name.trim()) return
    setSaving(true)
    try {
      await apiCreateWorkCategory({
        name: form.name.trim(),
        level: form.level,
        parent_id: form.level === 'main' ? null : (Number(form.parent_id) || null),
        default_hourly_rate: Number(form.default_hourly_rate || 0),
      })
      setForm({ ...form, name: '', default_hourly_rate: 0 })
      await onReload?.()
      showToast('Work category added')
    } catch (err) {
      showToast(err?.message || 'Could not add category.')
    } finally {
      setSaving(false)
    }
  }

  const toggleActive = async (node) => {
    try {
      await apiUpdateWorkCategory(node.id, { is_active: !node.is_active })
      await onReload?.()
      showToast(`${node.name} ${node.is_active ? 'disabled' : 'enabled'}`)
    } catch (err) {
      showToast(err?.message || 'Could not update category.')
    }
  }

  const saveRename = async (id) => {
    try {
      await apiUpdateWorkCategory(id, { name: editName.trim(), default_hourly_rate: Number(editRate || 0) })
      setEditingId(null)
      await onReload?.()
      showToast('Category updated')
    } catch (err) {
      showToast(err?.message || 'Could not update category.')
    }
  }

  const removeCustom = async (node) => {
    try {
      await apiDeleteWorkCategory(node.id, !node.is_system)
      await onReload?.()
      showToast(node.is_system ? `${node.name} disabled` : `${node.name} deleted`)
    } catch (err) {
      showToast(err?.message || 'Could not delete category.')
    }
  }

  return (
    <Modal wide title="Manage Embroidery & Work Categories" sub="Add custom main categories, subcategories, or work types. Disable unused items without losing historical costing records." onClose={onClose}>
      <div className="space-y-5">
        {canEdit && (
          <form onSubmit={handleAdd} className="grid gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-12">
            <Field label="Level" className="sm:col-span-3">
              <select className={inputCls} value={form.level} onChange={(e) => setForm({ ...form, level: e.target.value, parent_id: '' })}>
                <option value="work_type">Work Type</option>
                <option value="subcategory">Subcategory</option>
                <option value="main">Main Category</option>
              </select>
            </Field>
            {form.level !== 'main' && (
              <Field label={form.level === 'subcategory' ? 'Parent Main Category' : 'Parent Subcategory'} className="sm:col-span-4">
                <select required className={inputCls} value={form.parent_id} onChange={(e) => setForm({ ...form, parent_id: e.target.value })}>
                  <option value="">Select parent…</option>
                  {form.level === 'subcategory'
                    ? flatOptions.mains.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)
                    : flatOptions.subs.map((s) => <option key={s.id} value={s.id}>{s.mainName} → {s.name}</option>)}
                </select>
              </Field>
            )}
            <Field label="Name *" className={form.level === 'main' ? 'sm:col-span-6' : 'sm:col-span-3'}>
              <input required className={inputCls} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Peacock Feather Motif" />
            </Field>
            <Field label="Default ₹/hr" className="sm:col-span-2">
              <input type="number" min="0" step="any" className={`${inputCls} font-mono`} value={form.default_hourly_rate} onChange={(e) => setForm({ ...form, default_hourly_rate: e.target.value })} />
            </Field>
            <div className="sm:col-span-12 flex justify-end">
              <button type="submit" disabled={saving} className={btnPrimary}>
                {saving ? <Loader2 size={14} className="animate-spin" /> : <Plus size={14} />} Add Category
              </button>
            </div>
          </form>
        )}

        <div className="max-h-[420px] space-y-3 overflow-y-auto pr-1">
          {tree.map((main) => (
            <div key={main.id} className="rounded-2xl border border-slate-200 bg-white p-3.5 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <strong className={`text-[13.5px] ${main.is_active ? 'text-slate-900' : 'text-slate-400 line-through'}`}>{main.name}</strong>
                  <Badge tone={main.is_active ? 'clay' : 'stone'}>Main</Badge>
                </div>
                {canEdit && (
                  <button type="button" className={btnSmall} onClick={() => toggleActive(main)}>
                    <Power size={11} /> {main.is_active ? 'Disable' : 'Enable'}
                  </button>
                )}
              </div>

              {(main.children || []).map((sub) => (
                <div key={sub.id} className="ml-3 rounded-xl border border-slate-200/80 bg-slate-50/70 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className={`text-[12.5px] font-bold ${sub.is_active ? 'text-slate-800' : 'text-slate-400 line-through'}`}>{sub.name}</span>
                      <Badge tone="blue">{(sub.children || []).length} types</Badge>
                    </div>
                    {canEdit && (
                      <button type="button" className={btnSmall} onClick={() => toggleActive(sub)}>
                        <Power size={11} /> {sub.is_active ? 'Disable' : 'Enable'}
                      </button>
                    )}
                  </div>
                  <div className="grid gap-1.5 sm:grid-cols-2">
                    {(sub.children || []).map((wt) => (
                      <div key={wt.id} className="flex items-center justify-between gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-[12px]">
                        {editingId === wt.id ? (
                          <div className="flex flex-1 items-center gap-1.5">
                            <input className="inp !h-7 flex-1 !text-[11.5px]" value={editName} onChange={(e) => setEditName(e.target.value)} />
                            <input type="number" className="inp !h-7 !w-16 font-mono !text-[11.5px]" value={editRate} onChange={(e) => setEditRate(e.target.value)} title="Default ₹/hr" />
                            <button type="button" className="flex h-7 w-7 items-center justify-center rounded bg-emerald-600 text-white" onClick={() => saveRename(wt.id)}>
                              <Check size={12} />
                            </button>
                            <button type="button" className="flex h-7 w-7 items-center justify-center rounded border border-slate-200 text-slate-600" onClick={() => setEditingId(null)}>
                              <X size={12} />
                            </button>
                          </div>
                        ) : (
                          <>
                            <span className={`truncate ${wt.is_active ? 'text-slate-800' : 'text-slate-400 line-through'}`}>
                              {wt.name}
                              {Number(wt.default_hourly_rate) > 0 && <span className="ml-1 font-mono text-[10.5px] text-slate-400">({fmtINR(wt.default_hourly_rate)}/hr)</span>}
                            </span>
                            {canEdit && (
                              <span className="flex shrink-0 items-center gap-1">
                                <button
                                  type="button"
                                  title="Edit"
                                  onClick={() => {
                                    setEditingId(wt.id)
                                    setEditName(wt.name)
                                    setEditRate(wt.default_hourly_rate || 0)
                                  }}
                                  className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-800"
                                >
                                  <Pencil size={11} />
                                </button>
                                <button
                                  type="button"
                                  title={wt.is_active ? 'Disable' : 'Enable'}
                                  onClick={() => toggleActive(wt)}
                                  className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-amber-700"
                                >
                                  <Power size={11} />
                                </button>
                                {!wt.is_system && (
                                  <button type="button" title="Delete custom" onClick={() => removeCustom(wt)} className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600">
                                    <Trash2 size={11} />
                                  </button>
                                )}
                              </span>
                            )}
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>

        <div className="flex justify-end border-t border-slate-200 pt-3">
          <button type="button" className={btnGhost} onClick={onClose}>Done</button>
        </div>
      </div>
    </Modal>
  )
}
