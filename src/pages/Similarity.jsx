import { useEffect, useMemo, useRef, useState } from 'react'
import { Cpu, Database, Download, ImagePlus, Loader2, Play, Search, Sparkles, Square, TriangleAlert, X } from 'lucide-react'
import { CLIP_DIM, CLIP_MODEL_ID, cosine, embedImage, embeddingExists, filesToDataURLs, getActiveModel, getEngineState, histogramScore, histogramSignature, loadClipEngine, subscribeEngine } from '../lib/clip.js'
import { fmtINR, useStore } from '../lib/store.jsx'
import { exportRowsToExcel } from '../lib/excel.js'
import { Badge, EmptyState, Field, PageHeader, btnGhost, btnPrimary, inputCls } from '../components/ui.jsx'

export default function Similarity({ go, fromModelNo }) {
  const { db, showToast, addActivity } = useStore()
  const [engine, setEngine] = useState(getEngineState())
  const [querySrc, setQuerySrc] = useState('')
  const [queryLabel, setQueryLabel] = useState('')
  const [pickModelNo, setPickModelNo] = useState('')
  const [topK, setTopK] = useState(12)
  const [allPhotos, setAllPhotos] = useState(true)
  const [busy, setBusy] = useState('')
  const [progressText, setProgressText] = useState('')
  const [results, setResults] = useState(null)
  const [usedEngine, setUsedEngine] = useState('')
  const [tick, setTick] = useState(0)
  const fileRef = useRef(null)
  const cancelRef = useRef(false)

  useEffect(() => subscribeEngine(setEngine), [])
  useEffect(() => {
    if (!fromModelNo) return
    const m = db.models.find((x) => x.modelNo === fromModelNo)
    if (m) { setQuerySrc(m.photos[0]); setQueryLabel(`${m.modelNo} — ${m.name}`); setPickModelNo(m.modelNo); setResults(null) }
  }, [fromModelNo, db.models])

  const allPhotoList = useMemo(() => db.models.flatMap((m) => (m.photos || []).map((src) => ({ model: m, src }))), [db.models])
  const indexedCount = useMemo(() => { void tick; return allPhotoList.filter((p) => embeddingExists(p.src, engine.modelId || undefined)).length }, [allPhotoList, tick, engine.modelId])

  const loadEngine = async () => {
    setBusy('Loading inbuilt AI model…')
    try { await loadClipEngine(); const am = getActiveModel(); showToast(`AI engine ready — ${am?.label || 'model'} (${am?.dim || ''}-dim)`); addActivity('AI engine loaded', am ? `${am.id} · ${am.dim}-dim` : CLIP_MODEL_ID) }
    catch (e) { showToast(`AI engine failed to load: ${e?.message || e}`) }
    finally { setBusy(''); setTick((t) => t + 1) }
  }

  const buildIndex = async () => {
    cancelRef.current = false
    setBusy('Indexing catalogue photos — embeddings are generated once and stored.')
      let n = 0
      let processed = 0
      try {
      await loadClipEngine()
      const activeId = getActiveModel()?.id
      const engineLabel = getActiveModel()?.label || 'AI engine'
      const targets = allPhotos ? db.models : db.models.map((m) => ({ ...m, photos: m.photos.slice(0, 1) }))
      const total = targets.reduce((s, m) => s + m.photos.length, 0)
      for (const m of targets) {
        for (const src of m.photos) {
          if (cancelRef.current) throw new Error('cancelled')
          if (!embeddingExists(src, activeId)) { await embedImage(src, activeId); n++ }
          setProgressText(`Embedded ${++processed} / ${total} photos (stored)`)
        }
      }
      showToast(`Index built — ${n} new embedding(s) stored`)
      addActivity('AI index built', `${n} new embeddings · ${engineLabel}`)
    } catch (e) { if (e.message !== 'cancelled') showToast(`Indexing stopped: ${e?.message || e}`); else showToast('Indexing cancelled — stored embeddings are kept') }
    finally { setBusy(''); setProgressText(''); setTick((t) => t + 1) }
  }

  const runSearch = async () => {
    if (!querySrc) return showToast('Choose a photo first — upload one or pick a catalogue model.')
    cancelRef.current = false
    setBusy('Searching…'); setResults(null)
    const pool = allPhotos ? allPhotoList : db.models.map((m) => ({ model: m, src: m.photos[0] }))
    try {
      const qv = await embedImage(querySrc)
      const am = getActiveModel()
      const engineLabel = am?.label || 'AI engine'
      setUsedEngine(engineLabel)
      const scored = []
      let i = 0
      for (const p of pool) {
        if (cancelRef.current) { setBusy(''); return }
        i++
        if (!embeddingExists(p.src, am?.id)) { await embedImage(p.src, am?.id); setTick((t) => t + 1) }
        setProgressText(`Compared ${i} / ${pool.length} photographs`)
        scored.push({ ...p, score: Math.max(0, cosine(qv, embeddingExists(p.src, am?.id))) })
      }
      finish(scored.map((s) => ({ ...s, pct: Math.round(s.score * 1000) / 10, engine: engineLabel })), engineLabel)
    } catch (e) {
      // Offline / every AI model failed → transparent histogram fallback so the page still works.
      try {
        setUsedEngine('histogram')
        const qh = await histogramSignature(querySrc)
        const scored = []
        for (const p of pool) scored.push({ ...p, pct: histogramScore(qh, await histogramSignature(p.src)), engine: 'histogram' })
        finish(scored, 'Colour-histogram fallback')
      } catch (e2) { showToast(`Search failed: ${e2?.message || e2}`) }
    } finally { setBusy(''); setProgressText('') }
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

  const pickFile = async (e) => {
    const f = e.target.files?.[0]; e.target.value = ''
    if (!f) return
    try { const [url] = await filesToDataURLs([f]); setQuerySrc(url); setQueryLabel(f.name); setResults(null) } catch { showToast('Could not read that image.') }
  }
  const pickCatalogue = (modelNo) => {
    setPickModelNo(modelNo)
    const m = db.models.find((x) => x.modelNo === modelNo)
    if (m) { setQuerySrc(m.photos[0]); setQueryLabel(`${m.modelNo} — ${m.name}`); setResults(null) }
  }

  return (
    <>
      <PageHeader
        eyebrow="AI Image Similarity Search"
        title={<>Find it <span className="italic text-clay">by photo</span></>}
        sub="Pretrained AI models are inbuilt in this app (Transformers.js / ONNX): CLIP ViT-B/32 first, DINOv2 Small automatically if CLIP cannot load. Each photograph is embedded once, stored, and the catalogue is ranked by cosine similarity. No paid API, no training, no server required. In production the same embeddings move to PostgreSQL + pgvector behind the FastAPI backend in backend/."
        actions={<button className={btnGhost} onClick={() => go('catalogue')}><Search size={14} /> Text search instead</button>}
      />

      <section className="panel mb-5 p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#fbefe5] text-clay"><Cpu size={18} /></span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-[18px]">Inbuilt AI engine · CLIP → DINOv2</h2>
                <Badge tone={engine.status === 'ready' ? 'sage' : engine.status === 'error' ? 'rose' : engine.status === 'loading' ? 'gold' : 'stone'}>
                  {engine.status === 'ready' ? 'Ready' : engine.status === 'loading' ? `Loading ${engine.progress || 0}%` : engine.status === 'error' ? 'Failed — retry' : 'Not loaded'}
                </Badge>
                <Badge tone="blue">{indexedCount} / {allPhotoList.length} photos embedded</Badge>
              </div>
              <p className="mt-1 font-mono text-[10px] text-muted">{engine.modelId || CLIP_MODEL_ID} · {engine.dim || CLIP_DIM}-dim · embeddings cached locally, generated once per photo{engine.attempted?.length > 0 && engine.status === 'ready' ? ` · fell back from ${engine.attempted.join(', ')}` : ''}</p>
              {engine.status === 'loading' && (
                <div className="mt-3 w-[280px] max-w-full">
                  <div className="h-1.5 overflow-hidden rounded-full bg-[#efe9e0]"><div className="h-full rounded-full bg-clay transition-all" style={{ width: `${engine.progress || 0}%` }} /></div>
                  <p className="mt-1 truncate font-mono text-[9px] text-muted">{engine.file || 'Downloading model (first use only, then cached by the browser)…'}</p>
                </div>
              )}
              {engine.status === 'error' && <p className="mt-2 max-w-[560px] text-[11px] leading-relaxed text-[#ba6245]">Model download failed ({engine.error}). Check internet once, then retry — search falls back to colour histograms offline and labels results accordingly.</p>}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {engine.status !== 'ready' && <button className={btnPrimary} disabled={!!busy} onClick={loadEngine}><Play size={14} /> {engine.status === 'error' ? 'Retry load' : 'Load AI model'}</button>}
            <button className={btnGhost} disabled={!!busy} onClick={buildIndex}><Database size={14} /> {allPhotos ? 'Index all photos' : 'Index cover photos'}</button>
          </div>
        </div>
      </section>

      <div className="grid gap-4 xl:grid-cols-[1fr_1.4fr]">
        <section className="panel p-5 sm:p-6">
          <h2 className="font-display text-[18px]">1 · Choose a photograph</h2>
          <div className="mt-4 flex flex-wrap gap-2">
            <button className={btnPrimary} onClick={() => fileRef.current?.click()}><ImagePlus size={14} /> Upload photo</button>
            <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={pickFile} />
          </div>
          <div className="mt-4">
          <Field label="…or pick a catalogue model photo">
              <select className={inputCls} value={pickModelNo} onChange={(e) => pickCatalogue(e.target.value)}>
                <option value="">Select model…</option>
                {db.models.map((m) => <option key={m.id} value={m.modelNo}>{m.modelNo} — {m.name}</option>)}
              </select>
            </Field>
          </div>
          {querySrc ? (
            <div className="relative mt-4 overflow-hidden rounded-xl border border-line">
              <img src={querySrc} alt="Query photograph" className="aspect-[1.48] w-full object-cover" />
              <button aria-label="Clear query photo" onClick={() => { setQuerySrc(''); setQueryLabel(''); setPickModelNo(''); setResults(null) }} className="absolute right-2 top-2 rounded-full bg-ink/70 p-1.5 text-white"><X size={13} /></button>
              <div className="absolute bottom-2 left-2 rounded-md bg-[#fbf8f2]/90 px-2 py-1 font-mono text-[9px]">{queryLabel}</div>
            </div>
          ) : (
            <div className="mt-4 flex aspect-[1.48] flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-line bg-[#fbfaf8] text-center">
              <ImagePlus size={22} className="text-[#c9beb2]" />
              <p className="max-w-[240px] px-4 text-[11px] text-muted">Upload a customer/sample photo, or pick one from the catalogue, then search for visually similar designs.</p>
            </div>
          )}
          <div className="mt-4 grid grid-cols-2 gap-3">
            <Field label="Compare against">
              <select className={inputCls} value={allPhotos ? 'all' : 'cover'} onChange={(e) => setAllPhotos(e.target.value === 'all')}>
                <option value="all">All photographs</option><option value="cover">Cover photo only</option>
              </select>
            </Field>
            <Field label="Show top">
              <select className={inputCls} value={topK} onChange={(e) => setTopK(e.target.value)}>
                {[8, 12, 24, 48].map((n) => <option key={n} value={n}>{n} matches</option>)}
              </select>
            </Field>
          </div>
          <button className={`${btnPrimary} mt-4 w-full justify-center !h-11`} disabled={!!busy} onClick={runSearch}>
            {busy ? <><Loader2 size={15} className="animate-spin" /> Working…</> : <><Sparkles size={15} /> Search similar designs</>}
          </button>
          {busy && (
            <div className="mt-3">
              <p className="truncate text-[10px] text-muted">{busy} {progressText}</p>
              <button className={`${btnGhost} mt-2`} onClick={() => { cancelRef.current = true }}><Square size={12} /> Stop</button>
            </div>
          )}
        </section>

        <section>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <h2 className="font-display text-[18px]">{queryLabel?.match(/YN-\d+/i) ? `Similar to ${queryLabel.match(/YN-\d+/i)[0].toUpperCase()}` : '2 · Matching photographs'}</h2>
            <span className="flex items-center gap-2">
              {results?.length > 0 && <button className={btnGhost} style={{ height: 32 }} onClick={() => exportRowsToExcel(results.map((r, i) => ({ Rank: i + 1, 'Model No': r.model.modelNo, 'Design Name': r.model.name, Category: r.model.category, Maker: r.model.maker, Cost: r.model.cost, 'Match %': r.pct, Engine: r.engine === 'histogram' ? 'Colour histogram (offline fallback)' : `${r.engine} (inbuilt)`, Photo: r.src })), 'AI Similarity Results', 'yindu-similarity-results.xlsx')}><Download size={13} /> Export Results</button>}
              {results && <Badge tone={usedEngine === 'histogram' ? 'gold' : 'sage'}>{usedEngine === 'histogram' ? 'Colour-histogram fallback' : `${usedEngine} ranking`}</Badge>}
            </span>
          </div>
          {results === null ? (
            <EmptyState icon={Search} title="No search yet" sub="Pick a photo on the left and run the search. Unembedded catalogue photos are embedded on the fly (once) and stored for future searches." />
          ) : results.length === 0 ? (
            <EmptyState icon={TriangleAlert} title="No matches found" sub="Try a sharper/closer photo, or index more of the catalogue first." />
          ) : (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
              {results.map((r, i) => (
                <article key={`${r.model.id}-${r.src}`} className="product-card group animate-in" style={{ animationDelay: `${i * 45}ms` }}>
                  <div className="relative aspect-[1.35] overflow-hidden bg-[#efe9e0]">
                    <img src={r.src} alt={r.model.name} loading="lazy" className="h-full w-full object-cover transition duration-700 group-hover:scale-[1.05]" />
                    <span className="absolute left-2.5 top-2.5 rounded-full bg-ink/75 px-2 py-1 font-mono text-[9px] font-semibold text-white">{r.pct}% match</span>
                    <span className="absolute bottom-2.5 left-2.5 rounded-md bg-[#fbf8f2]/90 px-2 py-1 font-mono text-[9px] text-[#60574e]">{r.model.modelNo}</span>
                  </div>
                  <div className="px-3.5 pb-3.5 pt-3">
                    <h3 className="truncate text-[11px] font-semibold">{r.model.name}</h3>
                    <div className="mt-1 truncate text-[9px] text-muted">{r.model.category} · {r.model.maker || '—'} · {fmtINR(r.model.cost)}</div>
                    <div className="mt-2.5 flex gap-1.5">
                      <button className={btnGhost} style={{ height: 30, fontSize: 10, padding: '0 10px' }} onClick={() => go('catalogue', { openModelNo: r.model.modelNo })}>Open model</button>
                      <button className={btnGhost} style={{ height: 30, fontSize: 10, padding: '0 10px' }} onClick={() => { setQuerySrc(r.src); setQueryLabel(`${r.model.modelNo} — ${r.model.name}`); setResults(null) }}>Use as query</button>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
          <p className="mt-4 text-[10px] leading-relaxed text-muted">
            Embeddings generated by the inbuilt model are stored in this browser (localStorage cache) and reused instantly. For 10k–100k photos, move the same vectors (512-dim CLIP or 384-dim DINOv2) to PostgreSQL/pgvector behind the FastAPI service in <span className="font-mono">backend/</span> — the frontend contract stays identical.
          </p>
        </section>
      </div>
    </>
  )
}
