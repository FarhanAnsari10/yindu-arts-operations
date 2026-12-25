// API client for the FastAPI backend (auth, 2FA, models, photos, DINOv2 similarity, Excel import).
const API_BASE = (import.meta.env.VITE_API_BASE || '').replace(/\/+$/, '')
const TOKEN_KEY = 'yindu-auth-token-v1'

let _onUnauthorized = null
export function setUnauthorizedHandler(fn) {
  _onUnauthorized = typeof fn === 'function' ? fn : null
}

export function getAuthToken() {
  try {
    return sessionStorage.getItem(TOKEN_KEY) || ''
  } catch {
    return ''
  }
}

export function setAuthToken(token) {
  try {
    if (token) sessionStorage.setItem(TOKEN_KEY, token)
    else sessionStorage.removeItem(TOKEN_KEY)
  } catch { /* ignore storage restrictions */ }
}

function readCookie(name) {
  try {
    const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`))
    return match ? decodeURIComponent(match[1]) : ''
  } catch {
    return ''
  }
}

function authHeaders(extra = {}) {
  const h = { 'X-Requested-With': 'fetch', ...extra }
  const token = getAuthToken()
  if (token) h.Authorization = `Bearer ${token}`
  const csrf = readCookie('yindu_csrf')
  if (csrf) h['X-CSRF-Token'] = csrf
  return h
}

export function resolveMediaUrl(url) {
  if (!url) return ''
  if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('data:')) return url
  return `${API_BASE}${url.startsWith('/') ? '' : '/'}${url}`
}

async function request(path, opts = {}) {
  const method = String(opts.method || 'GET').toUpperCase()
  const canRetryNetwork = method === 'GET' || path === '/api/rag/search' || path === '/api/search/image'
  const retryDelays = [1500, 2500]
  let res
  for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
    try {
      res = await fetch(`${API_BASE}${path}`, {
        credentials: 'include',
        ...opts,
        headers: authHeaders(opts.headers || {}),
      })
      if (canRetryNetwork && attempt < retryDelays.length && [502, 503, 504].includes(res.status)) {
        await new Promise((r) => setTimeout(r, retryDelays[attempt]))
        continue
      }
      break
    } catch (err) {
      if (err?.name === 'AbortError') throw err
      if (attempt < retryDelays.length && canRetryNetwork) {
        await new Promise((r) => setTimeout(r, retryDelays[attempt]))
        continue
      }
      const msg = String(err?.message || err || '')
      if (/networkerror|failed to fetch|load failed/i.test(msg)) {
        throw new Error('Server is temporarily unreachable or restarting. Please wait a few seconds and try again.')
      }
      throw err
    }
  }
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = { detail: text }
  }
  if (!res.ok) {
    if (
      res.status === 401 &&
      !path.startsWith('/api/auth/login') &&
      !path.startsWith('/api/auth/change-password') &&
      !path.startsWith('/api/auth/2fa/')
    ) {
      setAuthToken('')
      _onUnauthorized?.()
    }
    throw new Error(data?.detail || `Request failed (${res.status})`)
  }
  return data
}

export async function apiLogin(username, password) {
  const data = await request('/api/auth/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  if (data?.access_token) setAuthToken(data.access_token)
  return data
}

export async function apiVerifyLogin2fa(challengeToken, code) {
  const data = await request('/api/auth/login/2fa', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ challenge_token: challengeToken, code }),
  })
  if (data?.access_token) setAuthToken(data.access_token)
  return data
}

export async function apiLogout() {
  try {
    await request('/api/auth/logout', { method: 'POST' })
  } finally {
    setAuthToken('')
  }
}

export async function apiLogoutAll() {
  try {
    await request('/api/auth/logout-all', { method: 'POST' })
  } finally {
    setAuthToken('')
  }
}

export async function apiGetMe() {
  return request('/api/auth/me')
}

export async function apiChangePassword(currentPassword, newPassword) {
  const data = await request('/api/auth/change-password', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ current_password: currentPassword, new_password: newPassword }),
  })
  if (data?.access_token) setAuthToken(data.access_token)
  return data
}

export async function apiSetup2fa() {
  return request('/api/auth/2fa/setup', { method: 'POST' })
}

export async function apiEnable2fa(currentPassword, code) {
  return request('/api/auth/2fa/enable', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ current_password: currentPassword, code }),
  })
}

export async function apiDisable2fa(currentPassword, code) {
  return request('/api/auth/2fa/disable', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ current_password: currentPassword, code }),
  })
}

export async function apiRegenerateBackupCodes(currentPassword, code) {
  return request('/api/auth/2fa/backup-codes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ current_password: currentPassword, code }),
  })
}

export async function apiFetchUsers() {
  return request('/api/users')
}

export async function apiCreateUser(payload) {
  return request('/api/users', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function apiUpdateUser(uid, payload) {
  return request(`/api/users/${encodeURIComponent(uid)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function apiFetchAuditLogs(limit = 100, offset = 0) {
  return request(`/api/audit-logs?limit=${limit}&offset=${offset}`)
}

export async function apiHealth() {
  for (const path of ['/health', '/api/health']) {
    try {
      const data = await request(path)
      if (data && typeof data === 'object' && data.status === 'ok') {
        return { ok: true, data }
      }
    } catch { /* try next */ }
  }
  return { ok: false, error: 'Backend unreachable' }
}

export function normalizeApiModel(m) {
  const photoObjs = Array.isArray(m.photos)
    ? [...m.photos].sort((a, b) => (a.sort_order ?? 0) - (b.sort_order ?? 0) || (a.id ?? 0) - (b.id ?? 0))
    : []
  const thumbs = photoObjs.map((p) => resolveMediaUrl(p.thumb_url || p.url)).filter(Boolean)
  const fulls = photoObjs.map((p) => resolveMediaUrl(p.url || p.thumb_url)).filter(Boolean)
  const embeddedCount = photoObjs.filter((p) => p.embedded).length
  const createdDate = (m.created_at || '').slice(0, 10) || new Date().toISOString().slice(0, 10)
  return {
    id: `api-${m.id}`,
    apiId: m.id,
    modelNo: m.model_no,
    name: m.name || `Model ${m.model_no}`,
    category: m.category || 'Catalogue',
    maker: m.maker || '',
    material: m.material || '',
    cost: Number(m.cost || 0),
    description: m.description || '',
    remarks: m.remarks || '',
    aiMetadata: m.ai_metadata && typeof m.ai_metadata === 'object' ? m.ai_metadata : {},
    photos: fulls.length ? fulls : thumbs.length ? thumbs : ['/yindu-arts-logo.png'],
    fullPhotos: fulls.length ? fulls : thumbs.length ? thumbs : ['/yindu-arts-logo.png'],
    thumbPhotos: thumbs.length ? thumbs : fulls.length ? fulls : ['/yindu-arts-logo.png'],
    photoMeta: photoObjs,
    photoCount: photoObjs.length,
    embeddedCount,
    qrId: m.qr_id,
    qrPayload: m.qr_payload,
    modelDate: (m.model_date || createdDate).slice(0, 10),
    version: m.version ?? 1,
    createdAt: createdDate,
    createdAtFull: m.created_at || '',
    updatedAt: (m.updated_at || m.created_at || '').slice(0, 10),
    updatedAtFull: m.updated_at || m.created_at || '',
    fromBackend: true,
  }
}

export async function apiFetchModelsPage(params = {}) {
  const qs = buildQuery({
    q: params.q,
    category: params.category,
    maker: params.maker,
    date_field: params.dateField,
    from: params.from,
    to: params.to,
    month: params.month,
    year: params.year,
    sort: params.sort,
    include_facets: params.includeFacets ? 'true' : undefined,
    limit: params.limit ?? 48,
    offset: params.offset ?? 0,
  })
  const page = await request(`/api/models${qs}`, params.signal ? { signal: params.signal } : {})
  return {
    items: (page.items || []).map(normalizeApiModel),
    total: page.total || 0,
    limit: page.limit || 48,
    offset: page.offset || 0,
    hasMore: Boolean(page.has_more),
    facets: page.facets || null,
  }
}

export async function apiFetchAllModels(maxItems = 1000) {
  const all = []
  let offset = 0
  const limit = 250
  let total = 0
  while (all.length < maxItems) {
    const page = await request(`/api/models?limit=${limit}&offset=${offset}${offset === 0 ? '&include_facets=true' : ''}`)
    const items = page.items || []
    total = page.total || 0
    all.push(...items.map(normalizeApiModel))
    offset += items.length
    if (!items.length || offset >= total) break
  }
  return all
}

export async function apiCreateModel(fields, files = [], dinov2Vecs = []) {
  const fd = new FormData()
  fd.append('model_no', fields.modelNo)
  fd.append('name', fields.name)
  fd.append('category', fields.category || '')
  fd.append('maker', fields.maker || '')
  fd.append('material', fields.material || '')
  fd.append('cost', String(Number(fields.cost || 0)))
  fd.append('description', fields.description || '')
  fd.append('remarks', fields.remarks || '')
  if (fields.modelDate) fd.append('model_date', fields.modelDate)
  if (fields.backgroundEmbed != null) fd.append('background_embed', String(Boolean(fields.backgroundEmbed)))
  if (fields.aiMetadataJson) fd.append('ai_metadata_json', fields.aiMetadataJson)
  if (fields.qrId) fd.append('qr_id', fields.qrId)
  if (Array.isArray(dinov2Vecs) && dinov2Vecs.length) {
    fd.append('dinov2_vecs_json', JSON.stringify(dinov2Vecs))
  }
  for (const f of files || []) {
    if (f) fd.append('photos', f)
  }
  const res = await request('/api/models', { method: 'POST', body: fd })
  return normalizeApiModel(res.model)
}

/** Download the model catalogue from the backend database as an Excel (.xlsx) workbook. */
export async function apiDownloadModelsExcel({
  q = '',
  category = '',
  maker = '',
  dateField = '',
  from = '',
  to = '',
  year = '',
  month = '',
  includeImages = true,
  filename = 'yindu-model-catalogue.xlsx',
} = {}) {
  const params = new URLSearchParams()
  if (q) params.set('q', q)
  if (category) params.set('category', category)
  if (maker) params.set('maker', maker)
  if (dateField) params.set('date_field', dateField)
  if (from) params.set('from', from)
  if (to) params.set('to', to)
  if (year) params.set('year', String(year))
  if (month) params.set('month', String(month))
  params.set('include_images', String(Boolean(includeImages)))
  const qs = params.toString()
  const res = await fetch(`${API_BASE}/api/models/export${qs ? `?${qs}` : ''}`, {
    credentials: 'include',
    headers: authHeaders(),
  })
  if (!res.ok) {
    let detail = `Export failed (${res.status})`
    try {
      const data = await res.json()
      if (data?.detail) detail = data.detail
    } catch { /* ignore */ }
    throw new Error(detail)
  }
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

export async function apiGetModel(modelNo) {
  const res = await request(`/api/models/${encodeURIComponent(modelNo)}`)
  return normalizeApiModel(res.model)
}

export async function apiUpdateModel(modelNo, fields) {
  const res = await request(`/api/models/${encodeURIComponent(modelNo)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(fields),
  })
  return normalizeApiModel(res.model)
}

export async function apiAddModelPhotos(modelNo, files, dinov2Vecs = [], { backgroundEmbed = false } = {}) {
  const fd = new FormData()
  for (const f of files) fd.append('photos', f)
  if (Array.isArray(dinov2Vecs) && dinov2Vecs.length) {
    fd.append('dinov2_vecs_json', JSON.stringify(dinov2Vecs))
  }
  if (backgroundEmbed) fd.append('background_embed', 'true')
  const res = await request(`/api/models/${encodeURIComponent(modelNo)}/photos`, { method: 'POST', body: fd })
  if (res?.model) return normalizeApiModel(res.model)
  const fresh = await request(`/api/models/${encodeURIComponent(modelNo)}`)
  return normalizeApiModel(fresh.model)
}

export async function apiReplaceModelPhoto(modelNo, photoId, file, dinov2Vec = null) {
  const fd = new FormData()
  fd.append('photo', file)
  if (Array.isArray(dinov2Vec) && dinov2Vec.length) {
    fd.append('dinov2_vec_json', JSON.stringify(dinov2Vec))
  }
  const res = await request(`/api/models/${encodeURIComponent(modelNo)}/photos/${encodeURIComponent(photoId)}`, {
    method: 'PUT',
    body: fd,
  })
  return normalizeApiModel(res.model)
}

export async function apiReorderModelPhotos(modelNo, photoIds) {
  const res = await request(`/api/models/${encodeURIComponent(modelNo)}/photos/reorder`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ photo_ids: photoIds }),
  })
  return normalizeApiModel(res.model)
}

export async function apiGetModelContext(modelNo) {
  const res = await request(`/api/models/${encodeURIComponent(modelNo)}/context`)
  return {
    ...res,
    model: res.model ? normalizeApiModel(res.model) : null,
  }
}

export async function apiDeleteModel(modelNo) {
  return request(`/api/models/${encodeURIComponent(modelNo)}`, { method: 'DELETE' })
}

export async function apiDeleteModelPhoto(modelNo, photoId) {
  const res = await request(`/api/models/${encodeURIComponent(modelNo)}/photos/${encodeURIComponent(photoId)}`, {
    method: 'DELETE',
  })
  return normalizeApiModel(res.model)
}

export async function apiGetByQr(qrOrModel) {
  const res = await request(`/api/qr/${encodeURIComponent(qrOrModel)}`)
  return normalizeApiModel(res.model)
}

export async function apiIndexPhotos(force = false) {
  return request('/api/photos/index', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ force }),
  })
}

export async function apiImportCatalogueExcel(file, category = '', requirePhotos = true) {
  const fd = new FormData()
  fd.append('file', file)
  if (category) fd.append('category', category)
  fd.append('require_photos', String(Boolean(requirePhotos)))
  return request('/api/catalogue/import-excel', { method: 'POST', body: fd })
}

export function normalizeApiExcelRecord(r) {
  return {
    id: `xr-api-${r.id}`,
    apiId: r.id,
    batchId: r.batch_id || '',
    sourceFile: r.source_file || '',
    sheet: r.sheet || 'Sheet1',
    row: r.excel_row || 0,
    modelNo: r.model_no || '',
    designName: r.design_name || '',
    category: r.category || '',
    maker: r.maker || '',
    material: r.material || '',
    customer: r.customer || '',
    qty: r.qty ?? '',
    status: r.status || '',
    orderDate: r.order_date || null,
    dispatchDate: r.dispatch_date || null,
    remarks: r.remarks || '',
    dates: r.dates && typeof r.dates === 'object' ? r.dates : {},
    raw: r.payload && typeof r.payload === 'object' ? r.payload : {},
    createdAt: r.created_at || '',
    fromBackend: true,
  }
}

function buildQuery(params = {}) {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null && v !== '') sp.set(k, String(v))
  }
  const qs = sp.toString()
  return qs ? `?${qs}` : ''
}

export async function apiImportExcelFile(file, { skipDuplicates = true, includeRecords = false, batchId = '' } = {}) {
  const fd = new FormData()
  fd.append('file', file)
  const qs = buildQuery({
    skip_duplicates: skipDuplicates,
    include_records: includeRecords,
    batch_id: batchId,
  })
  return request(`/api/excel/import${qs}`, { method: 'POST', body: fd })
}

export async function apiImportExcelBulk({ sourceFile, batchId = '', skipDuplicates = true, records }) {
  return request('/api/excel/records/bulk', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      source_file: sourceFile,
      batch_id: batchId,
      skip_duplicates: skipDuplicates,
      records,
    }),
  })
}

export async function apiFetchExcelRecords(params = {}) {
  const qs = buildQuery({
    q: params.q,
    model_no: params.modelNo,
    source_file: params.sourceFile,
    sheet: params.sheet,
    customer: params.customer,
    status: params.status,
    category: params.category,
    batch_id: params.batchId,
    field: params.field || 'order_date',
    from: params.from,
    to: params.to,
    exact: params.exact ? 'true' : undefined,
    include_facets: params.includeFacets === false ? 'false' : 'true',
    limit: params.limit || 25,
    offset: params.offset || 0,
  })
  const res = await request(`/api/excel/records${qs}`)
  return {
    ...res,
    items: (res.items || []).map(normalizeApiExcelRecord),
  }
}

export async function apiFetchExcelBatches() {
  return request('/api/excel/batches')
}

export async function apiDeleteExcelBatch(batchId) {
  return request(`/api/excel/batches/${encodeURIComponent(batchId)}`, { method: 'DELETE' })
}

export async function apiDeleteExcelRecord(recordId) {
  return request(`/api/excel/records/${encodeURIComponent(recordId)}`, { method: 'DELETE' })
}

export async function apiUpdateExcelRecord(recordId, payload) {
  return request(`/api/excel/records/${encodeURIComponent(recordId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function apiDownloadSimilarityExcel(items, filename = 'yindu-similarity-results.xlsx') {
  const res = await fetch(`${API_BASE}/api/excel/export-similarity`, {
    method: 'POST',
    credentials: 'include',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    body: JSON.stringify({ items }),
  })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(text || `Export failed (${res.status})`)
  }
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

async function downloadAuthenticatedFile(path, fallbackFilename) {
  const res = await fetch(`${API_BASE}${path}`, { credentials: 'include', headers: authHeaders() })
  if (!res.ok) {
    const text = await res.text()
    throw new Error(text || `Download failed (${res.status})`)
  }
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = fallbackFilename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

export async function apiDownloadExcelExport(params = {}, filename = 'yindu-excel-records.xlsx') {
  const qs = buildQuery({
    q: params.q,
    model_no: params.modelNo,
    source_file: params.sourceFile,
    sheet: params.sheet,
    customer: params.customer,
    status: params.status,
    category: params.category,
    batch_id: params.batchId,
    field: params.field || 'order_date',
    from: params.from,
    to: params.to,
    exact: params.exact ? 'true' : undefined,
  })
  return downloadAuthenticatedFile(`/api/excel/export${qs}`, filename)
}

export async function apiSearchImage({
  file,
  imageUrl,
  topK = 12,
  sameThreshold = 0.9,
  excludeModelNo = '',
  excludePhotoId = null,
  excludeQueryImage = false,
}) {
  let blob = file
  if (!blob && imageUrl) {
    const isLocalApi = imageUrl.startsWith('/') || (API_BASE && imageUrl.startsWith(API_BASE))
    const r = await fetch(imageUrl, isLocalApi ? { credentials: 'include', headers: authHeaders() } : {})
    if (!r.ok) throw new Error('Could not read selected model photo for search')
    blob = await r.blob()
  }
  if (!blob) throw new Error('No query image provided')

  const fd = new FormData()
  fd.append('file', blob, blob.name || 'query.jpg')
  fd.append('top_k', String(topK))
  fd.append('same_threshold', String(sameThreshold))
  fd.append('group_by_model', 'true')
  fd.append('exclude_query_image', String(Boolean(excludeQueryImage)))
  if (excludeModelNo) fd.append('exclude_model_no', excludeModelNo)
  if (excludePhotoId != null) fd.append('exclude_photo_id', String(excludePhotoId))

  return request('/api/search/image', { method: 'POST', body: fd })
}

export async function apiRagStatus() {
  return request('/api/rag/status')
}

export async function apiExtractImageMetadata({ file, imageUrl, provider = 'auto' }) {
  let blob = file
  if (!blob && imageUrl) {
    const isLocalApi = imageUrl.startsWith('/') || (API_BASE && imageUrl.startsWith(API_BASE))
    const r = await fetch(imageUrl, isLocalApi ? { credentials: 'include', headers: authHeaders() } : {})
    if (!r.ok) throw new Error('Could not read selected image')
    blob = await r.blob()
  }
  if (!blob) throw new Error('Select or upload a photo first')
  const fd = new FormData()
  fd.append('file', blob, blob.name || 'model.jpg')
  fd.append('provider', provider)
  return request('/api/ai/extract-metadata', { method: 'POST', body: fd })
}

export async function apiRagIndex({ modelNo = '', vectorStore = '', extractMetadata = false, llmProvider = '' } = {}) {
  return request('/api/rag/index', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model_no: modelNo || undefined,
      vector_store: vectorStore || undefined,
      extract_metadata: extractMetadata,
      llm_provider: llmProvider || undefined,
    }),
  })
}

export async function apiRagStartIndexJob({
  vectorStore = 'chroma',
  extractMetadata = true,
  llmProvider = '',
  onlyMissingMetadata = true,
  reindexDinov2 = true,
} = {}) {
  return request('/api/rag/index-job', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      vector_store: vectorStore,
      extract_metadata: extractMetadata,
      llm_provider: llmProvider || undefined,
      only_missing_metadata: onlyMissingMetadata,
      reindex_dinov2: reindexDinov2,
    }),
  })
}

export async function apiRagIndexJobStatus() {
  return request('/api/rag/index-job')
}

export async function apiRagStopIndexJob() {
  return request('/api/rag/index-job', { method: 'DELETE' })
}

export async function apiRagMissingDinov2(limit = 50) {
  return request(`/api/rag/missing-dinov2?limit=${encodeURIComponent(limit)}`)
}

export async function apiRagUpsertDinov2(items) {
  return request('/api/rag/upsert-dinov2', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items }),
  })
}

