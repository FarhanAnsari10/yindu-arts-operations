import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { makeQrId, seedDB } from './seed.js'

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
export const can = (user, perm) => !!user && (PERMISSIONS[user.role] || []).includes(perm)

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
      if (parsed && parsed.models && parsed.users) {
        // Forward migrations for demo data (reference-page alignment additions)
        const fresh = seedDB()
        for (const m of fresh.models) if (!parsed.models.some((x) => x.modelNo === m.modelNo)) parsed.models.unshift(m)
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
  const [toast, setToast] = useState('')
  const toastTimer = useRef(null)

  useEffect(() => {
    try { localStorage.setItem(KEY, JSON.stringify(db)) }
    catch { /* quota (large uploaded photos) — keep in-memory state */ }
  }, [db])

  const showToast = useCallback((msg) => {
    setToast(msg)
    clearTimeout(toastTimer.current)
    toastTimer.current = setTimeout(() => setToast(''), 3400)
  }, [])

  const currentUser = useMemo(() => db.users.find((u) => u.id === db.currentUserId) || null, [db])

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

  const api = useMemo(() => ({
    db, currentUser, toast, showToast, setToast,
    can: (perm) => can(currentUser, perm),
    isOwner: currentUser?.role === 'owner',

    login(userId, pin) {
      const u = db.users.find((x) => x.id === userId)
      if (!u || !u.active) return 'This account is inactive.'
      if (pin && u.pin && pin !== u.pin) return 'Incorrect PIN. Demo PIN is 1234 for all seeded accounts.'
      patch((d) => { d.currentUserId = userId; log(d, u, 'Signed in', `${u.name} (${u.role})`) })
      return ''
    },
    logout() { patch((d) => { d.currentUserId = null }) },

    addModel(fields, photoSrcs) {
      let n = 4830 + db.models.length
      let modelNo = fields.modelNo?.trim() || `YN-${n}`
      while (db.models.some((m) => m.modelNo === modelNo)) { n += 1; modelNo = `YN-${n}` }
      const baseQr = makeQrId(modelNo)
      const qrId = db.models.some((m) => m.qrId === baseQr) ? `${baseQr}-B` : baseQr
      const model = {
        id: uid('m'), modelNo, name: fields.name, category: fields.category, maker: fields.maker,
        material: fields.material, cost: Number(fields.cost || 0), description: fields.description || '',
        photos: photoSrcs?.length ? photoSrcs : [`https://picsum.photos/seed/yindu-${modelNo}/700/520`],
        qrId, createdAt: todayISO(),
      }
      patch((d) => {
        d.models.unshift(model)
        log(d, currentUser, 'Model registered', `${modelNo} · ${fields.name} · QR ${qrId}`)
      })
      return model
    },
    updateModel(id, fields) {
      patch((d) => {
        const m = d.models.find((x) => x.id === id)
        if (m) Object.assign(m, fields)
        log(d, currentUser, 'Model updated', `${m?.modelNo || id}`)
      }, 'Model saved')
    },
    addModelPhotos(id, srcs) {
      patch((d) => {
        const m = d.models.find((x) => x.id === id)
        if (m) m.photos = [...m.photos, ...srcs]
        log(d, currentUser, 'Photos added', `${m?.modelNo} · +${srcs.length} photograph(s)`)
      }, `${srcs.length} photograph(s) added`)
    },
    deleteModel(id) {
      patch((d) => {
        const m = d.models.find((x) => x.id === id)
        d.models = d.models.filter((x) => x.id !== id)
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

    addUser(fields) {
      patch((d) => {
        const initials = fields.name.split(' ').map((w) => w[0]).join('').slice(0, 2).toUpperCase()
        d.users.push({ id: uid('u'), name: fields.name, initials, role: fields.role, pin: fields.pin || '1234', active: true, tint: 'sage', designation: fields.designation || '' })
        log(d, currentUser, 'User created', `${fields.name} (${fields.role})`)
      }, 'User created')
    },
    updateUser(id, fields) {
      patch((d) => {
        const u = d.users.find((x) => x.id === id)
        if (u) Object.assign(u, fields)
        log(d, currentUser, 'User updated', `${u?.name || id}`)
      }, 'User saved')
    },

    importExcelRecords(records, detail) {
      patch((d) => {
        d.excelRecords = [...records, ...d.excelRecords]
        log(d, currentUser, 'Workbook imported', detail)
      }, `${records.length} record(s) imported`)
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
    exportBackup() {
      const blob = new Blob([JSON.stringify(db, null, 2)], { type: 'application/json' })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = `yindu-arts-backup-${todayISO()}.json`
      a.click()
      URL.revokeObjectURL(a.href)
      showToast('Backup downloaded')
    },
    importBackup(parsed) {
      if (!parsed?.models || !parsed?.users) { showToast('Invalid backup file.'); return }
      setDb({ ...seedDB(), ...parsed })
      showToast('Backup restored')
    },
    resetData() {
      setDb(seedDB())
      showToast('Demo data reset')
    },
  }), [db, currentUser, toast, showToast, patch, log])

  return <Ctx.Provider value={api}>{children}</Ctx.Provider>
}
