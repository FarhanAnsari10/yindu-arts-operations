import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronLeft, ChevronRight, Download, Expand, ImagePlus, Pencil, Printer, QrCode, Search, Trash2 } from 'lucide-react'
import { CATEGORIES } from '../lib/seed.js'
import { apiGetModel } from '../lib/api.js'
import { filesToDataURLs } from '../lib/clip.js'
import { dispatchedQty, fmtDate, fmtINR, orderStatus, useStore } from '../lib/store.jsx'
import { Badge, ConfirmDialog, EmptyState, Field, Modal, PageHeader, btnDanger, btnGhost, btnPrimary, btnSmall, inputCls, statusTone } from '../components/ui.jsx'
import { QrImage, downloadQr, qrPayload } from './Catalogue.jsx'

export default function ModelDetail({ go, modelNo, fallbackModel = null }) {
  const { db, backend, updateModel, addModelPhotos, deleteModel, can, showToast } = useStore()
  const targetNo = String(modelNo || '').trim().toLowerCase()
  const storeModel = targetNo
    ? db.models.find((m) => String(m.modelNo || '').trim().toLowerCase() === targetNo)
    : db.models[0]
  const matchingFallback =
    fallbackModel && String(fallbackModel.modelNo || '').trim().toLowerCase() === targetNo ? fallbackModel : null
  const [fetchedModel, setFetchedModel] = useState(null)
  const model = storeModel || (fetchedModel && String(fetchedModel.modelNo || '').trim().toLowerCase() === targetNo ? fetchedModel : null) || matchingFallback
  const [photoIdx, setPhotoIdx] = useState(0)
  const [editing, setEditing] = useState(false)
  const [zoomOpen, setZoomOpen] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [edit, setEdit] = useState(null)
  const photoRef = useRef(null)

  useEffect(() => {
    setPhotoIdx(0)
    setEditing(false)
    setZoomOpen(false)
    setConfirmDelete(false)
    setFetchedModel(null)
  }, [modelNo])

  useEffect(() => {
    if (storeModel || !targetNo || backend?.status !== 'online') return
    let alive = true
    apiGetModel(String(modelNo).trim())
      .then((m) => {
        if (alive && m) setFetchedModel(m)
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
      addModelPhotos(model.id, await filesToDataURLs(files), files)
    } catch {
      showToast('Could not read one of the images.')
    }
  }

  const saveEdit = (ev) => {
    ev.preventDefault()
    updateModel(model.id, { ...edit, cost: Number(edit.cost || 0) })
    setEditing(false)
  }

  const modelOrders = db.orders.filter((o) => o.modelNo === model.modelNo)
  const similar = db.models.filter((m) => m.id !== model.id && m.category === model.category).slice(0, 4)

  return (
    <>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 animate-in">
        <button type="button" className={btnGhost} onClick={() => go('catalogue')}>
          <ArrowLeft size={14} /> Model Library
        </button>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={btnGhost} onClick={() => go('similarity', { fromModelNo: model.modelNo })}>
            <Search size={14} /> Find Visually Similar
          </button>
          {can('catalogue:write') && (
            <button type="button" className={btnGhost} onClick={() => photoRef.current?.click()}>
              <ImagePlus size={14} /> Add Photo
            </button>
          )}
          <input ref={photoRef} type="file" accept="image/*" multiple className="hidden" onChange={pickMore} />
          <button type="button" className={btnPrimary} onClick={() => downloadQr(model)}>
            <Download size={14} /> Download QR PNG
          </button>
        </div>
      </div>

      <PageHeader
        eyebrow={`${model.modelNo} · ${model.category}`}
        title={model.name}
        sub={`Registered ${fmtDate(model.createdAt)} · Maker ${model.maker || '—'} · ${model.photoCount ?? model.photos.length} photograph(s)`}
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
                ['Photographs', `${model.photoCount ?? model.photos.length}`],
              ].map(([k, v]) => (
                <div key={k} className="min-w-0 rounded-xl border border-slate-200/80 bg-slate-50 px-3.5 py-3">
                  <dt className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500">{k}</dt>
                  <dd className="mt-1 break-words text-[13.5px] font-semibold text-slate-900">{v}</dd>
                </div>
              ))}
            </dl>

            {model.description && (
              <p className="mt-5 border-t border-slate-200 pt-4 text-[13.5px] leading-relaxed text-slate-600">{model.description}</p>
            )}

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
                <div className="table-wrapper mt-3 rounded-xl border border-slate-200" tabIndex={0} role="region" aria-label="Orders for this model">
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
                          <td className="font-mono tabular-nums">{o.requiredQty}</td>
                          <td className="font-mono font-semibold text-emerald-600 tabular-nums">{dispatchedQty(o.id, db.dispatches)}</td>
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
                    onClick={() => {
                      setEdit({
                        name: model.name,
                        category: model.category,
                        maker: model.maker,
                        material: model.material,
                        cost: model.cost,
                        description: model.description,
                      })
                      setEditing(true)
                    }}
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
          </aside>
        </div>
      ) : (
        <form onSubmit={saveEdit} className="panel grid max-w-3xl gap-4 p-5 sm:grid-cols-2 sm:p-6">
          <Field label="Design name">
            <input required autoFocus className={inputCls} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
          </Field>
          <Field label="Category">
            <select className={inputCls} value={edit.category} onChange={(e) => setEdit({ ...edit, category: e.target.value })}>
              {CATEGORIES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </Field>
          <Field label="Maker">
            <input className={inputCls} value={edit.maker} onChange={(e) => setEdit({ ...edit, maker: e.target.value })} />
          </Field>
          <Field label="Material">
            <input className={inputCls} value={edit.material} onChange={(e) => setEdit({ ...edit, material: e.target.value })} />
          </Field>
          <Field label="Cost (₹)">
            <input className={inputCls} type="number" min="0" value={edit.cost} onChange={(e) => setEdit({ ...edit, cost: e.target.value })} />
          </Field>
          <Field label="Description" className="sm:col-span-2">
            <textarea className={inputCls} rows={3} value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} />
          </Field>
          <div className="flex flex-wrap justify-end gap-2 sm:col-span-2">
            <button type="button" className={btnGhost} onClick={() => setEditing(false)}>
              Cancel
            </button>
            <button type="submit" className={btnPrimary}>Save changes</button>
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
