import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Camera, ImagePlus, Loader2, QrCode, Save, Sparkles, X } from 'lucide-react'
import { CATEGORIES, makeQrId, nextModelNo } from '../lib/seed.js'
import { filesToDataURLs } from '../lib/clip.js'
import { apiExtractImageMetadata, apiFetchWorkCategories, apiSaveModelWorkCategories, apiUploadCostingPaper } from '../lib/api.js'
import { useUnsavedChanges } from '../lib/navigation.jsx'
import { todayISO, useStore } from '../lib/store.jsx'
import { WorkCategoryCostingEditor, WorkCategoryManagerModal } from '../components/WorkCategoryCosting.jsx'
import CostingPapersSection from '../components/CostingPapersSection.jsx'
import { Badge, Field, PageHeader, btnGhost, btnPrimary, btnSmall, inputCls } from '../components/ui.jsx'
import { QrImage } from './Catalogue.jsx'

const DRAFT_KEY = 'yindu-add-model-draft-v1'

export default function AddModel({ go }) {
  const { db, backend, addModel, showToast } = useStore()
  const [form, setForm] = useState(() => {
    try {
      const raw = sessionStorage.getItem(DRAFT_KEY)
      if (raw) {
        const parsed = JSON.parse(raw)
        if (parsed && typeof parsed === 'object') return { modelNo: '', name: '', category: CATEGORIES[0], maker: '', material: '', cost: '', modelDate: todayISO(), description: '', remarks: '', ...parsed }
      }
    } catch { /* ignore */ }
    return { modelNo: '', name: '', category: CATEGORIES[0], maker: '', material: '', cost: '', modelDate: todayISO(), description: '', remarks: '' }
  })
  const [backgroundEmbed, setBackgroundEmbed] = useState(false)
  const [photos, setPhotos] = useState([])
  const [rawFiles, setRawFiles] = useState([])
  const [llmProvider, setLlmProvider] = useState('gemini')
  const [extracting, setExtracting] = useState(false)
  const [aiMeta, setAiMeta] = useState(null)
  const [workItems, setWorkItems] = useState([])
  const [pendingPapers, setPendingPapers] = useState([])
  const [catTree, setCatTree] = useState([])
  const [catManagerOpen, setCatManagerOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [dragOver, setDragOver] = useState(false)
  const fileRef = useRef(null)
  const cameraRef = useRef(null)

  const isDirty = Boolean(
    form.modelNo.trim() || form.name.trim() || form.maker.trim() || form.material.trim() || form.description.trim() || form.remarks.trim() || photos.length || workItems.length || pendingPapers.length,
  )
  useUnsavedChanges(isDirty && !saving, 'Add New Model')

  useEffect(() => {
    try {
      if (isDirty) sessionStorage.setItem(DRAFT_KEY, JSON.stringify(form))
      else sessionStorage.removeItem(DRAFT_KEY)
    } catch { /* ignore */ }
  }, [form, isDirty])

  const loadCategories = () => {
    if (backend?.status !== 'online') return
    apiFetchWorkCategories(true).then((r) => setCatTree(r.tree || [])).catch(() => {})
  }
  useEffect(() => {
    loadCategories()
  }, [backend?.status]) // eslint-disable-line react-hooks/exhaustive-deps

  const suggestion = useMemo(() => nextModelNo(db.models), [db.models])
  const effectiveNo = form.modelNo.trim() || suggestion
  const previewQr = makeQrId(effectiveNo)
  const dupNo = form.modelNo.trim() && db.models.some((m) => m.modelNo.toLowerCase() === form.modelNo.trim().toLowerCase())

  const pick = async (files) => {
    const list = [...(files || [])].filter((f) => f && (!f.type || f.type.startsWith('image/')))
    if (!list.length) return
    try {
      const urls = await filesToDataURLs(list)
      setPhotos((p) => [...p, ...urls])
      setRawFiles((r) => [...r, ...list])
    } catch {
      showToast('Could not read one of the images.')
    }
  }

  const removePhoto = (idx) => {
    setPhotos((p) => p.filter((_, x) => x !== idx))
    setRawFiles((r) => r.filter((_, x) => x !== idx))
  }

  const extractMetadata = async () => {
    if (!rawFiles.length && !photos.length) return showToast('Upload at least one photograph first to auto-fill details.')
    if (backend?.status !== 'online') return showToast('AI auto-fill requires the backend server to be online.')
    setExtracting(true)
    setError('')
    try {
      const res = await apiExtractImageMetadata({
        file: rawFiles[0],
        imageUrl: rawFiles[0] ? undefined : photos[0],
        provider: llmProvider,
      })
      const meta = res?.metadata || {}
      setAiMeta(meta)
      const matchedCategory = CATEGORIES.find((c) => c.toLowerCase() === String(meta.category || '').toLowerCase())
      setForm((prev) => ({
        ...prev,
        name: meta.name || prev.name,
        category: matchedCategory || prev.category,
        material: meta.material || prev.material,
        description: meta.description || prev.description,
      }))
      showToast(`Details filled automatically using ${meta.provider || llmProvider}`)
    } catch (err) {
      showToast(err?.message || 'Could not extract metadata from image.')
    } finally {
      setExtracting(false)
    }
  }

  const submit = async (e) => {
    e.preventDefault()
    if (!form.name.trim()) return setError('Design name is required.')
    if (dupNo) return setError(`Model number ${effectiveNo} already exists — numbers and QR codes must be unique. Try ${suggestion}.`)
    setSaving(true)
    setError('')
    try {
      const created = await addModel(
        { ...form, backgroundEmbed, aiMetadataJson: aiMeta ? JSON.stringify(aiMeta) : '' },
        photos,
        rawFiles,
      )
      if (created.fromBackend && workItems.length > 0) {
        try {
          await apiSaveModelWorkCategories(
            created.modelNo,
            workItems.map(({ _key, ...rest }) => rest),
            false,
          )
        } catch { /* non-fatal */ }
      }
      if (created.fromBackend && pendingPapers.length > 0) {
        for (const p of pendingPapers) {
          try {
            await apiUploadCostingPaper(created.modelNo, {
              title: p.title || '',
              notes: p.notes || '',
              files: p.files || [],
            })
          } catch { /* non-fatal */ }
        }
      }
      try { sessionStorage.removeItem(DRAFT_KEY) } catch { /* ignore */ }
      showToast(
        created.fromBackend
          ? `Model ${created.modelNo} saved to database · QR ${created.qrId} generated`
          : `Model ${created.modelNo} saved locally (server offline) · QR ${created.qrId}`,
      )
      go('model-detail', { modelNo: created.modelNo, model: created, skipGuard: true })
    } catch (err) {
      setError(err?.message || 'Could not save model.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="Registration"
        title="Add New Model"
        sub="Upload design photographs and fill in the details below. Saving automatically assigns a unique QR code for rack labels."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={backend?.status === 'online' ? 'sage' : 'gold'} dot>
              {backend?.status === 'online' ? 'Database connected' : 'Offline browser mode'}
            </Badge>
            <button type="button" className={btnGhost} onClick={() => go('catalogue')}>
              <ArrowLeft size={14} /> Model Library
            </button>
          </div>
        }
      />

      <form onSubmit={submit} className="grid items-start gap-5 xl:grid-cols-[1.7fr_1fr]">
        <div className="space-y-5">
          {/* Step 1: Photographs first — enables AI Auto-fill naturally */}
          <section className="panel p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-[19px] text-slate-900">1 · Model Photographs</h2>
                <p className="mt-0.5 text-[12px] text-slate-500">
                  Upload photos first — you can then auto-fill the name, category, and material using AI.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {backend?.rag?.xai_api_key_set && (
                  <select
                    className="inp !h-8 !w-[110px] !text-[11.5px]"
                    value={llmProvider}
                    onChange={(e) => setLlmProvider(e.target.value)}
                    aria-label="AI provider"
                  >
                    <option value="gemini">Gemini</option>
                    <option value="grok">Grok</option>
                  </select>
                )}
                <button
                  type="button"
                  disabled={extracting || (!photos.length && !rawFiles.length) || backend?.status !== 'online'}
                  onClick={extractMetadata}
                  className={btnSmall}
                  title={
                    backend?.status !== 'online'
                      ? 'AI auto-fill is available when connected to the operations server'
                      : !photos.length
                        ? 'Upload a photo first to auto-fill details'
                        : 'Extract name, category, material & description from photo'
                  }
                >
                  {extracting ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} className="text-orange-600" />}
                  {extracting ? 'Reading photo…' : 'Auto-fill Details with AI'}
                </button>
              </div>
            </div>

            <div
              className={`mt-4 flex flex-col items-center justify-center rounded-2xl border-2 border-dashed px-4 py-6 text-center transition sm:px-6 sm:py-8 ${
                dragOver ? 'border-orange-500 bg-orange-50' : 'border-slate-300 bg-slate-50 hover:border-slate-400'
              }`}
              onDragOver={(e) => {
                e.preventDefault()
                setDragOver(true)
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault()
                setDragOver(false)
                pick([...e.dataTransfer.files])
              }}
            >
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-orange-100 text-orange-600">
                <ImagePlus size={24} />
              </div>
              <div className="mt-3 text-[13.5px] font-semibold text-slate-900">Drag &amp; drop photographs here, or browse</div>
              <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                <button type="button" className={btnGhost} onClick={() => fileRef.current?.click()}>
                  <ImagePlus size={14} /> Select Photos
                </button>
                <button type="button" className={`${btnGhost} lg:hidden`} onClick={() => cameraRef.current?.click()}>
                  <Camera size={14} /> Take Photo
                </button>
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={(e) => {
                  pick([...e.target.files])
                  e.target.value = ''
                }}
              />
              <input
                ref={cameraRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => {
                  pick([...e.target.files])
                  e.target.value = ''
                }}
              />
              <p className="mt-2.5 text-[11.5px] text-slate-500">
                {photos.length
                  ? `${photos.length} photograph(s) selected — ready to save or auto-fill`
                  : 'Optional: if no photo is uploaded, a default placeholder image is used.'}
              </p>
            </div>

            {photos.length > 0 && (
              <div className="mt-4 grid grid-cols-2 gap-2.5 min-[400px]:grid-cols-3 sm:grid-cols-4">
                {photos.map((src, i) => (
                  <span key={i} className="group relative aspect-[4/3] overflow-hidden rounded-xl border border-slate-200 bg-slate-50 p-1">
                    <img src={src} alt={`Uploaded preview ${i + 1}`} className="h-full w-full rounded-lg object-contain" />
                    <button
                      type="button"
                      aria-label={`Remove photo ${i + 1}`}
                      onClick={() => removePhoto(i)}
                      className="absolute right-1.5 top-1.5 flex h-8 w-8 items-center justify-center rounded-full bg-slate-900/80 text-white transition hover:bg-rose-600"
                    >
                      <X size={13} />
                    </button>
                    <span className="absolute bottom-1.5 left-1.5 rounded-md bg-slate-900/75 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white">
                      #{i + 1}
                    </span>
                  </span>
                ))}
              </div>
            )}

            {aiMeta && (
              <div className="mt-4 rounded-xl border border-orange-200 bg-orange-50/70 p-3 text-[11.5px] text-slate-700">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="clay" dot>
                    AI Detected
                  </Badge>
                  {aiMeta.work_type && <span className="font-semibold text-slate-900">{aiMeta.work_type}</span>}
                  {(aiMeta.colors || []).map((c) => (
                    <Badge key={c} tone="stone">{c}</Badge>
                  ))}
                  {(aiMeta.motifs || []).map((m) => (
                    <Badge key={m} tone="blue">{m}</Badge>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* Step 2: Details */}
          <section className="panel p-5 sm:p-6">
            <h2 className="font-display text-[19px] text-slate-900">2 · Model Details</h2>
            <p className="mt-0.5 text-[12px] text-slate-500">Leave model number blank to auto-assign the next available number.</p>

            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              <Field label={`Model number (next auto: ${suggestion})`}>
                <input
                  className={inputCls}
                  value={form.modelNo}
                  onChange={(e) => setForm({ ...form, modelNo: e.target.value })}
                  placeholder={`e.g. ${suggestion}`}
                  aria-invalid={dupNo ? 'true' : undefined}
                />
                {dupNo && (
                  <span className="mt-1.5 block text-[11px] font-semibold text-rose-700">
                    {effectiveNo} already exists — pick a unique number.
                  </span>
                )}
              </Field>
              <Field label="Design name *">
                <input
                  required
                  className={inputCls}
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  placeholder="e.g. Zardozi Border"
                />
              </Field>
              <Field label="Category">
                <select className={inputCls} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                  {CATEGORIES.map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </Field>
              <Field label="Maker / Karigar">
                <input className={inputCls} value={form.maker} onChange={(e) => setForm({ ...form, maker: e.target.value })} placeholder="e.g. Jaipur Zari House" />
              </Field>
              <Field label="Material">
                <input className={inputCls} value={form.material} onChange={(e) => setForm({ ...form, material: e.target.value })} placeholder="Thread type, fabric base…" />
              </Field>
              <Field label="Cost (₹)">
                <input className={inputCls} type="number" min="0" value={form.cost} onChange={(e) => setForm({ ...form, cost: e.target.value })} placeholder="0" />
              </Field>
              <Field label="Model creation date">
                <input className={inputCls} type="date" value={form.modelDate} onChange={(e) => setForm({ ...form, modelDate: e.target.value })} />
              </Field>
              <label className="flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-[12px] font-medium text-slate-700 sm:mt-5">
                <input type="checkbox" className="h-4 w-4 rounded border-slate-300 text-orange-600" checked={backgroundEmbed} onChange={(e) => setBackgroundEmbed(e.target.checked)} />
                Process AI photo indexing in background (faster for bulk uploads)
              </label>
              <Field label="Description & workshop notes" className="sm:col-span-2">
                <textarea
                  className={inputCls}
                  rows={3}
                  value={form.description}
                  onChange={(e) => setForm({ ...form, description: e.target.value })}
                  placeholder="Stitch notes, color variations, or customer notes…"
                />
              </Field>
              <Field label="Remarks" hint="Saved to this model's historical remarks timeline (employee name, date & time tracked automatically)." className="sm:col-span-2">
                <textarea
                  className={inputCls}
                  rows={2}
                  value={form.remarks}
                  onChange={(e) => setForm({ ...form, remarks: e.target.value })}
                  placeholder="Add initial remarks, client preference, finishing instructions…"
                />
              </Field>
            </div>

            {backend?.status === 'online' && (
              <div className="mt-5 border-t border-slate-200 pt-4">
                <WorkCategoryCostingEditor
                  items={workItems}
                  onChange={setWorkItems}
                  tree={catTree}
                  onManageCategories={() => setCatManagerOpen(true)}
                />
              </div>
            )}

            <div className="mt-5 border-t border-slate-200 pt-4">
              <CostingPapersSection
                mode="pending"
                pendingPapers={pendingPapers}
                onPendingChange={setPendingPapers}
              />
            </div>

            {error && (
              <p role="alert" className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12px] font-medium text-rose-700">
                {error}
              </p>
            )}
          </section>
        </div>

        <aside className="space-y-4 xl:sticky xl:top-24">
          <section className="dark-card rounded-[20px] p-6 text-center text-white">
            <div className="flex items-center justify-center gap-2 text-[11px] font-bold uppercase tracking-[0.18em] text-slate-300">
              <QrCode size={14} className="text-orange-400" /> Live QR Preview
            </div>
            <div className="mx-auto mt-4 w-fit rounded-2xl bg-white p-3 shadow-md">
              <QrImage text={`YINDUARTS|${previewQr}|${effectiveNo}|${window.location.origin}/#/model/${effectiveNo}`} size={148} />
            </div>
            <div className="mt-3.5 font-mono text-[12.5px] font-semibold text-white">{previewQr}</div>
            <p className="mx-auto mt-1.5 max-w-[250px] text-[11px] leading-relaxed text-slate-300">
              Automatically assigned when saved. Staff can scan this label anytime to open {effectiveNo}.
            </p>
          </section>

          <button type="submit" disabled={saving} className={`${btnPrimary} w-full justify-center !h-12 !text-[13px]`}>
            {saving ? <Loader2 size={16} className="animate-spin" /> : <Save size={16} />}
            {saving ? 'Saving Model…' : 'Save Model & Generate QR'}
          </button>
          <button type="button" className={`${btnGhost} w-full justify-center`} onClick={() => go('catalogue')}>
            Cancel — back to library
          </button>
        </aside>
      </form>

      <WorkCategoryManagerModal
        open={catManagerOpen}
        onClose={() => setCatManagerOpen(false)}
        tree={catTree}
        onReload={loadCategories}
      />
    </>
  )
}
