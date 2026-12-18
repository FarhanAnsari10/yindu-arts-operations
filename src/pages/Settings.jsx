import { useMemo, useRef, useState } from 'react'
import { Cpu, Database, Download, HardDrive, MonitorSmartphone, RotateCcw, Save, ShieldCheck, Smartphone, Sparkles, Trash2, Upload } from 'lucide-react'
import { CLIP_MODEL_ID, clearEmbeddingCache, embeddingExists } from '../lib/clip.js'
import { usePwaInstall } from '../lib/pwa.js'
import { useStore } from '../lib/store.jsx'
import { Badge, ConfirmDialog, Field, PageHeader, StatCard, btnDanger, btnGhost, btnPrimary, inputCls } from '../components/ui.jsx'

export default function Settings({ go }) {
  const { db, currentUser, updateSettings, exportBackup, importBackup, resetData, can, showToast } = useStore()
  const { installed, canPrompt, ios, promptInstall } = usePwaInstall()
  const [form, setForm] = useState({ ...db.settings })
  const [tick, setTick] = useState(0)
  const [confirmReset, setConfirmReset] = useState(false)
  const fileRef = useRef(null)
  const manageable = can('settings:manage')

  const storage = useMemo(() => {
    let bytes = 0
    try {
      bytes = (localStorage.getItem('yindu-arts-erp-v1') || '').length
    } catch {
      /* ignore */
    }
    let clipBytes = 0
    try {
      clipBytes = (localStorage.getItem('yindu-clip-embeddings-v1') || '').length
    } catch {
      /* ignore */
    }
    const photos = db.models.reduce((s, m) => s + m.photos.length, 0)
    const embedded = db.models.flatMap((m) => m.photos).filter(embeddingExists).length
    return { appMB: (bytes / 1048576).toFixed(2), clipMB: (clipBytes / 1048576).toFixed(2), photos, embedded }
  }, [db, tick])

  const save = (e) => {
    e.preventDefault()
    updateSettings(form)
  }

  const onBackupFile = async (e) => {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    try {
      importBackup(JSON.parse(await f.text()))
    } catch {
      showToast('Could not read that backup JSON file.')
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="Company · Data · AI engine"
        title="Settings"
        sub="Manage company details, local data backups, QR & Excel defaults, and AI search storage."
      />

      <section className="mb-6 grid grid-cols-1 gap-3.5 min-[360px]:grid-cols-2 xl:grid-cols-4 xl:gap-4">
        <StatCard label="Photographs stored" value={storage.photos.toLocaleString('en-IN')} hint={`Target capacity ${db.settings.photoCapacity.toLocaleString('en-IN')}`} icon={HardDrive} accent="clay" index={1} />
        <StatCard label="AI embeddings" value={`${storage.embedded} photos`} hint="Cached in browser" icon={Cpu} accent="sage" index={2} />
        <StatCard label="Workspace data" value={`${storage.appMB} MB`} hint="Browser storage" icon={Database} accent="blue" index={3} />
        <StatCard label="AI vector cache" value={`${storage.clipMB} MB`} hint="Visual search index" icon={Database} accent="gold" index={4} />
      </section>

      <div className="grid items-start gap-5 xl:grid-cols-2">
        <form onSubmit={save} className="panel p-5 sm:p-6">
          <h2 className="font-display text-[19px] text-slate-900">Company profile</h2>
          <p className="mt-1 text-[12px] text-slate-500">Shown on printed QR labels and Excel exports.</p>
          <div className="mt-4 grid gap-4 sm:grid-cols-2">
            <Field label="Company name" className="sm:col-span-2">
              <input className={inputCls} disabled={!manageable} value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} />
            </Field>
            <Field label="Phone">
              <input className={inputCls} disabled={!manageable} value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} />
            </Field>
            <Field label="Email">
              <input className={inputCls} disabled={!manageable} value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
            </Field>
            <Field label="Address">
              <input className={inputCls} disabled={!manageable} value={form.address} onChange={(e) => setForm({ ...form, address: e.target.value })} />
            </Field>
            <Field label="Photo capacity target">
              <input
                className={inputCls}
                disabled={!manageable}
                type="number"
                min="1000"
                step="1000"
                value={form.photoCapacity}
                onChange={(e) => setForm({ ...form, photoCapacity: Number(e.target.value) })}
              />
            </Field>
            <Field label="Currency symbol">
              <input className={inputCls} disabled={!manageable} value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} />
            </Field>
          </div>
          {manageable ? (
            <button type="submit" className={`${btnPrimary} mt-5`}>
              <Save size={14} /> Save company profile
            </button>
          ) : (
            <p className="mt-5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-[12px] text-slate-600">
              Only the owner can change workspace settings.
            </p>
          )}
        </form>

        <div className="space-y-5">
          <section className="panel p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-[19px] text-slate-900">Desktop &amp; Mobile App</h2>
              <Badge tone={installed ? 'sage' : 'blue'} dot>
                {installed ? 'Installed App Mode' : 'Web Browser Mode'}
              </Badge>
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
              {installed
                ? 'Running in standalone app mode with full-screen workspace, camera QR scanning, and quick app shortcuts.'
                : 'Install Yindu Ops on your phone or desktop computer for a full-screen app experience with one-tap QR scanning.'}
            </p>
            {!installed && (
              <div className="mt-4">
                {canPrompt ? (
                  <button
                    type="button"
                    className={btnPrimary}
                    onClick={async () => {
                      const res = await promptInstall()
                      if (res.outcome === 'accepted') showToast('Yindu Ops installed on this device!')
                    }}
                  >
                    <MonitorSmartphone size={14} /> Install Yindu Ops App
                  </button>
                ) : (
                  <p className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-[11.5px] leading-relaxed text-slate-600">
                    {ios
                      ? 'On iPhone/iPad Safari: tap the Share button at the bottom and choose “Add to Home Screen”.'
                      : 'On Chrome/Edge: click the Install App icon in the address bar (desktop) or open the browser ⋮ menu → “Install app” (Android).'}
                  </p>
                )}
              </div>
            )}
          </section>

          <section className="panel p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-display text-[19px] text-slate-900">Account Security &amp; 2FA</h2>
              {currentUser?.totp_enabled ? (
                <Badge tone="sage" dot>
                  Google Authenticator On
                </Badge>
              ) : (
                <Badge tone="gold" dot>
                  2FA Off
                </Badge>
              )}
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
              Link Google Authenticator for 6-digit verification codes, change your password, or sign out of other devices.
            </p>
            <div className="mt-4">
              <button type="button" className={btnPrimary} onClick={() => go('security')}>
                <Smartphone size={14} /> Manage Security &amp; Google Authenticator
              </button>
            </div>
          </section>

          <section className="panel p-5 sm:p-6">
            <h2 className="font-display text-[19px] text-slate-900">Backup &amp; data management</h2>
            <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
              Download a JSON backup of local orders, dispatches, and settings. User credentials and 2FA secrets remain protected on the server.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              <button type="button" className={btnPrimary} onClick={exportBackup}>
                <Download size={14} /> Download Backup
              </button>
              <button type="button" className={btnGhost} onClick={() => go('similarity')}>
                <Sparkles size={14} /> Open AI Search
              </button>
              <button
                type="button"
                className={btnGhost}
                onClick={() => {
                  clearEmbeddingCache()
                  setTick((t) => t + 1)
                  showToast('AI embedding cache cleared')
                }}
              >
                <Trash2 size={14} /> Clear AI Cache
              </button>
              {manageable && (
                <>
                  <button type="button" className={btnGhost} onClick={() => fileRef.current?.click()}>
                    <Upload size={14} /> Restore backup
                  </button>
                  <input ref={fileRef} type="file" accept="application/json,.json" className="hidden" onChange={onBackupFile} />
                  <button type="button" className={btnDanger} onClick={() => setConfirmReset(true)}>
                    <RotateCcw size={14} /> Reset demo data
                  </button>
                </>
              )}
            </div>
            {!manageable && (
              <p className="mt-3 text-[11px] text-slate-500">Restore and reset are restricted to the owner. Any signed-in user can download a backup.</p>
            )}
          </section>

          <section className="panel p-5 sm:p-6">
            <h2 className="font-display text-[19px] text-slate-900">QR Code &amp; Excel Import Defaults</h2>
            <p className="mt-1 text-[12px] text-slate-500">Applied across model registration, scanning, and Excel imports.</p>
            <div className="mt-4 space-y-3 text-[13px]">
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 transition hover:border-slate-300">
                <input
                  type="checkbox"
                  className="inp-check mt-0.5"
                  disabled={!manageable}
                  checked={!!form.autoQr}
                  onChange={(e) => setForm({ ...form, autoQr: e.target.checked })}
                />
                <span>
                  <span className="font-semibold text-slate-900">Auto-generate QR on registration</span>
                  <span className="mt-0.5 block text-[11.5px] text-slate-500">Every new model receives a unique QR ID automatically.</span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 transition hover:border-slate-300">
                <input
                  type="checkbox"
                  className="inp-check mt-0.5"
                  disabled={!manageable}
                  checked={!!form.excelSkipDupes}
                  onChange={(e) => setForm({ ...form, excelSkipDupes: e.target.checked })}
                />
                <span>
                  <span className="font-semibold text-slate-900">Skip duplicate rows on Excel import</span>
                  <span className="mt-0.5 block text-[11.5px] text-slate-500">Rows matching model, dates, qty, and customer are skipped by default.</span>
                </span>
              </label>
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 transition hover:border-slate-300">
                <input
                  type="checkbox"
                  className="inp-check mt-0.5"
                  disabled={!manageable}
                  checked={!!form.scanFeedback}
                  onChange={(e) => setForm({ ...form, scanFeedback: e.target.checked })}
                />
                <span>
                  <span className="font-semibold text-slate-900">Scanner beep sound</span>
                  <span className="mt-0.5 block text-[11.5px] text-slate-500">Play a short tone when a QR code is scanned successfully.</span>
                </span>
              </label>
              <Field label="Preferred date display">
                <select
                  className={inputCls}
                  disabled={!manageable}
                  value={form.dateFormat || 'DD/MM/YYYY'}
                  onChange={(e) => setForm({ ...form, dateFormat: e.target.value })}
                >
                  <option>DD/MM/YYYY</option>
                  <option>YYYY-MM-DD</option>
                  <option>DD MMM YYYY</option>
                </select>
              </Field>
            </div>
            {manageable && (
              <button type="button" className={`${btnPrimary} mt-4`} onClick={() => updateSettings(form)}>
                <Save size={14} /> Save Preferences
              </button>
            )}
          </section>

          <section className="panel p-5 sm:p-6">
            <div className="flex flex-wrap items-center gap-2.5">
              <h2 className="font-display text-[19px] text-slate-900">AI Visual Similarity Engine</h2>
              <Badge tone="sage" dot>
                Built-in
              </Badge>
            </div>
            <dl className="mt-4 grid grid-cols-1 gap-3 text-[12px] sm:grid-cols-2">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <dt className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500">Model</dt>
                <dd className="mt-1 break-all font-mono text-[11px] font-semibold text-slate-900">
                  {CLIP_MODEL_ID} → Xenova/dinov2-small
                </dd>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <dt className="text-[10px] font-bold uppercase tracking-[0.12em] text-slate-500">Embedding</dt>
                <dd className="mt-1 font-medium text-slate-900">512-dim (CLIP) or 384-dim (DINOv2)</dd>
              </div>
            </dl>
            <p className="mt-4 flex items-start gap-2 text-[11.5px] leading-relaxed text-slate-500">
              <ShieldCheck size={15} className="mt-0.5 shrink-0 text-emerald-600" aria-hidden="true" />
              <span>
                Visual search runs directly on your server or locally in the browser — photos are indexed once and reused across searches.
              </span>
            </p>
          </section>
        </div>
      </div>

      {confirmReset && (
        <ConfirmDialog
          title="Reset all workspace data?"
          message="This will erase your current local models, orders, dispatches, and records and restore the default demo dataset. Download a backup first if you want to keep your changes."
          confirmLabel="Reset to demo data"
          onConfirm={resetData}
          onClose={() => setConfirmReset(false)}
        />
      )}
    </>
  )
}
