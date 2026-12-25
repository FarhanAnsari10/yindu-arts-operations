import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, Columns3, Download, History, ImagePlus, Loader2, Pencil, Plus, RotateCcw, Save, Search, Trash2, Upload } from 'lucide-react'
import {
  apiCreateSample,
  apiDeleteSample,
  apiDownloadSamplesExport,
  apiFetchRemarksBatch,
  apiFetchSamples,
  apiSaveCustomFields,
  apiUpdateSample,
  apiUploadSampleImage,
} from '../lib/api.js'
import { useUnsavedChanges } from '../lib/navigation.jsx'
import { fmtDate, fmtDateTime, todayISO, useStore } from '../lib/store.jsx'
import { ModelSelector } from '../components/ModelPicker.jsx'
import { RemarksButton, RemarksModal } from '../components/RemarksPanel.jsx'
import { Badge, ConfirmDialog, EmptyState, Field, Modal, PageHeader, StatCard, btnGhost, btnPrimary, btnSmall, inputCls } from '../components/ui.jsx'

const emptyForm = (userName = '') => ({
  id: null,
  sample_code: '',
  model_no: '',
  model_image_url: '',
  factory_name: '',
  sample_sent_by: userName || '',
  sample_sending_date: todayISO(),
  sent_sample_image_url: '',
  sample_returning_date: '',
  receiving_factory_name: '',
  sample_received_by: '',
  remark_1: '',
  remark_2: '',
  extra_cols: {},
})

