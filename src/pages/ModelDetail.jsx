import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Camera, ChevronLeft, ChevronRight, Download, Expand, History, ImagePlus, IndianRupee, Layers, Loader2, PackageCheck, Pencil, Printer, QrCode, RefreshCw, Search, Trash2, X } from 'lucide-react'
import { CATEGORIES } from '../lib/seed.js'
import { apiFetchModelHistory, apiFetchWorkCategories, apiGetModel, apiGetModelContext, apiSaveModelWorkCategories } from '../lib/api.js'
import { filesToDataURLs } from '../lib/clip.js'
import { useUnsavedChanges } from '../lib/navigation.jsx'
import { dispatchedQty, fmtDate, fmtDateTime, fmtINR, orderStatus, useStore } from '../lib/store.jsx'
import { WorkCategoryCostingEditor, WorkCategoryManagerModal, fmtMoney } from '../components/WorkCategoryCosting.jsx'
import CostingPapersSection from '../components/CostingPapersSection.jsx'
import { RemarksPanel } from '../components/RemarksPanel.jsx'
import { Badge, ConfirmDialog, EmptyState, Field, Modal, PageHeader, btnDanger, btnGhost, btnPrimary, btnSmall, inputCls, statusTone } from '../components/ui.jsx'
import { QrImage, downloadQr, qrPayload } from './Catalogue.jsx'

