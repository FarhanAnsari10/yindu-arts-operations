import { useEffect, useMemo, useRef, useState } from 'react'
import { Camera, Check, ImagePlus, Loader2, Search, Sparkles, X } from 'lucide-react'
import { apiFetchModelsPage, apiGetModelContext, apiRagSearch, fetchImageBlobCached } from '../lib/api.js'
import { embedQueryDinov2Views, filesToDataURLs, preloadQueryDinov2 } from '../lib/clip.js'
import { fmtINR, useStore } from '../lib/store.jsx'
import { Badge, Modal, btnGhost, btnPrimary, btnSmall } from './ui.jsx'

export function AiImageSearchModal({
  open,
  onClose,
  onSelectModel,
  excludeModelNo = '',
  title = 'AI Image Search',
  sub = 'Upload a design photo or pick an existing model photo to find visually similar models. Query image is excluded automatically.',
  actionLabel = 'Select Model',
}) {
  const { db, backend, showToast } = useStore()
  const [tab, setTab] = useState('upload') // upload | library
  const [queryFile, setQueryFile] = useState(null)
  const [querySrc, setQuerySrc] = useState('')
  const [queryLabel, setQueryLabel] = useState('')
  const [srcModelNo, setSrcModelNo] = useState(excludeModelNo || '')
  const [srcPhotoId, setSrcPhotoId] = useState(null)
  const [excludeExactMatch, setExcludeExactMatch] = useState(Boolean(excludeModelNo))
  const [textHint, setTextHint] = useState('')
  const [searching, setSearching] = useState(false)
  const [results, setResults] = useState(null)
  const [timingMs, setTimingMs] = useState(null)
  const [libFilter, setLibFilter] = useState('')
  const [libModels, setLibModels] = useState([])
  const [libLoading, setLibLoading] = useState(false)
  const fileRef = useRef(null)
  const cameraRef = useRef(null)
  const isOnline = backend?.status === 'online'

  useEffect(() => {
    if (!open) return
    setResults(null)
    setTimingMs(null)
    // Pre-warm browser DINOv2 model in the background when server vision isn't enabled
    const serverVision = backend?.rag?.server_vision_available !== false && backend?.ai?.server_vision_available !== false
    if (isOnline && !serverVision) {
      preloadQueryDinov2()
    }
    if (tab !== 'library') return
    let alive = true
    const timer = setTimeout(async () => {
      if (isOnline) {
        setLibLoading(true)
        try {
          const res = await apiFetchModelsPage({ q: libFilter.trim() || undefined, limit: 24, offset: 0 })
          if (alive) setLibModels(res.items || [])
        } catch {
          if (alive) setLibModels(db.models.slice(0, 24))
        } finally {
          if (alive) setLibLoading(false)
        }
      } else {
        const q = libFilter.trim().toLowerCase()
        const filtered = db.models.filter((m) => !q || `${m.modelNo} ${m.name} ${m.category}`.toLowerCase().includes(q))
        setLibModels(filtered.slice(0, 24))
      }
    }, 180)
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [open, tab, libFilter, isOnline, db.models])

  const handleFiles = async (files) => {
    const f = files?.[0]
    if (!f) return
    try {
      const [url] = await filesToDataURLs([f])
      setQueryFile(f)
      setQuerySrc(url)
      setQueryLabel(f.name)
      setSrcModelNo(excludeModelNo || '')
      setSrcPhotoId(null)
      setExcludeExactMatch(Boolean(excludeModelNo))
      await runVisualSearch({ file: f, src: url, modelNo: excludeModelNo || '', photoId: null, exclExact: Boolean(excludeModelNo) })
    } catch {
      showToast('Could not read uploaded image.')
    }
  }

  const pickExistingPhoto = async (m, photoIdx = 0) => {
    const src = m.thumbPhotos?.[photoIdx] || m.photos?.[photoIdx] || m.photos?.[0]
    const pid = m.photoMeta?.[photoIdx]?.id || null
    setQueryFile(null)
    setQuerySrc(src)
    setQueryLabel(`${m.modelNo} — ${m.name}`)
    setSrcModelNo(m.modelNo)
    setSrcPhotoId(pid)
    setExcludeExactMatch(true)
    setTab('upload')
    await runVisualSearch({ file: null, src, modelNo: m.modelNo, photoId: pid, exclExact: true })
  }

  const runVisualSearch = async ({
    file = queryFile,
    src = querySrc,
    modelNo = srcModelNo || excludeModelNo,
    photoId = srcPhotoId,
    qText = textHint,
    exclExact = excludeExactMatch,
  } = {}) => {
    if (!file && !src && !qText.trim()) {
      showToast('Upload or select an image first.')
      return
    }
    setSearching(true)
    setResults(null)
    const t0 = performance.now()
    let tempUrl = ''
    try {
      if (isOnline) {
        let dinov2Vecs = null
        const serverVision = backend?.rag?.server_vision_available !== false && backend?.ai?.server_vision_available !== false
        if (!serverVision && src) {
          try {
            let localSrc = src
            if (!file && !src.startsWith('data:') && !src.startsWith('blob:')) {
              const blob = await fetchImageBlobCached(src)
              tempUrl = URL.createObjectURL(blob)
              localSrc = tempUrl
            }
            dinov2Vecs = await embedQueryDinov2Views(localSrc, 25000, false)
          } catch {
            dinov2Vecs = null
          }
        }
        const hasHint = Boolean(qText.trim())
        const res = await apiRagSearch({
          file: file || undefined,
          imageUrl: file ? undefined : src,
          query: qText.trim(),
          mode: 'hybrid',
          preset: hasHint ? 'balanced' : 'exact',
          smartQuery: hasHint,
          rerank: false,
          sourceModelNo: modelNo || '',
          topK: 16,
          excludeModelNo: exclExact ? (modelNo || excludeModelNo || '') : excludeModelNo || '',
          excludePhotoId: exclExact ? photoId : null,
          excludeQueryImage: Boolean(exclExact),
          dinov2Vecs,
        })
        const hits = (res.results || [])
          .filter((item) => (!exclExact || ((!modelNo || item.model?.modelNo !== modelNo) && (!photoId || item.matched_photo_id !== photoId))) && (!excludeModelNo || item.model?.modelNo !== excludeModelNo))
          .slice(0, 12)
        setResults(hits)
        setTimingMs(res.timing_ms?.total ?? Math.round(performance.now() - t0))
      } else {
        // Offline text/category match fallback
        const q = qText.trim().toLowerCase()
        const srcModel = db.models.find((m) => m.modelNo === modelNo)
        const hits = db.models
          .filter((m) => m.modelNo !== modelNo && m.photos?.[0] !== src)
          .filter((m) => !q || `${m.modelNo} ${m.name} ${m.category} ${m.maker}`.toLowerCase().includes(q))
          .sort((a, b) => (a.category === srcModel?.category ? -1 : 1))
          .slice(0, 12)
          .map((m) => ({
            model: m,
            matched_photo_url: m.thumbPhotos?.[0] || m.photos?.[0],
            match_pct: aScore(m, srcModel),
          }))
        setResults(hits)
        setTimingMs(Math.round(performance.now() - t0))
      }
    } catch (err) {
      showToast(err?.message || 'AI image search failed.')
    } finally {
      if (tempUrl) URL.revokeObjectURL(tempUrl)
      setSearching(false)
    }
  }

  if (!open) return null

  return (
    <Modal wide title={title} sub={sub} onClose={onClose}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex rounded-xl bg-slate-100 p-1" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'upload'}
              onClick={() => setTab('upload')}
              className={`rounded-lg px-3.5 py-1.5 text-[12px] font-semibold transition ${
                tab === 'upload' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Upload Query Photo
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={tab === 'library'}
              onClick={() => setTab('library')}
              className={`rounded-lg px-3.5 py-1.5 text-[12px] font-semibold transition ${
                tab === 'library' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Pick Existing Model Photo
            </button>
          </div>
          {timingMs != null && (
            <Badge tone="sage" dot>
              Searched in {timingMs} ms
            </Badge>
          )}
        </div>

        {tab === 'upload' ? (
          <div className="grid gap-4 md:grid-cols-[220px_1fr]">
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3 text-center">
              {querySrc ? (
                <div className="space-y-2">
                  <div className="relative aspect-square overflow-hidden rounded-xl border border-slate-200 bg-white p-1.5">
                    <img src={querySrc} alt="Query" className="h-full w-full object-contain" />
                    <button
                      type="button"
                      aria-label="Clear query image"
                      onClick={() => {
                        setQueryFile(null)
                        setQuerySrc('')
                        setQueryLabel('')
                        setSrcModelNo(excludeModelNo || '')
                        setSrcPhotoId(null)
                        setResults(null)
                      }}
                      className="absolute right-1.5 top-1.5 flex h-7 w-7 items-center justify-center rounded-full bg-slate-900/80 text-white hover:bg-rose-600"
                    >
                      <X size={13} />
                    </button>
                  </div>
                  <div className="truncate text-[11px] font-medium text-slate-600" title={queryLabel}>
                    {queryLabel}
                  </div>
                </div>
              ) : (
                <div className="flex aspect-square flex-col items-center justify-center rounded-xl border-2 border-dashed border-slate-300 bg-white p-3">
                  <ImagePlus size={24} className="text-orange-600" />
                  <p className="mt-2 text-[11.5px] font-semibold text-slate-700">Upload a photo to match</p>
                </div>
              )}
              <div className="mt-2.5 flex flex-wrap justify-center gap-1.5">
                <button type="button" className={btnSmall} onClick={() => fileRef.current?.click()}>
                  <ImagePlus size={12} /> Browse
                </button>
                <button type="button" className={`${btnSmall} lg:hidden`} onClick={() => cameraRef.current?.click()}>
                  <Camera size={12} /> Camera
                </button>
              </div>
              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  handleFiles(e.target.files)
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
                  handleFiles(e.target.files)
                  e.target.value = ''
                }}
              />
            </div>

            <div className="space-y-3">
              <div className="flex flex-wrap gap-2">
                <div className="flex h-10 min-w-[200px] flex-1 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3">
                  <Search size={14} className="text-slate-400" />
                  <input
                    type="text"
                    value={textHint}
                    onChange={(e) => setTextHint(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        runVisualSearch()
                      }
                    }}
                    placeholder="Optional motif / color / style hint (e.g. gold zari peacock)…"
                    className="w-full border-0 bg-transparent text-[12.5px] text-slate-900 placeholder:text-slate-400 focus:outline-none"
                  />
                </div>
                <button
                  type="button"
                  disabled={searching}
                  onClick={() => runVisualSearch()}
                  className={btnPrimary}
                >
                  {searching ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
                  {searching ? 'Searching…' : 'Search Similar'}
                </button>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-2 text-[11.5px] text-slate-600">
                <input
                  type="checkbox"
                  className="inp-check"
                  checked={excludeExactMatch}
                  onChange={(e) => setExcludeExactMatch(e.target.checked)}
                />
                Exclude exact uploaded/source image from results (only show other similar models)
              </label>

              {searching ? (
                <div className="flex h-52 items-center justify-center rounded-2xl border border-slate-200 bg-slate-50 text-[13px] text-slate-600">
                  <Loader2 size={18} className="mr-2 animate-spin text-orange-600" /> Finding visually similar models…
                </div>
              ) : results === null ? (
                <div className="flex h-52 flex-col items-center justify-center rounded-2xl border border-dashed border-slate-200 bg-slate-50/60 px-6 text-center">
                  <Sparkles size={22} className="text-orange-500" />
                  <p className="mt-2 text-[13px] font-semibold text-slate-800">Upload a reference photo or pick from Model Library</p>
                  <p className="mt-1 text-[11.5px] text-slate-500">
                    The uploaded photo itself is excluded from results so you only see matching models.
                  </p>
                </div>
              ) : results.length === 0 ? (
                <div className="flex h-44 flex-col items-center justify-center rounded-2xl border border-slate-200 bg-slate-50 px-6 text-center">
                  <p className="text-[13px] font-semibold text-slate-800">No matching models found</p>
                  <p className="mt-1 text-[11.5px] text-slate-500">Try a different photo or add a descriptive hint above.</p>
                </div>
              ) : (
                <div className="grid max-h-[380px] grid-cols-1 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">
                  {results.map((hit, idx) => {
                    const m = hit.model
                    const thumb = hit.matched_photo_url || m.thumbPhotos?.[0] || m.photos?.[0]
                    const cs = hit.costing_summary || {}
                    const displayCost = cs.latest_costing_per_piece ?? m.cost
                    return (
                      <button
                        key={`${m.modelNo}-${idx}`}
                        type="button"
                        onClick={() => {
                          onSelectModel?.(m, hit)
                          onClose?.()
                        }}
                        className="group flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white text-left transition hover:border-orange-500 hover:shadow-md"
                      >
                        <div className="relative aspect-[4/3] w-full bg-slate-50 p-1.5">
                          <img src={thumb} alt={m.name} loading="lazy" decoding="async" className="h-full w-full rounded-lg object-contain" />
                          <span className="absolute left-2 top-2 rounded-md bg-white/95 px-2 py-0.5 font-mono text-[10.5px] font-bold text-slate-900 shadow-sm">
                            {m.modelNo}
                          </span>
                          {hit.match_pct != null && (
                            <span className="absolute right-2 top-2 rounded-md bg-slate-900/85 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white">
                              {hit.match_pct}%
                            </span>
                          )}
                        </div>
                        <div className="flex flex-1 flex-col justify-between p-2.5">
                          <div>
                            <div className="truncate text-[12.5px] font-semibold text-slate-900 group-hover:text-orange-600">{m.name}</div>
                            <div className="mt-0.5 truncate text-[11px] text-slate-500">
                              {m.category} {m.maker ? `· ${m.maker}` : ''}
                            </div>
                            {cs.work_categories?.length > 0 && (
                              <div className="mt-1 truncate text-[10px] font-medium text-orange-700">
                                {cs.work_categories.slice(0, 2).join(', ')}
                              </div>
                            )}
                          </div>
                          <div className="mt-2 flex items-center justify-between border-t border-slate-100 pt-1.5 text-[11px]">
                            <span className="font-mono font-bold text-slate-900">
                              {fmtINR(displayCost)}
                              {cs.latest_costing_status ? (
                                <span className="ml-1 font-sans text-[9.5px] font-semibold text-emerald-700">
                                  ({cs.latest_costing_status})
                                </span>
                              ) : null}
                            </span>
                            <span className="inline-flex items-center gap-1 font-semibold text-orange-600">
                              <Check size={12} /> {actionLabel}
                            </span>
                          </div>
                        </div>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
              <Search size={14} className="text-slate-400" />
              <input
                type="search"
                value={libFilter}
                onChange={(e) => setLibFilter(e.target.value)}
                placeholder="Filter library models by number, name, or category…"
                className="w-full border-0 bg-transparent text-[12.5px] text-slate-900 focus:outline-none"
              />
              {libLoading && <Loader2 size={14} className="animate-spin text-orange-600" />}
            </div>
            <div className="grid max-h-[380px] grid-cols-2 gap-2.5 overflow-y-auto pr-1 sm:grid-cols-3 lg:grid-cols-4">
              {libModels.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => pickExistingPhoto(m, 0)}
                  className="group overflow-hidden rounded-xl border border-slate-200 bg-white p-2 text-left transition hover:border-orange-500"
                >
                  <div className="aspect-[4/3] w-full rounded-lg bg-slate-50 p-1">
                    <img
                      src={m.thumbPhotos?.[0] || m.photos?.[0]}
                      alt={m.name}
                      loading="lazy"
                      className="h-full w-full object-contain"
                    />
                  </div>
                  <div className="mt-1.5 font-mono text-[11px] font-bold text-orange-600">{m.modelNo}</div>
                  <div className="truncate text-[12px] font-semibold text-slate-900">{m.name}</div>
                  <div className="truncate text-[10.5px] text-slate-500">Use as visual query →</div>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex justify-end border-t border-slate-200 pt-3">
          <button type="button" className={btnGhost} onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </Modal>
  )
}

function aScore(m, srcModel) {
  if (!srcModel) return 75
  return m.category === srcModel.category ? 82 : 64
}

export function ModelSelector({
  value = '',
  onChange,
  onSelectModel,
  onSelectContext,
  placeholder = 'Search model no. or name…',
  excludeModelNo = '',
  className = '',
  inputClassName = '',
  disabled = false,
}) {
  const { db, backend, showToast } = useStore()
  const [open, setOpen] = useState(false)
  const [aiOpen, setAiOpen] = useState(false)
  const [suggestions, setSuggestions] = useState([])
  const [loadingSug, setLoadingSug] = useState(false)
  const [loadingCtx, setLoadingCtx] = useState(false)
  const [searchDoneQuery, setSearchDoneQuery] = useState('')
  const wrapRef = useRef(null)
  const reqSeqRef = useRef(0)
  const isOnline = backend?.status === 'online'

  useEffect(() => {
    const onDown = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false)
    }
    window.addEventListener('pointerdown', onDown)
    return () => window.removeEventListener('pointerdown', onDown)
  }, [])

  useEffect(() => {
    if (!open) return
    const q = String(value || '').trim()
    const localHits = filterLocal(db.models, q)
    setSuggestions(localHits)
    if (!isOnline) {
      setLoadingSug(false)
      setSearchDoneQuery(q)
      return
    }
    const seq = ++reqSeqRef.current
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      setLoadingSug(true)
      try {
        const res = await apiFetchModelsPage({ q: q || undefined, limit: 12, offset: 0, signal: controller.signal })
        if (seq === reqSeqRef.current) {
          setSuggestions(res.items || [])
          setSearchDoneQuery(q)
        }
      } catch (err) {
        if (err?.name === 'AbortError') return
        if (seq === reqSeqRef.current) {
          setSuggestions(localHits)
          setSearchDoneQuery(q)
        }
      } finally {
        if (seq === reqSeqRef.current) setLoadingSug(false)
      }
    }, 220)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [open, value, isOnline, db.models])

  const trimmedQuery = String(value || '').trim()
  const onlyPartialMatch =
    Boolean(trimmedQuery) &&
    suggestions.length > 0 &&
    !loadingSug &&
    searchDoneQuery === trimmedQuery &&
    !suggestions.some((m) => String(m.modelNo || '').toLowerCase() === trimmedQuery.toLowerCase()) &&
    !suggestions.some((m) => String(m.modelNo || '').toLowerCase().startsWith(trimmedQuery.toLowerCase())) &&
    /^[a-z0-9._-]+$/i.test(trimmedQuery)

  const localContextFallback = useMemo(
    () => (m) => ({
      model: m,
      latest_costing: null,
      costings: [],
      material_requirements: [],
      orders: db.orders.filter((o) => o.modelNo === m.modelNo),
      monthly_records: [],
    }),
    [db.orders],
  )

  const handlePick = async (model) => {
    if (!model) return
    onChange?.(model.modelNo, model)
    onSelectModel?.(model)
    setOpen(false)
    if (onSelectContext) {
      // Populate immediately so the form responds with zero perceived latency.
      const baseCtx = localContextFallback(model)
      onSelectContext(baseCtx)
      if (isOnline) {
        setLoadingCtx(true)
        try {
          const ctx = await apiGetModelContext(model.modelNo)
          onSelectContext(ctx)
        } catch {
          // Keep the immediate local context if enrichment fails.
        } finally {
          setLoadingCtx(false)
        }
      }
    }
  }

  return (
    <div className={`relative ${className}`} ref={wrapRef}>
      <div className="flex items-center gap-1.5">
        <div className="relative min-w-0 flex-1">
          <input
            type="text"
            disabled={disabled}
            value={value}
            onFocus={() => setOpen(true)}
            onChange={(e) => {
              onChange?.(e.target.value, null)
              setOpen(true)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && open && suggestions.length === 1) {
                e.preventDefault()
                handlePick(suggestions[0])
              }
            }}
            placeholder={placeholder}
            className={`inp w-full font-mono ${loadingCtx ? 'pr-8' : ''} ${inputClassName}`}
          />
          {loadingCtx && (
            <Loader2 size={14} className="absolute right-2.5 top-1/2 -translate-y-1/2 animate-spin text-orange-600" />
          )}
        </div>
        <button
          type="button"
          disabled={disabled}
          onClick={() => setAiOpen(true)}
          title="Search & auto-fill model by photo (AI Image Search)"
          className="inline-flex h-10 shrink-0 items-center gap-1 rounded-xl border border-orange-200 bg-orange-50 px-2.5 text-[11.5px] font-semibold text-orange-700 transition hover:bg-orange-100 disabled:opacity-50"
        >
          <Sparkles size={13} />
          <span className="hidden sm:inline">AI Photo</span>
        </button>
      </div>

      {open && !disabled && (
        <div className="absolute left-0 right-0 top-full z-40 mt-1 max-h-64 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-1.5 shadow-lift">
          {loadingSug && suggestions.length === 0 ? (
            <div className="flex items-center justify-center py-4 text-[12px] text-slate-500">
              <Loader2 size={14} className="mr-1.5 animate-spin text-orange-600" /> Searching models…
            </div>
          ) : suggestions.length === 0 ? (
            <div className="px-3 py-3 text-center text-[11.5px] text-slate-500">
              No model matching <strong>{trimmedQuery || 'query'}</strong> found in catalogue. Click <strong>AI Photo</strong> to match visually.
            </div>
          ) : (
            <>
              {loadingSug && (
                <div className="flex items-center gap-1.5 px-2.5 py-1 text-[10.5px] font-medium text-slate-500">
                  <Loader2 size={11} className="animate-spin text-orange-600" /> Updating results…
                </div>
              )}
              {onlyPartialMatch && (
                <div className="mb-1 rounded-xl border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-800">
                  No exact model <strong>{trimmedQuery}</strong> in catalogue — showing closest partial match{suggestions.length > 1 ? 'es' : ''}.
                </div>
              )}
              {suggestions.map((m) => (
                <button
                  key={m.id || m.modelNo}
                  type="button"
                  onClick={() => handlePick(m)}
                  className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition hover:bg-orange-50"
                >
                  <img
                    src={m.thumbPhotos?.[0] || m.photos?.[0]}
                    alt=""
                    loading="lazy"
                    className="h-9 w-11 shrink-0 rounded-lg bg-slate-50 object-contain ring-1 ring-slate-200"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[11.5px] font-bold text-orange-600">{m.modelNo}</span>
                      <span className="font-mono text-[11px] font-semibold text-slate-700">{fmtINR(m.cost)}</span>
                    </div>
                    <div className="truncate text-[12px] font-semibold text-slate-900">{m.name}</div>
                    <div className="truncate text-[10.5px] text-slate-500">
                      {m.category} {m.maker ? `· ${m.maker}` : ''}
                    </div>
                  </div>
                </button>
              ))}
            </>
          )}
        </div>
      )}

      <AiImageSearchModal
        open={aiOpen}
        onClose={() => setAiOpen(false)}
        excludeModelNo={excludeModelNo}
        actionLabel="Use Model"
        onSelectModel={(m) => handlePick(m)}
      />
    </div>
  )
}

function naturalCompareModelNo(a, b) {
  const sa = String(a || '')
  const sb = String(b || '')
  if (sa.length !== sb.length) return sa.length - sb.length
  return sa.localeCompare(sb, undefined, { sensitivity: 'base' })
}

function filterLocal(models, q) {
  const clean = (q || '').trim().toLowerCase()
  if (!clean) return [...models].sort((a, b) => naturalCompareModelNo(a.modelNo, b.modelNo)).slice(0, 12)
  const ranked = []
  for (const m of models) {
    const no = String(m.modelNo || '').toLowerCase()
    const hay = `${no} ${m.name || ''} ${m.category || ''} ${m.maker || ''}`.toLowerCase()
    if (!hay.includes(clean)) continue
    let rank = 3
    if (no === clean) rank = 0
    else if (no.startsWith(clean)) rank = 1
    else if (no.includes(clean)) rank = 2
    ranked.push({ m, rank })
  }
  return ranked
    .sort((a, b) => a.rank - b.rank || naturalCompareModelNo(a.m.modelNo, b.m.modelNo))
    .map((x) => x.m)
    .slice(0, 12)
}
