// Inbuilt AI image engine — runs 100% in the browser, no paid API, no server required.
// Engine chain (auto-fallback): CLIP ViT-B/32 (OpenCLIP-compatible, 512-dim)
//   -> DINOv2 Small (384-dim, Xenova quantized, then onnx-community mirror)
// Embeddings are generated ONCE per photo per model and cached in localStorage, keyed by model,
// so CLIP and DINOv2 vectors never mix. Production path (FastAPI + PostgreSQL/pgvector) reuses
// the same approach with DINOv2 as primary — see backend/.
export const ENGINE_MODELS = [
  { id: 'Xenova/clip-vit-base-patch32', label: 'CLIP ViT-B/32 (OpenCLIP-compatible)', dim: 512 },
  { id: 'Xenova/dinov2-small', label: 'DINOv2 Small', dim: 384 },
  { id: 'onnx-community/dinov2-small-ONNX', label: 'DINOv2 Small (ONNX)', dim: 384 },
]
export const CLIP_MODEL_ID = ENGINE_MODELS[0].id
export const CLIP_DIM = 512
const CACHE_KEY = 'yindu-clip-embeddings-v1'

let active = null // {id,label,dim,extractor}
let loadPromise = null
let engineState = { status: 'idle', progress: 0, file: '', error: '', modelId: '', modelLabel: '', dim: 0, attempted: [] }
const listeners = new Set()
const notify = () => listeners.forEach((f) => f({ ...engineState }))
export const subscribeEngine = (f) => { listeners.add(f); return () => listeners.delete(f) }
export const getEngineState = () => ({ ...engineState })
export const getActiveModel = () => (active ? { id: active.id, label: active.label, dim: active.dim } : null)

export async function loadClipEngine(opts = {}) {
  if (active && !opts.forceModelId) return active.extractor
  if (loadPromise && !opts.forceModelId) return loadPromise
  loadPromise = (async () => {
    const { pipeline, env } = await import('@huggingface/transformers')
    // Use multi-threaded WASM when COOP/COEP cross-origin isolation is active (2-4x faster); otherwise single-threaded.
    try {
      if (env?.backends?.onnx?.wasm) {
        const cores = typeof navigator !== 'undefined' ? (navigator.hardwareConcurrency || 2) : 2
        env.backends.onnx.wasm.numThreads = globalThis.crossOriginIsolated ? Math.min(4, Math.max(1, cores)) : 1
      }
    } catch { /* defaults apply */ }
    const order = opts.forceModelId
      ? [...ENGINE_MODELS.filter((m) => m.id === opts.forceModelId), ...ENGINE_MODELS.filter((m) => m.id !== opts.forceModelId)]
      : ENGINE_MODELS
    const errors = []
    for (const model of order) {
      engineState = { status: 'loading', progress: 0, file: '', error: '', modelId: model.id, modelLabel: model.label, dim: model.dim, attempted: errors.map((e) => e.id) }
      notify()
      try {
        const extractor = await pipeline('image-feature-extraction', model.id, {
          progress_callback: (p) => {
            if (p.status === 'progress') engineState = { ...engineState, status: 'loading', progress: Math.round(p.progress || 0), file: p.file || '' }
            else if (p.status === 'ready') engineState = { ...engineState, status: 'loading', progress: 100, file: '' }
            notify()
          },
        })
        active = { ...model, extractor }
        engineState = { status: 'ready', progress: 100, file: '', error: '', modelId: model.id, modelLabel: model.label, dim: model.dim, attempted: errors.map((e) => e.id) }
        notify()
        return extractor
      } catch (e) {
        errors.push({ id: model.id, error: String(e?.message || e) })
        engineState = { ...engineState, attempted: errors.map((x) => x.id) }
        notify()
      }
    }
    engineState = { status: 'error', progress: 0, file: '', error: errors.map((e) => `${e.id}: ${e.error}`).join(' | '), modelId: '', modelLabel: '', dim: 0, attempted: errors.map((e) => e.id) }
    notify()
    throw new Error(`All AI engines failed — ${engineState.error}`)
  })().finally(() => { loadPromise = null })
  return loadPromise
}

const hashKey = (src) => {
  let h = 5381
  const s = String(src)
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) >>> 0
  return `${h.toString(36)}-${s.length}`
}
const cacheKey = (src, modelId) => `${modelId}::${hashKey(src)}`

