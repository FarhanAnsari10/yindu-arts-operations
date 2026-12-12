import { useMemo, useRef, useState } from 'react'
import { Cpu, Database, Download, HardDrive, RotateCcw, Save, ShieldCheck, Sparkles, Trash2, Upload } from 'lucide-react'
import { CLIP_MODEL_ID, clearEmbeddingCache, embeddingExists } from '../lib/clip.js'
import { useStore } from '../lib/store.jsx'
import { Badge, Field, PageHeader, StatCard, btnGhost, btnPrimary, inputCls } from '../components/ui.jsx'

export default function Settings({ go }) {
  const { db, updateSettings, exportBackup, importBackup, resetData, can, showToast } = useStore()
  const [form, setForm] = useState({ ...db.settings })
  const [tick, setTick] = useState(0)
  const fileRef = useRef(null)
  const manageable = can('settings:manage')

  const storage = useMemo(() => {
    let bytes = 0
    try { bytes = (localStorage.getItem('yindu-arts-erp-v1') || '').length } catch { /* ignore */ }
    let clipBytes = 0
    try { clipBytes = (localStorage.getItem('yindu-clip-embeddings-v1') || '').length } catch { /* ignore */ }
    const photos = db.models.reduce((s, m) => s + m.photos.length, 0)
    const embedded = db.models.flatMap((m) => m.photos).filter(embeddingExists).length
    return { appMB: (bytes / 1048576).toFixed(2), clipMB: (clipBytes / 1048576).toFixed(2), photos, embedded }
  }, [db, tick])

  const save = (e) => { e.preventDefault(); updateSettings(form) }
  const onBackupFile = async (e) => {
    const f = e.target.files?.[0]; e.target.value = ''
    if (!f) return
    try { importBackup(JSON.parse(await f.text())) } catch { showToast('Could not read that backup JSON file.') }
  }

  return (
    <>
      <PageHeader
        eyebrow="Company · Data · AI engine"
        title="Settings"
        sub="Company profile, local data backup/restore, storage usage at catalogue scale, and the inbuilt AI engine-chain status. Owner-only controls are enforced by role."
      />

      <section className="mb-6 grid grid-cols-2 gap-3 xl:grid-cols-4 xl:gap-4">
        <StatCard label="Photographs stored" value={storage.photos.toLocaleString('en-IN')} hint={`Capacity ${db.settings.photoCapacity.toLocaleString('en-IN')}`} icon={HardDrive} accent="clay" index={1} />
        <StatCard label="AI embeddings" value={`${storage.embedded} photos`} hint="CLIP 512-dim or DINOv2 384-dim, generated once" icon={Cpu} accent="sage" index={2} />
        <StatCard label="App data size" value={`${storage.appMB} MB`} hint="localStorage (this browser)" icon={Database} accent="blue" index={3} />
        <StatCard label="Embedding cache" value={`${storage.clipMB} MB`} hint="Separate AI vector cache" icon={Database} accent="gold" index={4} />
      </section>

      <div className="grid gap-4 xl:grid-cols-2">
        <form onSubmit={save} className="panel p-5 sm:p-6">
          <h2 className="font-display text-[18px]">Company profile</h2>
          <p className="mt-1 text-[11px] text-muted">Used on printed QR labels and exports.</p>
          <div className="mt-4 grid gap-3.5 sm:grid-cols-2">
            <Field label="Company name" className="sm:col-span-2"><input className={inputCls} disabled={!manageable} value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} /></Field>
            <Field label="Tagline"><input className={inputCls} disabled={!manageable} value={form.tagline} onChange={(e) => setForm({ ...form, tagline: e.target.value })} /></Field>
            <Field label="Phone"><input className={inputCls} disabled={!manageable} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></Field>
            <Field label="Email"><input className={inputCls} disabled={!manageable} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></Field>
            <Field label="Address"><input className={inputCls} disabled={!manageable} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} /></Field>
            <Field label="Photo capacity target"><input className={inputCls} disabled={!manageable} type="number" min="1000" step="1000" value={form.photoCapacity} onChange={(e) => setForm({ ...form, photoCapacity: Number(e.target.value) })} /></Field>
            <Field label="Currency symbol"><input className={inputCls} disabled={!manageable} value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} /></Field>
          </div>
          {manageable
            ? <button className={`${btnPrimary} mt-5`}><Save size={14} /> Save settings</button>
            : <p className="mt-5 text-[11px] text-muted">Only the owner can change settings. You are signed in with a read/operations role.</p>}
        </form>

        <div className="space-y-4">
          <section className="panel p-5 sm:p-6">
            <h2 className="font-display text-[18px]">Backup &amp; demo data</h2>
            <p className="mt-1 text-[11px] leading-relaxed text-muted">This local build stores everything in the browser. Download a full JSON backup before switching browsers/machines, and restore it here. Reset returns to the seeded demo dataset (18 models, 8 orders, sample workbook records).</p>
            <div className="mt-4 flex flex-wrap gap-2">
              <button className={btnPrimary} onClick={exportBackup}><Download size={14} /> Download Backup</button>
              <button className={btnGhost} onClick={() => go('similarity')}><Sparkles size={14} /> Rebuild Vector Index</button>
              <button className={btnGhost} onClick={() => { clearEmbeddingCache(); setTick((t) => t + 1); showToast('Temp embedding cache cleared — photos re-embed on next index') }}><Trash2 size={14} /> Clear Temp Cache</button>
              {manageable && <>
                <button className={btnGhost} onClick={() => fileRef.current?.click()}><Upload size={14} /> Restore backup</button>
                <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" onChange={onBackupFile} />
                <button className={btnGhost} onClick={() => window.confirm('Reset ALL data to the seeded demo dataset? Current records will be lost — download a backup first.') && resetData()}><RotateCcw size={14} /> Reset demo data</button>
              </>}
            </div>
            {!manageable && <p className="mt-3 text-[10px] text-muted">Restore/reset are available to the owner. Backup download is available to every signed-in user.</p>}
          </section>

          <section className="panel p-5 sm:p-6">
            <h2 className="font-display text-[18px]">QR Code &amp; Excel Import Defaults</h2>
            <p className="mt-1 text-[11px] text-muted">Defaults applied across registration, scanning and workbook imports.</p>
            <div className="mt-4 space-y-3 text-[12px]">
              <label className="flex items-start gap-2.5"><input type="checkbox" className="inp-check mt-0.5" disabled={!manageable} checked={!!form.autoQr} onChange={(e) => setForm({ ...form, autoQr: e.target.checked })} /><span><span className="font-medium">Auto-generate QR on registration</span><span className="block text-[10px] text-muted">Every new model gets a unique QR id at save (duplicate-proof).</span></span></label>
              <label className="flex items-start gap-2.5"><input type="checkbox" className="inp-check mt-0.5" disabled={!manageable} checked={!!form.excelSkipDupes} onChange={(e) => setForm({ ...form, excelSkipDupes: e.target.checked })} /><span><span className="font-medium">Skip duplicate rows on Excel import</span><span className="block text-[10px] text-muted">Same model + dates + qty + customer is treated as a duplicate.</span></span></label>
              <label className="flex items-start gap-2.5"><input type="checkbox" className="inp-check mt-0.5" disabled={!manageable} checked={!!form.scanFeedback} onChange={(e) => setForm({ ...form, scanFeedback: e.target.checked })} /><span><span className="font-medium">Scanner feedback sound</span><span className="block text-[10px] text-muted">Beep on a successful QR scan in the scanner page.</span></span></label>
              <Field label="Preferred date display">
                <select className={inputCls} disabled={!manageable} value={form.dateFormat || 'DD/MM/YYYY'} onChange={(e) => setForm({ ...form, dateFormat: e.target.value })}>
                  <option>DD/MM/YYYY</option><option>YYYY-MM-DD</option><option>DD MMM YYYY</option>
                </select>
              </Field>
            </div>
            {manageable && <button className={`${btnPrimary} mt-4`} onClick={() => updateSettings(form)}><Save size={14} /> Save Settings</button>}
          </section>

          <section className="panel p-5 sm:p-6">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-display text-[18px]">AI Visual Similarity Engine</h2>
              <Badge tone="sage">No paid API</Badge>
            </div>
            <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2.5 text-[11px]">
              <div><dt className="text-[9px] font-semibold uppercase tracking-[.12em] text-[#a49b92]">Model</dt><dd className="mt-0.5 break-all font-mono text-[10px]">{CLIP_MODEL_ID} → Xenova/dinov2-small (auto-fallback)</dd></div>
              <div><dt className="text-[9px] font-semibold uppercase tracking-[.12em] text-[#a49b92]">Embedding</dt><dd className="mt-0.5">512-dim (CLIP) or 384-dim (DINOv2), L2-normalized, cosine ranking</dd></div>
              <div><dt className="text-[9px] font-semibold uppercase tracking-[.12em] text-[#a49b92]">When generated</dt><dd className="mt-0.5">Once per photo (AI Similarity → Index), then cached &amp; reused</dd></div>
              <div><dt className="text-[9px] font-semibold uppercase tracking-[.12em] text-[#a49b92]">Storage now</dt><dd className="mt-0.5">Browser cache · production: PostgreSQL + pgvector</dd></div>
            </dl>
            <p className="mt-3 flex items-start gap-1.5 text-[10px] leading-relaxed text-muted"><ShieldCheck size={13} className="mt-px shrink-0 text-sage" /> First use downloads the quantized model once (network); after that it runs fully offline on this machine. The FastAPI/pgvector production design that replaces the browser cache is documented in <span className="font-mono">docs/BACKEND.md</span>.</p>
          </section>
        </div>
      </div>
    </>
  )
}
