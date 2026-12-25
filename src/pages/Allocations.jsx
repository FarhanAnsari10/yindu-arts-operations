import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, ArrowDownUp, Boxes, Check, Clock, Download, History, ImagePlus, Loader2, PackageCheck, Plus, Save, ShieldAlert, Sparkles, X } from 'lucide-react'
import { apiDownloadAllocationsExport, apiFetchRemarksBatch, apiGetModelMaterials, apiSaveModelMaterials } from '../lib/api.js'
import { filesToDataURLs } from '../lib/clip.js'
import { CATEGORIES } from '../lib/seed.js'
import { fmtDateTime, fmtINR, todayISO, useStore } from '../lib/store.jsx'
import { ModelSelector } from '../components/ModelPicker.jsx'
import { RemarksButton, RemarksModal } from '../components/RemarksPanel.jsx'
import { Badge, EmptyState, Field, PageHeader, StatCard, avatarCls, btnGhost, btnPrimary, btnSmall, inputCls, statusTone } from '../components/ui.jsx'

const FILTERS = ['All', 'Pending', 'Approved', 'Rejected']

const availTone = (st) => {
  if (st === 'Available') return 'sage'
  if (st === 'Insufficient' || st === 'Low Stock') return 'gold'
  if (st === 'Unavailable') return 'rose'
  return 'stone'
}

