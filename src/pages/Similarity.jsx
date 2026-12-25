import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Cpu,
  Crop,
  Database,
  Download,
  Filter,
  ImagePlus,
  Layers,
  Loader2,
  Play,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Sparkles,
  Square,
  TriangleAlert,
  Wand2,
  X,
} from 'lucide-react'
import {
  CLIP_DIM,
  CLIP_MODEL_ID,
  cosine,
  embedImage,
  embedQueryDinov2Views,
  embeddingExists,
  filesToDataURLs,
  getActiveModel,
  getDinov2Status,
  getEngineState,
  histogramScore,
  histogramSignature,
  loadClipEngine,
  preloadQueryDinov2,
  subscribeEngine,
  warmQueryDinov2,
} from '../lib/clip.js'
import {
  apiRagIndexJobStatus,
  apiRagMissingDinov2,
  apiRagSearch,
  apiRagStartIndexJob,
  apiRagStatus,
  apiRagStopIndexJob,
  apiRagUpsertDinov2,
  fetchImageBlobCached,
} from '../lib/api.js'
import { CATEGORIES } from '../lib/seed.js'
import { fmtINR, useStore } from '../lib/store.jsx'
import { apiDownloadSimilarityExcel } from '../lib/api.js'
import { exportRowsToExcel } from '../lib/excel.js'
import { Badge, EmptyState, Field, Modal, PageHeader, btnGhost, btnPrimary, btnSmall, inputCls } from '../components/ui.jsx'

const PRESET_OPTIONS = [
  { id: 'balanced', label: 'Balanced', hint: 'Best mix of shape & style' },
  { id: 'exact', label: 'Exact Pattern', hint: 'Matches stitch & motif' },
  { id: 'semantic', label: 'Style & Craft', hint: 'Matches look & materials' },
]

const SAMPLE_PROMPTS = [
  'horse decoration',
  'gold floral zardozi motif',
  'mirror work border on silk',
  'bridal red heavy beadwork',
]