export default function ModelDetail({ go, modelNo, fallbackModel = null, startEdit = false }) {
  const { db, backend, updateModel, addModelPhotos, replaceModelPhoto, reorderModelPhotos, deleteModelPhoto, deleteModel, can, showToast } = useStore()
  const targetNo = String(modelNo || '').trim().toLowerCase()
  const storeModel = targetNo
    ? db.models.find((m) => String(m.modelNo || '').trim().toLowerCase() === targetNo)
    : db.models[0]
  const matchingFallback =
    fallbackModel && String(fallbackModel.modelNo || '').trim().toLowerCase() === targetNo ? fallbackModel : null
  const [fetchedModel, setFetchedModel] = useState(null)
  const model = storeModel || (fetchedModel && String(fetchedModel.modelNo || '').trim().toLowerCase() === targetNo ? fetchedModel : null) || matchingFallback
  const [modelCtx, setModelCtx] = useState(null)
  const [photoIdx, setPhotoIdx] = useState(0)
  const [editing, setEditing] = useState(false)
  const [savingEdit, setSavingEdit] = useState(false)
  const [editError, setEditError] = useState('')
  const [removingPhotoIdx, setRemovingPhotoIdx] = useState(-1)
  const [replacingPhotoIdx, setReplacingPhotoIdx] = useState(-1)
  const [reorderingPhotos, setReorderingPhotos] = useState(false)
  const [zoomOpen, setZoomOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [edit, setEdit] = useState(null)
  const [editDirty, setEditDirty] = useState(false)
  const [catTree, setCatTree] = useState([])
  const [catManagerOpen, setCatManagerOpen] = useState(false)
  const [editWorkItems, setEditWorkItems] = useState([])
  const [modHistory, setModHistory] = useState([])
  const photoRef = useRef(null)
  const cameraRef = useRef(null)
  const replaceRef = useRef(null)
  const replaceSlotRef = useRef(-1)

  useUnsavedChanges(editing && editDirty, `Edit Model ${model?.modelNo || ''}`)

  const loadWorkCats = () => {
    if (backend?.status !== 'online') return
    apiFetchWorkCategories(true).then((r) => setCatTree(r.tree || [])).catch(() => {})
  }

  const beginEdit = (m = model) => {
    if (!m) return
    setEdit({
      modelNo: m.modelNo || '',
      name: m.name || '',
      category: m.category || CATEGORIES[0],
      maker: m.maker || '',
      material: m.material || '',
      cost: m.cost ?? 0,
      modelDate: m.modelDate || m.createdAt || '',
      description: m.description || '',
      remarks: m.remarks || '',
      version: m.version ?? 1,
    })
    setEditWorkItems((modelCtx?.work_categories || []).map((wc, i) => ({ ...wc, _key: `mwc-${wc.id || i}` })))
    loadWorkCats()
    setEditError('')
    setEditDirty(false)
    setEditing(true)
  }

  useEffect(() => {
    setPhotoIdx(0)
    setZoomOpen(false)
    setConfirmDelete(false)
    setFetchedModel(null)
    setModelCtx(null)
    if (startEdit && can('catalogue:write') && model) {
      setEdit({
        modelNo: model.modelNo || '',
        name: model.name || '',
        category: model.category || CATEGORIES[0],
        maker: model.maker || '',
        material: model.material || '',
        cost: model.cost ?? 0,
        modelDate: model.modelDate || model.createdAt || '',
        description: model.description || '',
        remarks: model.remarks || '',
      })
      setEditError('')
      setEditing(true)
    } else {
      setEditing(false)
    }
  }, [modelNo, startEdit]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!targetNo || backend?.status !== 'online') return
    let alive = true
    if (!storeModel) {
      apiGetModel(String(modelNo).trim())
        .then((m) => {
          if (alive && m) setFetchedModel(m)
        })
        .catch(() => {})
    }
    apiGetModelContext(String(modelNo).trim())
      .then((ctx) => {
        if (alive && ctx) {
          setModelCtx(ctx)
          if (ctx.model && !storeModel) setFetchedModel(ctx.model)
          setEditWorkItems((ctx.work_categories || []).map((wc, i) => ({ ...wc, _key: `mwc-${wc.id || i}` })))
        }
      })
      .catch(() => {})
    apiFetchModelHistory(String(modelNo).trim())
      .then((h) => {
        if (alive && h?.items) setModHistory(h.items)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [storeModel, targetNo, modelNo, backend?.status])

  const photos = model?.photos?.length ? model.photos : ['']
  const activeIdx = Math.max(0, Math.min(photoIdx, photos.length - 1))
  const heroPhotos = model?.fullPhotos?.length ? model.fullPhotos : photos

  useEffect(() => {
    if (!zoomOpen || heroPhotos.length <= 1) return
    const onKey = (e) => {
      if (e.key === 'ArrowLeft') setPhotoIdx((i) => (i - 1 + heroPhotos.length) % heroPhotos.length)
      if (e.key === 'ArrowRight') setPhotoIdx((i) => (i + 1) % heroPhotos.length)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [zoomOpen, heroPhotos.length])

  if (!model) {
    return (
      <EmptyState
        icon={QrCode}
        title="Model not found"
        sub="It may have been deleted or moved. Return to the Model Library."
        action={
          <button type="button" className={btnPrimary} onClick={() => go('catalogue')}>
            Model Library
          </button>
        }
      />
    )
  }

  const pickMore = async (e) => {
    const files = [...(e.target.files || [])]
    e.target.value = ''
    if (!files.length) return
    try {
      const updated = await addModelPhotos(model.id, await filesToDataURLs(files), files, { fallbackModel: model })
      if (updated) setFetchedModel(updated)
    } catch {
      showToast('Could not read one of the images.')
    }
  }

  const pickReplace = async (e) => {
    const file = e.target.files?.[0]
    const slot = replaceSlotRef.current
    e.target.value = ''
    if (!file || slot < 0) return
    setReplacingPhotoIdx(slot)
    try {
      const updated = await replaceModelPhoto(model.id, slot, file, model)
      if (updated) setFetchedModel(updated)
    } catch (err) {
      showToast(err?.message || 'Could not replace photograph.')
    } finally {
      setReplacingPhotoIdx(-1)
      replaceSlotRef.current = -1
    }
  }

  const movePhoto = async (idx, delta) => {
    const len = model.photos?.length || 0
    const target = idx + delta
    if (target < 0 || target >= len || reorderingPhotos) return
    const order = Array.from({ length: len }, (_, i) => i)
    const [moved] = order.splice(idx, 1)
    order.splice(target, 0, moved)
    setReorderingPhotos(true)
    try {
      const updated = await reorderModelPhotos(model.id, order, model)
      if (updated) setFetchedModel(updated)
      setPhotoIdx(target)
    } catch (err) {
      showToast(err?.message || 'Could not reorder photographs.')
    } finally {
      setReorderingPhotos(false)
    }
  }

  const saveEdit = async (ev) => {
    ev.preventDefault()
    if (!edit?.name?.trim()) return setEditError('Design name is required.')
    if (!edit?.modelNo?.trim()) return setEditError('Model number is required.')
    setSavingEdit(true)
    setEditError('')
    try {
      const updated = await updateModel(
        model.id,
        {
          ...edit,
          modelNo: edit.modelNo.trim(),
          name: edit.name.trim(),
          cost: Number(edit.cost || 0),
          expected_version: edit.version,
        },
        model,
      )
      if (backend?.status === 'online' && editWorkItems.length >= 0) {
        try {
          const targetNoAfter = updated?.modelNo || edit.modelNo.trim()
          const wcRes = await apiSaveModelWorkCategories(
            targetNoAfter,
            editWorkItems.map(({ _key, ...rest }) => rest),
            false,
          )
          setModelCtx((prev) => (prev ? { ...prev, work_categories: wcRes.items || [] } : prev))
        } catch { /* non-fatal if model details already saved */ }
      }
      if (updated) setFetchedModel(updated)
      setEditDirty(false)
      setEditing(false)
      const refreshNo = updated?.modelNo || model.modelNo
      apiFetchModelHistory(refreshNo).then((h) => h?.items && setModHistory(h.items)).catch(() => {})
      if (updated?.modelNo && updated.modelNo !== model.modelNo) {
        go('model-detail', { modelNo: updated.modelNo, model: updated, skipGuard: true })
      }
    } catch (err) {
      setEditError(err?.message || 'Could not save changes.')
    } finally {
      setSavingEdit(false)
    }
  }

  const removePhoto = async (idx) => {
    setRemovingPhotoIdx(idx)
    try {
      const updated = await deleteModelPhoto(model.id, idx, model)
      if (updated) setFetchedModel(updated)
      setPhotoIdx((cur) => Math.max(0, Math.min(cur, Math.max(0, (model.photos?.length || 1) - 2))))
    } catch (err) {
      showToast(err?.message || 'Could not remove photograph.')
    } finally {
      setRemovingPhotoIdx(-1)
    }
  }

  const modelOrders = db.orders.filter((o) => o.modelNo === model.modelNo)
  const modelCostings = modelCtx?.costings || []
  const modelWorkCats = modelCtx?.work_categories || []
  const modelBom = modelCtx?.material_requirements || []
  const similar = db.models.filter((m) => m.id !== model.id && m.category === model.category).slice(0, 4)

  return (
    <>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 animate-in">
        <span className="text-[12px] font-medium text-slate-500">
          v{model.version ?? 1} · Model details &amp; live database references
        </span>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btnGhost} onClick={() => go('similarity', { fromModelNo: model.modelNo })}>
            <Search size={14} /> Find Visually Similar
          </button>
          <button type="button" className={btnGhost} onClick={() => go('pricing', { modelNo: model.modelNo })}>
            <IndianRupee size={14} /> Pricing
          </button>
          {can('catalogue:write') && (
            <>
              <button
                type="button"
                className={editing ? btnPrimary : btnGhost}
                onClick={() => (editing ? setEditing(false) : beginEdit())}
              >
                <Pencil size={14} /> {editing ? 'Cancel Edit' : 'Edit Model'}
              </button>
              <button type="button" className={btnGhost} onClick={() => photoRef.current?.click()}>
                <ImagePlus size={14} /> Add Photo
              </button>
              <button type="button" className={`${btnGhost} lg:hidden`} onClick={() => cameraRef.current?.click()}>
                <Camera size={14} /> Take Photo
              </button>
            </>
          )}
          <input ref={photoRef} type="file" accept="image/*" multiple className="hidden" onChange={pickMore} />
          <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={pickMore} />
          <input ref={replaceRef} type="file" accept="image/*" className="hidden" onChange={pickReplace} />
          <button type="button" className={btnPrimary} onClick={() => downloadQr(model)}>
            <Download size={14} /> Download QR PNG
          </button>
        </div>
      </div>

      <PageHeader
        eyebrow={`${model.modelNo} · ${model.category}`}
        title={model.name}
        sub={`Model Date ${fmtDate(model.modelDate || model.createdAt)} · Updated ${fmtDate(model.updatedAt || model.createdAt)} · Maker ${model.maker || '—'} · ${model.photoCount ?? model.photos.length} photograph(s)`}
      />

      {!editing ? (
        <div className="grid items-start gap-5 xl:grid-cols-[1.7fr_1fr]">
          <section className="panel p-4 sm:p-6">
            <div className="relative flex min-h-[240px] max-h-[65dvh] items-center justify-center overflow-hidden rounded-2xl border border-slate-200 bg-slate-50 p-3 sm:min-h-[340px] sm:max-h-[560px] sm:p-4">
              <img
                src={heroPhotos[activeIdx]}
                alt={model.name}
                onClick={() => setZoomOpen(true)}
                className="max-h-[calc(65dvh-24px)] w-auto max-w-full cursor-zoom-in rounded-xl object-contain shadow-sm sm:max-h-[528px]"
              />
              {heroPhotos.length > 1 && (
                <>
                  <button
                    type="button"
                    aria-label="Previous photograph"
                    onClick={() => setPhotoIdx((i) => (i - 1 + heroPhotos.length) % heroPhotos.length)}
                    className="absolute left-3 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-slate-800 shadow-md backdrop-blur-sm transition hover:bg-orange-600 hover:text-white"
                  >
                    <ChevronLeft size={16} />
                  </button>
                  <button
                    type="button"
                    aria-label="Next photograph"
                    onClick={() => setPhotoIdx((i) => (i + 1) % heroPhotos.length)}
                    className="absolute right-3 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full bg-white/90 text-slate-800 shadow-md backdrop-blur-sm transition hover:bg-orange-600 hover:text-white"
                  >
                    <ChevronRight size={16} />
                  </button>
                </>
              )}
              <button
                type="button"
                onClick={() => setZoomOpen(true)}
                aria-label="Inspect full image"
                className="absolute right-3 top-3 flex h-8 w-8 items-center justify-center rounded-lg bg-slate-900/75 text-white backdrop-blur-sm transition hover:bg-orange-600"
              >
                <Expand size={14} />
              </button>
              <div className="absolute bottom-3 right-3 rounded-full bg-slate-900/80 px-3 py-1 font-mono text-[11px] font-semibold text-white backdrop-blur-sm tabular-nums">
                {activeIdx + 1} / {model.photos.length}
              </div>
            </div>

            <div className="mt-3.5 flex flex-wrap gap-2.5">
              {model.photos.map((src, i) => (
                <button
                  key={i}
                  type="button"
                  onClick={() => setPhotoIdx(i)}
                  aria-label={`Photo ${i + 1}`}
                  aria-current={i === activeIdx ? 'true' : undefined}
                  className={`h-14 w-16 overflow-hidden rounded-xl border-2 bg-slate-50 p-0.5 transition sm:h-16 sm:w-[88px] ${
                    i === activeIdx ? 'border-orange-600 shadow-sm ring-2 ring-orange-500/20' : 'border-transparent opacity-75 hover:opacity-100'
                  }`}
                >
                  <img src={src} alt="" className="h-full w-full rounded-lg object-contain" />
                </button>
              ))}
              {can('catalogue:write') && (
                <button
                  type="button"
                  onClick={() => photoRef.current?.click()}
                  className="flex h-14 w-16 flex-col items-center justify-center gap-1 rounded-xl border border-dashed border-slate-300 bg-slate-50 text-[10px] font-semibold text-slate-600 transition hover:border-orange-500 hover:bg-orange-50 hover:text-orange-600 sm:h-16 sm:w-[88px] sm:text-[10.5px]"
                >
                  <ImagePlus size={16} /> Add Photo
                </button>
              )}
            </div>

            <dl className="mt-6 grid grid-cols-1 gap-2.5 min-[380px]:grid-cols-2 sm:grid-cols-3 sm:gap-3">
              {[
                ['Model number', model.modelNo],
                ['Category', model.category],
                ['Maker', model.maker || '—'],
                ['Material', model.material || '—'],
                ['Cost', fmtINR(model.cost)],
                ['Model date', fmtDate(model.modelDate || model.createdAt)],
                ['Last updated', fmtDate(model.updatedAt || model.createdAt)],
                ['Created on', fmtDate(model.createdAt)],
                ['Photographs', `${model.photoCount ?? model.photos.length}`],
              ].map(([k, v]) => (
                <div key={k} className="min-w-0 rounded-xl border border-slate-200/80 bg-slate-50 px-3.5 py-3">
                  <dt className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500">{k}</dt>
                  <dd className="mt-1 break-words text-[13.5px] font-semibold text-slate-900">{v}</dd>
                </div>
              ))}
            </dl>

            {(modelCostings.length > 0 || modelBom.length > 0) && (
              <div className="mt-6 grid gap-4 border-t border-slate-200 pt-5 md:grid-cols-2">
                <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 text-[13px] font-bold text-slate-900">
                      <IndianRupee size={14} className="text-orange-600" /> Costing History ({modelCostings.length})
                    </h3>
                    <button type="button" className={btnSmall} onClick={() => go('pricing', { modelNo: model.modelNo })}>
                      Pricing →
                    </button>
                  </div>
                  {modelCostings.length ? (
                    <div className="mt-2.5 space-y-2">
                      {modelCostings.slice(0, 3).map((c) => (
                        <div key={c.id} className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-3 py-2 text-[12px]">
                          <div className="min-w-0">
                            <div className="truncate font-semibold text-slate-900">{c.title}</div>
                            <div className="font-mono text-[10.5px] text-slate-500">
                              {c.costing_code} · {c.method} · {c.quantity} pcs
                            </div>
                          </div>
                          <div className="text-right">
                            <div className="font-mono font-bold text-slate-900">{fmtINR(c.cost_per_piece)}/pc</div>
                            <Badge tone={c.status === 'Confirmed' ? 'sage' : 'gold'}>{c.status}</Badge>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-2 text-[12px] text-slate-500">No costing sheet recorded yet.</p>
                  )}
                </div>

                <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="flex items-center gap-1.5 text-[13px] font-bold text-slate-900">
                      <PackageCheck size={14} className="text-orange-600" /> Material BOM ({modelBom.length})
                    </h3>
                    <button type="button" className={btnSmall} onClick={() => go('allocations')}>
                      Materials →
                    </button>
                  </div>
                  {modelBom.length ? (
                    <div className="mt-2.5 space-y-2">
                      {modelBom.slice(0, 4).map((b, idx) => (
                        <div key={idx} className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-3 py-2 text-[12px]">
                          <div className="min-w-0">
                            <div className="truncate font-semibold text-slate-900">{b.material_name}</div>
                            <div className="font-mono text-[10.5px] text-slate-500">
                              Req {b.required_qty} {b.unit} · Stock {b.available_qty} {b.unit}
                            </div>
                          </div>
                          <Badge tone={b.status === 'Available' ? 'sage' : b.status === 'Insufficient' ? 'gold' : 'rose'}>
                            {b.shortage_qty > 0 ? `Short ${b.shortage_qty}` : b.status}
                          </Badge>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-2 text-[12px] text-slate-500">No BOM materials linked yet.</p>
                  )}
                </div>
              </div>
            )}

            {modelWorkCats.length > 0 && (
              <div className="mt-6 rounded-2xl border border-orange-200/80 bg-orange-50/40 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="flex items-center gap-1.5 text-[13px] font-bold text-slate-900">
                    <Layers size={14} className="text-orange-600" /> Embroidery &amp; Work Categories ({modelWorkCats.length})
                  </h3>
                  <span className="font-mono text-[12.5px] font-bold text-orange-700">
                    Total: {fmtMoney(modelWorkCats.reduce((s, w) => s + Number(w.total_cost || 0), 0))}
                  </span>
                </div>
                <div className="mt-2.5 grid gap-2 sm:grid-cols-2">
                  {modelWorkCats.map((wc, idx) => (
                    <div key={wc.id || idx} className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-[12px]">
                      <div className="min-w-0">
                        <div className="truncate font-semibold text-slate-900">{wc.work_type || wc.subcategory || wc.main_category}</div>
                        <div className="truncate text-[10.5px] text-slate-500">
                          {wc.main_category}{wc.subcategory ? ` → ${wc.subcategory}` : ''} · {wc.hours || 0}h {wc.minutes || 0}m @ {fmtMoney(wc.hourly_rate)}/hr
                        </div>
                      </div>
                      <span className="shrink-0 font-mono font-bold text-slate-900">{fmtMoney(wc.total_cost)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {model.description && (
              <p className="mt-5 border-t border-slate-200 pt-4 text-[13.5px] leading-relaxed text-slate-600">{model.description}</p>
            )}

            <div className="mt-6 border-t border-slate-200 pt-5">
              <RemarksPanel
                entityType="model"
                entityId={model.modelNo}
                entityLabel={model.modelNo}
                title="Model Remarks & Update Notes"
              />
            </div>

            <div className="mt-6 border-t border-slate-200 pt-5">
              <CostingPapersSection mode="existing" modelNo={model.modelNo} />
            </div>

            <div className="mt-6 border-t border-slate-200 pt-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-display text-[17px] text-slate-900">Orders for this model</h3>
                {can('orders:write') && (
                  <button type="button" className={btnSmall} onClick={() => go('orders')}>
                    Manage Orders →
                  </button>
                )}
              </div>
              {modelOrders.length ? (
                <>
                  <div className="mt-3 divide-y divide-slate-200 rounded-xl border border-slate-200 md:hidden">
                    {modelOrders.map((o) => (
                      <div key={o.id} className="cursor-pointer p-3.5 transition hover:bg-slate-50" onClick={() => go('orders')}>
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-[12px] font-bold text-orange-600">{o.id}</span>
                          <Badge tone={statusTone(orderStatus(o, db.dispatches))} dot>
                            {orderStatus(o, db.dispatches)}
                          </Badge>
                        </div>
                        <div className="mt-1 text-[13px] font-semibold text-slate-900">{o.customer || '—'}</div>
                        <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-slate-600">
                          <span>{fmtDate(o.orderDate)}</span>
                          <span className="font-mono tabular-nums">
                            {dispatchedQty(o.id, db.dispatches)} / {o.requiredQty} {o.unit || 'pcs'}
                          </span>
                        </div>
                      </div>
                    ))}
                  </div>
                  <div className="table-wrapper mt-3 hidden rounded-xl border border-slate-200 md:block" tabIndex={0} role="region" aria-label="Orders for this model">
                    <table className="tbl min-w-[520px]">
                      <thead>
                        <tr>
                          <th scope="col">Order</th>
                          <th scope="col">Customer</th>
                          <th scope="col">Order date</th>
                          <th scope="col">Required</th>
                          <th scope="col">Dispatched</th>
                          <th scope="col">Status</th>
                        </tr>
                      </thead>
                      <tbody>
                        {modelOrders.map((o) => (
                          <tr key={o.id} className="cursor-pointer" onClick={() => go('orders')}>
                            <td className="font-mono text-[11.5px] font-semibold text-orange-600">{o.id}</td>
                            <td className="font-medium">{o.customer || '—'}</td>
                            <td className="whitespace-nowrap text-slate-600">{fmtDate(o.orderDate)}</td>
                            <td className="font-mono tabular-nums">{o.requiredQty} {o.unit || 'pcs'}</td>
                            <td className="font-mono font-semibold text-emerald-600 tabular-nums">{dispatchedQty(o.id, db.dispatches)} {o.unit || 'pcs'}</td>
                            <td>
                              <Badge tone={statusTone(orderStatus(o, db.dispatches))} dot>
                                {orderStatus(o, db.dispatches)}
                              </Badge>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                <p className="mt-2 text-[12.5px] text-slate-500">
                  No production orders yet for {model.modelNo}.{' '}
                  <button type="button" className="font-semibold text-orange-600 hover:underline" onClick={() => go('orders')}>
                    Create one in Orders →
                  </button>
                </p>
              )}
            </div>

            {(can('catalogue:write') || can('catalogue:delete')) && (
              <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-4">
                {can('catalogue:write') ? (
                  <button
                    type="button"
                    className={btnGhost}
                    onClick={() => beginEdit()}
                  >
                    <Pencil size={14} /> Edit details
                  </button>
                ) : <span />}
                {can('catalogue:delete') && (
                  <button type="button" className={btnDanger} onClick={() => setConfirmDelete(true)}>
                    <Trash2 size={14} /> Delete model
                  </button>
                )}
              </div>
            )}
          </section>

          <aside className="space-y-4">
            <section className="panel p-5 text-center sm:p-6">
              <h3 className="flex items-center justify-center gap-2 text-[11px] font-bold uppercase tracking-[0.16em] text-slate-500">
                <QrCode size={14} className="text-orange-600" /> Model QR Code
              </h3>
              <div className="mx-auto mt-4 w-fit rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
                <QrImage text={qrPayload(model)} size={176} />
              </div>
              <div className="mt-3.5 font-mono text-[13px] font-bold text-slate-900">{model.qrId}</div>
              <p className="mx-auto mt-1.5 break-all rounded-lg bg-slate-50 px-2.5 py-1.5 font-mono text-[10px] leading-relaxed text-slate-500">
                {qrPayload(model)}
              </p>
              <div className="mt-4 flex flex-wrap justify-center gap-2">
                <button type="button" className={btnSmall} onClick={() => downloadQr(model)}>
                  <Download size={13} /> Download PNG
                </button>
                <button type="button" className={btnSmall} onClick={() => go('qr')}>
                  <Printer size={13} /> Print Label
                </button>
              </div>
              <p className="mt-3.5 text-[11px] leading-relaxed text-slate-500">
                Scan with the QR Scanner page to open this model directly on the workshop floor.
              </p>
            </section>

            {similar.length > 0 && (
              <section className="panel p-5">
                <h3 className="font-display text-[17px] text-slate-900">More in {model.category}</h3>
                <div className="mt-3.5 grid grid-cols-2 gap-3">
                  {similar.map((m) => (
                    <button key={m.id} type="button" className="group text-left" onClick={() => go('model-detail', { modelNo: m.modelNo })}>
                      <span className="block aspect-[4/4.2] overflow-hidden rounded-xl border border-slate-200 bg-slate-50 p-1.5">
                        <img src={m.photos[0]} alt={m.name} className="h-full w-full rounded-lg object-contain transition duration-300 group-hover:scale-105" />
                      </span>
                      <span className="mt-1.5 block truncate text-[12px] font-semibold text-slate-900 group-hover:text-orange-600">{m.name}</span>
                      <span className="block font-mono text-[10.5px] text-slate-500">
                        {m.modelNo} · {fmtINR(m.cost)}
                      </span>
                    </button>
                  ))}
                </div>
                <button type="button" className={`${btnSmall} mt-4 w-full justify-center`} onClick={() => go('similarity', { fromModelNo: model.modelNo })}>
                  <Search size={13} /> Visual similarity (AI)
                </button>
              </section>
            )}
            {modHistory.length > 0 && (
              <section className="panel p-5">
                <h3 className="flex items-center gap-2 font-display text-[17px] text-slate-900">
                  <History size={15} className="text-orange-600" /> Modification History
                </h3>
                <ol className="mt-3 max-h-60 space-y-2.5 overflow-y-auto border-l-2 border-slate-200 pl-3.5">
                  {modHistory.map((h) => (
                    <li key={h.id} className="relative text-[11.5px]">
                      <span className="absolute -left-[19px] top-1.5 h-2 w-2 rounded-full bg-orange-500" />
                      <div className="font-semibold text-slate-900">{h.action}</div>
                      <div className="text-slate-600">{h.detail}</div>
                      <div className="text-[10.5px] text-slate-400">{h.user_name} · {fmtDateTime(h.created_at)}</div>
                    </li>
                  ))}
                </ol>
              </section>
            )}
          </aside>
        </div>
      ) : (
        <form onSubmit={saveEdit} className="panel grid max-w-4xl gap-4 p-5 sm:grid-cols-2 sm:p-6">
          <div className="sm:col-span-2">
            <h2 className="font-display text-[19px] text-slate-900">Edit Model {model.modelNo}</h2>
            <p className="mt-0.5 text-[12px] text-slate-500">Update model details, work categories, pricing, or manage photographs. Changing model number cascades across all orders, costings, and sheets.</p>
          </div>
          {editError && (
            <div className="sm:col-span-2 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12.5px] font-medium text-rose-700">
              {editError}
            </div>
          )}
          <Field label="Model number">
            <input required className={`${inputCls} font-mono`} value={edit.modelNo} onChange={(e) => { setEditDirty(true); setEdit({ ...edit, modelNo: e.target.value }) }} />
          </Field>
          <Field label="Design name">
            <input required autoFocus className={inputCls} value={edit.name} onChange={(e) => { setEditDirty(true); setEdit({ ...edit, name: e.target.value }) }} />
          </Field>
          <Field label="Category">
            <select className={inputCls} value={edit.category} onChange={(e) => { setEditDirty(true); setEdit({ ...edit, category: e.target.value }) }}>
              {[...new Set([edit.category, ...CATEGORIES].filter(Boolean))].map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </Field>
          <Field label="Maker">
            <input className={inputCls} value={edit.maker} onChange={(e) => { setEditDirty(true); setEdit({ ...edit, maker: e.target.value }) }} />
          </Field>
          <Field label="Material">
            <input className={inputCls} value={edit.material} onChange={(e) => { setEditDirty(true); setEdit({ ...edit, material: e.target.value }) }} />
          </Field>
          <Field label="Cost (₹)">
            <input className={inputCls} type="number" min="0" step="any" value={edit.cost} onChange={(e) => { setEditDirty(true); setEdit({ ...edit, cost: e.target.value }) }} />
          </Field>
          <Field label="Model creation / design date">
            <input className={inputCls} type="date" value={edit.modelDate || ''} onChange={(e) => { setEditDirty(true); setEdit({ ...edit, modelDate: e.target.value }) }} />
          </Field>
          <Field label="Description" className="sm:col-span-2">
            <textarea className={inputCls} rows={3} value={edit.description} onChange={(e) => { setEditDirty(true); setEdit({ ...edit, description: e.target.value }) }} />
          </Field>
          <Field label="Remarks (new entries are preserved in Remarks History)" className="sm:col-span-2">
            <textarea className={inputCls} rows={2} value={edit.remarks || ''} onChange={(e) => { setEditDirty(true); setEdit({ ...edit, remarks: e.target.value }) }} placeholder="Add updated remarks for this model…" />
          </Field>
          {backend?.status === 'online' && (
            <div className="sm:col-span-2 border-t border-slate-200 pt-4">
              <WorkCategoryCostingEditor
                items={editWorkItems}
                onChange={(items) => {
                  setEditDirty(true)
                  setEditWorkItems(items)
                }}
                tree={catTree}
                onManageCategories={() => setCatManagerOpen(true)}
              />
            </div>
          )}
          <div className="sm:col-span-2 border-t border-slate-200 pt-4">
            <CostingPapersSection mode="existing" modelNo={model.modelNo} />
          </div>
          <div className="sm:col-span-2 border-t border-slate-200 pt-4">
            <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
              <div>
                <span className="lbl !mb-0">Photographs ({model.photoCount ?? model.photos.length})</span>
                <span className="ml-2 text-[11px] text-slate-500">Add, replace, reorder, or remove photos under {model.modelNo}</span>
              </div>
              <button type="button" className={btnSmall} onClick={() => photoRef.current?.click()}>
                <ImagePlus size={12} /> Add Photo
              </button>
            </div>
            <div className="flex flex-wrap gap-3">
              {model.photos.map((src, idx) => {
                const canRemove = Boolean(model.photoMeta?.[idx]?.id || (!model.fromBackend && src && src !== '/yindu-arts-logo.png'))
                const canReplace = Boolean(model.photoMeta?.[idx]?.id || !model.fromBackend)
                return (
                  <div key={`${src}-${idx}`} className="flex w-28 flex-col rounded-xl border border-slate-200 bg-slate-50 p-1.5">
                    <div className="relative h-20 w-full overflow-hidden rounded-lg bg-white">
                      <img src={src} alt="" className="h-full w-full object-contain" />
                      <span className="absolute bottom-1 left-1 rounded bg-slate-900/75 px-1.5 py-0.5 font-mono text-[9.5px] font-bold text-white">
                        #{idx + 1}
                      </span>
                      {canRemove && (
                        <button
                          type="button"
                          aria-label={`Remove photo ${idx + 1}`}
                          title="Remove photograph"
                          disabled={removingPhotoIdx === idx}
                          onClick={() => removePhoto(idx)}
                          className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-slate-900/80 text-white shadow transition hover:bg-rose-600 disabled:opacity-50"
                        >
                          {removingPhotoIdx === idx ? <Loader2 size={11} className="animate-spin" /> : <X size={12} />}
                        </button>
                      )}
                    </div>
                    <div className="mt-1.5 flex items-center justify-between gap-1">
                      <button
                        type="button"
                        disabled={idx === 0 || reorderingPhotos}
                        onClick={() => movePhoto(idx, -1)}
                        title="Move earlier"
                        className="flex h-6 w-6 items-center justify-center rounded border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-35"
                      >
                        <ChevronLeft size={12} />
                      </button>
                      {canReplace && (
                        <button
                          type="button"
                          disabled={replacingPhotoIdx === idx}
                          onClick={() => {
                            replaceSlotRef.current = idx
                            replaceRef.current?.click()
                          }}
                          title="Replace photograph"
                          className="inline-flex h-6 flex-1 items-center justify-center gap-0.5 rounded border border-slate-200 bg-white px-1 text-[10px] font-semibold text-slate-700 hover:border-orange-400 hover:text-orange-600"
                        >
                          {replacingPhotoIdx === idx ? <Loader2 size={10} className="animate-spin" /> : <RefreshCw size={10} />} Replace
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={idx === model.photos.length - 1 || reorderingPhotos}
                        onClick={() => movePhoto(idx, 1)}
                        title="Move later"
                        className="flex h-6 w-6 items-center justify-center rounded border border-slate-200 bg-white text-slate-600 hover:bg-slate-100 disabled:opacity-35"
                      >
                        <ChevronRight size={12} />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
          <div className="flex flex-wrap justify-end gap-2 border-t border-slate-200 pt-4 sm:col-span-2">
            <button type="button" className={btnGhost} disabled={savingEdit} onClick={() => setEditing(false)}>
              Cancel
            </button>
            <button type="submit" className={btnPrimary} disabled={savingEdit}>
              {savingEdit ? <Loader2 size={14} className="animate-spin" /> : null}
              {savingEdit ? 'Saving…' : 'Save changes'}
            </button>
          </div>
        </form>
      )}

      {zoomOpen && (
        <Modal wide title={`${model.modelNo} · ${model.name}`} sub={`Photo ${activeIdx + 1} of ${heroPhotos.length}`} onClose={() => setZoomOpen(false)}>
          <div className="relative flex items-center justify-center rounded-2xl bg-slate-50 p-3">
            <img src={heroPhotos[activeIdx]} alt={model.name} className="max-h-[68dvh] w-auto max-w-full rounded-xl object-contain" />
            {heroPhotos.length > 1 && (
              <>
                <button
                  type="button"
                  aria-label="Previous photograph"
                  onClick={() => setPhotoIdx((i) => (i - 1 + heroPhotos.length) % heroPhotos.length)}
                  className="absolute left-3 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/95 text-slate-800 shadow-md transition hover:bg-orange-600 hover:text-white"
                >
                  <ChevronLeft size={18} />
                </button>
                <button
                  type="button"
                  aria-label="Next photograph"
                  onClick={() => setPhotoIdx((i) => (i + 1) % heroPhotos.length)}
                  className="absolute right-3 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-full bg-white/95 text-slate-800 shadow-md transition hover:bg-orange-600 hover:text-white"
                >
                  <ChevronRight size={18} />
                </button>
              </>
            )}
          </div>
        </Modal>
      )}

      <WorkCategoryManagerModal
        open={catManagerOpen}
        onClose={() => setCatManagerOpen(false)}
        tree={catTree}
        onReload={loadWorkCats}
      />

      {confirmDelete && (
        <ConfirmDialog
          title={`Delete model ${model.modelNo}?`}
          message={`This will permanently remove "${model.name}" (${model.modelNo}) and its QR code will stop resolving.`}
          confirmLabel="Delete model"
          onConfirm={async () => {
            await deleteModel(model.id, model)
            go('catalogue')
          }}
          onClose={() => setConfirmDelete(false)}
        />
      )}
    </>
  )
}
