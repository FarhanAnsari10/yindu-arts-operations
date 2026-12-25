import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  apiAddModelPhotos,
  apiChangePassword,
  apiCreateAllocation,
  apiCreateCosting,
  apiCreateDispatch,
  apiCreateMaterial,
  apiCreateModel,
  apiCreateOrder,
  apiCreateUser,
  apiDecideAllocation,
  apiDeleteCosting,
  apiDeleteExcelBatch,
  apiDeleteModel,
  apiDeleteModelPhoto,
  apiDeleteOrder,
  apiDisable2fa,
  apiDownloadModelsExcel,
  apiEnable2fa,
  apiFetchAllocations,
  apiFetchCostings,
  apiFetchExcelBatches,
  apiFetchExcelRecords,
  apiFetchMaterialMovements,
  apiFetchMaterials,
  apiFetchModelsPage,
  apiFetchOrders,
  apiFetchUsers,
  apiGetMe,
  apiHealth,
  apiImportExcelBulk,
  apiLogin,
  apiLogout,
  apiLogoutAll,
  apiRegenerateBackupCodes,
  apiReorderModelPhotos,
  apiReplaceModelPhoto,
  apiSetup2fa,
  apiUpdateCosting,
  apiUpdateMaterial,
  apiUpdateModel,
  apiUpdateOrder,
  apiUpdateUser,
  apiVerifyLogin2fa,
  setAuthToken,
  setUnauthorizedHandler,
} from './api.js'
import { exportModelsToExcel } from './excel.js'
import { embedQueryDinov2Views, filesToDataURLs } from './clip.js'
import { makeQrId, nextModelNo, seedDB } from './seed.js'

const KEY = 'yindu-arts-erp-v1'
const Ctx = createContext(null)
export const useStore = () => useContext(Ctx)

export const uid = (p = 'id') => `${p}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`
export const nowISO = () => new Date().toISOString()
export const todayISO = () => new Date().toISOString().slice(0, 10)

