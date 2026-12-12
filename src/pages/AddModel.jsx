import { useMemo, useRef, useState } from 'react'
import { ArrowLeft, ImagePlus, QrCode, Save, X } from 'lucide-react'
import { CATEGORIES, makeQrId } from '../lib/seed.js'
import { filesToDataURLs } from '../lib/clip.js'
import { useStore } from '../lib/store.jsx'
import { Field, PageHeader, btnGhost, btnPrimary, inputCls } from '../components/ui.jsx'
import { QrImage } from './Catalogue.jsx'

export default function AddModel({ go }) {
  const { db, addModel, showToast } = useStore()
  const [form, setForm] = useState({ modelNo: '', name: '', category: CATEGORIES[0], maker: '', material: '', cost: '', description: '' })
  const [photos, setPhotos] = useState([])
  const [error, setError] = useState('')
  const [dragOver, setDragOver] = useState(false)
  const fileRef = useRef(null)

  const suggestion = useMemo(() => {
    const nums = db.models.map((m) => Number(String(m.modelNo).replace(/\D/g, '')) || 0)
    return `YN-${Math.max(4827, ...nums) + 1}`
  }, [db.models])
  const effectiveNo = form.modelNo.trim() || suggestion
  const previewQr = makeQrId(effectiveNo)
  const dupNo = form.modelNo.trim() && db.models.some((m) => m.modelNo.toLowerCase() === form.modelNo.trim().toLowerCase())

  const pick = async (files) => {
    if (!files?.length) return
    try { const urls = await filesToDataURLs(files); setPhotos((p) => [...p, ...urls]) } catch { showToast('Could not read one of the images.') }
  }

  const submit = (e) => {
    e.preventDefault()
    if (!form.name.trim()) return setError('Design name is required.')
    if (dupNo) return setError(`Model number ${effectiveNo} already exists — numbers and QR codes must be unique. Try ${suggestion}.`)
    const created = addModel({ ...form }, photos)
    showToast(`Model ${created.modelNo} saved · QR ${created.qrId} generated`)
    go('model-detail', { modelNo: created.modelNo })
  }

  return (
    <>
      <PageHeader
        eyebrow="Registration"
        title="Add New Model"
        sub="Register a design with bulk photographs — saving generates its unique QR code automatically (preview on the right). Duplicate model numbers are rejected."
        actions={<button className={btnGhost} onClick={() => go('catalogue')}><ArrowLeft size={14} /> Model Library</button>}
      />

      <form onSubmit={submit} className="grid items-start gap-4 xl:grid-cols-[1.7fr_1fr]">
        <section className="panel p-5 sm:p-6">
          <h2 className="font-display text-[17px]">Model details</h2>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field label={`Model number (blank = auto · next ${suggestion})`}>
              <input className={inputCls} value={form.modelNo} onChange={(e) => setForm({ ...form, modelNo: e.target.value })} placeholder={`e.g. ${suggestion}`} />
              {dupNo && <span className="mt-1 block text-[10px] font-medium text-[#ba6245]">{effectiveNo} already exists.</span>}
            </Field>
            <Field label="Design name *"><input required className={inputCls} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="e.g. Zardozi Border" autoFocus /></Field>
            <Field label="Category"><select className={inputCls} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>{CATEGORIES.map((c) => <option key={c}>{c}</option>)}</select></Field>
            <Field label="Maker"><input className={inputCls} value={form.maker} onChange={(e) => setForm({ ...form, maker: e.target.value })} placeholder="e.g. Jaipur Zari House" /></Field>
            <Field label="Material"><input className={inputCls} value={form.material} onChange={(e) => setForm({ ...form, material: e.target.value })} placeholder="Thread count, fabric base…" /></Field>
            <Field label="Cost (₹)"><input className={inputCls} type="number" min="0" value={form.cost} onChange={(e) => setForm({ ...form, cost: e.target.value })} placeholder="0" /></Field>
            <Field label="Description" className="sm:col-span-2"><textarea className={inputCls} rows={4} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="Thread count, fabric base, or workshop notes…" /></Field>
          </div>

          <div className="mt-6 border-t border-line/80 pt-5">
            <h2 className="font-display text-[17px]">Model Photographs</h2>
            <p className="mt-1 text-[11px] text-muted">Bulk-upload every photo of this design. Each photo gets a CLIP embedding later in AI Visual Search → Index (generated once, stored).</p>
            <div
              className={`mt-4 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed px-6 py-8 text-center transition ${dragOver ? 'border-clay bg-[#fdf3ec]' : 'border-line bg-[#fbfaf8]'}`}
              onDragOver={(e) => { e.preventDefault(); setDragOver(true) }} onDragLeave={() => setDragOver(false)}
              onDrop={(e) => { e.preventDefault(); setDragOver(false); pick([...e.dataTransfer.files]) }}
            >
              <ImagePlus size={26} className="text-clay" />
              <div className="mt-2 text-[12px] font-semibold">Drag &amp; drop photographs, or</div>
              <button type="button" className={`${btnGhost} mt-3`} onClick={() => fileRef.current?.click()}><ImagePlus size={14} /> Select Photos</button>
              <input ref={fileRef} type="file" accept="image/*" multiple className="hidden" onChange={(e) => { pick([...e.target.files]); e.target.value = '' }} />
              <p className="mt-2 text-[10px] text-muted">{photos.length ? `${photos.length} photograph(s) ready` : 'No photo yet — a placeholder image will be assigned.'}</p>
            </div>
            {photos.length > 0 && (
              <div className="mt-4 grid grid-cols-3 gap-2 sm:grid-cols-4">
                {photos.map((src, i) => (
                  <span key={i} className="relative aspect-[4/3] overflow-hidden rounded-xl border border-line">
                    <img src={src} alt="" className="h-full w-full object-cover" />
                    <button type="button" aria-label={`Remove photo ${i + 1}`} onClick={() => setPhotos(photos.filter((_, x) => x !== i))} className="absolute right-1.5 top-1.5 rounded-full bg-ink/70 p-1 text-white"><X size={11} /></button>
                    <span className="absolute bottom-1.5 left-1.5 rounded bg-ink/70 px-1.5 py-0.5 font-mono text-[8px] text-white">#{i + 1}</span>
                  </span>
                ))}
              </div>
            )}
          </div>

          {error && <p className="mt-4 rounded-lg bg-[#f9e9e4] px-3 py-2 text-[11px] font-medium text-[#ba6245]">{error}</p>}
        </section>

        <aside className="space-y-4">
          <section className="dark-card rounded-2xl p-5 text-center text-white">
            <div className="flex items-center justify-center gap-2 text-[10px] font-semibold uppercase tracking-[.18em] text-white/50"><QrCode size={13} /> Model QR Code</div>
            <div className="mx-auto mt-4 w-fit rounded-xl bg-white p-2.5"><QrImage text={`YINDUARTS|${previewQr}|${effectiveNo}|${window.location.origin}/#/model/${effectiveNo}`} size={148} /></div>
            <div className="mt-3 font-mono text-[11px] font-semibold">{previewQr}</div>
            <p className="mx-auto mt-1 max-w-[240px] text-[9px] leading-relaxed text-white/50">Preview only — the permanent unique QR is assigned when you save. Scanning it after sign-in opens this model.</p>
          </section>
          <button className={`${btnPrimary} w-full justify-center !h-12 !text-[12px]`}><Save size={16} /> Save Model &amp; Generate QR</button>
          <button type="button" className={`${btnGhost} w-full justify-center`} onClick={() => go('catalogue')}>Cancel — back to library</button>
          <p className="text-center text-[10px] leading-relaxed text-muted">After saving you land on the Model Detail &amp; QR page, where you can download/print the label and find visually similar designs.</p>
        </aside>
      </form>
    </>
  )
}