export default function SampleDispatched({ go }) {
  const { backend, currentUser, can, showToast } = useStore()
  const isOnline = backend?.status === 'online'
  const canWrite = can('samples:write')

  const [items, setItems] = useState([])
  const [customCols, setCustomCols] = useState([])
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [formOpen, setFormOpen] = useState(false)
  const [form, setForm] = useState(() => emptyForm(currentUser?.name || ''))
  const [pendingSampleFile, setPendingSampleFile] = useState(null)
  const [pendingSamplePreview, setPendingSamplePreview] = useState('')
  const [dirty, setDirty] = useState(false)
  const [q, setQ] = useState('')
  const [factoryFilter, setFactoryFilter] = useState('')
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
  const sampleFileRef = useRef(null)

  useUnsavedChanges(formOpen && dirty, 'Sample Dispatched Form')

  const loadData = useCallback(async () => {
    if (!isOnline) return
    setLoading(true)
    try {
      const res = await apiFetchSamples({
        q: q.trim() || undefined,
        factoryName: factoryFilter.trim() || undefined,
        from: fromDate || undefined,
        to: toDate || undefined,
      })
      const list = res.items || []
      setItems(list)
      setCustomCols(res.custom_columns || [])
      if (list.length) {
        apiFetchRemarksBatch('sample_dispatch', list.map((x) => x.id))
          .then((b) => setRemarkCounts(b.counts || {}))
          .catch(() => {})
      } else {
        setRemarkCounts({})
      }
    } catch (err) {
      showToast(err?.message || 'Could not load sample dispatches.')
    } finally {
      setLoading(false)
    }
  }, [isOnline, q, factoryFilter, fromDate, toDate, showToast])

  useEffect(() => {
    const t = setTimeout(loadData, 150)
    return () => clearTimeout(t)
  }, [loadData])

  const stats = useMemo(() => {
    const returned = items.filter((i) => Boolean(i.sample_returning_date)).length
    const out = items.length - returned
    const factories = new Set(items.map((i) => i.factory_name).filter(Boolean)).size
    return { total: items.length, out, returned, factories }
  }, [items])

  const openNew = () => {
    setForm(emptyForm(currentUser?.name || ''))
    setPendingSampleFile(null)
    setPendingSamplePreview('')
    setDirty(false)
    setFormOpen(true)
  }

  const openEdit = (row) => {
    setForm({
      ...emptyForm(currentUser?.name || ''),
      ...row,
      extra_cols: { ...(row.extra_cols || {}) },
    })
    setPendingSampleFile(null)
    setPendingSamplePreview('')
    setDirty(false)
    setFormOpen(true)
  }

  const handleSave = async (e) => {
    e.preventDefault()
    if (!canWrite) return
    setSaving(true)
    try {
      let saved
      if (form.id) {
        const res = await apiUpdateSample(form.id, form)
        saved = res.sample
      } else {
        const res = await apiCreateSample(form)
        saved = res.sample
      }
      if (pendingSampleFile && saved?.id) {
        const imgRes = await apiUploadSampleImage(saved.id, pendingSampleFile)
        saved = imgRes.sample
      }
      setDirty(false)
      setFormOpen(false)
      setPendingSampleFile(null)
      setPendingSamplePreview('')
      await loadData()
      showToast(form.id ? `Updated ${saved.sample_code}` : `Saved ${saved.sample_code}`)
    } catch (err) {
      showToast(err?.message || 'Could not save sample dispatch.')
    } finally {
      setSaving(false)
    }
  }

  const handleSaveColumns = async (nextCols) => {
    try {
      const res = await apiSaveCustomFields('sample_dispatches', nextCols)
      setCustomCols(res.columns || [])
      showToast('Custom columns saved')
    } catch (err) {
      showToast(err?.message || 'Could not save custom columns.')
    }
  }

  const exportExcel = async () => {
    setExporting(true)
    try {
      await apiDownloadSamplesExport({
        q: q.trim() || undefined,
        factoryName: factoryFilter.trim() || undefined,
        from: fromDate || undefined,
        to: toDate || undefined,
        includeImages: true,
      })
      showToast('Exported Sample Dispatched Details with embedded photos')
    } catch (err) {
      showToast(err?.message || 'Could not export sample dispatches.')
    } finally {
      setExporting(false)
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="Sample Department"
        title="Sample Dispatched Details"
        sub="Track sample sending and returning dates, factories, sample photographs, remarks, custom columns, and complete update history."
        actions={
          <>
            <button type="button" className={btnGhost} disabled={!items.length || exporting} onClick={exportExcel}>
              {exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />} Export Excel (with Images)
            </button>
            {canWrite && (
              <button type="button" className={btnGhost} onClick={() => { setColDrafts(customCols.map((c) => ({ ...c }))); setColModalOpen(true) }}>
                <Columns3 size={14} /> Custom Columns
              </button>
            )}
            {canWrite && (
              <button type="button" className={btnPrimary} onClick={openNew}>
                <Plus size={15} /> Add Sample Record
              </button>
            )}
          </>
        }
      />

      <section className="mb-6 grid grid-cols-1 gap-3.5 min-[360px]:grid-cols-2 xl:grid-cols-4 xl:gap-4">
        <StatCard label="Total Sample Records" value={stats.total} hint="Saved in database" icon={Upload} accent="clay" />
        <StatCard label="Samples Out" value={stats.out} hint="Awaiting return" icon={History} accent="gold" />
        <StatCard label="Samples Returned" value={stats.returned} hint="Return date recorded" icon={Save} accent="sage" />
        <StatCard label="Factories" value={stats.factories} hint="Active sample partners" icon={Columns3} accent="blue" />
      </section>

      <section className="panel mb-5 flex flex-wrap items-center gap-2.5 p-3.5 sm:p-4">
        <div className="relative min-w-[200px] flex-1">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            className="inp !h-9 w-full !pl-9 !text-[12.5px]"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search model no, factory, sent/received by, remarks…"
          />
        </div>
        <input
          className="inp !h-9 !w-44 !text-[12px]"
          value={factoryFilter}
          onChange={(e) => setFactoryFilter(e.target.value)}
          placeholder="Filter factory…"
        />
        <input type="date" className="inp !h-9 !w-auto !text-[12px]" value={fromDate} onChange={(e) => setFromDate(e.target.value)} title="Sending from date" />
        <input type="date" className="inp !h-9 !w-auto !text-[12px]" value={toDate} onChange={(e) => setToDate(e.target.value)} title="Sending to date" />
        {(q || factoryFilter || fromDate || toDate) && (
          <button type="button" className={btnSmall} onClick={() => { setQ(''); setFactoryFilter(''); setFromDate(''); setToDate('') }}>
            <RotateCcw size={12} /> Clear
          </button>
        )}
        {loading && <Loader2 size={14} className="animate-spin text-orange-600" />}
      </section>

      <section className="panel overflow-hidden">
        {items.length ? (
          <div className="table-wrapper" tabIndex={0}>
            <table className="tbl min-w-[1380px]">
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Model Number</th>
                  <th>Model Image</th>
                  <th>Factory Name</th>
                  <th>Sample Sent By</th>
                  <th>Sending Date</th>
                  <th>Sent Sample Image</th>
                  <th>Returning Date</th>
                  <th>Receiving Factory</th>
                  <th>Received By</th>
                  <th>Remark 1</th>
                  <th>Remark 2</th>
                  {customCols.map((c) => <th key={c.key}>{c.label}</th>)}
                  <th className="!text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((r) => (
                  <tr key={r.id}>
                    <td className="font-mono text-[11px] font-bold text-slate-900">{r.sample_code}</td>
                    <td>
                      <button type="button" onClick={() => r.model_no && go('model-detail', { modelNo: r.model_no })} className="font-mono text-[12px] font-bold text-orange-700 hover:underline">
                        {r.model_no || '—'}
                      </button>
                    </td>
                    <td>
                      {r.model_image_url ? (
                        <img src={r.model_image_url} alt={r.model_no} loading="lazy" className="h-11 w-12 rounded-lg bg-slate-50 object-contain ring-1 ring-slate-200" />
                      ) : '—'}
                    </td>
                    <td className="font-medium text-slate-900">{r.factory_name || '—'}</td>
                    <td>{r.sample_sent_by || '—'}</td>
                    <td className="whitespace-nowrap font-mono text-[11.5px]">{fmtDate(r.sample_sending_date)}</td>
                    <td>
                      {r.sent_sample_image_url ? (
                        <a href={r.sent_sample_image_url} target="_blank" rel="noreferrer">
                          <img src={r.sent_sample_image_url} alt="Sent sample" loading="lazy" className="h-11 w-12 rounded-lg bg-slate-50 object-cover ring-1 ring-slate-200" />
                        </a>
                      ) : '—'}
                    </td>
                    <td className="whitespace-nowrap font-mono text-[11.5px]">
                      {r.sample_returning_date ? (
                        <Badge tone="sage">{fmtDate(r.sample_returning_date)}</Badge>
                      ) : (
                        <Badge tone="gold">Out</Badge>
                      )}
                    </td>
                    <td>{r.receiving_factory_name || '—'}</td>
                    <td>{r.sample_received_by || '—'}</td>
                    <td className="max-w-[160px] truncate">{r.remark_1 || '—'}</td>
                    <td className="max-w-[160px] truncate">{r.remark_2 || '—'}</td>
                    {customCols.map((c) => (
                      <td key={c.key} className="max-w-[150px] truncate">{r.extra_cols?.[c.key] ?? '—'}</td>
                    ))}
                    <td className="!text-right">
                      <span className="inline-flex items-center gap-1">
                        <RemarksButton
                          count={remarkCounts[String(r.id)] || 0}
                          title="Sample sending, returning & historical remarks"
                          onClick={() => setRemarkTarget(r)}
                        />
                        <button type="button" className={btnSmall} onClick={() => setHistoryTarget(r)} title="History">
                          <History size={12} />
                        </button>
                        {canWrite && (
                          <>
                            <button type="button" className={btnSmall} onClick={() => openEdit(r)}>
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
            icon={Upload}
            title="No sample dispatch records yet"
            sub="Click Add Sample Record to select a model (or use AI Image Search), upload a sample photo, and track sending & returning dates."
            action={canWrite && <button type="button" className={btnPrimary} onClick={openNew}><Plus size={14} /> Add Sample Record</button>}
          />
        )}
      </section>

      {formOpen && (
        <Modal
          wide
          title={form.id ? `Edit Sample ${form.sample_code}` : 'Add Sample Dispatched Record'}
          sub="Select a model by number or AI Image Search to auto-fill its model number and photo."
          onClose={() => setFormOpen(false)}
        >
          <form onSubmit={handleSave} className="grid gap-3.5 sm:grid-cols-2">
            <Field label="Model Number (Auto-fill & AI Image Search)" className="sm:col-span-2">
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
                      model_image_url: m.thumbPhotos?.[0] || m.photos?.[0] || '',
                    }))
                  }
                }}
              />
            </Field>

            {form.model_image_url && (
              <div className="sm:col-span-2 flex items-center gap-3 rounded-xl border border-slate-200 bg-slate-50 p-2.5">
                <img src={form.model_image_url} alt={form.model_no} className="h-14 w-16 rounded-lg bg-white object-contain ring-1 ring-slate-200" />
                <div className="text-[12px]">
                  <div className="font-mono font-bold text-orange-700">{form.model_no}</div>
                  <div className="text-slate-500">Model image auto-populated from catalogue</div>
                </div>
              </div>
            )}

            <Field label="Factory Name *">
              <input required className={inputCls} value={form.factory_name} onChange={(e) => { setDirty(true); setForm({ ...form, factory_name: e.target.value }) }} />
            </Field>
            <Field label="Sample Sent By">
              <input className={inputCls} value={form.sample_sent_by} onChange={(e) => { setDirty(true); setForm({ ...form, sample_sent_by: e.target.value }) }} />
            </Field>
            <Field label="Sample Sending Date">
              <input type="date" className={inputCls} value={form.sample_sending_date} onChange={(e) => { setDirty(true); setForm({ ...form, sample_sending_date: e.target.value }) }} />
            </Field>
            <Field label="Sample Returning Date">
              <input type="date" className={inputCls} value={form.sample_returning_date} onChange={(e) => { setDirty(true); setForm({ ...form, sample_returning_date: e.target.value }) }} />
            </Field>
            <Field label="Receiving Factory Name">
              <input className={inputCls} value={form.receiving_factory_name} onChange={(e) => { setDirty(true); setForm({ ...form, receiving_factory_name: e.target.value }) }} />
            </Field>
            <Field label="Sample Received By">
              <input className={inputCls} value={form.sample_received_by} onChange={(e) => { setDirty(true); setForm({ ...form, sample_received_by: e.target.value }) }} />
            </Field>

            <div className="sm:col-span-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="lbl !mb-0">Sent Sample Image</span>
                <button type="button" className={btnSmall} onClick={() => sampleFileRef.current?.click()}>
                  <ImagePlus size={13} /> {pendingSampleFile || form.sent_sample_image_url ? 'Change Photo' : 'Upload Sample Photo'}
                </button>
                <input
                  ref={sampleFileRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    e.target.value = ''
                    if (!f) return
                    setDirty(true)
                    setPendingSampleFile(f)
                    setPendingSamplePreview(URL.createObjectURL(f))
                  }}
                />
              </div>
              {(pendingSamplePreview || form.sent_sample_image_url) && (
                <img
                  src={pendingSamplePreview || form.sent_sample_image_url}
                  alt="Sent sample preview"
                  className="mt-2.5 h-28 w-auto rounded-lg bg-white object-contain ring-1 ring-slate-200"
                />
              )}
            </div>

            <Field label="Remark 1 (Sample Sending)">
              <input className={inputCls} value={form.remark_1} onChange={(e) => { setDirty(true); setForm({ ...form, remark_1: e.target.value }) }} placeholder="Preserved in remarks history" />
            </Field>
            <Field label="Remark 2 (Sample Returning)">
              <input className={inputCls} value={form.remark_2} onChange={(e) => { setDirty(true); setForm({ ...form, remark_2: e.target.value }) }} placeholder="Preserved in remarks history" />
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
                {saving ? 'Saving…' : form.id ? 'Update Sample Record' : 'Save Sample Record'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {historyTarget && (
        <Modal title={`History · ${historyTarget.sample_code}`} sub={`Model ${historyTarget.model_no || '—'} · Sending & returning log`} onClose={() => setHistoryTarget(null)}>
          <ol className="max-h-80 space-y-2.5 overflow-y-auto border-l-2 border-slate-200 pl-4">
            {(historyTarget.history || []).map((h, i) => (
              <li key={i} className="relative text-[12px]">
                <span className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-orange-500" />
                <div className="font-semibold text-slate-900">{h.event} <span className="font-normal text-slate-500">by {h.byName} · {fmtDateTime(h.at)}</span></div>
                {h.summary && <div className="text-slate-600">{h.summary}</div>}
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
            apiFetchRemarksBatch('sample_dispatch', [prev.id]).then((b) => setRemarkCounts((p) => ({ ...p, ...(b.counts || {}) }))).catch(() => {})
          }
        }}
        entityType="sample_dispatch"
        entityId={remarkTarget?.id}
        entityLabel={remarkTarget ? `${remarkTarget.sample_code} · ${remarkTarget.model_no}` : ''}
        defaultType="sample_sending"
        allowedTypes={['sample_sending', 'sample_returning', 'general', 'update']}
        title={remarkTarget ? `Sample Remarks · ${remarkTarget.sample_code}` : ''}
      />

      {colModalOpen && (
        <Modal title="Custom Columns · Sample Dispatched" sub="Add, rename, reorder, change types, or remove columns (removed columns move to Recycle Bin)." onClose={() => setColModalOpen(false)}>
          <div className="space-y-4">
            <form
              onSubmit={async (e) => {
                e.preventDefault()
                if (!newColLabel.trim()) return
                const key = newColLabel.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `col_${Date.now()}`
                const next = [...colDrafts, { key, label: newColLabel.trim(), type: newColType }]
                setColDrafts(next)
                await handleSaveColumns(next)
                setNewColLabel('')
              }}
              className="flex flex-wrap items-end gap-2"
            >
              <Field label="Column Name *" className="min-w-[160px] flex-1">
                <input required className={inputCls} value={newColLabel} onChange={(e) => setNewColLabel(e.target.value)} placeholder="e.g. Courier Tracking" />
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
              <button type="button" className={btnPrimary} onClick={async () => { await handleSaveColumns(colDrafts); setColModalOpen(false) }}>Save Columns</button>
            </div>
          </div>
        </Modal>
      )}

      {confirmDelete && (
        <ConfirmDialog
          title={`Move sample ${confirmDelete.sample_code} to Recycle Bin?`}
          message={`Move sample dispatch record for ${confirmDelete.model_no || 'this item'} to Recently Deleted? You can restore it with its photos within 30 days.`}
          confirmLabel="Move to Recycle Bin"
          onConfirm={async () => {
            await apiDeleteSample(confirmDelete.id)
            setConfirmDelete(null)
            await loadData()
            showToast('Sample record moved to Recently Deleted (Recycle Bin)')
          }}
          onClose={() => setConfirmDelete(null)}
        />
      )}
    </>
  )
}
