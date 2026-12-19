import { useCallback, useEffect, useRef, useState } from 'react'
import { Download, Eye, FilePlus2, FileText, History, Loader2, Pencil, RefreshCw, Trash2, Upload, X, ZoomIn, ZoomOut } from 'lucide-react'
import {
  apiAddCostingPaperPages,
  apiDeleteCostingPaper,
  apiFetchCostingPapers,
  apiReplaceCostingPaper,
  apiUpdateCostingPaperMeta,
  apiUploadCostingPaper,
} from '../lib/api.js'
import { fmtDateTime, useStore } from '../lib/store.jsx'
import { Badge, Field, Modal, btnGhost, btnPrimary, btnSmall, inputCls } from './ui.jsx'

function isPdf(page) {
  return String(page?.content_type || '').includes('pdf') || /\.pdf$/i.test(String(page?.filename || ''))
}

export default function CostingPapersSection({
  modelNo = '',
  mode = 'existing', // 'pending' (AddModel) | 'existing' (ModelDetail)
  pendingPapers = [],
  onPendingChange,
}) {
  const { backend, can, showToast } = useStore()
  const isOnline = backend?.status === 'online'
  const canRead = can('costing_papers:read')
  const canWrite = can('costing_papers:write')

  const [papers, setPapers] = useState([])
  const [loading, setLoading] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [title, setTitle] = useState('')
  const [notes, setNotes] = useState('')
  const [selectedFiles, setSelectedFiles] = useState([])
  const [viewerPaper, setViewerPaper] = useState(null)
  const [viewerVersion, setViewerVersion] = useState(null) // null = current
  const [viewerPageIdx, setViewerPageIdx] = useState(0)
  const [zoom, setZoom] = useState(1)
  const [editingMeta, setEditingMeta] = useState(null)
  const fileRef = useRef(null)
  const addPagesRef = useRef(null)
  const replaceRef = useRef(null)
  const targetPaperIdRef = useRef(null)

  const loadPapers = useCallback(async () => {
    if (mode !== 'existing' || !modelNo || !isOnline || !canRead) return
    setLoading(true)
    try {
      const res = await apiFetchCostingPapers(modelNo)
      setPapers(res.items || [])
    } catch {
      setPapers([])
    } finally {
      setLoading(false)
    }
  }, [mode, modelNo, isOnline, canRead])

  useEffect(() => {
    loadPapers()
  }, [loadPapers])

  const handleUploadNew = async () => {
    if (!selectedFiles.length) return showToast('Select PDF, JPG, JPEG, or PNG files first.')
    if (mode === 'pending') {
      const next = [
        ...pendingPapers,
        {
          _key: `cp-pend-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          title: title.trim() || selectedFiles[0].name,
          notes: notes.trim(),
          files: selectedFiles,
        },
      ]
      onPendingChange?.(next)
      setTitle('')
      setNotes('')
      setSelectedFiles([])
      return
    }
    setUploading(true)
    try {
      await apiUploadCostingPaper(modelNo, { title: title.trim(), notes: notes.trim(), files: selectedFiles })
      setTitle('')
      setNotes('')
      setSelectedFiles([])
      await loadPapers()
      showToast('Costing paper uploaded')
    } catch (err) {
      showToast(err?.message || 'Could not upload costing paper.')
    } finally {
      setUploading(false)
    }
  }

  const handleAddPages = async (files) => {
    const pid = targetPaperIdRef.current
    if (!pid || !files.length) return
    setUploading(true)
    try {
      await apiAddCostingPaperPages(pid, files)
      await loadPapers()
      showToast(`Added ${files.length} page(s)`)
    } catch (err) {
      showToast(err?.message || 'Could not add pages.')
    } finally {
      setUploading(false)
    }
  }

  const handleReplace = async (files) => {
    const pid = targetPaperIdRef.current
    if (!pid || !files.length) return
    setUploading(true)
    try {
      await apiReplaceCostingPaper(pid, { files })
      await loadPapers()
      showToast('Costing paper replaced (previous version saved)')
    } catch (err) {
      showToast(err?.message || 'Could not replace document.')
    } finally {
      setUploading(false)
    }
  }

  const viewerPages = viewerPaper
    ? viewerVersion != null
      ? (viewerPaper.version_history?.find((v) => v.version === viewerVersion)?.pages || [])
      : (viewerPaper.pages || [])
    : []
  const activePage = viewerPages[viewerPageIdx] || viewerPages[0] || null

  if (mode === 'existing' && !canRead) return null

  return (
    <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <FileText size={16} className="text-orange-600" />
          <h3 className="text-[14px] font-bold text-slate-900">
            Costing Papers {mode === 'existing' ? `(${papers.length})` : pendingPapers.length ? `(${pendingPapers.length} queued)` : ''}
          </h3>
          <span className="text-[11px] text-slate-500">PDF · JPG · JPEG · PNG (single or multi-page)</span>
        </div>
        {loading && <Loader2 size={14} className="animate-spin text-orange-600" />}
      </div>

      {canWrite && (
        <div className="grid gap-2.5 rounded-xl border border-slate-200 bg-white p-3 sm:grid-cols-12">
          <input
            className="inp !h-9 sm:col-span-4 !text-[12px]"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="Document title (e.g. Sheet 1 – Costing)"
          />
          <input
            className="inp !h-9 sm:col-span-4 !text-[12px]"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Optional notes…"
          />
          <div className="flex items-center gap-1.5 sm:col-span-4">
            <button type="button" className={`${btnSmall} flex-1 justify-center`} onClick={() => fileRef.current?.click()}>
              <Upload size={12} /> {selectedFiles.length ? `${selectedFiles.length} file(s)` : 'Select Pages'}
            </button>
            <button type="button" disabled={uploading || !selectedFiles.length} onClick={handleUploadNew} className={btnPrimary} style={{ height: 32, padding: '0 12px', fontSize: 12 }}>
              {uploading ? <Loader2 size={12} className="animate-spin" /> : 'Attach'}
            </button>
          </div>
          <input
            ref={fileRef}
            type="file"
            multiple
            accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
            className="hidden"
            onChange={(e) => {
              const files = [...(e.target.files || [])]
              e.target.value = ''
              if (files.length) setSelectedFiles(files)
            }}
          />
        </div>
      )}

      <input
        ref={addPagesRef}
        type="file"
        multiple
        accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
        className="hidden"
        onChange={(e) => {
          const files = [...(e.target.files || [])]
          e.target.value = ''
          if (files.length) handleAddPages(files)
        }}
      />
      <input
        ref={replaceRef}
        type="file"
        multiple
        accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
        className="hidden"
        onChange={(e) => {
          const files = [...(e.target.files || [])]
          e.target.value = ''
          if (files.length) handleReplace(files)
        }}
      />

      {mode === 'pending' && (
        pendingPapers.length ? (
          <div className="space-y-2">
            {pendingPapers.map((p, idx) => (
              <div key={p._key || idx} className="flex items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-[12px]">
                <div className="min-w-0">
                  <div className="truncate font-semibold text-slate-900">{p.title}</div>
                  <div className="text-[11px] text-slate-500">{p.files.length} page(s) — uploads automatically when model is saved</div>
                </div>
                <button type="button" className={btnSmall} onClick={() => onPendingChange?.(pendingPapers.filter((_, i) => i !== idx))}>
                  <X size={12} /> Remove
                </button>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-[11.5px] text-slate-500">Attach multi-page costing sheets (PDF/JPG/PNG) now — they will be linked permanently when you save this model.</p>
        )
      )}

      {mode === 'existing' && (
        papers.length ? (
          <div className="grid gap-2.5 sm:grid-cols-2">
            {papers.map((cp) => (
              <div key={cp.id} className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate text-[13px] font-bold text-slate-900">{cp.title}</span>
                      <Badge tone="stone">v{cp.version}</Badge>
                      <Badge tone="clay">{cp.page_count} pg</Badge>
                    </div>
                    {cp.notes && <p className="mt-0.5 truncate text-[11px] text-slate-600">{cp.notes}</p>}
                    <div className="mt-0.5 text-[10.5px] text-slate-400">
                      {cp.paper_code} · {cp.uploaded_by_name} · {fmtDateTime(cp.updated_at)}
                    </div>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    className={btnSmall}
                    onClick={() => {
                      setViewerPaper(cp)
                      setViewerVersion(null)
                      setViewerPageIdx(0)
                      setZoom(1)
                    }}
                  >
                    <Eye size={12} /> View All
                  </button>
                  {canWrite && (
                    <>
                      <button type="button" className={btnSmall} onClick={() => { targetPaperIdRef.current = cp.id; addPagesRef.current?.click() }}>
                        <FilePlus2 size={12} /> Add Pages
                      </button>
                      <button type="button" className={btnSmall} onClick={() => { targetPaperIdRef.current = cp.id; replaceRef.current?.click() }}>
                        <RefreshCw size={12} /> Replace
                      </button>
                      <button type="button" className={btnSmall} onClick={() => setEditingMeta({ id: cp.id, title: cp.title, notes: cp.notes || '' })}>
                        <Pencil size={12} />
                      </button>
                      <button
                        type="button"
                        className={`${btnSmall} hover:!border-rose-300 hover:!bg-rose-50 hover:!text-rose-700`}
                        onClick={async () => {
                          await apiDeleteCostingPaper(cp.id)
                          await loadPapers()
                          showToast('Costing paper deleted')
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-[12px] text-slate-500">No costing papers uploaded for {modelNo} yet.</p>
        )
      )}

      {viewerPaper && (
        <Modal
          wide
          title={`${viewerPaper.title} (${viewerVersion != null ? `v${viewerVersion}` : `v${viewerPaper.version} · Latest`})`}
          sub={`Page ${viewerPageIdx + 1} of ${viewerPages.length} · ${activePage?.filename || ''}`}
          onClose={() => setViewerPaper(null)}
        >
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {viewerPages.map((pg, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => { setViewerPageIdx(idx); setZoom(1) }}
                    className={`rounded-lg px-2.5 py-1 text-[11.5px] font-semibold ${
                      idx === viewerPageIdx ? 'bg-slate-900 text-white' : 'border border-slate-200 bg-white text-slate-600'
                    }`}
                  >
                    Page {idx + 1}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {!isPdf(activePage) && (
                  <>
                    <button type="button" className={btnSmall} onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}><ZoomOut size={13} /></button>
                    <span className="font-mono text-[11px]">{Math.round(zoom * 100)}%</span>
                    <button type="button" className={btnSmall} onClick={() => setZoom((z) => Math.min(3, z + 0.25))}><ZoomIn size={13} /></button>
                  </>
                )}
                {activePage && (
                  <a href={`${activePage.url}${activePage.url.includes('?') ? '&' : '?'}download=true`} download={activePage.filename} className={btnSmall}>
                    <Download size={13} /> Download
                  </a>
                )}
              </div>
            </div>

            <div className="max-h-[65vh] overflow-auto rounded-xl border border-slate-200 bg-slate-100 p-3 text-center">
              {activePage ? (
                isPdf(activePage) ? (
                  <iframe src={activePage.url} title={activePage.filename} className="h-[60vh] w-full rounded-lg bg-white" />
                ) : (
                  <img
                    src={activePage.url}
                    alt={activePage.filename}
                    style={{ transform: `scale(${zoom})`, transformOrigin: 'top center' }}
                    className="mx-auto max-w-full rounded-lg bg-white shadow transition-transform"
                  />
                )
              ) : (
                <p className="py-10 text-[12px] text-slate-500">No pages available.</p>
              )}
            </div>

            {viewerPaper.version_history?.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 border-t border-slate-200 pt-2.5 text-[11.5px]">
                <History size={13} className="text-slate-500" />
                <span className="font-semibold text-slate-600">Versions:</span>
                <button type="button" className={viewerVersion == null ? btnPrimary : btnSmall} style={viewerVersion == null ? { height: 28, fontSize: 11, padding: '0 10px' } : undefined} onClick={() => { setViewerVersion(null); setViewerPageIdx(0) }}>
                  v{viewerPaper.version} (Latest)
                </button>
                {viewerPaper.version_history.map((v) => (
                  <button
                    key={v.version}
                    type="button"
                    className={viewerVersion === v.version ? btnPrimary : btnSmall}
                    style={viewerVersion === v.version ? { height: 28, fontSize: 11, padding: '0 10px' } : undefined}
                    onClick={() => { setViewerVersion(v.version); setViewerPageIdx(0) }}
                  >
                    v{v.version} ({v.pages?.length || 0} pg)
                  </button>
                ))}
              </div>
            )}
          </div>
        </Modal>
      )}

      {editingMeta && (
        <Modal title="Edit Costing Paper Details" onClose={() => setEditingMeta(null)}>
          <form
            onSubmit={async (e) => {
              e.preventDefault()
              await apiUpdateCostingPaperMeta(editingMeta.id, { title: editingMeta.title, notes: editingMeta.notes })
              setEditingMeta(null)
              await loadPapers()
              showToast('Costing paper details updated')
            }}
            className="space-y-3.5"
          >
            <Field label="Title *">
              <input required className={inputCls} value={editingMeta.title} onChange={(e) => setEditingMeta({ ...editingMeta, title: e.target.value })} />
            </Field>
            <Field label="Notes">
              <textarea rows={2} className={inputCls} value={editingMeta.notes} onChange={(e) => setEditingMeta({ ...editingMeta, notes: e.target.value })} />
            </Field>
            <div className="flex justify-end gap-2">
              <button type="button" className={btnGhost} onClick={() => setEditingMeta(null)}>Cancel</button>
              <button type="submit" className={btnPrimary}>Save</button>
            </div>
          </form>
        </Modal>
      )}
    </div>
  )
}