let _memCache = null
function readCache() {
  if (_memCache !== null) return _memCache
  try { _memCache = JSON.parse(localStorage.getItem(CACHE_KEY) || '{}') } catch { _memCache = {} }
  return _memCache
}
function writeCache(c) {
  _memCache = c
  try { localStorage.setItem(CACHE_KEY, JSON.stringify(c)) } catch { /* quota — session-only */ }
}
export function cachedEmbedding(src, modelId) {
  const cache = readCache()
  if (modelId) return cache[cacheKey(src, modelId)] || null
  for (const m of ENGINE_MODELS) { const v = cache[cacheKey(src, m.id)]; if (v) return v }
  return null
}
export const embeddingExists = (src, modelId) => !!cachedEmbedding(src, modelId)
export function clearEmbeddingCache() { _memCache = {}; try { localStorage.removeItem(CACHE_KEY) } catch { /* ignore */ } }
export function cachedEmbeddingCount() { return Object.keys(readCache()).length }

export async function embedImage(src, modelId) {
  const wanted = modelId || active?.id
  if (wanted) { const hit = cachedEmbedding(src, wanted); if (hit) return hit }
  const extractor = await loadClipEngine(modelId ? { forceModelId: modelId } : {})
  const hit2 = cachedEmbedding(src, active.id)
  if (hit2) return hit2
  const out = await Promise.race([
    extractor(src), // Tensor [1, dim]
    new Promise((_, rej) => setTimeout(() => rej(new Error('Image embed timeout')), 10000)),
  ])
  let vec = Array.from(out.data || []).slice(0, active.dim)
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0)) || 1
  vec = vec.map((v) => Math.round((v / norm) * 1e5) / 1e5)
  const cache = readCache()
  cache[cacheKey(src, active.id)] = vec
  writeCache(cache)
  return vec
}

let _dinov2Extractor = null
let _dinov2Loading = null
let _dinov2RawImage = null
let _dinov2Status = { status: 'idle', error: '' }

export const getDinov2Status = () => ({ ..._dinov2Status })

export async function loadQueryDinov2() {
  if (_dinov2Extractor) return _dinov2Extractor
  if (_dinov2Loading) return _dinov2Loading
  _dinov2Status = { status: 'loading', error: '' }
  _dinov2Loading = (async () => {
    const { pipeline, env, RawImage } = await import('@huggingface/transformers')
    _dinov2RawImage = RawImage
    try {
      if (env?.backends?.onnx?.wasm) {
        const cores = typeof navigator !== 'undefined' ? (navigator.hardwareConcurrency || 2) : 2
        env.backends.onnx.wasm.numThreads = globalThis.crossOriginIsolated ? Math.min(4, Math.max(1, cores)) : 1
      }
    } catch { /* defaults apply */ }
    const candidates = [
      ['Xenova/dinov2-small', { dtype: 'q8' }],
      ['Xenova/dinov2-small', {}],
      ['onnx-community/dinov2-small-ONNX', { dtype: 'q8' }],
      ['onnx-community/dinov2-small-ONNX', {}],
    ]
    let lastErr = ''
    for (const [modelId, opts] of candidates) {
      try {
        _dinov2Extractor = await pipeline('image-feature-extraction', modelId, opts)
        _dinov2Status = { status: 'ready', error: '' }
        return _dinov2Extractor
      } catch (e) {
        lastErr = String(e?.message || e)
      }
    }
    _dinov2Status = { status: 'error', error: lastErr || 'Failed to load DINOv2' }
    return null
  })().finally(() => { _dinov2Loading = null })
  return _dinov2Loading
}

export function preloadQueryDinov2() {
  loadQueryDinov2().catch(() => {})
}

async function imageToCanvas(src, flipHorizontal = false, maxSide = 512, cropRatio = 1.0) {
  return new Promise((resolve) => {
    const im = new Image()
    im.crossOrigin = 'anonymous'
    im.onload = () => {
      try {
        const nw = im.naturalWidth || im.width
        const nh = im.naturalHeight || im.height
        const sx = cropRatio < 1 ? Math.round((nw * (1 - cropRatio)) / 2) : 0
        const sy = cropRatio < 1 ? Math.round((nh * (1 - cropRatio)) / 2) : 0
        const sw = Math.max(16, Math.round(nw * cropRatio))
        const sh = Math.max(16, Math.round(nh * cropRatio))
        const scale = Math.min(1, maxSide / Math.max(sw, sh, 1))
        const w = Math.max(16, Math.round(sw * scale))
        const h = Math.max(16, Math.round(sh * scale))
        const c = document.createElement('canvas')
        c.width = w
        c.height = h
        const ctx = c.getContext('2d')
        if (flipHorizontal) {
          ctx.translate(w, 0)
          ctx.scale(-1, 1)
        }
        ctx.drawImage(im, sx, sy, sw, sh, 0, 0, w, h)
        resolve(c)
      } catch {
        resolve(null)
      }
    }
    im.onerror = () => resolve(null)
    im.src = src
  })
}