const _imageBlobCache = new Map()

export async function fetchImageBlobCached(imageUrl) {
  if (_imageBlobCache.has(imageUrl)) return _imageBlobCache.get(imageUrl)
  const isLocalApi = imageUrl.startsWith('/') || (API_BASE && imageUrl.startsWith(API_BASE))
  const r = await fetch(imageUrl, isLocalApi ? { credentials: 'include', headers: authHeaders() } : {})
  if (!r.ok) throw new Error('Could not read selected model photo for search')
  const blob = await r.blob()
  if (_imageBlobCache.size >= 24) {
    const firstKey = _imageBlobCache.keys().next().value
    _imageBlobCache.delete(firstKey)
  }
  _imageBlobCache.set(imageUrl, blob)
  return blob
}

export async function apiRagSearch({
  file,
  imageUrl,
  query = '',
  vectorStore = 'chroma',
  mode = 'hybrid',
  preset = 'balanced',
  llmProvider = 'auto',
  category = '',
  maker = '',
  minCost = '',
  maxCost = '',
  minScore = 0,
  crop = null,
  smartQuery = true,
  rerank = false,
  sourceModelNo = '',
  topK = 12,
  excludeModelNo = '',
  excludePhotoId = null,
  excludeQueryImage = false,
  dinov2Vecs = null,
}) {
  let blob = file
  if (!blob && imageUrl) {
    blob = await fetchImageBlobCached(imageUrl)
  }
  const fd = new FormData()
  if (blob) fd.append('file', blob, blob.name || 'query.jpg')
  if (query) fd.append('query', query)
  fd.append('vector_store', vectorStore)
  fd.append('mode', mode)
  fd.append('preset', preset)
  fd.append('llm_provider', llmProvider)
  if (category) fd.append('category', category)
  if (maker) fd.append('maker', maker)
  if (minCost !== '' && minCost != null) fd.append('min_cost', String(minCost))
  if (maxCost !== '' && maxCost != null) fd.append('max_cost', String(maxCost))
  fd.append('min_score', String(minScore || 0))
  if (crop && Array.isArray(crop) && crop.length === 4) fd.append('crop', JSON.stringify(crop))
  fd.append('smart_query', String(Boolean(smartQuery)))
  fd.append('rerank', String(Boolean(rerank)))
  if (sourceModelNo) fd.append('source_model_no', sourceModelNo)
  fd.append('top_k', String(topK))
  fd.append('exclude_query_image', String(Boolean(excludeQueryImage)))
  if (excludeModelNo) fd.append('exclude_model_no', excludeModelNo)
  if (excludePhotoId != null) fd.append('exclude_photo_id', String(excludePhotoId))
  if (Array.isArray(dinov2Vecs) && dinov2Vecs.length) {
    fd.append('dinov2_vecs_json', JSON.stringify(dinov2Vecs))
  }

  const res = await request('/api/rag/search', { method: 'POST', body: fd })
  return {
    ...res,
    results: (res.results || []).map((item) => ({
      ...item,
      matched_photo_url: item.matched_photo_url ? resolveMediaUrl(item.matched_photo_url) : '',
      model: normalizeApiModel(item.model),
    })),
  }
}