export default function Similarity({ go, fromModelNo, initialQuery = '' }) {
  const { db, backend, refreshBackend, showToast, addActivity } = useStore()
  const [engine, setEngine] = useState(getEngineState())
  const [ragInfo, setRagInfo] = useState(null)
  const [indexJob, setIndexJob] = useState(null)

  const [searchBackend, setSearchBackend] = useState('auto') // auto | rag | browser
  const [ragMode, setRagMode] = useState('hybrid') // hybrid | openclip | multivector_llm
  const [preset, setPreset] = useState('balanced') // balanced | exact | semantic
  const [vectorStore, setVectorStore] = useState('chroma') // chroma | faiss
  const [llmProvider, setLlmProvider] = useState('gemini') // gemini | grok
  const [extractOnIndex, setExtractOnIndex] = useState(true)

  const [textQuery, setTextQuery] = useState(initialQuery || '')
  const [queryFile, setQueryFile] = useState(null)
  const [querySrc, setQuerySrc] = useState('')
  const [queryLabel, setQueryLabel] = useState('')
  const [pickModelNo, setPickModelNo] = useState('')
  const [excludeSourceMatch, setExcludeSourceMatch] = useState(false)

  // Crop / Region-of-Interest (ROI)
  const [cropMode, setCropMode] = useState(false)
  const [cropBox, setCropBox] = useState(null)
  const [dragRect, setDragRect] = useState(null)
  const cropImgRef = useRef(null)
  const dragStartRef = useRef(null)

  // Filters & collapsible advanced engine settings
  const [showFilters, setShowFilters] = useState(false)
  const [showEngineSettings, setShowEngineSettings] = useState(false)
  const [showTechStats, setShowTechStats] = useState(false)
  const [filterCategory, setFilterCategory] = useState('')
  const [filterMaker, setFilterMaker] = useState('')
  const [minCost, setMinCost] = useState('')
  const [maxCost, setMaxCost] = useState('')
  const [minMatchPct, setMinMatchPct] = useState(0)
  const [smartQuery, setSmartQuery] = useState(true)
  const [rerank, setRerank] = useState(true)

  const [topK, setTopK] = useState(12)
  const [allPhotos, setAllPhotos] = useState(true)
  const [busy, setBusy] = useState('')
  const [startingIndex, setStartingIndex] = useState(false)
  const [dinoSyncState, setDinoSyncState] = useState({ running: false, done: 0, remaining: 0 })
  const [progressText, setProgressText] = useState('')
  const [results, setResults] = useState(null)
  const [queryMeta, setQueryMeta] = useState(null)
  const [queryAnalysis, setQueryAnalysis] = useState(null)
  const [searchTiming, setSearchTiming] = useState(null)
  const [wasReranked, setWasReranked] = useState(false)
  const [usedEngine, setUsedEngine] = useState('')
  const [compareIdx, setCompareIdx] = useState(-1)
  const [dragOver, setDragOver] = useState(false)
  const [tick, setTick] = useState(0)
  const fileRef = useRef(null)
  const cameraRef = useRef(null)
  const cancelRef = useRef(false)
  const backfillStartedRef = useRef(false)
  const backfillingRef = useRef(false)

  const backendOnline = backend?.status === 'online'
  const serverVisionAvailable = ragInfo ? ragInfo.server_vision_available !== false : true
  const useBackendRag = searchBackend === 'rag' || (searchBackend === 'auto' && backendOnline)

  const categoriesList = useMemo(
    () => [
      ...new Set([
        ...CATEGORIES,
        ...db.models.map((m) => m.category).filter(Boolean),
        ...db.models.map((m) => m.aiMetadata?.category).filter(Boolean),
      ]),
    ],
    [db.models],
  )
  const makersList = useMemo(() => [...new Set(db.models.map((m) => m.maker).filter(Boolean))].sort(), [db.models])

  const fetchRagInfo = useCallback(async () => {
    if (!backendOnline) return
    try {
      const info = await apiRagStatus()
      setRagInfo(info)
      if (info?.index_job) setIndexJob(info.index_job)
    } catch {
      /* ignore */
    }
  }, [backendOnline])

  useEffect(() => subscribeEngine(setEngine), [])
  useEffect(() => {
    fetchRagInfo()
  }, [fetchRagInfo])

  const backfillMissingDinov2 = useCallback(async (batchLimit = 20, showFeedback = false, maxBatches = 1) => {
    if (backfillingRef.current) return 0
    backfillingRef.current = true
    let totalUpserted = 0
    const failedIds = new Set()
    try {
      for (let batch = 0; batch < maxBatches; batch++) {
        const reqLimit = Math.min(200, batchLimit + failedIds.size)
        const missingRes = await apiRagMissingDinov2(reqLimit)
        const rawList = missingRes?.missing || []
        const list = rawList.filter((r) => !failedIds.has(r.photo_id)).slice(0, batchLimit)
        if (!list.length) {
          if (missingRes?.synced > 0) fetchRagInfo()
          break
        }
        const totalMissing = Math.max(0, Number(missingRes?.total_missing || list.length) - failedIds.size)
        setDinoSyncState({ running: true, done: totalUpserted, remaining: totalMissing })
        const items = []
        for (const row of list) {
          let blobUrl = ''
          try {
            const blob = await fetchImageBlobCached(row.photo_url)
            blobUrl = URL.createObjectURL(blob)
            const vecs = await embedQueryDinov2Views(blobUrl, 15000, false)
            if (vecs?.[0]?.length === 384) {
              items.push({ model_no: row.model_no, photo_id: row.photo_id, vector: vecs[0] })
            } else {
              failedIds.add(row.photo_id)
            }
          } catch {
            failedIds.add(row.photo_id)
          } finally {
            if (blobUrl) URL.revokeObjectURL(blobUrl)
          }
        }
        if (items.length) {
          const up = await apiRagUpsertDinov2(items)
          const addedNow = up?.upserted || items.length
          totalUpserted += addedNow
          if (up?.status) setRagInfo(up.status)
          setDinoSyncState({ running: true, done: totalUpserted, remaining: Math.max(0, totalMissing - addedNow) })
        } else {
          break
        }
        if (totalMissing <= list.length) break
      }
      if (totalUpserted > 0 && showFeedback) {
        showToast(`Indexed ${totalUpserted} missing photo(s) for visual search.`)
      }
      return totalUpserted
    } catch {
      /* ignore background backfill error */
    } finally {
      backfillingRef.current = false
      setDinoSyncState({ running: false, done: 0, remaining: 0 })
    }
    return totalUpserted
  }, [fetchRagInfo, showToast])

  useEffect(() => {
    if (backendOnline && ragInfo && ragInfo.server_vision_available === false) {
      preloadQueryDinov2()
      if (!backfillStartedRef.current) {
        backfillStartedRef.current = true
        backfillMissingDinov2(20, false, 2)
      }
      if (querySrc && !cropBox && ragMode !== 'multivector_llm') {
        if (querySrc.startsWith('data:') || querySrc.startsWith('blob:')) {
          warmQueryDinov2(querySrc, true)
        }
      }
    }
  }, [backendOnline, ragInfo, querySrc, cropBox, ragMode, backfillMissingDinov2])

  // Keyboard navigation in Compare modal
  useEffect(() => {
    if (compareIdx < 0 || !results?.length) return
    const onKey = (e) => {
      if (e.key === 'ArrowLeft') setCompareIdx((i) => Math.max(0, i - 1))
      if (e.key === 'ArrowRight') setCompareIdx((i) => Math.min(results.length - 1, i + 1))
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [compareIdx, results])

  // Poll background indexing job while running
  useEffect(() => {
    if (!backendOnline || !indexJob?.running) return
    const id = setInterval(async () => {
      try {
        const res = await apiRagIndexJobStatus()
        if (res?.job) setIndexJob(res.job)
        if (res?.status) setRagInfo(res.status)
        if (res?.job && !res.job.running) {
          fetchRagInfo()
          refreshBackend()
          if (res.job.phase === 'error') {
            showToast(`Indexing failed: ${res.job.errors?.[0]?.error || 'Check server logs'}`)
          } else if (res.job.phase === 'done') {
            if (res.job.total === 0) {
              showToast('AI search index is already up to date')
            } else if (res.job.errors?.length) {
              showToast(`Updated ${res.job.processed} model(s) with ${res.job.errors.length} error(s)`)
            } else {
              showToast(`Indexing complete — ${res.job.processed} model(s) updated`)
            }
          }
        }
      } catch {
        /* ignore transient poll error */
      }
    }, 2000)
    return () => clearInterval(id)
  }, [backendOnline, indexJob?.running, fetchRagInfo, refreshBackend, showToast])

  useEffect(() => {
    if (initialQuery) {
      setTextQuery(initialQuery)
    }
  }, [initialQuery])

  useEffect(() => {
    if (!fromModelNo) return
    const m = db.models.find((x) => x.modelNo === fromModelNo)
    if (m) {
      setQueryFile(null)
      setQuerySrc(m.photos[0])
      setQueryLabel(`${m.modelNo} — ${m.name}`)
      setPickModelNo(m.modelNo)
      setExcludeSourceMatch(true)
      setCropBox(null)
      setCropMode(false)
      setResults(null)
      setQueryMeta(null)
      setQueryAnalysis(null)
    }
  }, [fromModelNo, db.models])

  const excelOnlyModels = useMemo(
    () =>
      db.models.filter((m) => {
        const photos = m.photos || []
        return photos.length > 0 && !photos.some((p) => String(p).includes('picsum.photos'))
      }),
    [db.models],
  )
  const allPhotoList = useMemo(
    () =>
      excelOnlyModels.flatMap((m) =>
        (m.thumbPhotos?.length ? m.thumbPhotos : m.photos || []).map((src) => ({ model: m, src })),
      ),
    [excelOnlyModels],
  )
  const indexedCount = useMemo(() => {
    void tick
    return allPhotoList.filter((p) => embeddingExists(p.src, engine.modelId || undefined)).length
  }, [allPhotoList, tick, engine.modelId])

  const loadEngine = async () => {
    setBusy('Loading browser AI model…')
    try {
      await loadClipEngine()
      const am = getActiveModel()
      showToast(`AI engine ready — ${am?.label || 'model'}`)
      addActivity('AI engine loaded', am ? `${am.id} · ${am.dim}-dim` : CLIP_MODEL_ID)
    } catch (e) {
      showToast(`AI engine failed to load: ${e?.message || e}`)
    } finally {
      setBusy('')
      setTick((t) => t + 1)
    }
  }

  const buildIndex = async () => {
    cancelRef.current = false
    setBusy('Indexing catalogue photos for offline search…')
    let n = 0
    let processed = 0
    try {
      await loadClipEngine()
      const activeId = getActiveModel()?.id
      const engineLabel = getActiveModel()?.label || 'AI engine'
      const targets = allPhotos ? excelOnlyModels : excelOnlyModels.map((m) => ({ ...m, photos: m.photos.slice(0, 1) }))
      const total = targets.reduce((s, m) => s + m.photos.length, 0)
      for (const m of targets) {
        for (const src of m.photos) {
          if (cancelRef.current) throw new Error('cancelled')
          if (!embeddingExists(src, activeId)) {
            await embedImage(src, activeId)
            n++
          }
          setProgressText(`Indexed ${++processed} / ${total} photos`)
        }
      }
      showToast(`Index updated — ${n} new photo(s) indexed`)
      addActivity('AI index built', `${n} new embeddings · ${engineLabel}`)
    } catch (e) {
      if (e.message !== 'cancelled') showToast(`Indexing stopped: ${e?.message || e}`)
      else showToast('Indexing paused — progress saved')
    } finally {
      setBusy('')
      setProgressText('')
      setTick((t) => t + 1)
    }
  }

  const startBackgroundIndex = async () => {
    if (startingIndex) return
    setStartingIndex(true)
    try {
      const res = await apiRagStartIndexJob({
        vectorStore,
        extractMetadata: extractOnIndex,
        llmProvider: llmProvider === 'auto' ? '' : llmProvider,
        onlyMissingMetadata: true,
        reindexDinov2: true,
      })
      if (res?.job) setIndexJob(res.job)
      if (res?.status) setRagInfo(res.status)
      if (res?.job && !res.job.running && res.job.phase === 'done' && res.job.total === 0) {
        showToast('Server AI metadata index is already up to date')
      } else {
        showToast('Updating AI search index in the background…')
      }
      addActivity('AI index job started', `${vectorStore} · extractMetadata=${extractOnIndex}`)
      if (!serverVisionAvailable) {
        // Sync all missing browser DINOv2 vectors in batches without blocking the server job
        backfillMissingDinov2(20, true, 40)
      }
    } catch (err) {
      showToast(`Could not start indexing job: ${err?.message || err}`)
    } finally {
      setStartingIndex(false)
    }
  }

  const stopBackgroundIndex = async () => {
    try {
      const res = await apiRagStopIndexJob()
      if (res?.job) setIndexJob(res.job)
      showToast('Stopping indexing after current batch…')
    } catch (err) {
      showToast(`Failed to stop job: ${err?.message || err}`)
    }
  }

  const finish = (scored, engineName = 'AI engine') => {
    const bestByModel = new Map()
    for (const s of scored) {
      const cur = bestByModel.get(s.model.id)
      if (!cur || s.pct > cur.pct) bestByModel.set(s.model.id, s)
    }
    const ranked = [...bestByModel.values()].sort((a, b) => b.pct - a.pct).slice(0, Number(topK))
    setResults(ranked)
    addActivity('Image similarity search', `${ranked.length} matches · ${engineName} engine`)
    if (!ranked.length) showToast('No similar photographs found in the catalogue.')
  }

  const getCroppedQuerySrc = async (src, box) => {
    if (!src || !box || box.length !== 4) return src
    return new Promise((resolve) => {
      const im = new Image()
      im.crossOrigin = 'anonymous'
      im.onload = () => {
        try {
          const [cx, cy, cw, ch] = box
          const sx = Math.max(0, Math.round(cx * im.naturalWidth))
          const sy = Math.max(0, Math.round(cy * im.naturalHeight))
          const sw = Math.max(16, Math.round(cw * im.naturalWidth))
          const sh = Math.max(16, Math.round(ch * im.naturalHeight))
          const canvas = document.createElement('canvas')
          canvas.width = sw
          canvas.height = sh
          canvas.getContext('2d').drawImage(im, sx, sy, sw, sh, 0, 0, sw, sh)
          resolve(canvas.toDataURL('image/jpeg', 0.92))
        } catch {
          resolve(src)
        }
      }
      im.onerror = () => resolve(src)
      im.src = src
    })
  }

  const runSearch = async (overrideQuery, overrideRerank) => {
    const activeText = typeof overrideQuery === 'string' ? overrideQuery : textQuery
    const wantRerank = typeof overrideRerank === 'boolean' ? overrideRerank : rerank
    if (useBackendRag) {
      const hasFilters = Boolean(filterCategory || filterMaker || minCost !== '' || maxCost !== '')
      if (!querySrc && !queryFile && !activeText.trim() && !hasFilters) {
        return showToast('Upload a photo, type a description, or pick a filter to search.')
      }
      let liveRagInfo = ragInfo
      if (!liveRagInfo) {
        try {
          liveRagInfo = await apiRagStatus()
          if (liveRagInfo) setRagInfo(liveRagInfo)
        } catch {
          /* ignore */
        }
      }
      const liveServerVision = liveRagInfo ? liveRagInfo.server_vision_available !== false : true
      const canRerank = Boolean(wantRerank && liveRagInfo?.gemini_api_key_set)
      setBusy(canRerank ? 'Comparing & ranking top matches with Vision AI…' : 'Searching catalogue…')
      setResults(null)
      setQueryMeta(null)
      setQueryAnalysis(null)
      setSearchTiming(null)
      setWasReranked(false)
      let tempBlobUrl = ''
      try {
        let dinov2Vecs = null
        let dinov2Err = ''
        if (!liveServerVision && querySrc && ragMode !== 'multivector_llm') {
          setProgressText('Computing visual DINOv2 signature (first load may take ~15s)…')
          let localQuerySrc = querySrc
          if (!queryFile && !querySrc.startsWith('data:') && !querySrc.startsWith('blob:')) {
            try {
              const blob = await fetchImageBlobCached(querySrc)
              tempBlobUrl = URL.createObjectURL(blob)
              localQuerySrc = tempBlobUrl
            } catch {
              localQuerySrc = querySrc
            }
          }
          const croppedSrc = await getCroppedQuerySrc(localQuerySrc, cropBox)
          dinov2Vecs = await embedQueryDinov2Views(croppedSrc, 35000, !cropBox)
          if (!dinov2Vecs) dinov2Err = getDinov2Status().error || 'DINOv2 model unavailable'
          setProgressText('')
        }
        const res = await apiRagSearch({
          file: queryFile,
          imageUrl: queryFile ? undefined : querySrc,
          query: activeText.trim(),
          vectorStore,
          mode: ragMode,
          preset,
          llmProvider,
          category: filterCategory,
          maker: filterMaker,
          minCost,
          maxCost,
          minScore: Number(minMatchPct || 0) / 100,
          crop: cropBox,
          smartQuery,
          rerank: canRerank,
          sourceModelNo: queryFile ? '' : pickModelNo,
          excludeModelNo: excludeSourceMatch && pickModelNo ? pickModelNo : '',
          excludeQueryImage: Boolean(excludeSourceMatch),
          topK: Number(topK),
          dinov2Vecs,
        })
        const engineParts = [res.preset || preset]
        if (res.dinov2_query_used) engineParts.push('DINOv2')
        if (res.reranked) engineParts.push('Re-ranked')
        const engineLabel = `AI Hybrid (${engineParts.join(' · ')})`
        setUsedEngine(engineLabel)
        setQueryMeta(res.query_metadata || null)
        setQueryAnalysis(res.query_analysis || null)
        setSearchTiming(res.timing_ms || null)
        setWasReranked(Boolean(res.reranked))
        const mapped = (res.results || []).map((item) => ({
          model: item.model,
          src: item.matched_photo_url || item.model?.photos?.[0] || '',
          pct: item.match_pct,
          visualScore: item.visual_score,
          openclipScore: item.openclip_score,
          dinov2Score: item.dinov2_score,
          metadataScore: item.metadata_score,
          lexicalScore: item.lexical_score,
          llmScore: item.llm_score,
          matchReason: item.match_reason,
          matchedAttrs: item.matched_attrs || [],
          engine: engineLabel,
        }))
        setResults(mapped)
        addActivity('AI visual search', `${mapped.length} matches · ${engineLabel}`)
        if (res.warnings?.length) showToast(res.warnings[0])
        else if (dinov2Err) showToast(`Visual shape model skipped (${dinov2Err}) — matched using Gemini metadata.`)
        else if (!mapped.length) showToast('No matching designs found — try relaxing filters or updating the AI index.')
      } catch (err) {
        showToast(`Search failed: ${err?.message || err}`)
      } finally {
        if (tempBlobUrl) URL.revokeObjectURL(tempBlobUrl)
        setBusy('')
      }
      return
    }

    if (!querySrc) return showToast('Upload a photo or select a model from your catalogue first.')
    cancelRef.current = false
    setBusy('Searching…')
    setResults(null)
    setQueryMeta(null)
    setQueryAnalysis(null)
    const pool = allPhotos
      ? allPhotoList
      : excelOnlyModels.map((m) => ({ model: m, src: (m.thumbPhotos?.[0] || m.photos?.[0]) }))
    try {
      const effectiveQuerySrc = await getCroppedQuerySrc(querySrc, cropBox)
      const qv = await embedImage(effectiveQuerySrc)
      const am = getActiveModel()
      const engineLabel = am?.label || 'Browser AI'
      setUsedEngine(engineLabel)
      const scored = []
      let i = 0
      for (const p of pool) {
        if (cancelRef.current) {
          setBusy('')
          return
        }
        if (excludeSourceMatch && (p.src === querySrc || (pickModelNo && p.model?.modelNo === pickModelNo))) continue
        i++
        if (!embeddingExists(p.src, am?.id)) {
          await embedImage(p.src, am?.id)
          if (i % 15 === 0) setTick((t) => t + 1)
        }
        setProgressText(`Compared ${i} / ${pool.length} photos`)
        scored.push({ ...p, score: Math.max(0, cosine(qv, embeddingExists(p.src, am?.id))) })
      }
      setTick((t) => t + 1)
      finish(
        scored.map((s) => ({ ...s, pct: Math.round(s.score * 1000) / 10, engine: engineLabel })),
        engineLabel,
      )
    } catch {
      try {
        setUsedEngine('histogram')
        const qh = await histogramSignature(querySrc)
        const scored = []
        for (const p of pool) scored.push({ ...p, pct: histogramScore(qh, await histogramSignature(p.src)), engine: 'histogram' })
        finish(scored, 'Colour-histogram fallback')
      } catch (e2) {
        showToast(`Search failed: ${e2?.message || e2}`)
      }
    } finally {
      setBusy('')
      setProgressText('')
    }
  }

  const handleFiles = async (files) => {
    const f = files?.[0]
    if (!f) return
    try {
      const [url] = await filesToDataURLs([f])
      setQueryFile(f)
      setQuerySrc(url)
      setQueryLabel(f.name)
      setPickModelNo('')
      setExcludeSourceMatch(false)
      setCropBox(null)
      setCropMode(false)
      setResults(null)
      setQueryMeta(null)
      setQueryAnalysis(null)
    } catch {
      showToast('Could not read that image.')
    }
  }

  const pickFile = async (e) => {
    await handleFiles(e.target.files)
    e.target.value = ''
  }

  const pickCatalogue = (modelNo) => {
    setPickModelNo(modelNo)
    setQueryFile(null)
    setCropBox(null)
    setCropMode(false)
    const m = db.models.find((x) => x.modelNo === modelNo)
    if (m) {
      setQuerySrc(m.photos[0])
      setQueryLabel(`${m.modelNo} — ${m.name}`)
      setExcludeSourceMatch(true)
      setResults(null)
      setQueryMeta(null)
      setQueryAnalysis(null)
    }
  }

  // Interactive ROI Crop Handlers
  const getNormPoint = (e) => {
    const rect = cropImgRef.current?.getBoundingClientRect()
    if (!rect || !rect.width || !rect.height) return null
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width))
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height))
    return { x, y }
  }

  const onCropPointerDown = (e) => {
    if (!cropMode) return
    e.preventDefault()
    e.currentTarget.setPointerCapture?.(e.pointerId)
    const pt = getNormPoint(e)
    if (!pt) return
    dragStartRef.current = pt
    setDragRect([pt.x, pt.y, 0, 0])
  }

  const onCropPointerMove = (e) => {
    if (!cropMode || !dragStartRef.current) return
    const pt = getNormPoint(e)
    if (!pt) return
    const s = dragStartRef.current
    setDragRect([Math.min(s.x, pt.x), Math.min(s.y, pt.y), Math.abs(pt.x - s.x), Math.abs(pt.y - s.y)])
  }

  const onCropPointerUp = (e) => {
    if (e?.currentTarget?.hasPointerCapture?.(e.pointerId)) {
      e.currentTarget.releasePointerCapture?.(e.pointerId)
    }
    if (!cropMode || !dragStartRef.current) return
    dragStartRef.current = null
    if (dragRect && dragRect[2] >= 0.06 && dragRect[3] >= 0.06) {
      setCropBox(dragRect.map((v) => Number(v.toFixed(4))))
      setCropMode(false)
      showToast('Motif region selected — search will focus on this area.')
    }
    setDragRect(null)
  }

  const visibleCrop = dragRect || cropBox
  const jobPct = indexJob?.total ? Math.round((indexJob.processed / indexJob.total) * 100) : 0
  const activeFilterCount = [filterCategory, filterMaker, minCost, maxCost, minMatchPct > 0 ? minMatchPct : ''].filter(Boolean).length

  return (
    <>
      <PageHeader
        eyebrow="AI Visual Search"
        title={
          <>
            Find designs <span className="font-serif font-semibold italic text-orange-600">by photo or description</span>
          </>
        }
        sub="Upload a customer sample photo, describe a craft motif in plain words, or pick an existing model to find matching designs in your catalogue."
        actions={
          <button type="button" className={btnGhost} onClick={() => go('catalogue')}>
            <Search size={14} /> Browse Model Library
          </button>
        }
      />

      {/* Clean, friendly AI Index Status Bar */}
      <section className="panel mb-5 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3.5">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-sky-200 bg-sky-50 text-sky-700">
              <Layers size={18} />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-[17px] text-slate-900">AI Search Index</h2>
                <Badge tone={backendOnline ? 'sage' : 'gold'} dot>
                  {backendOnline ? (serverVisionAvailable ? 'Server AI Ready' : 'Gemini + Browser CLIP') : 'Offline Browser AI'}
                </Badge>
                {ragInfo && (
                  <span className="text-[12px] text-slate-600">
                    <strong className="font-semibold text-slate-900 tabular-nums">{ragInfo.enriched_models ?? 0}</strong> of{' '}
                    <strong className="font-semibold text-slate-900 tabular-nums">{db.models.length}</strong> models indexed
                    {!serverVisionAvailable && (ragInfo.chroma?.dinov2_vectors ?? 0) < db.models.length && (
                      <span className="ml-1.5 text-amber-700">
                        · <strong className="tabular-nums">{ragInfo.chroma?.dinov2_vectors ?? 0}</strong> visual vectors
                      </span>
                    )}
                  </span>
                )}
              </div>
              {showTechStats && ragInfo && (
                <div className="mt-2 flex flex-wrap gap-2 font-mono text-[11px] text-slate-600">
                  <span className="rounded-md bg-slate-100 px-2 py-0.5">
                    DINOv2: <strong>{ragInfo.chroma?.dinov2_vectors ?? 0}</strong>
                  </span>
                  <span className="rounded-md bg-slate-100 px-2 py-0.5">
                    OpenCLIP: <strong>{ragInfo.chroma?.visual_vectors ?? 0}</strong>
                  </span>
                  <span className="rounded-md bg-slate-100 px-2 py-0.5">
                    Gemini Meta: <strong>{ragInfo.chroma?.metadata_vectors ?? 0}</strong>
                  </span>
                  <Badge tone={ragInfo.gemini_api_key_set ? 'sage' : 'gold'}>
                    Gemini {ragInfo.gemini_api_key_set ? 'Connected' : 'No Key'}
                  </Badge>
                </div>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {backendOnline && (
              <>
                <button type="button" className={btnSmall} onClick={() => setShowTechStats((s) => !s)}>
                  {showTechStats ? 'Hide stats' : 'Index stats'}
                </button>
                {indexJob?.running ? (
                  <button type="button" className={btnGhost} onClick={stopBackgroundIndex}>
                    <Square size={13} className="text-rose-600" /> Stop ({jobPct}%)
                  </button>
                ) : (
                  <button type="button" className={btnPrimary} disabled={!!busy || startingIndex} onClick={startBackgroundIndex}>
                    {startingIndex ? <Loader2 size={14} className="animate-spin" /> : <Database size={14} />}
                    {startingIndex ? 'Starting…' : 'Update AI Index'}
                  </button>
                )}
              </>
            )}
            {(!backendOnline || searchBackend === 'browser') && (
              <>
                {engine.status !== 'ready' && (
                  <button type="button" className={btnGhost} disabled={!!busy} onClick={loadEngine}>
                    <Play size={14} /> {engine.status === 'error' ? 'Retry AI' : 'Load Browser AI'}
                  </button>
                )}
                <button type="button" className={btnGhost} disabled={!!busy} onClick={buildIndex}>
                  <Database size={14} /> Index ({indexedCount}/{allPhotoList.length})
                </button>
              </>
            )}
          </div>
        </div>

        {indexJob?.running && (
          <div className="mt-3.5 rounded-xl border border-sky-200 bg-sky-50/70 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] font-medium text-slate-800">
              <span className="flex items-center gap-2">
                <Loader2 size={14} className="animate-spin text-sky-700" />
                Updating index: {indexJob.total > 0 ? `model ${indexJob.last_model_no || '…'} (${indexJob.processed} / ${indexJob.total})` : 'checking missing models…'}
              </span>
              <span className="font-mono text-[11px] text-slate-600">{jobPct}%</span>
            </div>
            <div className="mt-2 h-2 overflow-hidden rounded-full bg-white">
              <div className="h-full rounded-full bg-sky-600 transition-all duration-300" style={{ width: `${Math.max(3, jobPct)}%` }} />
            </div>
          </div>
        )}
        {dinoSyncState.running && (
          <div className="mt-3 flex items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50/70 px-3 py-2 text-[12px] font-medium text-amber-950">
            <span className="flex items-center gap-2">
              <Loader2 size={14} className="animate-spin text-amber-700" />
              Syncing visual DINOv2 vectors ({dinoSyncState.done} indexed, {dinoSyncState.remaining} remaining)…
            </span>
          </div>
        )}
        {!indexJob?.running && indexJob?.errors?.length > 0 && (
          <div className="mt-3.5 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50/80 px-3 py-2.5 text-[11.5px] text-amber-950">
            <TriangleAlert size={14} className="mt-0.5 shrink-0 text-amber-700" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <span className="font-semibold">Last index run had {indexJob.errors.length} issue(s): </span>
              <span className="break-words">
                {indexJob.errors[indexJob.errors.length - 1]?.model_no ? `[${indexJob.errors[indexJob.errors.length - 1].model_no}] ` : ''}
                {indexJob.errors[indexJob.errors.length - 1]?.error}
              </span>
            </div>
          </div>
        )}
      </section>

      <div className="grid items-start gap-5 xl:grid-cols-[1.02fr_1.48fr]">
        {/* Left Query & Controls Panel */}
        <section className="panel p-5 sm:p-6">
          <h2 className="font-display text-[19px] text-slate-900">1 · What are you looking for?</h2>
          <p className="mt-0.5 text-[12px] text-slate-500">Upload a photo, type a description, or use both together.</p>

          {/* Upload or Pick Photo */}
          <div className="mt-4">
            <div className="flex flex-wrap items-center gap-2">
              <button type="button" className={btnPrimary} onClick={() => fileRef.current?.click()}>
                <ImagePlus size={14} /> Upload photo
              </button>
              <button type="button" className={`${btnGhost} lg:hidden`} onClick={() => cameraRef.current?.click()}>
                <Camera size={14} /> Take photo
              </button>
              <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={pickFile} />
              <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={pickFile} />
              <div className="w-full min-w-0 sm:min-w-[180px] sm:flex-1">
                <select className={inputCls} value={pickModelNo} onChange={(e) => pickCatalogue(e.target.value)} aria-label="Pick catalogue model">
                  <option value="">…or pick an existing model</option>
                  {excelOnlyModels.map((m) => (
                    <option key={m.id} value={m.modelNo}>
                      {m.modelNo} — {m.name}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {querySrc ? (
              <div className="mt-3.5 rounded-2xl border border-slate-200 bg-slate-50 p-3">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="min-w-0 flex-1 truncate font-mono text-[11px] font-bold text-slate-800">{queryLabel}</span>
                  <div className="flex items-center gap-1.5">
                    {useBackendRag && (
                      <button
                        type="button"
                        onClick={() => setCropMode((c) => !c)}
                        className={`${btnSmall} ${cropMode ? '!border-orange-500 !bg-orange-50 !text-orange-700' : ''}`}
                        title="Draw a box around a specific motif to match just that region"
                      >
                        <Crop size={12} /> {cropMode ? 'Drag on image…' : cropBox ? 'Adjust crop' : 'Focus on motif'}
                      </button>
                    )}
                    {cropBox && (
                      <button
                        type="button"
                        onClick={() => {
                          setCropBox(null)
                          setCropMode(false)
                        }}
                        className={btnSmall}
                        title="Reset crop to full photo"
                      >
                        <RotateCcw size={12} /> Reset
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label="Remove query photo"
                      onClick={() => {
                        setQueryFile(null)
                        setQuerySrc('')
                        setQueryLabel('')
                        setPickModelNo('')
                        setCropBox(null)
                        setCropMode(false)
                        setResults(null)
                        setQueryMeta(null)
                      }}
                      className={btnSmall}
                    >
                      <X size={12} />
                    </button>
                  </div>
                </div>

                <div className="flex items-center justify-center overflow-hidden rounded-xl bg-white p-2">
                  <div
                    className={`relative inline-block select-none ${cropMode ? 'cursor-crosshair touch-none' : ''}`}
                    onPointerDown={onCropPointerDown}
                    onPointerMove={onCropPointerMove}
                    onPointerUp={onCropPointerUp}
                    onPointerCancel={onCropPointerUp}
                  >
                    <img
                      ref={cropImgRef}
                      src={querySrc}
                      alt="Query photograph"
                      draggable={false}
                      className="max-h-[260px] w-auto max-w-full rounded-lg object-contain"
                    />
                    {visibleCrop && (
                      <div
                        className="pointer-events-none absolute border-2 border-orange-500 bg-orange-500/15 shadow-[0_0_0_9999px_rgba(15,23,42,0.38)]"
                        style={{
                          left: `${visibleCrop[0] * 100}%`,
                          top: `${visibleCrop[1] * 100}%`,
                          width: `${visibleCrop[2] * 100}%`,
                          height: `${visibleCrop[3] * 100}%`,
                        }}
                      />
                    )}
                  </div>
                </div>
                {cropMode && (
                  <p className="mt-2 text-center text-[11px] font-medium text-orange-700">
                    Drag a box around the motif or border you want to match.
                  </p>
                )}
                <label className="mt-2.5 flex cursor-pointer items-center gap-2 text-[11.5px] text-slate-600">
                  <input
                    type="checkbox"
                    className="inp-check"
                    checked={excludeSourceMatch}
                    onChange={(e) => setExcludeSourceMatch(e.target.checked)}
                  />
                  Exclude exact query photo / source model from results
                </label>
              </div>
            ) : (
              <div
                onDragOver={(e) => {
                  e.preventDefault()
                  setDragOver(true)
                }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault()
                  setDragOver(false)
                  handleFiles(e.dataTransfer.files)
                }}
                onClick={() => fileRef.current?.click()}
                className={`mt-3.5 flex aspect-[2.1] cursor-pointer flex-col items-center justify-center gap-2 rounded-2xl border-2 border-dashed text-center transition ${
                  dragOver ? 'border-orange-500 bg-orange-50' : 'border-slate-300 bg-slate-50 hover:border-slate-400'
                }`}
              >
                <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-white text-orange-600 shadow-sm ring-1 ring-slate-200">
                  <ImagePlus size={19} />
                </div>
                <p className="max-w-[280px] px-4 text-[12px] leading-relaxed text-slate-500">
                  Drag &amp; drop a customer photo here, or click to browse
                </p>
              </div>
            )}
          </div>

          {/* Natural language prompt */}
          {useBackendRag && (
            <div className="mt-4 border-t border-slate-100 pt-4">
              <Field label="Describe the design (optional)">
                <div className="flex gap-2">
                  <input
                    className={inputCls}
                    value={textQuery}
                    onChange={(e) => setTextQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        runSearch()
                      }
                    }}
                    placeholder="e.g. gold peacock zardozi border under ₹3000…"
                  />
                  {textQuery && (
                    <button type="button" onClick={() => setTextQuery('')} aria-label="Clear text prompt" className={btnSmall}>
                      <X size={13} />
                    </button>
                  )}
                </div>
              </Field>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {SAMPLE_PROMPTS.map((sp) => (
                  <button
                    key={sp}
                    type="button"
                    onClick={() => {
                      setTextQuery(sp)
                      runSearch(sp)
                    }}
                    className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[10.5px] font-medium text-slate-600 transition hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700"
                  >
                    {sp}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Simple Search Focus & Filters */}
          {useBackendRag && (
            <div className="mt-4 space-y-3 rounded-2xl border border-slate-200 bg-slate-50 p-3.5">
              <div>
                <span className="lbl">Search focus</span>
                <div className="grid grid-cols-1 gap-1.5 min-[400px]:grid-cols-3">
                  {PRESET_OPTIONS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => setPreset(p.id)}
                      className={`rounded-xl border px-2 py-2 text-center transition ${
                        preset === p.id
                          ? 'border-slate-900 bg-slate-900 text-white shadow-sm'
                          : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'
                      }`}
                    >
                      <span className="block text-[11.5px] font-semibold">{p.label}</span>
                      <span className={`mt-0.5 block text-[9.5px] ${preset === p.id ? 'text-slate-300' : 'text-slate-500'}`}>
                        {p.hint}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                <button type="button" onClick={() => setShowFilters((s) => !s)} className={btnSmall}>
                  <Filter size={12} /> Filters {activeFilterCount > 0 ? `(${activeFilterCount})` : ''}
                  <ChevronDown size={12} className={`transition-transform ${showFilters ? 'rotate-180' : ''}`} />
                </button>
                <button type="button" onClick={() => setShowEngineSettings((s) => !s)} className={btnSmall}>
                  <SlidersHorizontal size={12} /> Engine Options
                  <ChevronDown size={12} className={`transition-transform ${showEngineSettings ? 'rotate-180' : ''}`} />
                </button>
              </div>

              {showFilters && (
                <div className="space-y-3 border-t border-slate-200 pt-3">
                  <div className="grid grid-cols-1 gap-2.5 min-[400px]:grid-cols-2">
                    <Field label="Category">
                      <select className={inputCls} value={filterCategory} onChange={(e) => setFilterCategory(e.target.value)}>
                        <option value="">All categories</option>
                        {categoriesList.map((c) => (
                          <option key={c} value={c}>{c}</option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Maker">
                      <select className={inputCls} value={filterMaker} onChange={(e) => setFilterMaker(e.target.value)}>
                        <option value="">All makers</option>
                        {makersList.map((mk) => (
                          <option key={mk} value={mk}>{mk}</option>
                        ))}
                      </select>
                    </Field>
                    <Field label="Min cost (₹)">
                      <input className={inputCls} type="number" min="0" value={minCost} onChange={(e) => setMinCost(e.target.value)} placeholder="0" />
                    </Field>
                    <Field label="Max cost (₹)">
                      <input className={inputCls} type="number" min="0" value={maxCost} onChange={(e) => setMaxCost(e.target.value)} placeholder="Any" />
                    </Field>
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 min-[400px]:grid-cols-2">
                    <Field label={`Minimum match: ${minMatchPct}%`}>
                      <input
                        type="range"
                        min="0"
                        max="85"
                        step="5"
                        value={minMatchPct}
                        onChange={(e) => setMinMatchPct(Number(e.target.value))}
                        className="mt-2 w-full accent-orange-600"
                      />
                    </Field>
                    <Field label="Max results">
                      <select className={inputCls} value={topK} onChange={(e) => setTopK(e.target.value)}>
                        {[8, 12, 24, 48].map((n) => (
                          <option key={n} value={n}>{n} matches</option>
                        ))}
                      </select>
                    </Field>
                  </div>
                </div>
              )}

              {showEngineSettings && (
                <div className="space-y-3 border-t border-slate-200 pt-3">
                  <div className="flex flex-wrap gap-4">
                    <label className="flex cursor-pointer items-center gap-2 text-[11.5px] font-medium text-slate-700">
                      <input
                        type="checkbox"
                        className="inp-check"
                        checked={rerank}
                        disabled={!ragInfo?.gemini_api_key_set}
                        onChange={(e) => setRerank(e.target.checked)}
                      />
                      AI Vision Re-rank &amp; Explain
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 text-[11.5px] font-medium text-slate-700">
                      <input
                        type="checkbox"
                        className="inp-check"
                        checked={smartQuery}
                        onChange={(e) => setSmartQuery(e.target.checked)}
                      />
                      Smart query expansion
                    </label>
                    <label className="flex cursor-pointer items-center gap-2 text-[11.5px] font-medium text-slate-700">
                      <input
                        type="checkbox"
                        className="inp-check"
                        checked={extractOnIndex}
                        onChange={(e) => setExtractOnIndex(e.target.checked)}
                      />
                      Extract craft tags when indexing
                    </label>
                  </div>

                  <div className="grid grid-cols-1 gap-2 min-[360px]:grid-cols-2 sm:grid-cols-4">
                    <Field label="Runtime">
                      <select className={inputCls} value={searchBackend} onChange={(e) => setSearchBackend(e.target.value)}>
                        <option value="auto">Auto</option>
                        <option value="rag" disabled={!backendOnline}>Server AI</option>
                        <option value="browser">Browser</option>
                      </select>
                    </Field>
                    <Field label="Vector DB">
                      <select className={inputCls} value={vectorStore} onChange={(e) => setVectorStore(e.target.value)}>
                        <option value="chroma">ChromaDB</option>
                        <option value="faiss">FAISS</option>
                      </select>
                    </Field>
                    <Field label="Signal mode">
                      <select className={inputCls} value={ragMode} onChange={(e) => setRagMode(e.target.value)}>
                        <option value="hybrid">Hybrid</option>
                        <option value="openclip">Visual Only</option>
                        <option value="multivector_llm">Semantic</option>
                      </select>
                    </Field>
                    <Field label="Vision LLM">
                      <select className={inputCls} value={llmProvider} onChange={(e) => setLlmProvider(e.target.value)}>
                        <option value="gemini">Gemini</option>
                        {ragInfo?.xai_api_key_set && <option value="grok">Grok</option>}
                      </select>
                    </Field>
                  </div>
                </div>
              )}
            </div>
          )}

          {!useBackendRag && (
            <div className="mt-4 grid grid-cols-2 gap-3">
              <Field label="Photo scope">
                <select className={inputCls} value={allPhotos ? 'all' : 'cover'} onChange={(e) => setAllPhotos(e.target.value === 'all')}>
                  <option value="all">All photographs</option>
                  <option value="cover">Cover photo only</option>
                </select>
              </Field>
              <Field label="Max results">
                <select className={inputCls} value={topK} onChange={(e) => setTopK(e.target.value)}>
                  {[8, 12, 24, 48].map((n) => (
                    <option key={n} value={n}>{n} matches</option>
                  ))}
                </select>
              </Field>
            </div>
          )}

          <button type="button" className={`${btnPrimary} mt-4 w-full justify-center !h-11`} disabled={!!busy} onClick={() => runSearch()}>
            {busy ? (
              <>
                <Loader2 size={15} className="animate-spin" /> Searching…
              </>
            ) : (
              <>
                <Sparkles size={15} /> Find Matching Designs
              </>
            )}
          </button>

          {busy && (
            <div className="mt-3 rounded-xl border border-slate-200 bg-slate-50 p-3">
              <p className="truncate text-[11.5px] font-medium text-slate-700">
                {busy} {progressText}
              </p>
              {!useBackendRag && (
                <button type="button" className={`${btnSmall} mt-2`} onClick={() => { cancelRef.current = true }}>
                  <Square size={12} /> Stop
                </button>
              )}
            </div>
          )}
        </section>

        {/* Right Results Panel */}
        <section>
          <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-[19px] text-slate-900">
              {queryLabel?.match(/YN-\d+/i) ? `Similar to ${queryLabel.match(/YN-\d+/i)[0].toUpperCase()}` : '2 · Matching Designs'}
            </h2>
            <span className="flex flex-wrap items-center gap-2">
              {results?.length > 0 && useBackendRag && !wasReranked && ragInfo?.gemini_api_key_set && (
                <button
                  type="button"
                  className={btnSmall}
                  disabled={!!busy}
                  onClick={() => runSearch(undefined, true)}
                  title="Use Vision AI to visually re-rank the top matches and explain why each matches"
                >
                  <Wand2 size={13} className="text-orange-600" /> AI Explain Matches
                </button>
              )}
              {results?.length > 0 && (
                <button
                  type="button"
                  className={btnSmall}
                  onClick={async () => {
                    try {
                      if (backend?.status === 'online') {
                        await apiDownloadSimilarityExcel(
                          results.map((r, i) => ({
                            rank: i + 1,
                            model_no: r.model.modelNo,
                            name: r.model.name,
                            category: r.model.aiMetadata?.category || r.model.category,
                            maker: r.model.maker,
                            cost: r.model.cost,
                            match_pct: r.pct,
                            match_reason: r.matchReason || '',
                          })),
                        )
                        showToast('Exported AI search results with embedded images')
                        return
                      }
                      exportRowsToExcel(
                        results.map((r, i) => ({
                          Rank: i + 1,
                          'Model No': r.model.modelNo,
                          'Design Name': r.model.name,
                          Category: r.model.aiMetadata?.category || r.model.category,
                          Maker: r.model.maker,
                          Cost: r.model.cost,
                          'Match %': r.pct,
                          'AI Match Reason': r.matchReason || '',
                        })),
                        'AI Similarity Results',
                        'yindu-similarity-results.xlsx',
                      )
                    } catch (err) {
                      showToast(err?.message || 'Could not export similarity results.')
                    }
                  }}
                >
                  <Download size={13} /> Export (with Images)
                </button>
              )}
              {results && (
                <Badge tone={usedEngine === 'histogram' ? 'gold' : 'sage'} dot>
                  {usedEngine === 'histogram' ? 'Color fallback' : `${results.length} found · ${usedEngine}`}
                  {searchTiming?.total != null ? ` · ${searchTiming.total}ms` : ''}
                </Badge>
              )}
            </span>
          </div>

          {(queryAnalysis?.raw_query || queryMeta) && (
            <div className="panel mb-4 space-y-2 p-4">
              {queryAnalysis?.raw_query && (
                <div className="flex flex-wrap items-center gap-1.5 text-[11.5px]">
                  <Badge tone="blue" dot>
                    Query Understood
                  </Badge>
                  {queryAnalysis.visual_query && queryAnalysis.visual_query !== queryAnalysis.raw_query && (
                    <span className="text-slate-600">
                      Looking for <strong className="text-slate-900">“{queryAnalysis.visual_query}”</strong>
                    </span>
                  )}
                  {queryAnalysis.filters?.category && <Badge tone="clay">Category: {queryAnalysis.filters.category}</Badge>}
                  {queryAnalysis.filters?.max_cost != null && <Badge tone="gold">Under ₹{queryAnalysis.filters.max_cost}</Badge>}
                  {queryAnalysis.filters?.min_cost != null && <Badge tone="gold">From ₹{queryAnalysis.filters.min_cost}</Badge>}
                  {(queryAnalysis.filters?.colors || []).map((c) => (
                    <Badge key={c} tone="stone">{c}</Badge>
                  ))}
                  {(queryAnalysis.filters?.motifs || []).map((m) => (
                    <Badge key={m} tone="blue">{m}</Badge>
                  ))}
                </div>
              )}

              {queryMeta && (
                <div className="border-t border-slate-100 pt-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone="clay" dot>
                      Detected in Photo
                    </Badge>
                    {queryMeta.work_type && <span className="text-[12px] font-semibold text-slate-900">{queryMeta.work_type}</span>}
                    {(queryMeta.colors || []).map((c) => (
                      <Badge key={c} tone="stone">{c}</Badge>
                    ))}
                    {(queryMeta.motifs || []).map((m) => (
                      <Badge key={m} tone="blue">{m}</Badge>
                    ))}
                  </div>
                  {queryMeta.description && <p className="mt-1.5 text-[12px] text-slate-600">{queryMeta.description}</p>}
                </div>
              )}
            </div>
          )}

          {results === null ? (
            <EmptyState
              icon={Sparkles}
              title="Ready to search"
              sub="Upload a sample photo, pick an existing model, or type a craft description on the left and click Find Matching Designs."
            />
          ) : results.length === 0 ? (
            <EmptyState icon={TriangleAlert} title="No matches found" sub="Try clearing filters, lowering the minimum match %, or clicking Update AI Index above." />
          ) : (
            <div className="grid grid-cols-1 gap-3.5 min-[380px]:grid-cols-2 md:grid-cols-3">
              {results.map((r, i) => {
                const aiMeta = r.model.aiMetadata || {}
                const tierLabel = r.pct >= 90 ? 'Same Product' : r.pct >= 74 ? 'Close Match' : 'Similar'
                const tierTone =
                  r.pct >= 90
                    ? 'bg-emerald-100/95 text-emerald-800'
                    : r.pct >= 74
                      ? 'bg-sky-100/95 text-sky-800'
                      : 'bg-white/95 text-slate-700'

                const openResultModel = () => go('model-detail', { modelNo: r.model.modelNo, model: r.model })

                return (
                  <article
                    key={`${r.model.id}-${r.src}-${i}`}
                    className="product-card group animate-in cursor-pointer"
                    style={{ animationDelay: `${i * 25}ms` }}
                    onClick={openResultModel}
                    onKeyDown={(e) => {
                      if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault()
                        openResultModel()
                      }
                    }}
                    tabIndex={0}
                  >
                    <div className="relative flex aspect-[4/4.2] items-center justify-center overflow-hidden bg-slate-50 p-2">
                      <img src={r.src} alt={r.model.name} loading="lazy" className="h-full w-full rounded-lg object-contain transition duration-500 group-hover:scale-[1.03]" />
                      <span className="absolute left-2.5 top-2.5 rounded-full bg-slate-900/85 px-2.5 py-1 font-mono text-[10.5px] font-bold text-white shadow-sm backdrop-blur-sm tabular-nums">
                        #{i + 1} · {r.pct}%
                      </span>
                      <span className={`absolute right-2.5 top-2.5 rounded-full px-2 py-0.5 text-[10px] font-bold shadow-sm backdrop-blur-sm ${tierTone}`}>
                        {tierLabel}
                      </span>
                      <span className="absolute bottom-2.5 left-2.5 rounded-lg bg-white/95 px-2 py-0.5 font-mono text-[10.5px] font-bold text-slate-900 shadow-sm backdrop-blur-sm">
                        {r.model.modelNo}
                      </span>
                    </div>

                    <div className="px-3.5 pb-3.5 pt-3">
                      <h3 className="truncate text-[13px] font-semibold text-slate-900 group-hover:text-orange-600">{aiMeta.name || r.model.name}</h3>
                      <div className="mt-0.5 truncate text-[11px] text-slate-500">
                        {aiMeta.category || r.model.category} · <span className="font-mono font-bold text-slate-900">{fmtINR(r.model.cost)}</span>
                      </div>

                      {r.matchReason && (
                        <p className="mt-2 rounded-lg border border-orange-200/80 bg-orange-50/70 px-2.5 py-1.5 text-[11px] leading-snug text-slate-700">
                          {r.matchReason}
                        </p>
                      )}

                      {(r.matchedAttrs?.length > 0 || aiMeta.motifs?.length > 0) && (
                        <div className="mt-2 flex flex-wrap gap-1">
                          {(r.matchedAttrs?.length ? r.matchedAttrs : aiMeta.motifs || []).slice(0, 3).map((tag) => (
                            <span key={tag} className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                              {tag}
                            </span>
                          ))}
                        </div>
                      )}

                      <div className="mt-3 flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          className={btnSmall}
                          onClick={(e) => {
                            e.stopPropagation()
                            setCompareIdx(i)
                          }}
                          title="Compare query & matched design side by side"
                        >
                          <Columns2 size={12} /> Compare
                        </button>
                        <button
                          type="button"
                          className={btnSmall}
                          onClick={(e) => {
                            e.stopPropagation()
                            setQueryFile(null)
                            setQuerySrc(r.src)
                            setQueryLabel(`${r.model.modelNo} — ${aiMeta.name || r.model.name}`)
                            setPickModelNo(r.model.modelNo)
                            setCropBox(null)
                            setCropMode(false)
                            setResults(null)
                            setQueryMeta(null)
                            setQueryAnalysis(null)
                          }}
                        >
                          Find Similar
                        </button>
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </section>
      </div>

      {compareIdx >= 0 && results?.[compareIdx] && (() => {
        const cur = results[compareIdx]
        const aiMeta = cur.model.aiMetadata || {}
        const photos = cur.model.photos?.length ? cur.model.photos : [cur.src]
        return (
          <Modal
            wide
            title={`Match #${compareIdx + 1} · Model ${cur.model.modelNo} (${cur.pct}%)`}
            sub={aiMeta.name || cur.model.name}
            onClose={() => setCompareIdx(-1)}
          >
            <div className="grid gap-4 md:grid-cols-2">
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3">
                <div className="mb-2 text-[11px] font-bold uppercase tracking-wider text-slate-500">Your Query</div>
                {querySrc ? (
                  <img src={querySrc} alt="Query" className="mx-auto max-h-[260px] rounded-xl object-contain" />
                ) : (
                  <div className="flex h-[200px] items-center justify-center rounded-xl border border-dashed border-slate-300 bg-white p-4 text-center text-[13px] font-medium text-slate-700">
                    “{textQuery || 'Filter query'}”
                  </div>
                )}
                {queryMeta?.description && (
                  <p className="mt-2.5 text-[11.5px] leading-relaxed text-slate-600">{queryMeta.description}</p>
                )}
              </div>

              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500">Matched Design ({cur.model.modelNo})</span>
                  <Badge tone="sage">{cur.pct}% match</Badge>
                </div>
                <img src={cur.src} alt={cur.model.name} className="mx-auto max-h-[260px] rounded-xl object-contain" />
                {photos.length > 1 && (
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {photos.map((pUrl, idx) => (
                      <img key={idx} src={pUrl} alt="" className="h-10 w-10 rounded-lg border border-slate-200 bg-white object-contain p-0.5" />
                    ))}
                  </div>
                )}
              </div>
            </div>

            {cur.matchReason && (
              <div className="mt-3 rounded-xl border border-orange-200 bg-orange-50/70 px-3.5 py-2.5 text-[12px] text-slate-800">
                <strong className="text-orange-700">Why it matches: </strong>
                {cur.matchReason}
              </div>
            )}

            <div className="mt-3 grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              {[
                ['Shape Match', cur.dinov2Score],
                ['Visual Style', cur.openclipScore],
                ['Craft & Tags', cur.metadataScore],
                ['AI Vision Score', cur.llmScore],
              ].map(([lbl, val]) => (
                <div key={lbl} className="rounded-xl border border-slate-200 bg-white px-3 py-2">
                  <div className="text-[10px] font-bold uppercase text-slate-500">{lbl}</div>
                  <div className="mt-0.5 font-mono text-[14px] font-bold text-slate-900">
                    {val != null && Number(val) > 0 ? `${Math.round(Number(val) * 100)}%` : '—'}
                  </div>
                </div>
              ))}
            </div>

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3">
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={btnSmall}
                  disabled={compareIdx <= 0}
                  onClick={() => setCompareIdx((i) => Math.max(0, i - 1))}
                >
                  <ChevronLeft size={13} /> Prev
                </button>
                <button
                  type="button"
                  className={btnSmall}
                  disabled={compareIdx >= results.length - 1}
                  onClick={() => setCompareIdx((i) => Math.min(results.length - 1, i + 1))}
                >
                  Next <ChevronRight size={13} />
                </button>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={btnGhost}
                  onClick={() => {
                    setCompareIdx(-1)
                    setQueryFile(null)
                    setQuerySrc(cur.src)
                    setQueryLabel(`${cur.model.modelNo} — ${aiMeta.name || cur.model.name}`)
                    setPickModelNo(cur.model.modelNo)
                    setResults(null)
                  }}
                >
                  Use as query
                </button>
                <button
                  type="button"
                  className={btnPrimary}
                  onClick={() => {
                    setCompareIdx(-1)
                    go('model-detail', { modelNo: cur.model.modelNo, model: cur.model })
                  }}
                >
                  Open Model {cur.model.modelNo}
                </button>
              </div>
            </div>
          </Modal>
        )
      })()}
    </>
  )
}