function trimUniformBorderCanvas(canvas, threshold = 18, minShrink = 0.10) {
  if (!canvas || canvas.width < 48 || canvas.height < 48) return null
  try {
    const w = canvas.width
    const h = canvas.height
    const ctx = canvas.getContext('2d')
    const { data } = ctx.getImageData(0, 0, w, h)
    const sample = (x, y) => {
      const i = (y * w + x) * 4
      return [data[i], data[i + 1], data[i + 2]]
    }
    const corners = [
      sample(0, 0), sample(w - 1, 0), sample(0, h - 1), sample(w - 1, h - 1),
      sample(Math.floor(w / 2), 0), sample(Math.floor(w / 2), h - 1),
      sample(0, Math.floor(h / 2)), sample(w - 1, Math.floor(h / 2)),
    ]
    const med = [0, 1, 2].map((c) => corners.map((p) => p[c]).sort((a, b) => a - b)[4])
    let minX = w, minY = h, maxX = -1, maxY = -1, fg = 0
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4
        const d = Math.max(Math.abs(data[i] - med[0]), Math.abs(data[i + 1] - med[1]), Math.abs(data[i + 2] - med[2]))
        if (d > threshold) {
          fg++
          if (x < minX) minX = x
          if (x > maxX) maxX = x
          if (y < minY) minY = y
          if (y > maxY) maxY = y
        }
      }
    }
    if (fg < 24 || maxX <= minX || maxY <= minY) return null
    const bw = (maxX - minX + 1) / w
    const bh = (maxY - minY + 1) / h
    if (bw < 0.25 || bh < 0.25) return null
    if (bw > 1 - minShrink && bh > 1 - minShrink) return null
    const padX = Math.max(2, Math.round((maxX - minX) * 0.04))
    const padY = Math.max(2, Math.round((maxY - minY) * 0.04))
    const sx = Math.max(0, minX - padX)
    const sy = Math.max(0, minY - padY)
    const sw = Math.min(w - sx, maxX - minX + 1 + padX * 2)
    const sh = Math.min(h - sy, maxY - minY + 1 + padY * 2)
    if (sw < 24 || sh < 24) return null
    const out = document.createElement('canvas')
    out.width = sw
    out.height = sh
    out.getContext('2d').drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh)
    return out
  } catch {
    return null
  }
}

function padBorderCanvas(canvas, padFrac = 0.18) {
  if (!canvas || canvas.width < 32 || canvas.height < 32) return null
  try {
    const w = canvas.width
    const h = canvas.height
    const ctx = canvas.getContext('2d')
    const { data } = ctx.getImageData(0, 0, w, h)
    const sample = (x, y) => {
      const i = (y * w + x) * 4
      return [data[i], data[i + 1], data[i + 2]]
    }
    const edges = [
      sample(0, 0), sample(w - 1, 0), sample(0, h - 1), sample(w - 1, h - 1),
      sample(Math.floor(w / 2), 0), sample(Math.floor(w / 2), h - 1),
      sample(0, Math.floor(h / 2)), sample(w - 1, Math.floor(h / 2)),
    ]
    const med = [0, 1, 2].map((c) => edges.map((p) => p[c]).sort((a, b) => a - b)[4])
    const side = Math.min(320, Math.round(Math.max(w, h) * (1 + padFrac * 2)))
    const scale = Math.min((side * (1 - padFrac * 2)) / w, (side * (1 - padFrac * 2)) / h)
    const dw = Math.max(16, Math.round(w * scale))
    const dh = Math.max(16, Math.round(h * scale))
    const out = document.createElement('canvas')
    out.width = side
    out.height = side
    const octx = out.getContext('2d')
    octx.fillStyle = `rgb(${med[0]}, ${med[1]}, ${med[2]})`
    octx.fillRect(0, 0, side, side)
    octx.drawImage(canvas, 0, 0, w, h, Math.round((side - dw) / 2), Math.round((side - dh) / 2), dw, dh)
    return out
  } catch {
    return null
  }
}

const _dinov2QueryCache = new Map()
const _dinov2InFlight = new Map()

