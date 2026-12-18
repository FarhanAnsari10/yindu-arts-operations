import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  apiAddModelPhotos,
  apiChangePassword,
  apiCreateModel,
  apiCreateUser,
  apiDeleteExcelBatch,
  apiDeleteModel,
  apiDisable2fa,
  apiDownloadModelsExcel,
  apiEnable2fa,
  apiFetchAllModels,
  apiFetchExcelBatches,
  apiFetchExcelRecords,
  apiFetchUsers,
  apiGetMe,
  apiHealth,
  apiImportExcelBulk,
  apiLogin,
  apiLogout,
  apiLogoutAll,
  apiRegenerateBackupCodes,
  apiSetup2fa,
  apiUpdateModel,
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
  owner: ['catalogue:write', 'catalogue:delete', 'orders:write', 'dispatch:write', 'excel:import', 'allocations:approve', 'users:manage', 'settings:manage', 'reports:export'],
  admin: ['catalogue:write', 'orders:write', 'dispatch:write', 'excel:import', 'reports:export'],
  employee: ['catalogue:write'],
}
export const can = (user, perm) =>
  !!user && ((Array.isArray(user.permissions) ? user.permissions : PERMISSIONS[user.role]) || []).includes(perm)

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

export function StoreProvider({ children }) {
  const [db, setDb] = useState(loadDB)
  const [currentUser, setCurrentUser] = useState(null)
  const [authReady, setAuthReady] = useState(false)
  const [backend, setBackend] = useState({ status: 'checking', ai: null, storage: null, database: '' })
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
    setDb((prev) => ({
      ...prev,
      users: [],
      models: prev.models.filter((m) => !m.fromBackend),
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

  const loadAuthenticatedWorkspace = useCallback(async () => {
    try {
      const [models, usersRes] = await Promise.all([apiFetchAllModels(), apiFetchUsers()])
      setDb((prev) => ({ ...prev, models, users: usersRes.items || [] }))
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

  const excelCount = backend.status === 'online' ? excelMeta.total : db.excelRecords.length

  const api = useMemo(() => ({
    db, backend, authReady, refreshBackend, refreshExcel, refreshUsers, excelMeta, excelCount, currentUser, toast, showToast, setToast,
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
        qrId, createdAt: todayISO(), createdAtFull: nowISO(),
      }
      patch((d) => {
        d.models.unshift(model)
        log(d, currentUser, 'Model registered', `${modelNo} · ${fields.name} · QR ${qrId}`)
      })
      return model
    },
    async updateModel(id, fields) {
      const target = db.models.find((x) => x.id === id)
      if (backend.status === 'online' && target?.fromBackend) {
        const updated = await apiUpdateModel(target.modelNo, fields)
        patch((d) => {
          const idx = d.models.findIndex((x) => x.id === id)
          if (idx >= 0) d.models[idx] = updated
          log(d, currentUser, 'Model updated', `${updated.modelNo}`)
        }, 'Model saved')
        return
      }
      patch((d) => {
        const m = d.models.find((x) => x.id === id)
        if (m) Object.assign(m, fields)
        log(d, currentUser, 'Model updated', `${m?.modelNo || id}`)
      }, 'Model saved')
    },
    async addModelPhotos(id, srcs, rawFiles = []) {
      const target = db.models.find((x) => x.id === id)
      if (backend.status === 'online' && target?.fromBackend && rawFiles?.length) {
        let clientVecs = []
        if (backend?.ai?.server_vision_available === false) {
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
        const updated = await apiAddModelPhotos(target.modelNo, rawFiles, clientVecs)
        patch((d) => {
          const idx = d.models.findIndex((x) => x.id === id)
          if (idx >= 0) d.models[idx] = updated
          log(d, currentUser, 'Photos added', `${updated.modelNo} · +${rawFiles.length} photograph(s)`)
        }, `${rawFiles.length} photograph(s) added`)
        return
      }
      patch((d) => {
        const m = d.models.find((x) => x.id === id)
        if (m) m.photos = [...m.photos, ...srcs]
        log(d, currentUser, 'Photos added', `${m?.modelNo} · +${srcs.length} photograph(s)`)
      }, `${srcs.length} photograph(s) added`)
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

    addOrder(fields) {
      patch((d) => {
        const model = d.models.find((m) => m.modelNo === fields.modelNo)
        const seq = 2092 + d.orders.length
        const order = {
          id: `OD-${seq}`, modelNo: fields.modelNo, item: model?.name || fields.item || fields.modelNo,
          customer: fields.customer, location: fields.location || '', requiredQty: Number(fields.requiredQty || 0),
          orderDate: fields.orderDate || todayISO(), notes: fields.notes || '',
        }
        d.orders.unshift(order)
        log(d, currentUser, 'Order created', `${order.id} · ${order.modelNo} · ${order.requiredQty} pcs`)
      }, 'Order created')
    },
    deleteOrder(id) {
      patch((d) => {
        const o = d.orders.find((x) => x.id === id)
        d.orders = d.orders.filter((x) => x.id !== id)
        d.dispatches = d.dispatches.filter((x) => x.orderId !== id)
        log(d, currentUser, 'Order deleted', `${id} · ${o?.modelNo || ''}`)
      }, 'Order deleted')
    },
    addDispatch(orderId, qty, date, note) {
      const order = db.orders.find((o) => o.id === orderId)
      const already = dispatchedQty(orderId, db.dispatches)
      const remaining = Number(order?.requiredQty || 0) - already
      if (!order || Number(qty) <= 0) return 'Enter a quantity greater than zero.'
      if (Number(qty) > remaining) return `Only ${remaining} pcs pending on ${orderId} — dispatch cannot exceed required quantity.`
      patch((d) => {
        d.dispatches.unshift({ id: uid('d'), orderId, qty: Number(qty), date: date || todayISO(), by: currentUser?.name || '', note: note || '' })
        log(d, currentUser, 'Dispatch recorded', `${orderId} · ${order.modelNo} · ${qty} pcs`)
      }, `Dispatch recorded for ${orderId}`)
      return ''
    },

    submitAllocation(fields) {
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
    },
    decideAllocation(id, decision, note = '') {
      if (currentUser?.role !== 'owner') return showToast('Only the owner can approve or reject allocations.')
      const a = db.allocations.find((x) => x.id === id)
      if (!a) return
      if (a.requestedBy === currentUser.id) return showToast('You cannot approve/reject your own request.')
      patch((d) => {
        const req = d.allocations.find((x) => x.id === id)
        req.status = decision === 'approve' ? 'Approved' : 'Rejected'
        req.decidedByName = currentUser.name
        req.decidedAt = nowISO()
        req.history.push({ event: req.status, at: nowISO(), byName: currentUser.name, note })
        log(d, currentUser, `Allocation ${req.status.toLowerCase()}`, `${id} · ${req.material}`)
      }, `${id} ${decision === 'approve' ? 'approved' : 'rejected'}`)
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
    async exportModelsExcel({ models = db.models, q = '', category = '', maker = '', filename = 'yindu-model-catalogue.xlsx' } = {}) {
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
        await apiDownloadModelsExcel({ q, category, maker, filename })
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
  }), [db, backend, authReady, refreshBackend, refreshExcel, refreshUsers, loadAuthenticatedWorkspace, clearAuthState, excelMeta, excelCount, currentUser, toast, showToast, patch, log])

  return <Ctx.Provider value={api}>{children}</Ctx.Provider>
}
