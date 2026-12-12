import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, Download, ImagePlus, Pencil, Printer, QrCode, Search, Trash2 } from 'lucide-react'
import { CATEGORIES } from '../lib/seed.js'
import { filesToDataURLs } from '../lib/clip.js'
import { dispatchedQty, fmtDate, fmtINR, orderStatus, useStore } from '../lib/store.jsx'
import { Badge, EmptyState, Field, PageHeader, btnGhost, btnPrimary, btnSmall, inputCls, statusTone } from '../components/ui.jsx'
import { QrImage, downloadQr, qrPayload } from './Catalogue.jsx'

export default function ModelDetail({ go, modelNo }) {
  const { db, updateModel, addModelPhotos, deleteModel, can, showToast } = useStore()
  const model = db.models.find((m) => m.modelNo.toLowerCase() === String(modelNo || '').toLowerCase()) || db.models[0]
  const [photoIdx, setPhotoIdx] = useState(0)
  const [editing, setEditing] = useState(false)
  const [edit, setEdit] = useState(null)
  const photoRef = useRef(null)

  useEffect(() => { setPhotoIdx(0); setEditing(false) }, [modelNo])

  if (!model) return <EmptyState icon={QrCode} title="Model not found" sub="It may have been deleted. Return to the Model Library." action={<button className={btnPrimary} onClick={() => go('catalogue')}>Model Library</button>} />

  const pickMore = async (e) => {
    const files = [...(e.target.files || [])]; e.target.value = ''
    if (!files.length) return
    try { addModelPhotos(model.id, await filesToDataURLs(files)) } catch { showToast('Could not read one of the images.') }
  }
  const saveEdit = (ev) => { ev.preventDefault(); updateModel(model.id, { ...edit, cost: Number(edit.cost || 0) }); setEditing(false) }
  const modelOrders = db.orders.filter((o) => o.modelNo === model.modelNo)
  const similar = db.models.filter((m) => m.id !== model.id && m.category === model.category).slice(0, 4)

  return (
    <>
      <div className="mb-5 flex flex-wrap items-center justify-between gap-3 animate-in">
        <button className={btnGhost} onClick={() => go('catalogue')}><ArrowLeft size={14} /> Model Library</button>
        <div className="flex flex-wrap gap-2">
          <button className={btnGhost} onClick={() => go('similarity', { fromModelNo: model.modelNo })}><Search size={14} /> Find Visually Similar</button>
          {can('catalogue:write') && <button className={btnGhost} onClick={() => photoRef.current?.click()}><ImagePlus size={14} /> Add Photo</button>}
          <input ref={photoRef} type="file" accept="image/*" multiple className="hidden" onChange={pickMore} />
          <button className={btnPrimary} onClick={() => downloadQr(model)}><Download size={14} /> Download QR PNG</button>
        </div>
      </div>

      <PageHeader
        eyebrow={`${model.modelNo} · ${model.category}`}
        title={model.name}
        sub={`Registered ${fmtDate(model.createdAt)} · Maker ${model.maker || '—'} · ${model.photos.length} photograph(s)`}
      />

      {!editing ? (
        <div className="grid items-start gap-4 xl:grid-cols-[1.7fr_1fr]">
          <section className="panel p-5 sm:p-6">
            <div className="overflow-hidden rounded-xl border border-line bg-[#efe9e0]">
              <img src={model.photos[Math.min(photoIdx, model.photos.length - 1)]} alt={model.name} className="aspect-[1.55] w-full object-cover" />
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {model.photos.map((src, i) => (
                <button key={i} onClick={() => setPhotoIdx(i)} aria-label={`Photo ${i + 1}`} className={`h-16 w-[84px] overflow-hidden rounded-lg border-2 transition ${i === photoIdx ? 'border-clay' : 'border-transparent opacity-75 hover:opacity-100'}`}>
                  <img src={src} alt="" className="h-full w-full object-cover" />
                </button>
              ))}
              {can('catalogue:write') && <button onClick={() => photoRef.current?.click()} className="flex h-16 w-[84px] flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-line text-[9px] font-medium text-muted transition hover:border-clay hover:text-clay"><ImagePlus size={16} /> Add Photo</button>}
            </div>

            <dl className="mt-6 grid grid-cols-2 gap-x-4 gap-y-4 text-[12px] sm:grid-cols-3">
              {[['Model number', model.modelNo], ['Category', model.category], ['Maker', model.maker || '—'], ['Material', model.material || '—'], ['Cost', fmtINR(model.cost)], ['Photographs', `${model.photos.length}`]].map(([k, v]) => (
                <div key={k}><dt className="text-[9px] font-semibold uppercase tracking-[.12em] text-[#a49b92]">{k}</dt><dd className="mt-1 font-medium">{v}</dd></div>
              ))}
            </dl>
            {model.description && <p className="mt-5 border-t border-line/70 pt-4 text-[12px] leading-relaxed text-[#6f665d]">{model.description}</p>}

            <div className="mt-6 border-t border-line/80 pt-5">
              <h3 className="font-display text-[16px]">Orders for this model</h3>
              {modelOrders.length ? (
                <div className="mt-3 overflow-x-auto rounded-xl border border-line/70">
                  <table className="tbl min-w-[520px]">
                    <thead><tr><th>Order</th><th>Customer</th><th>Order date</th><th>Required</th><th>Dispatched</th><th>Status</th></tr></thead>
                    <tbody>
                      {modelOrders.map((o) => (
                        <tr key={o.id} className="cursor-pointer" onClick={() => go('orders')}>
                          <td className="font-mono text-[10px] font-semibold text-clay">{o.id}</td><td>{o.customer || '—'}</td><td>{fmtDate(o.orderDate)}</td>
                          <td className="font-mono">{o.requiredQty}</td><td className="font-mono font-semibold text-sage">{dispatchedQty(o.id, db.dispatches)}</td>
                          <td><Badge tone={statusTone(orderStatus(o, db.dispatches))}>{orderStatus(o, db.dispatches)}</Badge></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : <p className="mt-2 text-[11px] text-muted">No production orders yet for {model.modelNo}. <button className="font-semibold text-clay hover:underline" onClick={() => go('orders')}>Create one in Orders →</button></p>}
            </div>

            {can('catalogue:write') && (
              <div className="mt-6 flex flex-wrap items-center justify-between gap-2 border-t border-line/80 pt-4">
                <button className={btnGhost} onClick={() => { setEdit({ name: model.name, category: model.category, maker: model.maker, material: model.material, cost: model.cost, description: model.description }); setEditing(true) }}><Pencil size={13} /> Edit details</button>
                {can('catalogue:delete') && <button className="flex h-10 items-center gap-2 rounded-xl border border-[#f3d9d0] bg-[#fdf3f0] px-3.5 text-[11px] font-medium text-[#ba6245] hover:bg-[#f9e9e4]" onClick={() => { if (window.confirm(`Delete model ${model.modelNo}? Its QR will stop resolving.`)) { deleteModel(model.id); go('catalogue') } }}><Trash2 size={13} /> Delete model</button>}
              </div>
            )}
          </section>

          <aside className="space-y-4">
            <section className="panel p-5 text-center">
              <h3 className="flex items-center justify-center gap-2 text-[10px] font-semibold uppercase tracking-[.18em] text-muted"><QrCode size={13} className="text-clay" /> Model QR Code</h3>
              <div className="mx-auto mt-4 w-fit"><QrImage text={qrPayload(model)} size={176} /></div>
              <div className="mt-3 font-mono text-[12px] font-bold">{model.qrId}</div>
              <p className="mx-auto mt-1 break-all font-mono text-[8px] leading-relaxed text-[#a49b92]">{qrPayload(model)}</p>
              <div className="mt-4 flex justify-center gap-2">
                <button className={btnSmall} onClick={() => downloadQr(model)}><Download size={12} /> Download QR PNG</button>
                <button className={btnSmall} onClick={() => go('qr')}><Printer size={12} /> Print Label</button>
              </div>
              <p className="mt-3 text-[9px] leading-relaxed text-muted">Scan after sign-in (QR Scanner page) to open this model on the workshop floor.</p>
            </section>

            {similar.length > 0 && (
              <section className="panel p-5">
                <h3 className="font-display text-[16px]">More in {model.category}</h3>
                <div className="mt-3 grid grid-cols-2 gap-2.5">
                  {similar.map((m) => (
                    <button key={m.id} className="group text-left" onClick={() => go('model-detail', { modelNo: m.modelNo })}>
                      <span className="block aspect-[1.4] overflow-hidden rounded-lg border border-line"><img src={m.photos[0]} alt={m.name} className="h-full w-full object-cover transition group-hover:scale-105" /></span>
                      <span className="mt-1.5 block truncate text-[10px] font-semibold">{m.name}</span>
                      <span className="block font-mono text-[9px] text-muted">{m.modelNo} · {fmtINR(m.cost)}</span>
                    </button>
                  ))}
                </div>
                <button className={`${btnSmall} mt-3`} onClick={() => go('similarity', { fromModelNo: model.modelNo })}><Search size={12} /> Visual similarity (AI)</button>
              </section>
            )}
          </aside>
        </div>
      ) : (
        <form onSubmit={saveEdit} className="panel grid max-w-3xl gap-4 p-5 sm:grid-cols-2 sm:p-6">
          <Field label="Design name"><input required className={inputCls} value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
          <Field label="Category"><select className={inputCls} value={edit.category} onChange={(e) => setEdit({ ...edit, category: e.target.value })}>{CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
          <Field label="Maker"><input className={inputCls} value={edit.maker} onChange={(e) => setEdit({ ...edit, maker: e.target.value })} /></Field>
          <Field label="Material"><input className={inputCls} value={edit.material} onChange={(e) => setEdit({ ...edit, material: e.target.value })} /></Field>
          <Field label="Cost (₹)"><input className={inputCls} type="number" min="0" value={edit.cost} onChange={(e) => setEdit({ ...edit, cost: e.target.value })} /></Field>
          <Field label="Description" className="sm:col-span-2"><textarea className={inputCls} rows={3} value={edit.description} onChange={(e) => setEdit({ ...edit, description: e.target.value })} /></Field>
          <div className="flex justify-end gap-2 sm:col-span-2">
            <button type="button" className={btnGhost} onClick={() => setEditing(false)}>Cancel</button>
            <button className={btnPrimary}>Save changes</button>
          </div>
        </form>
      )}
    </>
  )
}