/** Embed the query image (+ border-trimmed or center view + horizontal flip when multiView) via browser DINOv2. */
export async function embedQueryDinov2Views(src, timeoutMs = 35000, multiView = true) {
  if (!src) return null
  const cacheKey = `${hashKey(src)}::${multiView ? 'mv' : 'single'}`
  if (_dinov2QueryCache.has(cacheKey)) return _dinov2QueryCache.get(cacheKey)
  if (_dinov2InFlight.has(cacheKey)) {
    return Promise.race([
      _dinov2InFlight.get(cacheKey),
      new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ])
  }

  const work = (async () => {
    try {
      const extractor = await Promise.race([
        loadQueryDinov2(),
        new Promise((resolve) => setTimeout(() => resolve(null), timeoutMs)),
      ])
      if (!extractor) {
        if (_dinov2Status.status !== 'error') {
          _dinov2Status = { status: 'error', error: 'Timed out downloading DINOv2' }
        }
        return null
      }
      const runCanvas = async (canvas) => {
        if (!canvas) return null
        const input = _dinov2RawImage?.fromCanvas ? _dinov2RawImage.fromCanvas(canvas) : canvas.toDataURL('image/jpeg', 0.90)
        const out = await Promise.race([
          extractor(input),
          new Promise((_, rej) => setTimeout(() => rej(new Error('DINOv2 query timeout')), timeoutMs)),
        ])
        const raw = Array.from(out?.data || []).slice(0, 384)
        if (raw.length !== 384) return null
        const norm = Math.sqrt(raw.reduce((s, v) => s + v * v, 0)) || 1
        return raw.map((v) => Math.round((v / norm) * 1e6) / 1e6)
      }
      const primaryCanvas = await imageToCanvas(src, false, 256, 1.0)
      const primary = await runCanvas(primaryCanvas)
      if (!primary) return null
      const views = [primary]
      if (multiView && primaryCanvas) {
        const trimmedCanvas = trimUniformBorderCanvas(primaryCanvas)
        if (trimmedCanvas) {
          const trimmedVec = await runCanvas(trimmedCanvas).catch(() => null)
          if (trimmedVec) views.push(trimmedVec)
        } else {
          const aspect = Math.max(primaryCanvas.width, primaryCanvas.height) / Math.max(1, Math.min(primaryCanvas.width, primaryCanvas.height))
          if (aspect > 1.45 && Math.min(primaryCanvas.width, primaryCanvas.height) >= 96) {
            const centerCanvas = await imageToCanvas(src, false, 256, 0.72)
            const center = await runCanvas(centerCanvas).catch(() => null)
            if (center) views.push(center)
          }
          const paddedCanvas = padBorderCanvas(primaryCanvas, 0.18)
          if (paddedCanvas) {
            const paddedVec = await runCanvas(paddedCanvas).catch(() => null)
            if (paddedVec) views.push(paddedVec)
          }
        }
        if (views.length < 4) {
          const flipCanvas = await imageToCanvas(src, true, 256, 1.0)
          const flipped = await runCanvas(flipCanvas).catch(() => null)
          if (flipped) views.push(flipped)
        }
      }
      if (_dinov2QueryCache.size >= 16) {
        const firstKey = _dinov2QueryCache.keys().next().value
        _dinov2QueryCache.delete(firstKey)
      }
      _dinov2QueryCache.set(cacheKey, views)
      return views
    } catch (e) {
      _dinov2Status = { status: 'error', error: String(e?.message || e) }
      return null
    } finally {
      _dinov2InFlight.delete(cacheKey)
    }
  })()

  _dinov2InFlight.set(cacheKey, work)
  return work
}

export function warmQueryDinov2(src, multiView = true) {
  if (!src) return
  embedQueryDinov2Views(src, 35000, multiView).catch(() => {})
}

/** Cosine similarity. Vectors are L2-normalized, so this is a dot product in [-1, 1]. Dims must match. */
export function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0
  let dot = 0
  for (let i = 0; i < a.length; i++) dot += a[i] * b[i]
  return dot
}

/** Index every catalogue photo once with the active engine; cached photos are skipped. Returns newly embedded count. */
export async function indexCatalogue(models, onItem) {
  let done = 0
  for (const m of models) {
    for (const src of m.photos || []) {
      if (!embeddingExists(src, active?.id)) { await embedImage(src); done++ }
      onItem?.(m, src)
    }
  }
  return done
}

// --- Colour-histogram fallback (used only if every AI model fails to fetch, e.g. offline) ---
export async function histogramSignature(src) {
  const img = await new Promise((res, rej) => {
    const i = new Image(); i.crossOrigin = 'anonymous'
    i.onload = () => res(i); i.onerror = rej; i.src = src
  })
  const c = document.createElement('canvas'); c.width = c.height = 32
  const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0, 32, 32)
  const d = ctx.getImageData(0, 0, 32, 32).data
  const hist = new Array(64).fill(0)
  for (let i = 0; i < d.length; i += 4) { hist[((d[i] >> 6) << 4) | ((d[i + 1] >> 6) << 2) | (d[i + 2] >> 6)]++ }
  const total = d.length / 4
  return hist.map((v) => v / total)
}
export function histogramScore(a, b) {
  if (!a || !b) return 0
  let inter = 0
  for (let i = 0; i < a.length; i++) inter += Math.min(a[i], b[i])
  return Math.round(inter * 100)
}

export const filesToDataURLs = (files) => Promise.all([...files].map((f) => new Promise((res, rej) => {
  const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(f)
})))