export default function Allocations() {
  const {
    db,
    backend,
    currentUser,
    materials,
    materialMovements,
    submitAllocation,
    decideAllocation,
    addModel,
    addMaterial,
    updateMaterial,
    refreshMaterials,
    isOwner,
    can,
    showToast,
  } = useStore()

  const [sectionTab, setSectionTab] = useState('queue') // queue | inventory | movements
  const [filter, setFilter] = useState('Pending')
  const [mineOnly, setMineOnly] = useState(false)
  const [form, setForm] = useState({ materialId: '', material: '', requiredQty: '', unit: 'pcs', modelNo: '', note: '' })
  const [selectedModel, setSelectedModel] = useState(null)
  const [modelBom, setModelBom] = useState([])
  const [loadingBom, setLoadingBom] = useState(false)
  const [savingBom, setSavingBom] = useState(false)

  // Dedicated Inline Create Model toggle & state inside Material Management
  const [createModelMode, setCreateModelMode] = useState(false)
  const [newModelForm, setNewModelForm] = useState({
    modelNo: '',
    name: '',
    category: CATEGORIES[0],
    maker: '',
    material: '',
    cost: '',
    modelDate: todayISO(),
  })
  const [newModelFiles, setNewModelFiles] = useState([])
  const [newModelUrls, setNewModelUrls] = useState([])
  const [creatingModel, setCreatingModel] = useState(false)
  const newModelFileRef = useRef(null)

  const [expanded, setExpanded] = useState({})
  const [deciding, setDeciding] = useState(null)
  const [decisionNote, setDecisionNote] = useState('')
  const [submittingReq, setSubmittingReq] = useState(false)

  // Inventory add/restock
  const [newMatOpen, setNewMatOpen] = useState(false)
  const [matForm, setMatForm] = useState({ name: '', category: 'Thread', unit: 'pcs', stock_qty: 0, reorder_level: 5, unit_cost: 0 })
  const [restockTarget, setRestockTarget] = useState(null)
  const [restockDelta, setRestockDelta] = useState('')
  const [restockNote, setRestockNote] = useState('')
  const [remarkTarget, setRemarkTarget] = useState(null)
  const [allocRemarkCounts, setAllocRemarkCounts] = useState({})
  const [matRemarkCounts, setMatRemarkCounts] = useState({})

  const canManageStock = can('orders:write')
  const isOnline = backend?.status === 'online'

  useEffect(() => {
    if (isOnline) refreshMaterials()
  }, [isOnline, refreshMaterials])

  useEffect(() => {
    if (!isOnline) return
    if (db.allocations.length) {
      apiFetchRemarksBatch('allocation', db.allocations.map((a) => a.id))
        .then((b) => setAllocRemarkCounts(b.counts || {}))
        .catch(() => {})
    }
    if (materials.length) {
      apiFetchRemarksBatch('material', materials.map((m) => m.id))
        .then((b) => setMatRemarkCounts(b.counts || {}))
        .catch(() => {})
    }
  }, [isOnline, db.allocations, materials])

  const loadBomForModel = async (modelNo) => {
    if (!modelNo || !isOnline) {
      setModelBom([])
      return
    }
    setLoadingBom(true)
    try {
      const res = await apiGetModelMaterials(modelNo)
      setModelBom(res.items || [])
    } catch {
      setModelBom([])
    } finally {
      setLoadingBom(false)
    }
  }

  const handleModelContext = (ctx) => {
    const m = ctx?.model || db.models.find((x) => x.modelNo === form.modelNo)
    setSelectedModel(m || null)
    if (ctx?.material_requirements) {
      setModelBom(ctx.material_requirements)
    } else if (m?.modelNo) {
      loadBomForModel(m.modelNo)
    }
    if (m?.material && !form.material) {
      const match = materials.find((x) => x.name.toLowerCase().includes(m.material.toLowerCase()))
      if (match) {
        setForm((p) => ({ ...p, materialId: String(match.id), material: match.name, unit: match.unit }))
      }
    }
  }

  const createInlineModel = async (e) => {
    e.preventDefault()
    if (!newModelForm.name.trim()) return showToast('Enter a design name to create a model.')
    setCreatingModel(true)
    try {
      const created = await addModel(newModelForm, newModelUrls, newModelFiles)
      setSelectedModel(created)
      setForm((p) => ({ ...p, modelNo: created.modelNo }))
      setCreateModelMode(false)
      setNewModelForm({ modelNo: '', name: '', category: CATEGORIES[0], maker: '', material: '', cost: '', modelDate: todayISO() })
      setNewModelFiles([])
      setNewModelUrls([])
      showToast(`Model ${created.modelNo} created & selected`)
    } catch (err) {
      showToast(err?.message || 'Could not create model.')
    } finally {
      setCreatingModel(false)
    }
  }

  const selectedMatObj = useMemo(() => {
    if (form.materialId) {
      const byId = materials.find((m) => String(m.id) === String(form.materialId))
      if (byId) return byId
    }
    const clean = form.material.trim().toLowerCase()
    return clean ? materials.find((m) => m.name.toLowerCase() === clean) : null
  }, [materials, form.materialId, form.material])

  const liveShortage = useMemo(() => {
    const req = Number(form.requiredQty || 0)
    if (!selectedMatObj || req <= 0) return null
    const avail = Number(selectedMatObj.stock_qty || 0)
    const shortage = Math.max(0, Math.round((req - avail) * 1000) / 1000)
    return {
      available: avail,
      shortage,
      status: avail <= 0 ? 'Unavailable' : avail < req ? 'Insufficient' : 'Available',
    }
  }, [selectedMatObj, form.requiredQty])

  const visible = useMemo(
    () =>
      db.allocations.filter(
        (a) =>
          (filter === 'All' || a.status === filter) &&
          (!mineOnly || a.requestedBy === currentUser?.id || a.requestedBy === currentUser?.uid),
      ),
    [db.allocations, filter, mineOnly, currentUser],
  )

  const counts = useMemo(
    () => ({
      pending: db.allocations.filter((a) => a.status === 'Pending').length,
      approved: db.allocations.filter((a) => a.status === 'Approved').length,
      rejected: db.allocations.filter((a) => a.status === 'Rejected').length,
      shortages: materials.filter((m) => m.status === 'Unavailable' || m.status === 'Low Stock').length,
    }),
    [db.allocations, materials],
  )

  const submit = async (e) => {
    e.preventDefault()
    if (!form.material.trim() || !(Number(form.requiredQty) > 0)) return
    setSubmittingReq(true)
    try {
      await submitAllocation({
        materialId: form.materialId ? Number(form.materialId) : undefined,
        material: form.material.trim(),
        requiredQty: Number(form.requiredQty),
        unit: form.unit || selectedMatObj?.unit || 'pcs',
        qty: `${Number(form.requiredQty)} ${form.unit || selectedMatObj?.unit || 'pcs'}`,
        modelNo: form.modelNo.trim(),
        note: form.note.trim(),
      })
      setForm({ materialId: '', material: '', requiredQty: '', unit: 'pcs', modelNo: form.modelNo, note: '' })
    } catch (err) {
      showToast(err?.message || 'Could not submit allocation request.')
    } finally {
      setSubmittingReq(false)
    }
  }

  const decide = async (a, decision, force = false) => {
    const ok = await decideAllocation(a.id, decision, decisionNote, force)
    if (ok) {
      setDeciding(null)
      setDecisionNote('')
      if (selectedModel?.modelNo) loadBomForModel(selectedModel.modelNo)
    }
  }

  const addBomRow = () => {
    const first = materials[0]
    setModelBom((prev) => [
      ...prev,
      {
        material_id: first?.id || null,
        material_name: first?.name || '',
        required_qty: 1,
        unit: first?.unit || 'pcs',
        available_qty: first?.stock_qty ?? 0,
        shortage_qty: Math.max(0, 1 - (first?.stock_qty ?? 0)),
        status: !first ? 'Unavailable' : first.stock_qty <= 0 ? 'Unavailable' : first.stock_qty < 1 ? 'Insufficient' : 'Available',
      },
    ])
  }

  const saveBom = async () => {
    if (!selectedModel?.modelNo || !isOnline) return
    setSavingBom(true)
    try {
      const res = await apiSaveModelMaterials(selectedModel.modelNo, modelBom)
      setModelBom(res.items || [])
      showToast(`Material requirements saved for ${selectedModel.modelNo}`)
    } catch (err) {
      showToast(err?.message || 'Could not save BOM requirements.')
    } finally {
      setSavingBom(false)
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="Inventory · Model BOM · Owner Approvals"
        title="Material Management & Approvals"
        sub="Select or create a model to inspect required vs available stock shortages, submit material requests, and approve stock deductions cleanly (owner only)."
        actions={
          <div className="inline-flex rounded-xl bg-slate-100 p-1" role="tablist">
            {[
              ['queue', 'Requests & BOM'],
              ['inventory', `Stock Inventory (${materials.length})`],
              ['movements', `Movement History (${materialMovements.length})`],
            ].map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={sectionTab === id}
                onClick={() => setSectionTab(id)}
                className={`rounded-lg px-3 py-1.5 text-[12px] font-semibold transition ${
                  sectionTab === id ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        }
      />

      <section className="mb-6 grid grid-cols-1 gap-3.5 min-[360px]:grid-cols-2 xl:grid-cols-4 xl:gap-4">
        <StatCard
          label={isOwner ? 'Pending your decision' : 'Pending approval'}
          value={counts.pending}
          hint={isOwner ? 'Stock deducts on approval' : 'Waiting on owner'}
          icon={Clock}
          accent="gold"
          index={1}
          onClick={() => {
            setSectionTab('queue')
            setFilter('Pending')
          }}
        />
        <StatCard label="Approved" value={counts.approved} hint="Stock updated automatically" icon={Check} accent="sage" index={2} onClick={() => setFilter('Approved')} />
        <StatCard label="Rejected" value={counts.rejected} hint="Stock left untouched" icon={X} accent="rose" index={3} onClick={() => setFilter('Rejected')} />
        <StatCard label="Low / Unavailable Stock" value={counts.shortages} hint="Materials needing restock" icon={AlertTriangle} accent="clay" index={4} onClick={() => setSectionTab('inventory')} />
      </section>

      {sectionTab === 'queue' && (
        <div className="mb-5 grid items-start gap-5 xl:grid-cols-[1.15fr_1.65fr]">
          <div className="space-y-5">
            {/* Inline Create Model Toggle / Existing Model Selector */}
            <section className="panel p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-display text-[19px] text-slate-900">Model Context &amp; Shortages</h2>
                  <p className="mt-0.5 text-[12px] text-slate-500">Pick a model or toggle Create Model right here.</p>
                </div>
                {can('catalogue:write') && (
                  <button
                    type="button"
                    onClick={() => setCreateModelMode((v) => !v)}
                    className={createModelMode ? btnPrimary : btnSmall}
                  >
                    <Plus size={13} /> {createModelMode ? 'Back to Select Model' : 'Create Model'}
                  </button>
                )}
              </div>

              {createModelMode ? (
                <form onSubmit={createInlineModel} className="mt-4 grid gap-3 rounded-2xl border border-orange-200 bg-orange-50/40 p-4 sm:grid-cols-2">
                  <div className="sm:col-span-2 flex items-center justify-between">
                    <span className="text-[12px] font-bold text-orange-900">Quick-Register New Model</span>
                    <button type="button" className={btnSmall} onClick={() => newModelFileRef.current?.click()}>
                      <ImagePlus size={12} /> {newModelFiles.length ? `${newModelFiles.length} photo(s)` : 'Add Photos'}
                    </button>
                    <input
                      ref={newModelFileRef}
                      type="file"
                      accept="image/*"
                      multiple
                      className="hidden"
                      onChange={async (e) => {
                        const files = [...(e.target.files || [])]
                        e.target.value = ''
                        if (!files.length) return
                        setNewModelFiles(files)
                        setNewModelUrls(await filesToDataURLs(files))
                      }}
                    />
                  </div>
                  <Field label="Model No (blank = auto)">
                    <input className={`${inputCls} font-mono`} value={newModelForm.modelNo} onChange={(e) => setNewModelForm({ ...newModelForm, modelNo: e.target.value })} placeholder="Auto-assign" />
                  </Field>
                  <Field label="Design Name *">
                    <input required className={inputCls} value={newModelForm.name} onChange={(e) => setNewModelForm({ ...newModelForm, name: e.target.value })} placeholder="e.g. Zardozi Pallu" />
                  </Field>
                  <Field label="Category">
                    <select className={inputCls} value={newModelForm.category} onChange={(e) => setNewModelForm({ ...newModelForm, category: e.target.value })}>
                      {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
                    </select>
                  </Field>
                  <Field label="Maker / Karigar">
                    <input className={inputCls} value={newModelForm.maker} onChange={(e) => setNewModelForm({ ...newModelForm, maker: e.target.value })} />
                  </Field>
                  <Field label="Primary Material">
                    <input className={inputCls} value={newModelForm.material} onChange={(e) => setNewModelForm({ ...newModelForm, material: e.target.value })} />
                  </Field>
                  <Field label="Unit Cost (₹)">
                    <input type="number" min="0" className={inputCls} value={newModelForm.cost} onChange={(e) => setNewModelForm({ ...newModelForm, cost: e.target.value })} />
                  </Field>
                  <div className="sm:col-span-2 flex justify-end gap-2">
                    <button type="button" className={btnGhost} onClick={() => setCreateModelMode(false)}>Cancel</button>
                    <button type="submit" disabled={creatingModel} className={btnPrimary}>
                      {creatingModel ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
                      {creatingModel ? 'Creating…' : 'Create & Select Model'}
                    </button>
                  </div>
                </form>
              ) : (
                <div className="mt-4 space-y-3">
                  <ModelSelector
                    value={form.modelNo}
                    onChange={(v) => {
                      setForm((p) => ({ ...p, modelNo: v }))
                      if (!v) {
                        setSelectedModel(null)
                        setModelBom([])
                      }
                    }}
                    onSelectContext={handleModelContext}
                    placeholder="Select existing model or use AI Photo search…"
                  />

                  {selectedModel && (
                    <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-3">
                      <div className="flex items-start gap-3">
                        <div className="flex gap-1.5 overflow-x-auto">
                          {(selectedModel.thumbPhotos || selectedModel.photos || []).slice(0, 3).map((src, i) => (
                            <img key={i} src={src} alt="" className="h-14 w-14 shrink-0 rounded-xl bg-white object-contain p-0.5 ring-1 ring-slate-200" />
                          ))}
                        </div>
                        <div className="min-w-0 flex-1">
                          <div className="font-mono text-[12px] font-bold text-orange-700">{selectedModel.modelNo}</div>
                          <div className="truncate text-[13.5px] font-semibold text-slate-900">{selectedModel.name}</div>
                          <div className="text-[11px] text-slate-500">
                            {selectedModel.category} · {selectedModel.material || 'Material not specified'}
                          </div>
                        </div>
                      </div>

                      <div className="border-t border-slate-200 pt-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600">
                            Required Materials &amp; Shortages {loadingBom ? '…' : `(${modelBom.length})`}
                          </span>
                          <div className="flex gap-1.5">
                            {can('catalogue:write') && isOnline && (
                              <>
                                <button type="button" className={btnSmall} onClick={addBomRow}>
                                  <Plus size={11} /> BOM Row
                                </button>
                                <button type="button" disabled={savingBom} className={btnSmall} onClick={saveBom}>
                                  {savingBom ? <Loader2 size={11} className="animate-spin" /> : <Save size={11} />} Save BOM
                                </button>
                              </>
                            )}
                          </div>
                        </div>

                        {modelBom.length > 0 ? (
                          <div className="mt-2 space-y-2">
                            {modelBom.map((row, idx) => (
                              <div key={idx} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-2.5 text-[11.5px]">
                                <div className="flex min-w-[160px] flex-1 items-center gap-2">
                                  <select
                                    className="inp !h-8 !text-[11.5px]"
                                    value={row.material_id || ''}
                                    onChange={(e) => {
                                      const mat = materials.find((m) => String(m.id) === e.target.value)
                                      if (!mat) return
                                      setModelBom((prev) =>
                                        prev.map((x, i) =>
                                          i === idx
                                            ? {
                                                ...x,
                                                material_id: mat.id,
                                                material_name: mat.name,
                                                unit: mat.unit,
                                                available_qty: mat.stock_qty,
                                                shortage_qty: Math.max(0, Number(x.required_qty || 0) - mat.stock_qty),
                                                status: mat.stock_qty <= 0 ? 'Unavailable' : mat.stock_qty < Number(x.required_qty || 0) ? 'Insufficient' : 'Available',
                                              }
                                            : x,
                                        ),
                                      )
                                    }}
                                  >
                                    <option value="">{row.material_name || 'Select material'}</option>
                                    {materials.map((m) => (
                                      <option key={m.id} value={m.id}>
                                        {m.name} (Stock: {m.stock_qty} {m.unit})
                                      </option>
                                    ))}
                                  </select>
                                  <input
                                    type="number"
                                    min="0.1"
                                    step="any"
                                    className="inp !h-8 !w-20 font-mono !text-[11.5px]"
                                    value={row.required_qty}
                                    onChange={(e) => {
                                      const rq = Number(e.target.value || 0)
                                      const avail = Number(row.available_qty || 0)
                                      setModelBom((prev) =>
                                        prev.map((x, i) =>
                                          i === idx
                                            ? {
                                                ...x,
                                                required_qty: rq,
                                                shortage_qty: Math.max(0, Math.round((rq - avail) * 1000) / 1000),
                                                status: avail <= 0 ? 'Unavailable' : avail < rq ? 'Insufficient' : 'Available',
                                              }
                                            : x,
                                        ),
                                      )
                                    }}
                                  />
                                  <span className="text-slate-500">{row.unit}</span>
                                </div>
                                <div className="flex items-center gap-1.5">
                                  <Badge tone={availTone(row.status)}>
                                    {row.status}
                                    {row.shortage_qty > 0 ? ` · Short ${row.shortage_qty}` : ''}
                                  </Badge>
                                  <button
                                    type="button"
                                    className={btnSmall}
                                    onClick={() =>
                                      setForm((p) => ({
                                        ...p,
                                        materialId: row.material_id ? String(row.material_id) : '',
                                        material: row.material_name,
                                        requiredQty: String(row.required_qty),
                                        unit: row.unit || 'pcs',
                                      }))
                                    }
                                  >
                                    Request
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        ) : (
                          <p className="mt-1.5 text-[11.5px] text-slate-500">No BOM materials assigned to {selectedModel.modelNo} yet.</p>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </section>

            {/* Allocation Request Form */}
            <form onSubmit={submit} className="panel p-5 sm:p-6">
              <h2 className="font-display text-[19px] text-slate-900">Submit Material Allocation Request</h2>
              <p className="mt-1 text-[12px] text-slate-500">
                Sent to the owner as <Badge tone="gold" dot>Pending</Badge>. Stock quantities update only upon owner approval.
              </p>
              <div className="mt-4 grid gap-3.5">
                <Field label="Select Material from Inventory *">
                  <select
                    className={inputCls}
                    value={form.materialId}
                    onChange={(e) => {
                      const mat = materials.find((m) => String(m.id) === e.target.value)
                      setForm({
                        ...form,
                        materialId: e.target.value,
                        material: mat ? mat.name : form.material,
                        unit: mat ? mat.unit : form.unit,
                      })
                    }}
                  >
                    <option value="">Custom / type material name below…</option>
                    {materials.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} — {m.stock_qty} {m.unit} ({m.status})
                      </option>
                    ))}
                  </select>
                </Field>
                {!form.materialId && (
                  <Field label="Or Enter Material Name *">
                    <input
                      required
                      className={inputCls}
                      value={form.material}
                      onChange={(e) => setForm({ ...form, material: e.target.value })}
                      placeholder="e.g. Antique zari thread"
                    />
                  </Field>
                )}

                <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
                  <Field label="Required Quantity *">
                    <input
                      required
                      type="number"
                      min="0.01"
                      step="any"
                      className={`${inputCls} font-mono`}
                      value={form.requiredQty}
                      onChange={(e) => setForm({ ...form, requiredQty: e.target.value })}
                      placeholder="24"
                    />
                  </Field>
                  <Field label="Unit">
                    <input
                      className={inputCls}
                      value={form.unit}
                      onChange={(e) => setForm({ ...form, unit: e.target.value })}
                      placeholder="spools / kg / m / pcs"
                    />
                  </Field>
                </div>

                {liveShortage && (
                  <div
                    className={`flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-[12px] ${
                      liveShortage.shortage > 0
                        ? 'border-amber-200 bg-amber-50 text-amber-900'
                        : 'border-emerald-200 bg-emerald-50 text-emerald-900'
                    }`}
                  >
                    <span>
                      Available Stock: <strong className="font-mono">{liveShortage.available} {form.unit}</strong>
                    </span>
                    <Badge tone={availTone(liveShortage.status)}>
                      {liveShortage.shortage > 0 ? `Shortage: ${liveShortage.shortage} ${form.unit}` : 'In Stock'}
                    </Badge>
                  </div>
                )}

                <Field label="Remarks / Note for Owner">
                  <textarea
                    className={inputCls}
                    rows={2}
                    value={form.note}
                    onChange={(e) => setForm({ ...form, note: e.target.value })}
                    placeholder="Urgency, order reference, remarks (preserved in history)…"
                  />
                </Field>
                <button type="submit" disabled={submittingReq} className={`${btnPrimary} justify-center`}>
                  {submittingReq ? <Loader2 size={15} className="animate-spin" /> : <Plus size={15} />}
                  Submit Allocation Request
                </button>
              </div>
              <p className="mt-3.5 flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-[11px] leading-relaxed text-slate-600">
                <ShieldAlert size={14} className="mt-0.5 shrink-0 text-orange-600" aria-hidden="true" />
                <span>Requesters cannot approve their own requests; owner approval is enforced by backend security.</span>
              </p>
            </form>
          </div>

          {/* Right side: Approval Queue */}
          <section className="panel overflow-hidden">
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-4 pt-5 sm:px-6">
              <div className="inline-flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1" role="tablist" aria-label="Filter requests">
                {FILTERS.map((f) => (
                  <button
                    key={f}
                    type="button"
                    role="tab"
                    aria-selected={filter === f}
                    onClick={() => setFilter(f)}
                    className={`rounded-lg px-3 py-1.5 text-[11.5px] font-semibold transition ${
                      filter === f ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {f}
                    {f !== 'All' && <span className="ml-1.5 font-mono opacity-70 tabular-nums">{counts[f.toLowerCase()]}</span>}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-2">
                {can('reports:export') && isOnline && (
                  <button type="button" className={btnSmall} onClick={() => apiDownloadAllocationsExport().catch((e) => showToast(e?.message || 'Export failed'))}>
                    <Download size={12} /> Export Excel
                  </button>
                )}
                <label className="flex cursor-pointer items-center gap-2 text-[12px] font-medium text-slate-600">
                  <input type="checkbox" className="inp-check" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} /> Only mine
                </label>
              </div>
            </div>

            {visible.length ? (
              <div className="divide-y divide-slate-200 border-t border-slate-200">
                {visible.map((a) => {
                  const mine = a.requestedBy === currentUser?.id || a.requestedBy === currentUser?.uid
                  const requester = db.users.find((u) => u.id === a.requestedBy || u.uid === a.requestedBy)
                  const open = expanded[a.id]
                  const hasShortage = a.shortageQty != null && a.shortageQty > 0
                  return (
                    <article key={a.id} className="px-5 py-4 transition hover:bg-slate-50/70 sm:px-6">
                      <div className="flex flex-wrap items-start justify-between gap-3">
                        <div className="flex min-w-0 flex-1 items-start gap-3">
                          <span className={avatarCls(requester?.tint)}>{requester?.initials || '—'}</span>
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-mono text-[11.5px] font-bold text-orange-600">{a.id}</span>
                              <Badge tone={statusTone(a.status)} dot>
                                {a.status}
                              </Badge>
                              {a.modelNo && <Badge tone="stone">{a.modelNo}</Badge>}
                              {a.availabilityStatus && (
                                <Badge tone={availTone(a.availabilityStatus)}>
                                  {a.availabilityStatus}
                                  {hasShortage ? ` (Short ${a.shortageQty})` : ''}
                                </Badge>
                              )}
                              {mine && <Badge tone="blue">Your request</Badge>}
                            </div>
                            <div className="mt-1.5 break-words text-[14px] font-semibold text-slate-900">
                              {a.material} <span className="font-medium text-slate-500">· {a.qty}</span>
                            </div>
                            <div className="mt-0.5 break-words text-[11.5px] text-slate-500">
                              {a.requestedByName} · {fmtDateTime(a.createdAt)}
                              {a.availableQty != null ? ` · Stock: ${a.availableQty} ${a.unit}` : ''}
                              {a.note ? ` · “${a.note}”` : ''}
                            </div>
                            {a.status !== 'Pending' && (
                              <div className="mt-1 text-[11.5px] font-medium text-slate-600">
                                Decided by {a.decidedByName} · {fmtDateTime(a.decidedAt)}
                              </div>
                            )}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <RemarksButton
                            label="Remarks"
                            count={allocRemarkCounts[String(a.id)] || 0}
                            onClick={() =>
                              setRemarkTarget({
                                entityType: 'allocation',
                                entityId: a.id,
                                entityLabel: `${a.id} · ${a.material}`,
                                defaultType: 'approval',
                                allowedTypes: ['general', 'approval', 'rejection', 'update'],
                                title: `Allocation Remarks · ${a.id}`,
                              })
                            }
                          />
                          <button
                            type="button"
                            className={btnSmall}
                            aria-expanded={!!open}
                            onClick={() => setExpanded({ ...expanded, [a.id]: !open })}
                          >
                            <History size={12} /> History
                          </button>
                          {a.status === 'Pending' &&
                            (mine ? (
                              <span className="px-1.5 text-[11.5px] font-medium text-slate-500">Cannot decide own request</span>
                            ) : isOwner ? (
                              deciding === a.id ? (
                                <span className="flex flex-wrap items-center gap-1.5">
                                  <button
                                    type="button"
                                    className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-600 px-3 text-[11.5px] font-semibold text-white transition hover:bg-emerald-700"
                                    onClick={() => decide(a, 'approve', false)}
                                  >
                                    <Check size={13} /> Approve
                                  </button>
                                  {hasShortage && (
                                    <button
                                      type="button"
                                      className="inline-flex h-8 items-center gap-1 rounded-lg bg-amber-600 px-2.5 text-[11px] font-semibold text-white transition hover:bg-amber-700"
                                      onClick={() => decide(a, 'approve', true)}
                                      title="Approve despite inventory shortage"
                                    >
                                      Force Approve
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="inline-flex h-8 items-center gap-1 rounded-lg bg-rose-600 px-3 text-[11.5px] font-semibold text-white transition hover:bg-rose-700"
                                    onClick={() => decide(a, 'reject', false)}
                                  >
                                    <X size={13} /> Reject
                                  </button>
                                  <button type="button" className={btnSmall} onClick={() => setDeciding(null)}>
                                    Cancel
                                  </button>
                                </span>
                              ) : (
                                <button type="button" className={btnPrimary} style={{ height: 32 }} onClick={() => setDeciding(a.id)}>
                                  Review request
                                </button>
                              )
                            ) : (
                              <span className="px-1.5 text-[11.5px] font-medium text-slate-500">Owner to decide</span>
                            ))}
                        </div>
                      </div>

                      {deciding === a.id && isOwner && !mine && (
                        <div className="mt-3.5 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                          <label className="lbl">Decision note (optional — stored in request &amp; movement history)</label>
                          <textarea
                            autoFocus
                            className={inputCls}
                            rows={2}
                            value={decisionNote}
                            onChange={(e) => setDecisionNote(e.target.value)}
                            placeholder="e.g. Approved — issue from Store Room B."
                          />
                        </div>
                      )}

                      {open && (
                        <ol className="mt-3.5 space-y-2.5 border-l-2 border-slate-200 pl-4">
                          {(a.history || []).map((h, i) => (
                            <li key={i} className="relative text-[12px]">
                              <span className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-orange-500" />
                              <span className="font-semibold text-slate-900">{h.event}</span>{' '}
                              <span className="text-slate-500">
                                by {h.byName} · {fmtDateTime(h.at)}
                              </span>
                              {h.note && <span className="mt-0.5 block text-slate-600">“{h.note}”</span>}
                            </li>
                          ))}
                        </ol>
                      )}
                    </article>
                  )
                })}
              </div>
            ) : (
              <EmptyState
                icon={PackageCheck}
                title="No requests here"
                sub={filter === 'Pending' ? 'Nothing is waiting for a decision in this view.' : 'Try another status filter, or submit a new request.'}
              />
            )}
          </section>
        </div>
      )}

      {sectionTab === 'inventory' && (
        <section className="panel overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-4 pt-5 sm:px-6">
            <div>
              <h2 className="font-display text-[20px] text-slate-900">Material Stock Inventory</h2>
              <p className="mt-0.5 text-[12px] text-slate-500">Live stock balances, pending requests, reorder thresholds, and availability status.</p>
            </div>
            {canManageStock && (
              <button type="button" className={btnPrimary} onClick={() => setNewMatOpen((v) => !v)}>
                <Plus size={14} /> Add Material
              </button>
            )}
          </div>

          {newMatOpen && canManageStock && (
            <form
              onSubmit={async (e) => {
                e.preventDefault()
                try {
                  await addMaterial(matForm)
                  setNewMatOpen(false)
                  setMatForm({ name: '', category: 'Thread', unit: 'pcs', stock_qty: 0, reorder_level: 5, unit_cost: 0 })
                } catch (err) {
                  showToast(err?.message || 'Could not add material.')
                }
              }}
              className="mx-5 mb-4 grid gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 sm:mx-6 sm:grid-cols-6"
            >
              <Field label="Material Name *" className="sm:col-span-2">
                <input required className={inputCls} value={matForm.name} onChange={(e) => setMatForm({ ...matForm, name: e.target.value })} placeholder="e.g. Dabka Copper Thread" />
              </Field>
              <Field label="Category">
                <input className={inputCls} value={matForm.category} onChange={(e) => setMatForm({ ...matForm, category: e.target.value })} />
              </Field>
              <Field label="Unit">
                <input className={inputCls} value={matForm.unit} onChange={(e) => setMatForm({ ...matForm, unit: e.target.value })} />
              </Field>
              <Field label="Opening Stock">
                <input type="number" min="0" step="any" className={`${inputCls} font-mono`} value={matForm.stock_qty} onChange={(e) => setMatForm({ ...matForm, stock_qty: e.target.value })} />
              </Field>
              <Field label="Unit Cost (₹)">
                <input type="number" min="0" step="any" className={`${inputCls} font-mono`} value={matForm.unit_cost} onChange={(e) => setMatForm({ ...matForm, unit_cost: e.target.value })} />
              </Field>
              <div className="sm:col-span-6 flex justify-end gap-2">
                <button type="button" className={btnGhost} onClick={() => setNewMatOpen(false)}>Cancel</button>
                <button type="submit" className={btnPrimary}><Save size={14} /> Save Material</button>
              </div>
            </form>
          )}

          {restockTarget && (
            <form
              onSubmit={async (e) => {
                e.preventDefault()
                try {
                  await updateMaterial(restockTarget.id, { delta_qty: Number(restockDelta || 0), adjust_note: restockNote || 'Restock / adjustment' })
                  setRestockTarget(null)
                  setRestockDelta('')
                  setRestockNote('')
                } catch (err) {
                  showToast(err?.message || 'Could not update stock.')
                }
              }}
              className="mx-5 mb-4 flex flex-wrap items-end gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4 sm:mx-6"
            >
              <div className="min-w-[180px] flex-1">
                <div className="text-[12px] font-bold text-slate-900">Adjust Stock: {restockTarget.name}</div>
                <div className="text-[11px] text-slate-600">Current balance: {restockTarget.stock_qty} {restockTarget.unit}</div>
              </div>
              <Field label={`Add/Subtract (${restockTarget.unit})`}>
                <input required type="number" step="any" className={`${inputCls} !w-36 font-mono`} value={restockDelta} onChange={(e) => setRestockDelta(e.target.value)} placeholder="+25" />
              </Field>
              <Field label="Note" className="min-w-[200px] flex-1">
                <input className={inputCls} value={restockNote} onChange={(e) => setRestockNote(e.target.value)} placeholder="Purchase bill / audit note" />
              </Field>
              <button type="submit" className={btnPrimary}>Apply</button>
              <button type="button" className={btnGhost} onClick={() => setRestockTarget(null)}>Cancel</button>
            </form>
          )}

          <div className="table-wrapper" tabIndex={0}>
            <table className="tbl min-w-[780px]">
              <thead>
                <tr>
                  <th scope="col">Code</th>
                  <th scope="col">Material</th>
                  <th scope="col">Category</th>
                  <th scope="col">Available Stock</th>
                  <th scope="col">Pending Requests</th>
                  <th scope="col">Reorder At</th>
                  <th scope="col">Unit Cost</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="!text-right">Remarks / Action</th>
                </tr>
              </thead>
              <tbody>
                {materials.map((m) => (
                  <tr key={m.id}>
                    <td className="font-mono text-[11.5px] font-bold text-slate-700">{m.code}</td>
                    <td className="font-semibold text-slate-900">{m.name}</td>
                    <td className="text-slate-600">{m.category || '—'}</td>
                    <td className="font-mono font-bold text-slate-900 tabular-nums">{m.stock_qty} {m.unit}</td>
                    <td className="font-mono text-amber-700 tabular-nums">{m.pending_requested_qty || 0} {m.unit}</td>
                    <td className="font-mono text-slate-500 tabular-nums">{m.reorder_level} {m.unit}</td>
                    <td className="font-mono tabular-nums">{fmtINR(m.unit_cost)}</td>
                    <td><Badge tone={availTone(m.status)} dot>{m.status}</Badge></td>
                    <td className="!text-right">
                      <span className="inline-flex items-center gap-1.5">
                        <RemarksButton
                          count={matRemarkCounts[String(m.id)] || 0}
                          onClick={() =>
                            setRemarkTarget({
                              entityType: 'material',
                              entityId: m.id,
                              entityLabel: `${m.code} · ${m.name}`,
                              title: `Material Remarks · ${m.name}`,
                            })
                          }
                        />
                        {canManageStock && (
                          <button type="button" className={btnSmall} onClick={() => setRestockTarget(m)}>
                            <ArrowDownUp size={12} /> Restock / Adjust
                          </button>
                        )}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {sectionTab === 'movements' && (
        <section className="panel overflow-hidden">
          <div className="px-5 pb-4 pt-5 sm:px-6">
            <h2 className="font-display text-[20px] text-slate-900">Material Movement History ({materialMovements.length})</h2>
            <p className="mt-0.5 text-[12px] text-slate-500">Complete audit ledger of opening stock, restocks, and owner-approved allocations.</p>
          </div>
          {materialMovements.length ? (
            <div className="table-wrapper" tabIndex={0}>
              <table className="tbl min-w-[760px]">
                <thead>
                  <tr>
                    <th scope="col">Time</th>
                    <th scope="col">Material</th>
                    <th scope="col">Type</th>
                    <th scope="col">Change</th>
                    <th scope="col">Balance After</th>
                    <th scope="col">Ref / Model</th>
                    <th scope="col">By</th>
                    <th scope="col">Note</th>
                  </tr>
                </thead>
                <tbody>
                  {materialMovements.map((mv) => (
                    <tr key={mv.id}>
                      <td className="whitespace-nowrap text-[11.5px] text-slate-500">{fmtDateTime(mv.created_at)}</td>
                      <td className="font-semibold text-slate-900">{mv.material_name}</td>
                      <td><Badge tone={mv.change_qty >= 0 ? 'sage' : 'clay'}>{mv.movement_type}</Badge></td>
                      <td className={`font-mono font-bold tabular-nums ${mv.change_qty >= 0 ? 'text-emerald-700' : 'text-rose-700'}`}>
                        {mv.change_qty >= 0 ? `+${mv.change_qty}` : mv.change_qty}
                      </td>
                      <td className="font-mono font-semibold text-slate-900 tabular-nums">{mv.balance_after}</td>
                      <td className="font-mono text-[11.5px] text-slate-600">{[mv.request_code, mv.model_no].filter(Boolean).join(' · ') || '—'}</td>
                      <td className="text-[12px] text-slate-700">{mv.actor_name || '—'}</td>
                      <td className="max-w-[220px] truncate text-[12px] text-slate-500">{mv.note || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <EmptyState icon={Boxes} title="No material movements yet" sub="Stock additions and approved allocations appear here automatically." />
          )}
        </section>
      )}

      <RemarksModal
        open={Boolean(remarkTarget)}
        onClose={() => {
          const prev = remarkTarget
          setRemarkTarget(null)
          if (prev?.entityType === 'allocation' && prev.entityId) {
            apiFetchRemarksBatch('allocation', [prev.entityId]).then((b) => setAllocRemarkCounts((p) => ({ ...p, ...(b.counts || {}) }))).catch(() => {})
          }
          if (prev?.entityType === 'material' && prev.entityId) {
            apiFetchRemarksBatch('material', [prev.entityId]).then((b) => setMatRemarkCounts((p) => ({ ...p, ...(b.counts || {}) }))).catch(() => {})
          }
        }}
        entityType={remarkTarget?.entityType}
        entityId={remarkTarget?.entityId}
        entityLabel={remarkTarget?.entityLabel}
        defaultType={remarkTarget?.defaultType || 'general'}
        allowedTypes={remarkTarget?.allowedTypes || null}
        title={remarkTarget?.title}
      />
    </>
  )
}