export const fmtDate = (iso) => {
  if (!iso) return '—'
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00` : iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' })
}
export const fmtDateTime = (iso) => {
  if (!iso) return '—'
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })
}
export const fmtINR = (n) => `₹${Number(n || 0).toLocaleString('en-IN')}`

// Role permissions (enforced in UI now; must be re-enforced in FastAPI backend — see docs/BACKEND.md)
export const PERMISSIONS = {
  owner: [
    'catalogue:write', 'catalogue:delete', 'orders:write', 'orders:followup', 'dispatch:write',
    'samples:write', 'pricing:read', 'pricing:write', 'costing_papers:read', 'costing_papers:write',
    'excel:import', 'allocations:approve', 'recycle_bin:read', 'recycle_bin:restore', 'recycle_bin:delete_permanent',
    'users:manage', 'settings:manage', 'reports:export',
  ],
  admin: [
    'catalogue:write', 'orders:write', 'orders:followup', 'dispatch:write',
    'samples:write', 'pricing:read', 'pricing:write', 'costing_papers:read', 'costing_papers:write',
    'excel:import', 'recycle_bin:read', 'recycle_bin:restore', 'reports:export',
  ],
  sample_head: ['catalogue:write', 'samples:write', 'orders:followup', 'costing_papers:read'],
  order_manager: ['catalogue:write', 'orders:write', 'orders:followup', 'costing_papers:read', 'reports:export'],
  accounts_head: ['pricing:read', 'pricing:write', 'costing_papers:read', 'costing_papers:write', 'reports:export'],
  client_dispatch: ['dispatch:write', 'orders:followup'],
  employee: ['catalogue:write', 'costing_papers:read'],
}
export const ROLE_LABELS = {
  owner: 'Owner & Admin',
  admin: 'Admin',
  sample_head: 'Sample Dept Head',
  order_manager: 'Order Management',
  accounts_head: 'Accounts Head',
  client_dispatch: 'Client Dispatch',
  employee: 'Employee',
}
export const can = (user, perm) =>
  !!user && ((Array.isArray(user.permissions) ? user.permissions : PERMISSIONS[user.role]) || []).includes(perm)

export const ORDER_UNITS = ['pcs', 'pairs', 'meters', 'sets']
export const orderUnit = (order) => order?.unit || 'pcs'

export const dispatchedQty = (orderId, dispatches) => dispatches.filter((d) => d.orderId === orderId).reduce((s, d) => s + Number(d.qty || 0), 0)
export function orderStatus(order, dispatches) {
  const done = dispatchedQty(order.id, dispatches)
  if (done >= Number(order.requiredQty || 0) && Number(order.requiredQty) > 0) return 'Completed'
  if (done > 0) return 'Partially dispatched'
  return 'Pending'
}

function loadDB() {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const parsed = JSON.parse(raw)
      if (parsed && parsed.models) {
        const fresh = seedDB()
        // Never trust client-cached users or currentUserId; auth is server-verified.
        parsed.users = []
        delete parsed.currentUserId
        // Remove any legacy internet demo models (picsum.photos) so only Excel / local models appear
        parsed.models = parsed.models.filter(
          (m) => !(m.photos || []).some((p) => String(p).includes('picsum.photos')),
        )
        parsed.settings = { ...fresh.settings, ...(parsed.settings || {}) }
        if (['YINDU ARTS YGR COMPANY', 'Yindu Arts', 'YINDU ARTS'].includes(parsed.settings.company)) parsed.settings.company = fresh.settings.company
        delete parsed.settings.tagline
        for (const k of ['orders', 'dispatches', 'allocations', 'excelRecords', 'activity']) if (!Array.isArray(parsed[k])) parsed[k] = fresh[k]
        return parsed
      }
    }
  } catch { /* corrupted storage -> reseed */ }
  return seedDB()
}

function normalizeApiOrder(o) {
  return {
    id: o.order_code || `OD-${o.id}`,
    apiId: o.id,
    orderCode: o.order_code || `OD-${o.id}`,
    modelId: o.model_id || null,
    modelNo: o.model_no || '',
    item: o.item || o.model_no || '',
    customer: o.customer || '',
    location: o.location || '',
    requiredQty: Number(o.required_qty || 0),
    unit: o.unit || 'pcs',
    orderDate: o.order_date || '',
    dispatchDate: o.dispatch_date || '',
    deliveryDate: o.delivery_date || '',
    notes: o.notes || '',
    remarks: o.remarks || o.notes || '',
    createdByName: o.created_by_name || '',
    fromBackend: true,
  }
}

function normalizeApiDispatch(d) {
  return {
    id: d.dispatch_code || `d-${d.id}`,
    apiId: d.id,
    orderId: d.order_code || `OD-${d.order_id}`,
    orderCode: d.order_code || '',
    qty: Number(d.qty || 0),
    date: d.dispatch_date || '',
    by: d.by || '',
    note: d.note || '',
    fromBackend: true,
  }
}

function normalizeApiAllocation(a) {
  return {
    id: a.request_code || `AL-${a.id}`,
    apiId: a.id,
    requestCode: a.request_code || `AL-${a.id}`,
    modelNo: a.model_no || '',
    materialId: a.material_id || null,
    material: a.material_name || '',
    requiredQty: Number(a.required_qty || 0),
    unit: a.unit || 'pcs',
    qty: a.qty_label || `${a.required_qty || 0} ${a.unit || ''}`.trim(),
    availableQty: a.available_qty,
    shortageQty: a.shortage_qty,
    availabilityStatus: a.availability_status || 'Unregistered',
    note: a.note || '',
    remarks: a.remarks || a.note || '',
    status: a.status || 'Pending',
    requestedBy: a.requested_by_uid || '',
    requestedByName: a.requested_by_name || '',
    decidedBy: a.decided_by_uid || '',
    decidedByName: a.decided_by_name || '',
    decidedAt: a.decided_at || '',
    createdAt: a.created_at || '',
    history: Array.isArray(a.history) ? a.history : [],
    fromBackend: true,
  }
}

export function StoreProvider({ children }) {
  const [db, setDb] = useState(loadDB)
  const [currentUser, setCurrentUser] = useState(null)
  const [authReady, setAuthReady] = useState(false)
  const [backend, setBackend] = useState({ status: 'checking', ai: null, storage: null, database: '' })
  const [catalogueMeta, setCatalogueMeta] = useState({ total: 0, totalPhotos: 0, categories: [], makers: [] })
  const [materials, setMaterials] = useState([])
  const [materialMovements, setMaterialMovements] = useState([])
  const [costings, setCostings] = useState([])
  const [excelMeta, setExcelMeta] = useState({
    total: 0,
    unmatchedCount: 0,
    batches: [],
    facets: { source_files: [], sheets: [], customers: [], statuses: [], categories: [], date_fields: [] },
  })
  const [toast, setToast] = useState('')
  const toastTimer = useRef(null)

  useEffect(() => {
    try {
      const toSave = {
        ...db,
        users: [],
        models: db.models.filter((m) => !m.fromBackend),
        orders: db.orders.filter((o) => !o.fromBackend),
        dispatches: db.dispatches.filter((d) => !d.fromBackend),
        allocations: db.allocations.filter((a) => !a.fromBackend),
        excelRecords: db.excelRecords.filter((r) => !r.fromBackend),
      }
      localStorage.setItem(KEY, JSON.stringify(toSave))
    }
    catch { /* quota (large uploaded photos) — keep in-memory state */ }
  }, [db])

  const showToast = useCallback((msg) => {
    setToast(msg)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(''), 3400)
  }, [])

  const patch = useCallback((fn, toastMsg) => {
    setDb((prev) => {
      const draft = structuredClone(prev)
      const result = fn(draft)
      return result ?? draft
    })
    if (toastMsg) showToast(toastMsg)
  }, [showToast])

  const log = useCallback((draft, user, action, detail) => {
    draft.activity.unshift({ id: uid('a'), at: nowISO(), userName: user?.name || 'System', action, detail })
    draft.activity = draft.activity.slice(0, 500)
  }, [])

  const clearAuthState = useCallback(() => {
    setAuthToken('')
    setCurrentUser(null)
    setMaterials([])
    setMaterialMovements([])
    setCostings([])
    setDb((prev) => ({
      ...prev,
      users: [],
      models: prev.models.filter((m) => !m.fromBackend),
      orders: prev.orders.filter((o) => !o.fromBackend),
      dispatches: prev.dispatches.filter((d) => !d.fromBackend),
      allocations: prev.allocations.filter((a) => !a.fromBackend),
      excelRecords: prev.excelRecords.filter((r) => !r.fromBackend),
    }))
  }, [])

  useEffect(() => {
    setUnauthorizedHandler(() => {
      clearAuthState()
    })
    return () => setUnauthorizedHandler(null)
  }, [clearAuthState])

  const refreshExcel = useCallback(async () => {
    try {
      const [recRes, batchRes] = await Promise.all([
        apiFetchExcelRecords({ limit: 500, offset: 0 }),
        apiFetchExcelBatches(),
      ])
      setDb((prev) => ({ ...prev, excelRecords: recRes.items || [] }))
      setExcelMeta({
        total: recRes.total_all ?? recRes.total ?? 0,
        unmatchedCount: recRes.unmatched_count ?? 0,
        batches: batchRes.items || [],
        facets: recRes.facets || { source_files: [], sheets: [], customers: [], statuses: [], categories: [], date_fields: [] },
      })
    } catch { /* keep existing excel records on transient fetch error */ }
  }, [])

  const refreshUsers = useCallback(async () => {
    try {
      const res = await apiFetchUsers()
      setDb((prev) => ({ ...prev, users: res.items || [] }))
    } catch { /* ignore if not authenticated */ }
  }, [])

  const refreshOrders = useCallback(async () => {
    try {
      const res = await apiFetchOrders()
      const orders = (res.orders || []).map(normalizeApiOrder)
      const dispatches = (res.dispatches || []).map(normalizeApiDispatch)
      setDb((prev) => ({ ...prev, orders, dispatches }))
    } catch { /* keep existing state */ }
  }, [])

  const refreshMaterials = useCallback(async () => {
    try {
      const [matRes, allocRes, movRes] = await Promise.all([
        apiFetchMaterials(),
        apiFetchAllocations(),
        apiFetchMaterialMovements({ limit: 150 }),
      ])
      setMaterials(matRes.items || [])
      setMaterialMovements(movRes.items || [])
      setDb((prev) => ({ ...prev, allocations: (allocRes.items || []).map(normalizeApiAllocation) }))
    } catch { /* keep existing state */ }
  }, [])

  const refreshCostings = useCallback(async () => {
    try {
      const res = await apiFetchCostings({ limit: 250 })
      setCostings(res.items || [])
    } catch { /* keep existing state */ }
  }, [])

  const loadAuthenticatedWorkspace = useCallback(async () => {
    try {
      const [modelsPage, usersRes, ordersRes, matRes, allocRes, movRes, costRes] = await Promise.all([
        apiFetchModelsPage({ limit: 200, offset: 0, includeFacets: true }),
        apiFetchUsers(),
        apiFetchOrders().catch(() => null),
        apiFetchMaterials().catch(() => null),
        apiFetchAllocations().catch(() => null),
        apiFetchMaterialMovements({ limit: 150 }).catch(() => null),
        apiFetchCostings({ limit: 250 }).catch(() => null),
      ])
      setCatalogueMeta({
        total: modelsPage.total || modelsPage.items.length,
        totalPhotos: modelsPage.facets?.total_photos || 0,
        categories: modelsPage.facets?.categories || [],
        makers: modelsPage.facets?.makers || [],
      })
      if (matRes) setMaterials(matRes.items || [])
      if (movRes) setMaterialMovements(movRes.items || [])
      if (costRes) setCostings(costRes.items || [])
      setDb((prev) => ({
        ...prev,
        models: modelsPage.items,
        users: usersRes.items || [],
        orders: ordersRes ? (ordersRes.orders || []).map(normalizeApiOrder) : prev.orders,
        dispatches: ordersRes ? (ordersRes.dispatches || []).map(normalizeApiDispatch) : prev.dispatches,
        allocations: allocRes ? (allocRes.items || []).map(normalizeApiAllocation) : prev.allocations,
      }))
    } catch { /* keep existing state on transient error */ }
    await refreshExcel()
  }, [refreshExcel])

  const refreshBackend = useCallback(async () => {
    const h = await apiHealth()
    if (!h.ok) {
      setBackend({ status: 'offline', ai: null, storage: null, database: '' })
      setAuthReady(true)
      return false
    }
    setBackend({
      status: 'online',
      ai: h.data?.ai || null,
      rag: h.data?.rag || null,
      storage: h.data?.storage || null,
      database: h.data?.database || '',
    })
    try {
      const me = await apiGetMe()
      if (me?.user) {
        setCurrentUser(me.user)
        await loadAuthenticatedWorkspace()
      } else {
        clearAuthState()
      }
    } catch {
      clearAuthState()
    } finally {
      setAuthReady(true)
    }
    return true
  }, [loadAuthenticatedWorkspace, clearAuthState])

  useEffect(() => {
    refreshBackend()
  }, [refreshBackend])

  // Auto-reconnect in the background if the backend is waking up from cold sleep
  useEffect(() => {
    if (backend.status !== 'offline') return
    let cancelled = false
    const timer = setInterval(async () => {
      if (cancelled) return
      const ok = await refreshBackend()
      if (ok) clearInterval(timer)
    }, 5000)
    return () => {
      cancelled = true
      clearInterval(timer)
    }
  }, [backend.status, refreshBackend])

  const excelCount = backend.status === 'online' ? excelMeta.total : db.excelRecords.length

  const api = useMemo(() => ({
    db, backend, authReady, refreshBackend, refreshExcel, refreshUsers, refreshOrders, refreshMaterials, refreshCostings,
    catalogueMeta, materials, materialMovements, costings,
    excelMeta, excelCount, currentUser, toast, showToast, setToast,
    can: (perm) => can(currentUser, perm),
    isOwner: currentUser?.role === 'owner',

    async login(username, password) {
      const res = await apiLogin(username, password)
      if (res.requires_2fa) {
        return {
          ok: false,
          requires2fa: true,
          challengeToken: res.challenge_token,
          userHint: res.user_hint || null,
        }
      }
      setCurrentUser(res.user)
      patch((d) => { log(d, res.user, 'Signed in', `${res.user.name} (${res.user.role})`) })
      await loadAuthenticatedWorkspace()
      return { ok: true, user: res.user }
    },
    async verify2fa(challengeToken, code) {
      const res = await apiVerifyLogin2fa(challengeToken, code)
      setCurrentUser(res.user)
      patch((d) => {
        log(d, res.user, 'Signed in (2FA)', `${res.user.name} (${res.used_backup_code ? 'backup code' : 'Google Authenticator'})`)
      })
      await loadAuthenticatedWorkspace()
      return { ok: true, user: res.user, usedBackupCode: !!res.used_backup_code }
    },
    async logout() {
      await apiLogout()
      clearAuthState()
    },
    async logoutAll() {
      await apiLogoutAll()
      clearAuthState()
      showToast('Signed out of all devices')
    },
    async refreshMe() {
      const res = await apiGetMe()
      if (res?.user) setCurrentUser(res.user)
      await refreshUsers()
      return res?.user || null
    },
    async changePassword(currentPassword, newPassword) {
      const res = await apiChangePassword(currentPassword, newPassword)
      if (res?.user) setCurrentUser(res.user)
      patch((d) => log(d, currentUser, 'Password changed', 'Account password updated'), 'Password updated')
      return res
    },
    async setup2fa() {
      return apiSetup2fa()
    },
    async enable2fa(currentPassword, code) {
      const res = await apiEnable2fa(currentPassword, code)
      if (res?.user) setCurrentUser(res.user)
      await refreshUsers()
      patch((d) => log(d, currentUser, '2FA enabled', 'Google Authenticator enabled'), 'Google Authenticator 2FA enabled')
      return res
    },
    async disable2fa(currentPassword, code) {
      const res = await apiDisable2fa(currentPassword, code)
      if (res?.user) setCurrentUser(res.user)
      await refreshUsers()
      patch((d) => log(d, currentUser, '2FA disabled', 'Google Authenticator disabled'), 'Two-factor authentication disabled')
      return res
    },
    async regenerateBackupCodes(currentPassword, code) {
      const res = await apiRegenerateBackupCodes(currentPassword, code)
      if (res?.user) setCurrentUser(res.user)
      showToast('New recovery backup codes generated')
      return res
    },

    async addModel(fields, photoSrcs, rawFiles = []) {
      const modelNo = fields.modelNo?.trim() || nextModelNo(db.models)
      let isOnline = backend.status === 'online'
      if (!isOnline) {
        const h = await apiHealth()
        if (h.ok) {
          isOnline = true
          setBackend({
            status: 'online',
            ai: h.data?.ai || null,
            rag: h.data?.rag || null,
            storage: h.data?.storage || null,
            database: h.data?.database || '',
          })
        }
      }
      if (isOnline) {
        let clientVecs = []
        if (backend?.ai?.server_vision_available === false && rawFiles?.length) {
          try {
            const srcs = photoSrcs?.length === rawFiles.length ? photoSrcs : await filesToDataURLs(rawFiles)
            clientVecs = await Promise.all(
              srcs.map(async (s) => {
                const vs = await embedQueryDinov2Views(s, 12000, false)
                return vs?.[0] || []
              }),
            )
          } catch {
            clientVecs = []
          }
        }
        const created = await apiCreateModel({ ...fields, modelNo }, rawFiles || [], clientVecs)
        patch((d) => {
          d.models = [created, ...d.models.filter((m) => m.modelNo !== created.modelNo)]
          log(d, currentUser, 'Model registered', `${created.modelNo} · ${created.name} · QR ${created.qrId}`)
        })
        return created
      }
      const baseQr = makeQrId(modelNo)
      const qrId = db.models.some((m) => m.qrId === baseQr) ? `${baseQr}-B` : baseQr
      const model = {
        id: uid('m'), modelNo, name: fields.name, category: fields.category, maker: fields.maker,
        material: fields.material, cost: Number(fields.cost || 0), description: fields.description || '',
        photos: photoSrcs?.length ? photoSrcs : ['/yindu-arts-logo.png'],
        photoCount: photoSrcs?.length || 0,
        qrId, modelDate: fields.modelDate || todayISO(), createdAt: todayISO(), createdAtFull: nowISO(), updatedAt: todayISO(),
      }
      patch((d) => {
        d.models.unshift(model)
        log(d, currentUser, 'Model registered', `${modelNo} · ${fields.name} · QR ${qrId}`)
      })
      return model
    },
    async updateModel(id, fields, fallbackModel = null) {
      const target = db.models.find((x) => x.id === id) || fallbackModel
      const payload = { ...fields }
      if (payload.modelNo !== undefined) {
        payload.model_no = payload.modelNo
        delete payload.modelNo
      }
      if (payload.modelDate !== undefined) {
        payload.model_date = payload.modelDate
        delete payload.modelDate
      }
      if (backend.status === 'online' && target?.fromBackend) {
        const updated = await apiUpdateModel(target.modelNo, payload)
        patch((d) => {
          const idx = d.models.findIndex((x) => x.id === id || x.modelNo === target.modelNo)
          if (idx >= 0) d.models[idx] = updated
          else d.models.unshift(updated)
          if (target.modelNo !== updated.modelNo) {
            for (const o of d.orders || []) if (o.modelNo === target.modelNo) o.modelNo = updated.modelNo
            for (const a of d.allocations || []) if (a.modelNo === target.modelNo) a.modelNo = updated.modelNo
            for (const r of d.excelRecords || []) if (r.modelNo === target.modelNo) r.modelNo = updated.modelNo
          }
          log(d, currentUser, 'Model updated', `${updated.modelNo} · ${updated.name}`)
        }, 'Model updated')
        if (target.modelNo !== updated.modelNo) {
          setCostings((prev) => prev.map((c) => (c.model_no === target.modelNo ? { ...c, model_no: updated.modelNo } : c)))
        }
        return updated
      }
      let nextModel = null
      patch((d) => {
        const m = d.models.find((x) => x.id === id)
        if (m) {
          const prevNo = m.modelNo
          Object.assign(m, fields, { updatedAt: todayISO() })
          if (fields.modelNo && fields.modelNo !== prevNo) {
            for (const o of d.orders || []) if (o.modelNo === prevNo) o.modelNo = fields.modelNo
            for (const a of d.allocations || []) if (a.modelNo === prevNo) a.modelNo = fields.modelNo
          }
          nextModel = { ...m }
        }
        log(d, currentUser, 'Model updated', `${m?.modelNo || id}`)
      }, 'Model updated')
      return nextModel
    },
    async deleteModelPhoto(id, photoIndex, fallbackModel = null) {
      const target = db.models.find((x) => x.id === id) || fallbackModel
      if (!target) return null
      const meta = target.photoMeta?.[photoIndex]
      if (backend.status === 'online' && target?.fromBackend && meta?.id) {
        const updated = await apiDeleteModelPhoto(target.modelNo, meta.id)
        patch((d) => {
          const idx = d.models.findIndex((x) => x.id === id || x.modelNo === target.modelNo)
          if (idx >= 0) d.models[idx] = updated
          log(d, currentUser, 'Photo removed', `${updated.modelNo}`)
        }, 'Photo removed')
        return updated
      }
      patch((d) => {
        const m = d.models.find((x) => x.id === id)
        if (m) {
          m.photos = (m.photos || []).filter((_, i) => i !== photoIndex)
          if (m.fullPhotos) m.fullPhotos = m.fullPhotos.filter((_, i) => i !== photoIndex)
          if (m.thumbPhotos) m.thumbPhotos = m.thumbPhotos.filter((_, i) => i !== photoIndex)
          if (m.photoMeta) m.photoMeta = m.photoMeta.filter((_, i) => i !== photoIndex)
          m.photoCount = m.photos.length
        }
        log(d, currentUser, 'Photo removed', `${m?.modelNo || id}`)
      }, 'Photo removed')
      return null
    },
    async replaceModelPhoto(id, photoIndex, file, fallbackModel = null) {
      const target = db.models.find((x) => x.id === id) || fallbackModel
      if (!target || !file) return null
      const meta = target.photoMeta?.[photoIndex]
      if (backend.status === 'online' && target?.fromBackend && meta?.id) {
        let clientVec = null
        if (backend?.ai?.server_vision_available === false) {
          try {
            const [src] = await filesToDataURLs([file])
            const vs = await embedQueryDinov2Views(src, 12000, false)
            clientVec = vs?.[0] || null
          } catch {
            clientVec = null
          }
        }
        const updated = await apiReplaceModelPhoto(target.modelNo, meta.id, file, clientVec)
        patch((d) => {
          const idx = d.models.findIndex((x) => x.id === id || x.modelNo === target.modelNo)
          if (idx >= 0) d.models[idx] = updated
          log(d, currentUser, 'Photo replaced', `${updated.modelNo} · slot ${photoIndex + 1}`)
        }, 'Photograph replaced')
        return updated
      }
      const [src] = await filesToDataURLs([file])
      let nextModel = null
      patch((d) => {
        const m = d.models.find((x) => x.id === id)
        if (m) {
          m.photos = (m.photos || []).map((p, i) => (i === photoIndex ? src : p))
          if (m.fullPhotos) m.fullPhotos = m.fullPhotos.map((p, i) => (i === photoIndex ? src : p))
          if (m.thumbPhotos) m.thumbPhotos = m.thumbPhotos.map((p, i) => (i === photoIndex ? src : p))
          nextModel = { ...m }
        }
        log(d, currentUser, 'Photo replaced', `${m?.modelNo || id}`)
      }, 'Photograph replaced')
      return nextModel
    },
    async reorderModelPhotos(id, newOrderIndicesOrIds, fallbackModel = null) {
      const target = db.models.find((x) => x.id === id) || fallbackModel
      if (!target) return null
      if (backend.status === 'online' && target?.fromBackend && target.photoMeta?.length) {
        const photoIds = newOrderIndicesOrIds
          .map((item) => (typeof item === 'number' && target.photoMeta[item] ? target.photoMeta[item].id : item))
          .filter(Boolean)
        const updated = await apiReorderModelPhotos(target.modelNo, photoIds)
        patch((d) => {
          const idx = d.models.findIndex((x) => x.id === id || x.modelNo === target.modelNo)
          if (idx >= 0) d.models[idx] = updated
          log(d, currentUser, 'Photos reordered', `${updated.modelNo}`)
        }, 'Photo order saved')
        return updated
      }
      let nextModel = null
      patch((d) => {
        const m = d.models.find((x) => x.id === id)
        if (m && Array.isArray(newOrderIndicesOrIds)) {
          const pick = (arr) => (arr ? newOrderIndicesOrIds.map((idx) => arr[idx]).filter(Boolean) : undefined)
          m.photos = pick(m.photos) || m.photos
          if (m.fullPhotos) m.fullPhotos = pick(m.fullPhotos)
          if (m.thumbPhotos) m.thumbPhotos = pick(m.thumbPhotos)
          nextModel = { ...m }
        }
        log(d, currentUser, 'Photos reordered', `${m?.modelNo || id}`)
      }, 'Photo order saved')
      return nextModel
    },
    async addModelPhotos(id, srcs, rawFiles = [], { backgroundEmbed = false, fallbackModel = null } = {}) {
      const target = db.models.find((x) => x.id === id) || fallbackModel
      if (backend.status === 'online' && target?.fromBackend && rawFiles?.length) {
        let clientVecs = []
        if (!backgroundEmbed && backend?.ai?.server_vision_available === false) {
          try {
            const list = srcs?.length === rawFiles.length ? srcs : await filesToDataURLs(rawFiles)
            clientVecs = await Promise.all(
              list.map(async (s) => {
                const vs = await embedQueryDinov2Views(s, 12000, false)
                return vs?.[0] || []
              }),
            )
          } catch {
            clientVecs = []
          }
        }
        const updated = await apiAddModelPhotos(target.modelNo, rawFiles, clientVecs, { backgroundEmbed })
        patch((d) => {
          const idx = d.models.findIndex((x) => x.id === id || x.modelNo === target.modelNo)
          if (idx >= 0) d.models[idx] = updated
          log(d, currentUser, 'Photos added', `${updated.modelNo} · +${rawFiles.length} photograph(s)`)
        }, `${rawFiles.length} photograph(s) added`)
        return updated
      }
      patch((d) => {
        const m = d.models.find((x) => x.id === id)
        if (m) {
          m.photos = [...m.photos, ...srcs]
          m.photoCount = m.photos.length
        }
        log(d, currentUser, 'Photos added', `${m?.modelNo} · +${srcs.length} photograph(s)`)
      }, `${srcs.length} photograph(s) added`)
      return null
    },
    async deleteModel(id, modelHint = null) {
      const target =
        db.models.find((x) => x.id === id || (modelHint?.modelNo && x.modelNo === modelHint.modelNo)) ||
        modelHint
      let isOnline = backend.status === 'online'
      if (!isOnline) {
        const h = await apiHealth()
        if (h.ok) {
          isOnline = true
          setBackend({
            status: 'online',
            ai: h.data?.ai || null,
            rag: h.data?.rag || null,
            storage: h.data?.storage || null,
            database: h.data?.database || '',
          })
        }
      }
      if (isOnline && target?.modelNo && (target?.fromBackend || target?.apiId || !String(id).startsWith('m-'))) {
        try {
          await apiDeleteModel(target.modelNo)
        } catch (err) {
          showToast(err?.message || 'Could not delete model.')
          throw err
        }
      }
      patch((d) => {
        const m = d.models.find((x) => x.id === id || (target?.modelNo && x.modelNo === target.modelNo)) || target
        d.models = d.models.filter((x) => x.id !== id && (!target?.modelNo || x.modelNo !== target.modelNo))
        log(d, currentUser, 'Model deleted', `${m?.modelNo || id} · ${m?.name || ''}`)
      }, 'Model deleted')
    },

    async addOrder(fields) {
      const unit = fields.unit || 'pcs'
      if (backend.status === 'online') {
        const res = await apiCreateOrder({
          model_no: fields.modelNo,
          item: fields.item || '',
          customer: fields.customer || '',
          location: fields.location || '',
          required_qty: Number(fields.requiredQty || 0),
          unit,
          order_date: fields.orderDate || todayISO(),
          dispatch_date: fields.dispatchDate || '',
          delivery_date: fields.deliveryDate || '',
          notes: fields.notes || '',
          remarks: fields.remarks || fields.notes || '',
        })
        const created = normalizeApiOrder(res.order)
        patch((d) => {
          d.orders.unshift(created)
          log(d, currentUser, 'Order created', `${created.id} · ${created.modelNo} · ${created.requiredQty} ${created.unit}`)
        }, 'Order created')
        return created
      }
      let order = null
      patch((d) => {
        const model = d.models.find((m) => m.modelNo === fields.modelNo)
        const seq = 2092 + d.orders.length
        order = {
          id: `OD-${seq}`, modelNo: fields.modelNo, item: fields.item?.trim() || model?.name || fields.modelNo,
          customer: fields.customer, location: fields.location || '', requiredQty: Number(fields.requiredQty || 0), unit,
          orderDate: fields.orderDate || todayISO(), dispatchDate: fields.dispatchDate || '', deliveryDate: fields.deliveryDate || '', notes: fields.notes || '',
        }
        d.orders.unshift(order)
        log(d, currentUser, 'Order created', `${order.id} · ${order.modelNo} · ${order.requiredQty} ${order.unit}`)
      }, 'Order created')
      return order
    },
    async updateOrder(id, fields) {
      const payload = {}
      const keyMap = {
        modelNo: 'model_no',
        item: 'item',
        customer: 'customer',
        location: 'location',
        requiredQty: 'required_qty',
        unit: 'unit',
        orderDate: 'order_date',
        dispatchDate: 'dispatch_date',
        deliveryDate: 'delivery_date',
        notes: 'notes',
        remarks: 'remarks',
      }
      for (const [k, v] of Object.entries(fields || {})) {
        if (v === undefined) continue
        const apiKey = keyMap[k] || k
        payload[apiKey] = apiKey === 'required_qty' ? Number(v) : v
      }
      if (backend.status === 'online') {
        const res = await apiUpdateOrder(id, payload)
        const updated = normalizeApiOrder(res.order)
        patch((d) => {
          d.orders = d.orders.map((o) => (o.id === id || o.apiId === updated.apiId ? updated : o))
          log(d, currentUser, 'Order updated', `${updated.id} · ${updated.modelNo} · ${updated.requiredQty} ${updated.unit}`)
        }, 'Order updated')
        return updated
      }
      patch((d) => {
        const o = d.orders.find((x) => x.id === id)
        if (o) Object.assign(o, fields, fields.requiredQty !== undefined ? { requiredQty: Number(fields.requiredQty) } : {})
      }, 'Order updated')
      return null
    },
    async deleteOrder(id) {
      if (backend.status === 'online') {
        await apiDeleteOrder(id)
      }
      patch((d) => {
        const o = d.orders.find((x) => x.id === id)
        d.orders = d.orders.filter((x) => x.id !== id)
        d.dispatches = d.dispatches.filter((x) => x.orderId !== id)
        log(d, currentUser, 'Order deleted', `${id} · ${o?.modelNo || ''}`)
      }, 'Order deleted')
    },
    async addDispatch(orderId, qty, date, note) {
      const order = db.orders.find((o) => o.id === orderId)
      const u = orderUnit(order)
      const already = dispatchedQty(orderId, db.dispatches)
      const remaining = Number(order?.requiredQty || 0) - already
      if (!order || Number(qty) <= 0) return 'Enter a quantity greater than zero.'
      if (Number(qty) > remaining + 1e-6) return `Only ${Number(remaining.toFixed(4))} ${u} pending on ${orderId} — dispatch cannot exceed required quantity.`
      if (backend.status === 'online' && order.fromBackend) {
        try {
          const res = await apiCreateDispatch({
            order_code: order.orderCode || order.id,
            qty: Number(qty),
            dispatch_date: date || todayISO(),
            note: note || '',
          })
          const created = normalizeApiDispatch(res.dispatch)
          patch((d) => {
            d.dispatches.unshift(created)
            log(d, currentUser, 'Dispatch recorded', `${orderId} · ${order.modelNo} · ${qty} ${u}`)
          }, `Dispatch recorded for ${orderId}`)
          return ''
        } catch (err) {
          return err?.message || 'Could not record dispatch.'
        }
      }
      patch((d) => {
        d.dispatches.unshift({ id: uid('d'), orderId, qty: Number(qty), date: date || todayISO(), by: currentUser?.name || '', note: note || '' })
        log(d, currentUser, 'Dispatch recorded', `${orderId} · ${order.modelNo} · ${qty} ${u}`)
      }, `Dispatch recorded for ${orderId}`)
      return ''
    },

    async submitAllocation(fields) {
      if (backend.status === 'online') {
        const res = await apiCreateAllocation({
          material_id: fields.materialId || undefined,
          material_name: fields.material || fields.materialName || '',
          required_qty: fields.requiredQty ?? fields.qty,
          unit: fields.unit || '',
          qty_label: fields.qty || '',
          model_no: fields.modelNo || '',
          note: fields.note || '',
          remarks: fields.remarks || fields.note || '',
        })
        const created = normalizeApiAllocation(res.allocation)
        patch((d) => {
          d.allocations.unshift(created)
          log(d, currentUser, 'Allocation requested', `${created.id} · ${created.material} · ${created.qty}`)
        }, 'Allocation request submitted')
        await refreshMaterials()
        return created
      }
      patch((d) => {
        const seq = 1043 + d.allocations.length
        const a = {
          id: `AL-${seq}`, requestedBy: currentUser?.id, requestedByName: currentUser?.name || '',
          material: fields.material, qty: fields.qty, modelNo: fields.modelNo || '', note: fields.note || '',
          status: 'Pending', createdAt: nowISO(), decidedByName: '', decidedAt: '',
          history: [{ event: 'Submitted', at: nowISO(), byName: currentUser?.name || '', note: '' }],
        }
        d.allocations.unshift(a)
        log(d, currentUser, 'Allocation requested', `${a.id} · ${a.material} · ${a.qty}`)
      }, 'Allocation request submitted')
      return null
    },
    async decideAllocation(id, decision, note = '', force = false) {
      if (currentUser?.role !== 'owner') {
        showToast('Only the owner can approve or reject allocations.')
        return false
      }
      const a = db.allocations.find((x) => x.id === id || x.apiId === id)
      if (!a) return false
      if (a.requestedBy === currentUser.id || a.requestedBy === currentUser.uid) {
        showToast('You cannot approve/reject your own request.')
        return false
      }
      if (backend.status === 'online' && a.fromBackend && a.apiId) {
        try {
          const res = await apiDecideAllocation(a.apiId, { decision, note, force })
          const updated = normalizeApiAllocation(res.allocation)
          patch((d) => {
            d.allocations = d.allocations.map((x) => (x.apiId === a.apiId ? updated : x))
            log(d, currentUser, `Allocation ${updated.status.toLowerCase()}`, `${updated.id} · ${updated.material}`)
          }, `${updated.id} ${decision === 'approve' ? 'approved' : 'rejected'}`)
          await refreshMaterials()
          return true
        } catch (err) {
          showToast(err?.message || 'Could not decide allocation.')
          return false
        }
      }
      patch((d) => {
        const req = d.allocations.find((x) => x.id === id)
        req.status = decision === 'approve' ? 'Approved' : 'Rejected'
        req.decidedByName = currentUser.name
        req.decidedAt = nowISO()
        req.history.push({ event: req.status, at: nowISO(), byName: currentUser.name, note })
        log(d, currentUser, `Allocation ${req.status.toLowerCase()}`, `${id} · ${req.material}`)
      }, `${id} ${decision === 'approve' ? 'approved' : 'rejected'}`)
      return true
    },

    async addMaterial(fields) {
      const res = await apiCreateMaterial(fields)
      await refreshMaterials()
      showToast(`Material added: ${res.material.name}`)
      return res.material
    },
    async updateMaterial(materialId, fields) {
      const res = await apiUpdateMaterial(materialId, fields)
      await refreshMaterials()
      showToast(`Stock updated: ${res.material.name}`)
      return res.material
    },
    async saveCosting(payload, existingId = null) {
      const res = existingId ? await apiUpdateCosting(existingId, payload) : await apiCreateCosting(payload)
      await refreshCostings()
      if (payload.sync_to_model && payload.model_no) {
        setDb((prev) => ({
          ...prev,
          models: prev.models.map((m) => (m.modelNo === payload.model_no ? { ...m, cost: res.costing.cost_per_piece } : m)),
        }))
      }
      showToast(existingId ? `Costing ${res.costing.costing_code} updated` : `Costing ${res.costing.costing_code} saved`)
      return res.costing
    },
    async deleteCosting(id) {
      await apiDeleteCosting(id)
      await refreshCostings()
      showToast('Costing record deleted')
    },

    async addUser(fields) {
      const res = await apiCreateUser(fields)
      const created = res.user
      patch((d) => {
        d.users.push(created)
        log(d, currentUser, 'User created', `${created.name} (@${created.username}, ${created.role})`)
      }, 'User created')
      return created
    },
    async updateUser(uid, fields) {
      const res = await apiUpdateUser(uid, fields)
      const updated = res.user
      if (currentUser && updated.uid === currentUser.uid) {
        setCurrentUser((prev) => ({ ...(prev || {}), ...updated }))
      }
      patch((d) => {
        const idx = d.users.findIndex((x) => x.uid === uid || x.id === uid)
        if (idx >= 0) d.users[idx] = updated
        log(d, currentUser, 'User updated', `${updated.name}`)
      }, 'User saved')
      return updated
    },

    async importExcelRecords(records, detail, { skipDuplicates = true, sourceFile = '', onProgress } = {}) {
      if (backend.status === 'online') {
        const batchId = uid('batch')
        const CHUNK = 1000
        let inserted = 0
        let duplicateRows = 0
        let unmatchedRows = 0
        for (let i = 0; i < records.length; i += CHUNK) {
          const chunk = records.slice(i, i + CHUNK)
          const res = await apiImportExcelBulk({
            sourceFile: sourceFile || chunk[0]?.sourceFile || 'workbook.xlsx',
            batchId,
            skipDuplicates,
            records: chunk,
          })
          inserted += res.inserted || 0
          duplicateRows += res.duplicate_rows || 0
          unmatchedRows += res.unmatched_rows || 0
          onProgress?.({
            done: Math.min(records.length, i + chunk.length),
            total: records.length,
            inserted,
            duplicateRows,
          })
        }
        await refreshExcel()
        patch(
          (d) => log(d, currentUser, 'Workbook imported', detail || `${sourceFile} · ${inserted} rows imported`),
          `${inserted.toLocaleString('en-IN')} record(s) saved to database`,
        )
        return { inserted, duplicateRows, unmatchedRows, batchId }
      }

      patch((d) => {
        d.excelRecords = [...records, ...d.excelRecords]
        log(d, currentUser, 'Workbook imported', detail)
      }, `${records.length} record(s) imported`)
      return { inserted: records.length, duplicateRows: 0, unmatchedRows: 0, batchId: '' }
    },
    async deleteExcelBatch(batchId, label = '') {
      if (backend.status === 'online') {
        const res = await apiDeleteExcelBatch(batchId)
        await refreshExcel()
        patch((d) => log(d, currentUser, 'Workbook batch deleted', `${label || batchId} · ${res.deleted} row(s)`), `Deleted ${res.deleted} record(s)`)
        return
      }
      patch((d) => {
        const before = d.excelRecords.length
        d.excelRecords = d.excelRecords.filter((r) => (batchId.startsWith('file:') ? r.sourceFile !== batchId.slice(5) : r.batchId !== batchId))
        const removed = before - d.excelRecords.length
        log(d, currentUser, 'Workbook batch deleted', `${label || batchId} · ${removed} row(s)`)
      }, 'Workbook records removed')
    },
    addOrdersBulk(list) {
      if (!list.length) return 0
      patch((d) => {
        let seq = 2092 + d.orders.length
        for (const fields of list) {
          const model = d.models.find((m) => m.modelNo === fields.modelNo)
          d.orders.unshift({
            id: `OD-${seq++}`, modelNo: fields.modelNo, item: model?.name || fields.item || fields.modelNo,
            customer: fields.customer || '', location: '', requiredQty: Number(fields.requiredQty || 0),
            orderDate: fields.orderDate || todayISO(), notes: 'Created from Excel import',
          })
        }
        log(d, currentUser, 'Orders created from Excel', `${list.length} production order(s)`)
      }, `${list.length} production order(s) created`)
      return list.length
    },
    addActivity(action, detail) { patch((d) => log(d, currentUser, action, detail)) },

    updateSettings(fields) {
      patch((d) => { Object.assign(d.settings, fields); log(d, currentUser, 'Settings updated', d.settings.company) }, 'Settings saved')
    },
    async exportModelsExcel({ models = db.models, q = '', category = '', maker = '', dateField = '', from = '', to = '', year = '', month = '', filename = 'yindu-model-catalogue.xlsx' } = {}) {
      let isOnline = backend.status === 'online'
      if (!isOnline) {
        const h = await apiHealth()
        if (h.ok) {
          isOnline = true
          setBackend({
            status: 'online',
            ai: h.data?.ai || null,
            rag: h.data?.rag || null,
            storage: h.data?.storage || null,
            database: h.data?.database || '',
          })
        }
      }
      if (isOnline) {
        await apiDownloadModelsExcel({ q, category, maker, dateField, from, to, year, month, includeImages: true, filename })
      } else {
        exportModelsToExcel(models, filename)
      }
    },

    exportBackup() {
      const safeBackup = {
        ...db,
        users: [],
      }
      const blob = new Blob([JSON.stringify(safeBackup, null, 2)], { type: 'application/json' })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = `yindu-arts-backup-${todayISO()}.json`
      a.click()
      URL.revokeObjectURL(a.href)
      showToast('Backup downloaded')
    },
    importBackup(parsed) {
      if (!parsed?.models) { showToast('Invalid backup file.'); return }
      setDb((prev) => ({
        ...seedDB(),
        ...parsed,
        users: prev.users,
      }))
      showToast('Backup restored')
    },
    resetData() {
      setDb((prev) => ({
        ...seedDB(),
        users: prev.users,
      }))
      showToast('Workspace data reset')
    },
  }), [db, backend, authReady, refreshBackend, refreshExcel, refreshUsers, refreshOrders, refreshMaterials, refreshCostings, catalogueMeta, materials, materialMovements, costings, loadAuthenticatedWorkspace, clearAuthState, excelMeta, excelCount, currentUser, toast, showToast, patch, log])

  return <Ctx.Provider value={api}>{children}</Ctx.Provider>
}