// ---------------------------------------------------------------------------
// Costings API
// ---------------------------------------------------------------------------

export async function apiFetchCostings(params = {}) {
  const qs = buildQuery({
    model_no: params.modelNo,
    order_code: params.orderCode,
    status: params.status,
    method: params.method,
    q: params.q,
    from: params.from,
    to: params.to,
    limit: params.limit || 200,
    offset: params.offset || 0,
  })
  return request(`/api/costings${qs}`)
}

export async function apiCreateCosting(payload) {
  return request('/api/costings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function apiUpdateCosting(id, payload) {
  return request(`/api/costings/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function apiDeleteCosting(id) {
  return request(`/api/costings/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

// ---------------------------------------------------------------------------
// Materials, Model BOMs, Allocations & Movement History API
// ---------------------------------------------------------------------------

export async function apiFetchMaterials(q = '') {
  return request(`/api/materials${buildQuery({ q })}`)
}

export async function apiCreateMaterial(payload) {
  return request('/api/materials', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function apiUpdateMaterial(id, payload) {
  return request(`/api/materials/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function apiGetModelMaterials(modelNo) {
  return request(`/api/models/${encodeURIComponent(modelNo)}/materials`)
}

export async function apiSaveModelMaterials(modelNo, items) {
  return request(`/api/models/${encodeURIComponent(modelNo)}/materials`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items }),
  })
}

export async function apiFetchAllocations(params = {}) {
  const qs = buildQuery({
    status: params.status,
    model_no: params.modelNo,
    mine: params.mine ? 'true' : undefined,
  })
  return request(`/api/allocations${qs}`)
}

export async function apiCreateAllocation(payload) {
  return request('/api/allocations', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function apiDecideAllocation(id, payload) {
  return request(`/api/allocations/${encodeURIComponent(id)}/decide`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function apiFetchMaterialMovements(params = {}) {
  const qs = buildQuery({
    material_id: params.materialId,
    model_no: params.modelNo,
    limit: params.limit || 150,
  })
  return request(`/api/material-movements${qs}`)
}

// ---------------------------------------------------------------------------
// Orders & Dispatches API
// ---------------------------------------------------------------------------

export async function apiFetchOrders(params = {}) {
  const qs = buildQuery({
    q: params.q,
    model_no: params.modelNo,
    from: params.from,
    to: params.to,
    date_field: params.dateField,
  })
  return request(`/api/orders${qs}`)
}

export async function apiCreateOrder(payload) {
  return request('/api/orders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function apiUpdateOrder(orderRef, payload) {
  return request(`/api/orders/${encodeURIComponent(orderRef)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function apiDeleteOrder(orderRef) {
  return request(`/api/orders/${encodeURIComponent(orderRef)}`, { method: 'DELETE' })
}

export async function apiCreateDispatch(payload) {
  return request('/api/dispatches', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

// ---------------------------------------------------------------------------
// Monthly Order Status Excel Manager API
// ---------------------------------------------------------------------------

export async function apiFetchMonthlySheets(params = {}) {
  const qs = buildQuery({ year: params.year, month: params.month })
  return request(`/api/monthly-sheets${qs}`)
}

export async function apiCreateMonthlySheet(payload) {
  return request('/api/monthly-sheets', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function apiUpdateMonthlySheet(sheetId, payload) {
  return request(`/api/monthly-sheets/${encodeURIComponent(sheetId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function apiDeleteMonthlySheet(sheetId) {
  return request(`/api/monthly-sheets/${encodeURIComponent(sheetId)}`, { method: 'DELETE' })
}

export async function apiFetchMonthlySheetRows(sheetId, params = {}) {
  const qs = buildQuery({
    q: params.q,
    model_no: params.modelNo,
    day: params.day,
    date_field: params.dateField,
    from: params.from,
    to: params.to,
    sort_by: params.sortBy,
    sort_dir: params.sortDir,
    limit: params.limit || 500,
    offset: params.offset || 0,
  })
  const res = await request(`/api/monthly-sheets/${encodeURIComponent(sheetId)}/rows${qs}`)
  return {
    ...res,
    items: (res.items || []).map((row) => ({
      ...row,
      image_url: row.image_url ? resolveMediaUrl(row.image_url) : '',
    })),
  }
}

export async function apiCreateMonthlyRow(sheetId, payload) {
  const res = await request(`/api/monthly-sheets/${encodeURIComponent(sheetId)}/rows`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (res?.row?.image_url) res.row.image_url = resolveMediaUrl(res.row.image_url)
  return res
}

export async function apiUpdateMonthlyRow(sheetId, rowId, payload) {
  const res = await request(`/api/monthly-sheets/${encodeURIComponent(sheetId)}/rows/${encodeURIComponent(rowId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (res?.row?.image_url) res.row.image_url = resolveMediaUrl(res.row.image_url)
  return res
}

export async function apiDeleteMonthlyRow(sheetId, rowId) {
  return request(`/api/monthly-sheets/${encodeURIComponent(sheetId)}/rows/${encodeURIComponent(rowId)}`, {
    method: 'DELETE',
  })
}

export async function apiImportMonthlySheet(sheetId, file) {
  const fd = new FormData()
  fd.append('file', file)
  return request(`/api/monthly-sheets/${encodeURIComponent(sheetId)}/import`, { method: 'POST', body: fd })
}

export async function apiDownloadMonthlySheetExport(sheetId, filename = 'monthly-order-status.xlsx', includeImages = true) {
  return downloadAuthenticatedFile(
    `/api/monthly-sheets/${encodeURIComponent(sheetId)}/export?include_images=${includeImages ? 'true' : 'false'}`,
    filename,
  )
}

export async function apiEnsureYearFolders(year) {
  return request('/api/monthly-sheets/ensure-year', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ year: Number(year) }),
  })
}

export async function apiDeleteMonthlyColumn(sheetId, colKey) {
  return request(`/api/monthly-sheets/${encodeURIComponent(sheetId)}/columns/${encodeURIComponent(colKey)}`, {
    method: 'DELETE',
  })
}

export async function apiFetchSentEntries(sheetId, rowId) {
  return request(`/api/monthly-sheets/${encodeURIComponent(sheetId)}/rows/${encodeURIComponent(rowId)}/sent-entries`)
}

export async function apiCreateSentEntry(sheetId, rowId, payload) {
  const res = await request(`/api/monthly-sheets/${encodeURIComponent(sheetId)}/rows/${encodeURIComponent(rowId)}/sent-entries`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (res?.row?.image_url) res.row.image_url = resolveMediaUrl(res.row.image_url)
  return res
}

export async function apiUpdateSentEntry(sheetId, rowId, entryId, payload) {
  const res = await request(`/api/monthly-sheets/${encodeURIComponent(sheetId)}/rows/${encodeURIComponent(rowId)}/sent-entries/${encodeURIComponent(entryId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (res?.row?.image_url) res.row.image_url = resolveMediaUrl(res.row.image_url)
  return res
}

export async function apiDeleteSentEntry(sheetId, rowId, entryId) {
  const res = await request(`/api/monthly-sheets/${encodeURIComponent(sheetId)}/rows/${encodeURIComponent(rowId)}/sent-entries/${encodeURIComponent(entryId)}`, {
    method: 'DELETE',
  })
  if (res?.row?.image_url) res.row.image_url = resolveMediaUrl(res.row.image_url)
  return res
}

export async function apiFetchMonthlyTree(year = '') {
  return request(`/api/monthly-sheets/tree${buildQuery({ year })}`)
}

export async function apiEnsureDailySheet(date, title = '', inheritColumns = true) {
  return request('/api/monthly-sheets/ensure-daily', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date, title, inherit_columns: inheritColumns }),
  })
}

export async function apiCreateDailyUnderMonth(sheetId, payload) {
  return request(`/api/monthly-sheets/${encodeURIComponent(sheetId)}/daily`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function apiFetchMonthlyOverview(sheetId) {
  return request(`/api/monthly-sheets/${encodeURIComponent(sheetId)}/overview`)
}

export async function apiSearchMonthlyAll(params = {}) {
  const qs = buildQuery({
    q: params.q,
    model_no: params.modelNo,
    year: params.year,
    month: params.month,
    day: params.day,
    record_type: params.recordType,
    date_field: params.dateField,
    from: params.from,
    to: params.to,
    limit: params.limit || 100,
    offset: params.offset || 0,
  })
  const res = await request(`/api/monthly-sheets/search${qs}`)
  return {
    ...res,
    items: (res.items || []).map((row) => ({
      ...row,
      image_url: row.image_url ? resolveMediaUrl(row.image_url) : '',
    })),
  }
}

export async function apiBulkDeleteMonthlyRows(sheetId, rowIds) {
  return request(`/api/monthly-sheets/${encodeURIComponent(sheetId)}/rows/bulk-delete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ row_ids: rowIds }),
  })
}

// ---------------------------------------------------------------------------
// Work Categories (Hierarchical Embroidery & Costing Categories)
// ---------------------------------------------------------------------------

export async function apiFetchWorkCategories(includeInactive = false) {
  return request(`/api/work-categories${buildQuery({ include_inactive: includeInactive ? 'true' : undefined })}`)
}

export async function apiCreateWorkCategory(payload) {
  return request('/api/work-categories', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function apiUpdateWorkCategory(id, payload) {
  return request(`/api/work-categories/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function apiDeleteWorkCategory(id, hard = false) {
  return request(`/api/work-categories/${encodeURIComponent(id)}${buildQuery({ hard: hard ? 'true' : undefined })}`, {
    method: 'DELETE',
  })
}

export async function apiGetModelWorkCategories(modelNo) {
  return request(`/api/models/${encodeURIComponent(modelNo)}/work-categories`)
}

export async function apiSaveModelWorkCategories(modelNo, items, syncToModel = false) {
  return request(`/api/models/${encodeURIComponent(modelNo)}/work-categories`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items, sync_to_model: syncToModel }),
  })
}

export async function apiFetchModelHistory(modelNo, limit = 50) {
  return request(`/api/models/${encodeURIComponent(modelNo)}/history?limit=${limit}`)
}

export async function apiPhotoEmbedStatus() {
  return request('/api/photos/embed-status')
}

export async function apiTriggerEmbedMissing(limit = 500) {
  return request(`/api/photos/embed-missing?limit=${limit}`, { method: 'POST' })
}

// ---------------------------------------------------------------------------
// Custom Fields Config (Sample Dispatched & Pricing Management)
// ---------------------------------------------------------------------------

export async function apiGetCustomFields(moduleKey) {
  return request(`/api/custom-fields/${encodeURIComponent(moduleKey)}`)
}

export async function apiSaveCustomFields(moduleKey, columns) {
  return request(`/api/custom-fields/${encodeURIComponent(moduleKey)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ columns }),
  })
}

// ---------------------------------------------------------------------------
// Sample Dispatched Details API
// ---------------------------------------------------------------------------

export async function apiFetchSamples(params = {}) {
  const qs = buildQuery({
    q: params.q,
    model_no: params.modelNo,
    factory_name: params.factoryName,
    from: params.from,
    to: params.to,
    limit: params.limit || 500,
    offset: params.offset || 0,
  })
  const res = await request(`/api/sample-dispatches${qs}`)
  return {
    ...res,
    items: (res.items || []).map((s) => ({
      ...s,
      model_image_url: s.model_image_url ? resolveMediaUrl(s.model_image_url) : '',
      sent_sample_image_url: s.sent_sample_image_url ? resolveMediaUrl(s.sent_sample_image_url) : '',
    })),
  }
}

export async function apiCreateSample(payload) {
  const res = await request('/api/sample-dispatches', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (res?.sample) {
    res.sample.model_image_url = resolveMediaUrl(res.sample.model_image_url)
    res.sample.sent_sample_image_url = resolveMediaUrl(res.sample.sent_sample_image_url)
  }
  return res
}

export async function apiUpdateSample(id, payload) {
  const res = await request(`/api/sample-dispatches/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (res?.sample) {
    res.sample.model_image_url = resolveMediaUrl(res.sample.model_image_url)
    res.sample.sent_sample_image_url = resolveMediaUrl(res.sample.sent_sample_image_url)
  }
  return res
}

export async function apiUploadSampleImage(id, file) {
  const fd = new FormData()
  fd.append('file', file)
  const res = await request(`/api/sample-dispatches/${encodeURIComponent(id)}/image`, {
    method: 'POST',
    body: fd,
  })
  if (res?.sample) {
    res.sample.model_image_url = resolveMediaUrl(res.sample.model_image_url)
    res.sample.sent_sample_image_url = resolveMediaUrl(res.sample.sent_sample_image_url)
  }
  return res
}

export async function apiDeleteSample(id) {
  return request(`/api/sample-dispatches/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

// ---------------------------------------------------------------------------
// Order Tracing & Follow-Ups API
// ---------------------------------------------------------------------------

export async function apiFetchOrderTracing(params = {}) {
  const qs = buildQuery({
    q: params.q,
    model_no: params.modelNo,
    order_code: params.orderCode,
    factory_name: params.factoryName,
    customer: params.customer,
    employee: params.employee,
    status: params.status,
    from: params.from,
    to: params.to,
  })
  const res = await request(`/api/order-tracing${qs}`)
  return {
    ...res,
    items: (res.items || []).map((o) => ({
      ...o,
      model_image_url: o.model_image_url ? resolveMediaUrl(o.model_image_url) : '',
    })),
  }
}

export async function apiCreateFollowUp(orderRef, payload) {
  return request(`/api/orders/${encodeURIComponent(orderRef)}/follow-ups`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function apiUpdateFollowUp(id, payload) {
  return request(`/api/follow-ups/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function apiDeleteFollowUp(id) {
  return request(`/api/follow-ups/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

// ---------------------------------------------------------------------------
// Pricing Management API
// ---------------------------------------------------------------------------

export async function apiFetchPricing(params = {}) {
  const qs = buildQuery({
    q: params.q,
    model_no: params.modelNo,
    factory_name: params.factoryName,
    work_type: params.workType,
    unit: params.unit,
    from: params.from,
    to: params.to,
  })
  const res = await request(`/api/pricing${qs}`)
  return {
    ...res,
    items: (res.items || []).map((p) => ({
      ...p,
      product_image_url: p.product_image_url ? resolveMediaUrl(p.product_image_url) : '',
    })),
  }
}

export async function apiCreatePricing(payload) {
  const res = await request('/api/pricing', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (res?.pricing?.product_image_url) res.pricing.product_image_url = resolveMediaUrl(res.pricing.product_image_url)
  return res
}

export async function apiUpdatePricing(id, payload) {
  const res = await request(`/api/pricing/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (res?.pricing?.product_image_url) res.pricing.product_image_url = resolveMediaUrl(res.pricing.product_image_url)
  return res
}

export async function apiDeletePricing(id) {
  return request(`/api/pricing/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

// ---------------------------------------------------------------------------
// Model Costing Papers API (embedded in Add Model / Edit Model)
// ---------------------------------------------------------------------------

export async function apiFetchCostingPapers(modelNo) {
  const res = await request(`/api/models/${encodeURIComponent(modelNo)}/costing-papers`)
  return {
    ...res,
    items: (res.items || []).map((cp) => ({
      ...cp,
      pages: (cp.pages || []).map((p) => ({ ...p, url: resolveMediaUrl(p.url) })),
      version_history: (cp.version_history || []).map((v) => ({
        ...v,
        pages: (v.pages || []).map((p) => ({ ...p, url: resolveMediaUrl(p.url) })),
      })),
    })),
  }
}

export async function apiUploadCostingPaper(modelNo, { title = '', notes = '', files = [] }) {
  const fd = new FormData()
  if (title) fd.append('title', title)
  if (notes) fd.append('notes', notes)
  for (const f of files) fd.append('files', f)
  return request(`/api/models/${encodeURIComponent(modelNo)}/costing-papers`, {
    method: 'POST',
    body: fd,
  })
}

export async function apiAddCostingPaperPages(paperId, files = []) {
  const fd = new FormData()
  for (const f of files) fd.append('files', f)
  return request(`/api/costing-papers/${encodeURIComponent(paperId)}/pages`, {
    method: 'POST',
    body: fd,
  })
}

export async function apiReplaceCostingPaper(paperId, { title = '', notes = '', files = [] }) {
  const fd = new FormData()
  if (title) fd.append('title', title)
  if (notes) fd.append('notes', notes)
  for (const f of files) fd.append('files', f)
  return request(`/api/costing-papers/${encodeURIComponent(paperId)}`, {
    method: 'PUT',
    body: fd,
  })
}

export async function apiUpdateCostingPaperMeta(paperId, payload) {
  return request(`/api/costing-papers/${encodeURIComponent(paperId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function apiDeleteCostingPaper(paperId) {
  return request(`/api/costing-papers/${encodeURIComponent(paperId)}`, { method: 'DELETE' })
}

// ---------------------------------------------------------------------------
// Image-Embedded Excel Export Downloads
// ---------------------------------------------------------------------------

export async function apiDownloadSamplesExport(params = {}, filename = 'yindu-sample-dispatched.xlsx') {
  const qs = buildQuery({
    q: params.q,
    model_no: params.modelNo,
    factory_name: params.factoryName,
    from: params.from,
    to: params.to,
    include_images: params.includeImages === false ? 'false' : 'true',
  })
  return downloadAuthenticatedFile(`/api/sample-dispatches/export${qs}`, filename)
}

export async function apiDownloadPricingExport(params = {}, filename = 'yindu-pricing-management.xlsx') {
  const qs = buildQuery({
    q: params.q,
    model_no: params.modelNo,
    factory_name: params.factoryName,
    work_type: params.workType,
    unit: params.unit && params.unit !== 'All' ? params.unit : undefined,
    from: params.from,
    to: params.to,
    include_images: params.includeImages === false ? 'false' : 'true',
  })
  return downloadAuthenticatedFile(`/api/pricing/export${qs}`, filename)
}

export async function apiDownloadOrdersExport(params = {}, filename = 'yindu-orders.xlsx') {
  const qs = buildQuery({
    q: params.q,
    model_no: params.modelNo,
    status: params.status && params.status !== 'All' ? params.status : undefined,
    include_images: params.includeImages === false ? 'false' : 'true',
  })
  return downloadAuthenticatedFile(`/api/orders/export${qs}`, filename)
}

export async function apiDownloadDispatchesExport(params = {}, filename = 'yindu-dispatches.xlsx') {
  const qs = buildQuery({
    order_code: params.orderCode && params.orderCode !== 'All' ? params.orderCode : undefined,
    include_images: params.includeImages === false ? 'false' : 'true',
  })
  return downloadAuthenticatedFile(`/api/dispatches/export${qs}`, filename)
}

export async function apiDownloadOrderTracingExport(params = {}, filename = 'yindu-order-tracing.xlsx') {
  const qs = buildQuery({
    q: params.q,
    model_no: params.modelNo,
    order_code: params.orderCode,
    factory_name: params.factoryName,
    customer: params.customer,
    employee: params.employee,
    status: params.status && params.status !== 'All' ? params.status : undefined,
    from: params.from,
    to: params.to,
    include_images: params.includeImages === false ? 'false' : 'true',
  })
  return downloadAuthenticatedFile(`/api/order-tracing/export${qs}`, filename)
}

export async function apiDownloadCostingsExport(params = {}, filename = 'yindu-costing-history.xlsx') {
  const qs = buildQuery({
    q: params.q,
    model_no: params.modelNo,
    status: params.status && params.status !== 'All' ? params.status : undefined,
    method: params.method && params.method !== 'All' ? params.method : undefined,
    from: params.from,
    to: params.to,
    include_images: params.includeImages === false ? 'false' : 'true',
  })
  return downloadAuthenticatedFile(`/api/costings/export${qs}`, filename)
}

export async function apiDownloadAllocationsExport(filename = 'yindu-allocations.xlsx') {
  return downloadAuthenticatedFile('/api/allocations/export', filename)
}

// ---------------------------------------------------------------------------
// Recently Deleted / Recycle Bin API
// ---------------------------------------------------------------------------

export async function apiFetchRecycleBin(params = {}) {
  const qs = buildQuery({
    q: params.q,
    section: params.section,
    item_type: params.itemType,
    year: params.year,
    month: params.month,
    status: params.status || 'deleted',
    limit: params.limit || 200,
    offset: params.offset || 0,
  })
  const res = await request(`/api/recycle-bin${qs}`)
  return {
    ...res,
    items: (res.items || []).map((it) => ({
      ...it,
      image_preview_url: it.image_preview_url ? resolveMediaUrl(it.image_preview_url) : '',
    })),
  }
}

export async function apiRestoreRecycleBinItem(id) {
  return request(`/api/recycle-bin/${encodeURIComponent(id)}/restore`, { method: 'POST' })
}

export async function apiRestoreAllRecycleBin(ids = null) {
  return request('/api/recycle-bin/restore-all', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(ids && ids.length ? { ids } : {}),
  })
}

export async function apiDeletePermanentRecycleBinItem(id) {
  return request(`/api/recycle-bin/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function apiBulkDeletePermanentRecycleBin(ids) {
  return request('/api/recycle-bin/bulk-delete-permanent', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ids }),
  })
}

export async function apiEmptyRecycleBin() {
  return request('/api/recycle-bin/empty?confirm=true', { method: 'DELETE' })
}

// ---------------------------------------------------------------------------
// Historical Remarks API
// ---------------------------------------------------------------------------

export async function apiFetchRemarks(params = {}) {
  const qs = buildQuery({
    entity_type: params.entityType,
    entity_id: params.entityId,
    remark_type: params.remarkType,
    q: params.q,
    limit: params.limit || 200,
    offset: params.offset || 0,
  })
  return request(`/api/remarks${qs}`)
}

export async function apiFetchRemarksBatch(entityType, entityIds) {
  if (!entityIds || !entityIds.length) return { counts: {}, latest: {} }
  const qs = buildQuery({
    entity_type: entityType,
    entity_ids: entityIds.join(','),
  })
  return request(`/api/remarks/batch${qs}`)
}

export async function apiCreateRemark(payload) {
  return request('/api/remarks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function apiUpdateRemark(id, payload) {
  return request(`/api/remarks/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
}

export async function apiDeleteRemark(id) {
  return request(`/api/remarks/${encodeURIComponent(id)}`, { method: 'DELETE' })
}
