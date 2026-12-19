import { Component, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowRight,
  BarChart3,
  Bell,
  Calculator,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardList,
  Download,
  FileSpreadsheet,
  Grid2X2,
  IndianRupee,
  LayoutDashboard,
  LogOut,
  Menu,
  MonitorSmartphone,
  PackageCheck,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  QrCode,
  ScanLine,
  Search,
  Send,
  Settings2,
  Share,
  ShieldCheck,
  Shirt,
  Smartphone,
  Sparkles,
  Truck,
  Users,
  X,
} from 'lucide-react'
import { ConfirmDialog, Modal, btnGhost, btnPrimary } from './components/ui.jsx'
import { NavigationProvider, useDirtyRegistry } from './lib/navigation.jsx'
import { usePwaInstall } from './lib/pwa.js'
import { StoreProvider, useStore } from './lib/store.jsx'
import Login from './pages/Login.jsx'
import Dashboard from './pages/Dashboard.jsx'
import Catalogue from './pages/Catalogue.jsx'
import Similarity from './pages/Similarity.jsx'
import ExcelImport from './pages/ExcelImport.jsx'
import Orders from './pages/Orders.jsx'
import Allocations from './pages/Allocations.jsx'
import QrLabels from './pages/QrLabels.jsx'
import UsersPage from './pages/Users.jsx'
import Reports from './pages/Reports.jsx'
import SettingsPage from './pages/Settings.jsx'
import SecurityPage from './pages/Security.jsx'
import AddModel from './pages/AddModel.jsx'
import ModelDetail from './pages/ModelDetail.jsx'
import QrScanner from './pages/QrScanner.jsx'
import DateSearch from './pages/DateSearch.jsx'
import SampleDispatched from './pages/SampleDispatched.jsx'
import OrderTracing from './pages/OrderTracing.jsx'
import PricingManagement from './pages/PricingManagement.jsx'

const avatarCls = (tint = 'sage') => `avatar avatar-${tint}`
const SHORTCUT_PAGES = new Set([
  'dashboard',
  'catalogue',
  'add-model',
  'similarity',
  'pricing',
  'qr',
  'qr-scan',
  'excel',
  'date-search',
  'orders',
  'samples',
  'order-tracing',
  'allocations',
  'reports',
  'users',
  'security',
  'settings',
])

function Shell() {
  const { db, backend, authReady, catalogueMeta, excelCount, currentUser, logout, toast, setToast, showToast, isOwner, can } = useStore()
  const { installed, canPrompt, ios, android, promptInstall } = usePwaInstall()
  const [page, setPage] = useState('dashboard')
  const [orderTab, setOrderTab] = useState('orders')
  const [menuOpen, setMenuOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [userMenu, setUserMenu] = useState(false)
  const [headerUserMenu, setHeaderUserMenu] = useState(false)
  const [notifOpen, setNotifOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false)
  const [installModalOpen, setInstallModalOpen] = useState(false)
  const [installDismissed, setInstallDismissed] = useState(() => {
    try {
      return sessionStorage.getItem('yindu-install-dismissed') === '1'
    } catch {
      return false
    }
  })
  const [globalQuery, setGlobalQuery] = useState('')
  const [catalogueQuery, setCatalogueQuery] = useState('')
  const [detailModelNo, setDetailModelNo] = useState('')
  const [detailModel, setDetailModel] = useState(null)
  const [detailEdit, setDetailEdit] = useState(false)
  const [similarityFrom, setSimilarityFrom] = useState('')
  const [similarityQuery, setSimilarityQuery] = useState('')
  const [pricingModelNo, setPricingModelNo] = useState('')
  const [samplesModelNo, setSamplesModelNo] = useState('')
  const [tracingModelNo, setTracingModelNo] = useState('')
  const [dateSearchFilter, setDateSearchFilter] = useState(null)
  const [historyStack, setHistoryStack] = useState([])
  const [pendingNav, setPendingNav] = useState(null)
  const { registerDirty, getDirtyLabel, clearDirty } = useDirtyRegistry()
  const searchRef = useRef(null)
  const searchBoxRef = useRef(null)
  const mobileSearchBoxRef = useRef(null)
  const userMenuRef = useRef(null)
  const headerUserRef = useRef(null)
  const notifRef = useRef(null)

  const modelTotalCount = (backend?.status === 'online' && catalogueMeta?.total) ? catalogueMeta.total : db.models.length
  const photoCount = (backend?.status === 'online' && catalogueMeta?.totalPhotos) ? catalogueMeta.totalPhotos : db.models.reduce((s, m) => s + (m.photoCount ?? m.photos.length), 0)
  const capacityPct = Math.min(100, Math.round((photoCount / Math.max(1, db.settings.photoCapacity)) * 100))
  const pendingList = db.allocations.filter((a) => a.status === 'Pending')
  const pendingAllocations = pendingList.length
  const backendOnline = backend?.status === 'online'

  const PAGE_LABELS = useMemo(() => ({
    dashboard: 'Overview',
    catalogue: 'Model Library',
    'add-model': 'Add New Model',
    'model-detail': 'Model Details',
    similarity: 'AI Visual Search',
    pricing: 'Pricing Management',
    qr: 'QR Labels',
    'qr-scan': 'QR Scanner',
    excel: 'Excel Manager',
    'date-search': 'Search & Export',
    orders: 'Orders',
    samples: 'Sample Dispatched Details',
    'order-tracing': 'Order Tracing & Follow-Up',
    allocations: 'Material Management',
    reports: 'Reports & Logs',
    users: 'Users & Permissions',
    security: 'Security & 2FA',
    settings: 'Settings',
  }), [])

  const snapshotView = () => ({
    page,
    orderTab,
    detailModelNo,
    detailModel,
    detailEdit,
    similarityFrom,
    similarityQuery,
    pricingModelNo,
    samplesModelNo,
    tracingModelNo,
    dateSearchFilter,
  })

  const labelForSnapshot = (snap) => {
    if (!snap) return 'Overview'
    if (snap.page === 'orders') {
      if (snap.orderTab === 'dispatch') return 'Client Dispatches'
      return 'Orders'
    }
    if (snap.page === 'model-detail' && snap.detailModelNo) return snap.detailModelNo
    return PAGE_LABELS[snap.page] || 'Previous'
  }

  const restoreSnapshot = (snap) => {
    setPage(snap.page || 'dashboard')
    setOrderTab(snap.orderTab || 'orders')
    setDetailModelNo(snap.detailModelNo || '')
    setDetailModel(snap.detailModel || null)
    setDetailEdit(Boolean(snap.detailEdit))
    setSimilarityFrom(snap.similarityFrom || '')
    setSimilarityQuery(snap.similarityQuery || '')
    setPricingModelNo(snap.pricingModelNo || '')
    setSamplesModelNo(snap.samplesModelNo || '')
    setTracingModelNo(snap.tracingModelNo || '')
    setDateSearchFilter(snap.dateSearchFilter || null)
    setMenuOpen(false)
    setUserMenu(false)
    setHeaderUserMenu(false)
    setNotifOpen(false)
    setSearchOpen(false)
    setMobileSearchOpen(false)
    window.scrollTo({ top: 0, behavior: 'instant' })
  }

  const applyGo = (target, params = {}, skipHistory = false) => {
    if (!skipHistory) {
      const cur = snapshotView()
      setHistoryStack((prev) => [...prev.slice(-30), cur])
      try {
        window.history.pushState({ yinduSnap: true, idx: Date.now() }, '', window.location.href)
      } catch { /* ignore history restrictions */ }
    }
    const keepModelNoTarget = target === 'pricing' || target === 'samples' || target === 'order-tracing'
    const requestedModelNo = keepModelNoTarget ? params.openModelNo : (params.openModelNo ?? params.modelNo)
    if (requestedModelNo !== undefined && requestedModelNo !== null && requestedModelNo !== '') {
      setDetailModelNo(String(requestedModelNo))
      setDetailModel(params.model || null)
      setDetailEdit(Boolean(params.startEdit))
      setPage('model-detail')
      setMenuOpen(false)
      setUserMenu(false)
      setHeaderUserMenu(false)
      setNotifOpen(false)
      setSearchOpen(false)
      window.scrollTo({ top: 0, behavior: 'instant' })
      return
    }
    if (target === 'pricing') {
      setPricingModelNo(params.modelNo || '')
    }
    if (target === 'samples') {
      setSamplesModelNo(params.modelNo || '')
    }
    if (target === 'order-tracing') {
      setTracingModelNo(params.modelNo || '')
    }
    if (params.fromModelNo) setSimilarityFrom(params.fromModelNo)
    if (params.initialQuery !== undefined) setSimilarityQuery(params.initialQuery)
    if (target === 'date-search') {
      setDateSearchFilter(params.filter || (params.sourceFile || params.batchId ? { sourceFile: params.sourceFile || '', batchId: params.batchId || '' } : null))
    }
    if (target === 'orders') {
      setOrderTab(params.tab === 'dispatch' ? 'dispatch' : 'orders')
      setPage('orders')
    } else if (target === 'dispatch') {
      setSamplesModelNo(params.modelNo || '')
      setPage('samples')
    } else if (target === 'calendar') {
      setTracingModelNo(params.modelNo || '')
      setPage('order-tracing')
    } else if (target === 'costing') {
      setPricingModelNo(params.modelNo || '')
      setPage('pricing')
    } else {
      setPage(target)
    }
    setMenuOpen(false)
    setUserMenu(false)
    setHeaderUserMenu(false)
    setNotifOpen(false)
    setSearchOpen(false)
    setMobileSearchOpen(false)
    window.scrollTo({ top: 0, behavior: 'instant' })
  }

  const runWithDirtyCheck = (label, actionFn, force = false) => {
    const dirtyLabel = getDirtyLabel()
    if (!force && dirtyLabel) {
      setPendingNav({ label: dirtyLabel, run: actionFn })
      return
    }
    clearDirty()
    actionFn()
  }

  const go = (target, params = {}) => {
    const keepModelNoTarget = target === 'pricing' || target === 'samples' || target === 'order-tracing'
    const requestedModelNo = keepModelNoTarget ? params.openModelNo : (params.openModelNo ?? params.modelNo)
    const isSamePage =
      !requestedModelNo &&
      target === page &&
      !(target === 'orders' && params.tab && params.tab !== orderTab)
    if (params.skipGuard || isSamePage) {
      applyGo(target, params, Boolean(params.skipHistory || isSamePage))
      return
    }
    runWithDirtyCheck('', () => applyGo(target, params, Boolean(params.skipHistory)))
  }

  const goBack = () => {
    runWithDirtyCheck('', () => {
      setHistoryStack((prev) => {
        if (prev.length > 0) {
          const next = prev.slice(0, -1)
          const targetSnap = prev[prev.length - 1]
          restoreSnapshot(targetSnap)
          return next
        }
        // Sensible fallback when user landed via deep link
        if (page === 'model-detail' || page === 'add-model') {
          applyGo('catalogue', {}, true)
        } else if (page !== 'dashboard') {
          applyGo('dashboard', {}, true)
        }
        return prev
      })
    })
  }

  const previousSnap = historyStack.length > 0 ? historyStack[historyStack.length - 1] : null
  const canGoBack = historyStack.length > 0 || page !== 'dashboard'
  const previousLabel = previousSnap
    ? labelForSnapshot(previousSnap)
    : page === 'model-detail' || page === 'add-model'
      ? 'Model Library'
      : 'Overview'

  // Handle browser/phone hardware back button
  useEffect(() => {
    const onPopState = () => {
      if (historyStack.length > 0) {
        goBack()
      }
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }) // eslint-disable-line react-hooks/exhaustive-deps

  // Lock background scroll only while mobile drawer is open and user is signed in
  useEffect(() => {
    const shouldLock = Boolean(menuOpen && currentUser)
    document.documentElement.classList.toggle('drawer-open', shouldLock)
    return () => {
      document.documentElement.classList.remove('drawer-open')
    }
  }, [menuOpen, currentUser])

  // Clear mobile drawer state if viewport widens to desktop sidebar layout
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia('(min-width: 1024px)')
    const onChange = (e) => {
      if (e.matches) setMenuOpen(false)
    }
    mq.addEventListener?.('change', onChange)
    return () => mq.removeEventListener?.('change', onChange)
  }, [])

  // QR deep links (/#/model/YN-4821) and PWA shortcut deep links (?page=qr-scan)
  useEffect(() => {
    const parseDeepLink = () => {
      const m = window.location.hash.match(/^#\/model\/([^/]+)/)
      if (m) {
        setDetailModelNo(decodeURIComponent(m[1]))
        setDetailModel(null)
        setPage('model-detail')
        return
      }
      const sp = new URLSearchParams(window.location.search)
      const requested = sp.get('page')
      if (requested && SHORTCUT_PAGES.has(requested)) {
        setPage(requested)
      }
    }
    parseDeepLink()
    window.addEventListener('hashchange', parseDeepLink)
    return () => window.removeEventListener('hashchange', parseDeepLink)
  }, [])

  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        searchRef.current?.focus()
        searchRef.current?.select()
        setSearchOpen(true)
      }
      if (e.key === 'Escape') {
        setMenuOpen(false)
        setUserMenu(false)
        setHeaderUserMenu(false)
        setNotifOpen(false)
        setSearchOpen(false)
        setMobileSearchOpen(false)
      }
    }
    const onPointerDown = (e) => {
      if (userMenu && userMenuRef.current && !userMenuRef.current.contains(e.target)) {
        setUserMenu(false)
      }
      if (headerUserMenu && headerUserRef.current && !headerUserRef.current.contains(e.target)) {
        setHeaderUserMenu(false)
      }
      if (notifOpen && notifRef.current && !notifRef.current.contains(e.target)) {
        setNotifOpen(false)
      }
      if (searchOpen && searchBoxRef.current && !searchBoxRef.current.contains(e.target)) {
        setSearchOpen(false)
      }
      if (mobileSearchOpen && mobileSearchBoxRef.current && !mobileSearchBoxRef.current.contains(e.target)) {
        setMobileSearchOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onPointerDown)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointerdown', onPointerDown)
    }
  }, [userMenu, headerUserMenu, notifOpen, searchOpen, mobileSearchOpen])

  const navGroups = useMemo(
    () => [
      {
        heading: 'Workspace',
        items: [
          { id: 'dashboard', label: 'Overview', icon: LayoutDashboard, keywords: 'home summary dashboard stats' },
          { id: 'catalogue', label: 'Model Library', icon: Grid2X2, count: modelTotalCount, keywords: 'models catalogue designs photos' },
          { id: 'add-model', label: 'Add New Model', icon: Plus, keywords: 'create register upload design' },
          { id: 'similarity', label: 'AI Visual Search', icon: Sparkles, keywords: 'photo image match clip find similar' },
          { id: 'qr', label: 'QR Labels', icon: QrCode, count: modelTotalCount, keywords: 'print stickers barcodes tags' },
          { id: 'qr-scan', label: 'QR Scanner', icon: ScanLine, keywords: 'camera scan rack label' },
        ],
      },
      {
        heading: 'Operations',
        items: [
          { id: 'excel', label: 'Excel Manager', icon: FileSpreadsheet, count: excelCount, keywords: 'import workbook xlsx spreadsheet csv bulk monthly order status' },
          { id: 'date-search', label: 'Search & Export', icon: Search, keywords: 'retrieve date range filter excel records export' },
          { id: 'orders', label: 'Order Management', icon: Shirt, count: db.orders.length, keywords: 'orders production customer quantity client dispatch' },
          { id: 'samples', label: 'Sample Dispatched Details', icon: Send, keywords: 'sample dispatched returning factory arshad sent received' },
          { id: 'order-tracing', label: 'Order Tracing & Follow-Up', icon: ClipboardList, keywords: 'order tracing follow up status progress factory client aarti simran' },
          ...(can('pricing:read')
            ? [{ id: 'pricing', label: 'Pricing Management', icon: IndianRupee, keywords: 'pricing rate factory unit piece metre set kg sikandar' }]
            : []),
          {
            id: 'allocations',
            label: 'Material Management',
            icon: PackageCheck,
            count: pendingAllocations || undefined,
            alert: isOwner && pendingAllocations > 0,
            keywords: 'allocations inventory shortages requests approve reject material',
          },
        ],
      },
      {
        heading: 'Manage',
        items: [
          { id: 'reports', label: 'Reports & Logs', icon: BarChart3, keywords: 'analytics audit activity export' },
          { id: 'users', label: 'Users & Permissions', icon: Users, keywords: 'team staff roles owner admin' },
          { id: 'security', label: 'Security & 2FA', icon: ShieldCheck, alert: !!currentUser?.must_change_password, keywords: '2fa google authenticator totp password security' },
          { id: 'settings', label: 'Settings', icon: Settings2, keywords: 'company backup restore cache preferences' },
        ],
      },
    ],
    [modelTotalCount, excelCount, db.orders.length, pendingAllocations, isOwner, currentUser?.must_change_password, can],
  )

  const allNavItems = useMemo(() => navGroups.flatMap((g) => g.items), [navGroups])

  const quickResults = useMemo(() => {
    const q = globalQuery.trim().toLowerCase()
    if (!q) {
      return {
        models: db.models.slice(0, 3),
        orders: [],
        pages: allNavItems.slice(0, 4),
      }
    }
    const models = db.models
      .filter((m) => `${m.modelNo} ${m.name} ${m.category} ${m.maker || ''}`.toLowerCase().includes(q))
      .slice(0, 4)
    const orders = db.orders
      .filter((o) => `${o.id} ${o.modelNo} ${o.customer || ''} ${o.item || ''}`.toLowerCase().includes(q))
      .slice(0, 3)
    const pages = allNavItems.filter((item) => `${item.label} ${item.keywords || ''}`.toLowerCase().includes(q)).slice(0, 4)
    return { models, orders, pages }
  }, [globalQuery, db.models, db.orders, allNavItems])

  const goBackRef = useRef(() => {})
  const runWithDirtyCheckRef = useRef((_label, fn) => fn?.())
  goBackRef.current = goBack
  runWithDirtyCheckRef.current = runWithDirtyCheck

  const navContextValue = useMemo(
    () => ({
      goBack: () => goBackRef.current(),
      canGoBack,
      previousLabel,
      registerDirty,
      confirmLeave: (fn) => runWithDirtyCheckRef.current('', fn),
    }),
    [canGoBack, previousLabel, registerDirty],
  )

  if (!authReady) {
    return (
      <div className="flex min-h-dvh items-center justify-center bg-[var(--bg-canvas)] px-4">
        <div className="panel flex items-center gap-3 px-6 py-4 text-[13px] font-medium text-slate-700">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-slate-300 border-t-orange-600" aria-hidden="true" />
          Verifying session…
        </div>
      </div>
    )
  }

  if (!currentUser) return <Login />

  const isActive = (id) =>
    page === id ||
    (page === 'model-detail' && id === 'catalogue')

  const currentLabel =
    page === 'model-detail'
      ? 'Model Detail & QR'
      : page === 'orders'
        ? orderTab === 'dispatch'
          ? 'Client Dispatch Register'
          : 'Order Management'
        : PAGE_LABELS[page] || allNavItems.find((i) => i.id === page)?.label || 'Overview'

  const submitGlobalSearch = (v) => {
    const next = typeof v === 'string' ? v : globalQuery
    setCatalogueQuery(next)
    setGlobalQuery(next)
    setSearchOpen(false)
    setMobileSearchOpen(false)
    setPage('catalogue')
  }

  const triggerInstall = async () => {
    setMenuOpen(false)
    setUserMenu(false)
    setHeaderUserMenu(false)
    if (canPrompt) {
      const res = await promptInstall()
      if (res.outcome === 'accepted') {
        showToast('Yindu Ops installed — launch it anytime from your home screen or desktop apps.')
      }
      return
    }
    setInstallModalOpen(true)
  }

  const dismissInstallBanner = () => {
    setInstallDismissed(true)
    try {
      sessionStorage.setItem('yindu-install-dismissed', '1')
    } catch {
      /* ignore */
    }
  }

  const renderQuickDropdown = (queryValue, onSubmitCatalogue) => (
    <div className="absolute inset-x-0 top-full z-30 mt-2 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-lift md:left-auto md:right-0 md:w-[min(360px,calc(100vw-2rem))]">
      <div className="max-h-[min(400px,calc(100dvh-160px))] overflow-y-auto p-2">
        {quickResults.models.length > 0 && (
          <div className="mb-2">
            <div className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
              {queryValue ? 'Matching Models' : 'Recent Models'}
            </div>
            {quickResults.models.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => go('model-detail', { modelNo: m.modelNo })}
                className="flex w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition hover:bg-slate-50"
              >
                <img src={m.photos[0]} alt="" className="h-9 w-11 shrink-0 rounded-lg bg-slate-50 object-contain ring-1 ring-slate-200" />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[12.5px] font-semibold text-slate-900">{m.name}</span>
                  <span className="block truncate font-mono text-[10.5px] text-slate-500">
                    {m.modelNo} · {m.category}
                  </span>
                </span>
                <ChevronRight size={14} className="text-slate-400" />
              </button>
            ))}
          </div>
        )}

        {quickResults.orders.length > 0 && (
          <div className="mb-2 border-t border-slate-100 pt-2">
            <div className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">Orders</div>
            {quickResults.orders.map((o) => (
              <button
                key={o.id}
                type="button"
                onClick={() => go('orders')}
                className="flex w-full items-center justify-between gap-3 rounded-xl px-2.5 py-2 text-left transition hover:bg-slate-50"
              >
                <span className="min-w-0">
                  <span className="block truncate text-[12.5px] font-semibold text-slate-900">
                    <span className="font-mono text-orange-600">{o.id}</span> · {o.modelNo}
                  </span>
                  <span className="block truncate text-[11px] text-slate-500">
                    {o.customer || o.item} · {o.requiredQty} {o.unit || 'pcs'}
                  </span>
                </span>
                <ChevronRight size={14} className="text-slate-400" />
              </button>
            ))}
          </div>
        )}

        {quickResults.pages.length > 0 && (
          <div className={quickResults.models.length || quickResults.orders.length ? 'border-t border-slate-100 pt-2' : ''}>
            <div className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">Quick Jump</div>
            {quickResults.pages.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => go(p.id)}
                className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left text-[12.5px] font-medium text-slate-700 transition hover:bg-slate-50 hover:text-slate-900"
              >
                <p.icon size={15} className="text-slate-400" />
                <span>{p.label}</span>
              </button>
            ))}
          </div>
        )}

        {queryValue && !quickResults.models.length && !quickResults.orders.length && !quickResults.pages.length && (
          <p className="px-3 py-5 text-center text-[12px] text-slate-500">No direct matches for “{queryValue}”.</p>
        )}
      </div>

      {queryValue && (
        <button
          type="button"
          onClick={onSubmitCatalogue}
          className="flex w-full items-center justify-between border-t border-slate-100 bg-slate-50 px-4 py-2.5 text-[12px] font-semibold text-orange-600 transition hover:bg-orange-50"
        >
          <span>Search “{queryValue}” in Model Library</span>
          <ArrowRight size={14} />
        </button>
      )}
    </div>
  )

  return (
    <NavigationProvider value={navContextValue}>
    <div className="app-shell min-h-dvh overflow-x-clip bg-[var(--bg-canvas)] text-slate-900">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      <aside
        aria-label="Sidebar navigation"
        className={`fixed inset-y-0 left-0 z-40 flex flex-col border-r border-slate-800/80 bg-[#0b1120] pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] text-white transition-all duration-300 lg:pointer-events-auto lg:translate-x-0 ${
          collapsed ? 'w-[min(272px,calc(100vw-44px))] lg:w-[80px]' : 'w-[min(272px,calc(100vw-44px))] lg:w-[260px]'
        } ${menuOpen ? 'pointer-events-auto translate-x-0 shadow-2xl' : 'pointer-events-none -translate-x-full'}`}
      >
        <div className={`flex h-[68px] shrink-0 items-center border-b border-white/[0.08] ${collapsed ? 'justify-center px-3 lg:px-0' : 'gap-3 px-5'}`}>
          <button
            type="button"
            onClick={() => go('dashboard')}
            className="brand-mark overflow-hidden bg-white p-0.5 transition hover:scale-[1.03]"
            aria-label="Go to Overview"
          >
            <img src="/yindu-arts-logo.png" alt="Yindu Arts Ygr emblem" className="h-full w-full object-contain" />
          </button>
          {!collapsed && (
            <button type="button" onClick={() => go('dashboard')} className="min-w-0 flex-1 text-left">
              <div className="truncate font-display text-[15px] leading-tight tracking-tight text-white">Yindu Arts Ygr</div>
              <div className="mt-0.5 text-[9.5px] font-bold uppercase tracking-[0.2em] text-orange-400">Operations ERP</div>
            </button>
          )}
          <button
            type="button"
            className="ml-auto rounded-lg p-2 text-slate-400 transition hover:bg-white/10 hover:text-white lg:hidden"
            onClick={() => setMenuOpen(false)}
            aria-label="Close menu"
          >
            <X size={18} />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain px-3 pb-4 pt-5">
          {navGroups.map((g, gi) => (
            <div key={g.heading} className={gi > 0 ? 'mt-5 border-t border-white/[0.06] pt-4' : ''}>
              {!collapsed && (
                <div className="mb-2 px-3 text-[10px] font-bold uppercase tracking-[0.18em] text-slate-400">{g.heading}</div>
              )}
              <nav className="space-y-0.5" aria-label={g.heading}>
                {g.items.map(({ id, label, icon: Icon, count, alert }) => {
                  const active = isActive(id)
                  return (
                    <button
                      key={id}
                      type="button"
                      onClick={() => go(id)}
                      title={collapsed ? label : undefined}
                      className={`nav-item ${active ? 'nav-active' : ''} ${collapsed ? 'lg:justify-center lg:px-0' : ''}`}
                      aria-current={active ? 'page' : undefined}
                    >
                      <Icon size={17} strokeWidth={active ? 2.1 : 1.75} className={active ? 'text-orange-400' : 'text-slate-400'} aria-hidden="true" />
                      {!collapsed && <span className="truncate">{label}</span>}
                      {!collapsed && count != null && (
                        <span
                          className={`ml-auto rounded-md px-1.5 py-0.5 font-mono text-[10px] tabular-nums ${
                            alert
                              ? 'bg-orange-600 font-semibold text-white shadow-sm'
                              : active
                                ? 'bg-white/15 text-white'
                                : 'bg-white/[0.07] text-slate-300'
                          }`}
                        >
                          {count.toLocaleString('en-IN')}
                        </span>
                      )}
                      {collapsed && alert && <span className="hidden lg:block absolute right-2.5 top-2 h-2 w-2 rounded-full bg-orange-500" />}
                      {active && <span className="nav-indicator" aria-hidden="true" />}
                    </button>
                  )
                })}
              </nav>
            </div>
          ))}

          {!collapsed && (
            <div className="mt-5 overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.04] p-3.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-orange-500/20 text-orange-400">
                  <Sparkles size={14} />
                </div>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[9.5px] font-semibold uppercase tracking-wider ${
                    backendOnline
                      ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
                      : 'border-slate-500/30 bg-slate-500/15 text-slate-300'
                  }`}
                >
                  {backendOnline ? 'Server Ready' : 'Browser Mode'}
                </span>
              </div>
              <p className="mt-2.5 text-[12px] font-semibold text-white">Catalogue capacity</p>
              <p className="mt-0.5 text-[10.5px] text-slate-400 tabular-nums">
                {photoCount.toLocaleString('en-IN')} of {db.settings.photoCapacity.toLocaleString('en-IN')} photos ({capacityPct}%)
              </p>
              <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-orange-500 to-amber-400 transition-all duration-500"
                  style={{ width: `${Math.max(3, capacityPct)}%` }}
                />
              </div>
            </div>
          )}
          {!collapsed && !installed && (
            <button
              type="button"
              onClick={triggerInstall}
              className="mt-3 flex w-full items-center gap-2.5 rounded-2xl border border-orange-500/30 bg-orange-500/10 px-3.5 py-2.5 text-left transition hover:border-orange-400/50 hover:bg-orange-500/20"
            >
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-orange-500/20 text-orange-300">
                <Download size={15} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[12px] font-semibold text-white">Install App</span>
                <span className="block truncate text-[10px] text-slate-300">Desktop &amp; mobile shortcut</span>
              </span>
            </button>
          )}
        </div>

        <div className="shrink-0 border-t border-white/[0.08] px-3 pb-3 pt-3">

          <div className="relative" ref={userMenuRef}>
            <button
              type="button"
              className={`flex w-full items-center rounded-xl border border-transparent p-2 text-left transition hover:border-white/[0.08] hover:bg-white/[0.06] ${
                collapsed ? 'justify-center' : 'gap-3'
              }`}
              onClick={() => setUserMenu(!userMenu)}
              aria-haspopup="menu"
              aria-expanded={userMenu}
            >
              <span className={avatarCls(currentUser.tint)}>{currentUser.initials}</span>
              {!collapsed && (
                <>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12.5px] font-semibold text-white">{currentUser.name}</span>
                    <span className="block truncate text-[10.5px] capitalize text-slate-400">
                      {currentUser.role}
                      {currentUser.designation ? ` · ${currentUser.designation}` : ''}
                    </span>
                  </span>
                  <ChevronDown size={15} className={`text-slate-400 transition-transform ${userMenu ? 'rotate-180' : ''}`} />
                </>
              )}
            </button>
            {userMenu && (
              <div
                className={`absolute bottom-full mb-2 rounded-xl border border-slate-200 bg-white p-1.5 text-slate-900 shadow-lift ${
                  collapsed ? 'left-0 w-48' : 'left-0 right-0'
                }`}
                role="menu"
              >
                <button
                  type="button"
                  role="menuitem"
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-[12px] font-medium text-slate-700 transition hover:bg-slate-100 hover:text-slate-900"
                  onClick={() => go('users')}
                >
                  <Users size={14} className="text-slate-500" /> Team &amp; access
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-[12px] font-medium text-slate-700 transition hover:bg-slate-100 hover:text-slate-900"
                  onClick={() => go('security')}
                >
                  <Smartphone size={14} className="text-slate-500" /> Security &amp; 2FA
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-[12px] font-medium text-slate-700 transition hover:bg-slate-100 hover:text-slate-900"
                  onClick={() => go('settings')}
                >
                  <Settings2 size={14} className="text-slate-500" /> Settings
                </button>
                <div className="my-1 border-t border-slate-100" />
                <button
                  type="button"
                  role="menuitem"
                  className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-[12px] font-medium text-rose-700 transition hover:bg-rose-50"
                  onClick={() => {
                    setUserMenu(false)
                    setMenuOpen(false)
                    logout()
                  }}
                >
                  <LogOut size={14} /> Sign out
                </button>
              </div>
            )}
          </div>
        </div>
      </aside>

      {menuOpen && (
        <button
          type="button"
          aria-label="Close navigation overlay"
          onClick={() => setMenuOpen(false)}
          className="fixed inset-0 z-30 bg-slate-900/50 backdrop-blur-[2px] lg:hidden"
        />
      )}

      <div className={`min-h-dvh transition-all duration-300 ${collapsed ? 'lg:pl-[80px]' : 'lg:pl-[260px]'}`}>
        <header className="sticky top-0 z-20 flex min-h-[64px] items-center justify-between gap-2 border-b border-slate-200/90 bg-white/90 pl-[max(0.75rem,env(safe-area-inset-left))] pr-[max(0.75rem,env(safe-area-inset-right))] pt-[env(safe-area-inset-top)] backdrop-blur-xl sm:min-h-[68px] sm:px-7 xl:px-10">
          <div className="flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3">
            <button
              type="button"
              onClick={() => setMenuOpen(true)}
              aria-label="Open menu"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 transition hover:bg-slate-50 lg:hidden"
            >
              <Menu size={18} />
            </button>
            <button
              type="button"
              onClick={() => setCollapsed((c) => !c)}
              aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-50 hover:text-slate-900 lg:flex"
            >
              {collapsed ? <PanelLeftOpen size={17} /> : <PanelLeftClose size={17} />}
            </button>

            {canGoBack && (
              <button
                type="button"
                onClick={goBack}
                aria-label={`Go back to ${previousLabel}`}
                title={`Back to ${previousLabel}`}
                className="flex h-9 shrink-0 items-center gap-1 rounded-xl border border-slate-200 bg-white px-2.5 text-[12px] font-semibold text-slate-700 shadow-sm transition hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700"
              >
                <ArrowLeft size={15} aria-hidden="true" />
                <span className="hidden sm:inline">Back</span>
              </button>
            )}

            <nav aria-label="Breadcrumb" className="hidden min-w-0 items-center gap-2 text-[12px] text-slate-500 sm:flex">
              <button type="button" onClick={() => go('dashboard')} className="shrink-0 font-medium transition hover:text-slate-900">
                Workspace
              </button>
              <ChevronRight size={14} className="shrink-0 text-slate-400" aria-hidden="true" />
              <span className="truncate rounded-lg bg-slate-100 px-2.5 py-1 font-semibold text-slate-900">
                {currentLabel}
              </span>
            </nav>
            <div className="truncate font-display text-[16px] text-slate-900 sm:hidden">{currentLabel}</div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5 sm:gap-2.5">
            {/* Global Smart Search & Quick Jump */}
            <div className="relative hidden md:block" ref={searchBoxRef}>
              <form
                onSubmit={(e) => {
                  e.preventDefault()
                  submitGlobalSearch()
                }}
                className="flex h-10 w-[220px] items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50/90 px-3.5 transition focus-within:border-orange-500 focus-within:bg-white focus-within:ring-4 focus-within:ring-orange-500/15 lg:w-[290px] xl:w-[320px]"
              >
                <Search size={15} className="shrink-0 text-slate-400" aria-hidden="true" />
                <input
                  ref={searchRef}
                  type="search"
                  aria-label="Quick search models, orders, or pages"
                  value={globalQuery}
                  onFocus={() => setSearchOpen(true)}
                  onChange={(e) => {
                    setGlobalQuery(e.target.value)
                    setSearchOpen(true)
                  }}
                  placeholder="Jump to model, order, or page…"
                  className="w-full border-0 bg-transparent p-0 text-[12.5px] text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-0"
                />
                {globalQuery ? (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => {
                      setGlobalQuery('')
                      setCatalogueQuery('')
                      searchRef.current?.focus()
                    }}
                    className="rounded p-0.5 text-slate-400 hover:text-slate-700"
                  >
                    <X size={13} />
                  </button>
                ) : (
                  <kbd className="whitespace-nowrap rounded-md border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-500 shadow-sm">
                    Ctrl K
                  </kbd>
                )}
              </form>

              {searchOpen && renderQuickDropdown(globalQuery, () => submitGlobalSearch())}
            </div>

            {!installed && (
              <button
                type="button"
                onClick={triggerInstall}
                title="Install as Desktop or Mobile App"
                className="inline-flex h-10 shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 text-[12px] font-semibold text-slate-700 shadow-sm transition hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700 sm:px-3"
              >
                <Download size={15} className="text-orange-600" />
                <span className="hidden sm:inline">Install App</span>
              </button>
            )}

            {can('catalogue:write') && (
              <button
                type="button"
                onClick={() => go('add-model')}
                className="hidden h-10 items-center gap-1.5 rounded-xl bg-orange-600 px-3.5 text-[12px] font-semibold text-white shadow-sm transition hover:bg-orange-700 active:scale-[0.98] xl:inline-flex"
              >
                <Plus size={15} /> New Model
              </button>
            )}

            <div className="relative" ref={notifRef}>
              <button
                type="button"
                aria-label={`Notifications${pendingAllocations ? ` (${pendingAllocations} pending)` : ''}`}
                aria-expanded={notifOpen}
                onClick={() => setNotifOpen((o) => !o)}
                className="relative flex h-10 w-10 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-600 transition hover:bg-slate-50 hover:text-slate-900"
              >
                <Bell size={17} />
                {pendingAllocations > 0 && (
                  <span className="absolute right-2 top-2 h-2 w-2 rounded-full bg-orange-600 ring-2 ring-white" />
                )}
              </button>
              {notifOpen && (
                <div className="fixed inset-x-3 top-[calc(70px+env(safe-area-inset-top,0px))] z-30 max-h-[calc(100dvh-92px)] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-3.5 shadow-lift sm:absolute sm:inset-x-auto sm:right-0 sm:top-full sm:mt-2 sm:w-80">
                  <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                    <span className="text-[12.5px] font-bold text-slate-900">Notifications</span>
                    <span className="rounded-full bg-orange-50 px-2 py-0.5 font-mono text-[10px] font-semibold text-orange-700">
                      {pendingAllocations} pending
                    </span>
                  </div>
                  {pendingAllocations > 0 ? (
                    <div className="mt-2.5 space-y-1.5">
                      {pendingList.slice(0, 4).map((a) => (
                        <button
                          key={a.id}
                          type="button"
                          onClick={() => go('allocations')}
                          className="flex w-full items-start gap-2.5 rounded-xl p-2 text-left transition hover:bg-slate-50"
                        >
                          <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-700">
                            <PackageCheck size={14} />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="block truncate text-[12px] font-semibold text-slate-900">{a.material}</span>
                            <span className="block truncate text-[11px] text-slate-500">
                              {a.requestedByName} · {a.qty}
                            </span>
                          </span>
                        </button>
                      ))}
                      <button
                        type="button"
                        onClick={() => go('allocations')}
                        className="mt-2 w-full rounded-xl bg-slate-900 py-2 text-center text-[11.5px] font-semibold text-white transition hover:bg-orange-600"
                      >
                        Open Material Approvals
                      </button>
                    </div>
                  ) : (
                    <div className="py-5 text-center">
                      <p className="text-[12.5px] font-medium text-slate-700">All caught up</p>
                      <p className="mt-0.5 text-[11px] text-slate-500">No pending material approvals right now.</p>
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className="mx-0.5 h-7 w-px bg-slate-200" aria-hidden="true" />

            <div className="relative" ref={headerUserRef}>
              <button
                type="button"
                className="flex items-center gap-2.5 rounded-xl border border-transparent p-1 pr-2 transition hover:border-slate-200 hover:bg-slate-50"
                aria-label={`Account menu for ${currentUser.name}`}
                aria-haspopup="menu"
                aria-expanded={headerUserMenu}
                onClick={() => setHeaderUserMenu((o) => !o)}
              >
                <span className={`${avatarCls(currentUser.tint)} !h-8 !w-8 !text-[10.5px]`}>{currentUser.initials}</span>
                <span className="hidden text-left xl:block">
                  <span className="block text-[12px] font-semibold leading-tight text-slate-900">{currentUser.name.split(' ')[0]}</span>
                  <span className="block text-[10.5px] capitalize leading-tight text-slate-500">{currentUser.role}</span>
                </span>
                <ChevronDown size={14} className="hidden text-slate-400 xl:block" />
              </button>

              {headerUserMenu && (
                <div className="absolute right-0 top-full z-30 mt-2 w-[min(224px,calc(100vw-1.5rem))] max-h-[calc(100dvh-92px)] overflow-y-auto rounded-2xl border border-slate-200 bg-white p-1.5 shadow-lift" role="menu">
                  <div className="border-b border-slate-100 px-3 py-2">
                    <div className="truncate text-[12.5px] font-semibold text-slate-900">{currentUser.name}</div>
                    <div className="truncate text-[11px] capitalize text-slate-500">
                      {currentUser.role}
                      {currentUser.designation ? ` · ${currentUser.designation}` : ''}
                    </div>
                  </div>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => go('users')}
                    className="mt-1 flex w-full items-center gap-2 rounded-xl px-3 py-2 text-[12px] font-medium text-slate-700 transition hover:bg-slate-50 hover:text-slate-900"
                  >
                    <Users size={14} className="text-slate-500" /> Team &amp; Permissions
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => go('security')}
                    className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-[12px] font-medium text-slate-700 transition hover:bg-slate-50 hover:text-slate-900"
                  >
                    <Smartphone size={14} className="text-slate-500" /> Security &amp; 2FA
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => go('settings')}
                    className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-[12px] font-medium text-slate-700 transition hover:bg-slate-50 hover:text-slate-900"
                  >
                    <Settings2 size={14} className="text-slate-500" /> Workspace Settings
                  </button>
                  <div className="my-1 border-t border-slate-100" />
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setHeaderUserMenu(false)
                      logout()
                    }}
                    className="flex w-full items-center gap-2 rounded-xl px-3 py-2 text-[12px] font-medium text-rose-700 transition hover:bg-rose-50"
                  >
                    <LogOut size={14} /> Sign out
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        <main
          id="main-content"
          tabIndex={-1}
          className="mx-auto max-w-[1520px] pb-[calc(5.5rem+env(safe-area-inset-bottom))] pl-[max(0.875rem,env(safe-area-inset-left))] pr-[max(0.875rem,env(safe-area-inset-right))] pt-5 focus:outline-none sm:px-7 sm:pt-8 lg:pb-12 xl:px-10"
        >
          <div className="relative mb-5 md:hidden" ref={mobileSearchBoxRef}>
            <form
              onSubmit={(e) => {
                e.preventDefault()
                submitGlobalSearch(globalQuery)
              }}
              className="flex gap-2"
            >
              <div className="flex h-11 min-w-0 flex-1 items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 shadow-sm focus-within:border-orange-500 focus-within:ring-4 focus-within:ring-orange-500/15">
                <Search size={15} className="shrink-0 text-slate-400" aria-hidden="true" />
                <input
                  type="search"
                  aria-label="Jump to model, order, or page"
                  value={globalQuery}
                  onFocus={() => setMobileSearchOpen(true)}
                  onChange={(e) => {
                    setGlobalQuery(e.target.value)
                    setCatalogueQuery(e.target.value)
                    setMobileSearchOpen(true)
                  }}
                  placeholder="Jump to model, order, or page…"
                  className="min-w-0 w-full border-0 bg-transparent p-0 text-[16px] text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-0 sm:text-[13px]"
                />
                {globalQuery && (
                  <button
                    type="button"
                    aria-label="Clear search"
                    onClick={() => {
                      setGlobalQuery('')
                      setCatalogueQuery('')
                    }}
                    className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:text-slate-700"
                  >
                    <X size={14} />
                  </button>
                )}
              </div>
              <button type="submit" className="h-11 shrink-0 rounded-xl bg-slate-900 px-3.5 text-[12.5px] font-semibold text-white">
                Search
              </button>
            </form>
            {mobileSearchOpen && renderQuickDropdown(globalQuery, () => submitGlobalSearch(globalQuery))}
          </div>

          {!installed && canPrompt && !installDismissed && (
            <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-orange-200/90 bg-gradient-to-r from-orange-50 via-white to-amber-50/70 px-4 py-3 text-[12.5px] text-slate-800 shadow-sm">
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-orange-600 text-white shadow-sm">
                  <MonitorSmartphone size={17} />
                </span>
                <div className="min-w-0">
                  <div className="font-semibold text-slate-900">Install Yindu Ops as an app</div>
                  <div className="text-[11.5px] text-slate-600">Launch full-screen from your {android || ios ? 'home screen' : 'desktop'} with instant QR &amp; AI access.</div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button type="button" onClick={triggerInstall} className="rounded-xl bg-slate-900 px-3.5 py-2 text-[12px] font-semibold text-white transition hover:bg-orange-600">
                  Install App
                </button>
                <button type="button" onClick={dismissInstallBanner} aria-label="Dismiss install prompt" className="flex h-8 w-8 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700">
                  <X size={15} />
                </button>
              </div>
            </div>
          )}

          {(currentUser.must_change_password || !currentUser.totp_enabled) && page !== 'security' && (
            <div className="mb-5 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50/90 px-4 py-3 text-[12.5px] text-amber-950">
              <div className="flex items-center gap-2.5">
                <ShieldCheck size={16} className="shrink-0 text-amber-700" aria-hidden="true" />
                <span>
                  {currentUser.must_change_password
                    ? 'You are using a temporary password. Update your password and enable Google Authenticator 2FA.'
                    : 'Protect your account by linking Google Authenticator 2FA.'}
                </span>
              </div>
              <button
                type="button"
                onClick={() => go('security')}
                className="rounded-xl bg-slate-900 px-3 py-1.5 text-[11.5px] font-semibold text-white transition hover:bg-orange-600"
              >
                {currentUser.must_change_password ? 'Secure account' : 'Set up 2FA'}
              </button>
            </div>
          )}

          <div key={page}>
            {page === 'dashboard' && <Dashboard go={go} />}
            {page === 'catalogue' && <Catalogue go={go} query={catalogueQuery} setQuery={setCatalogueQuery} />}
            {page === 'add-model' && <AddModel go={go} />}
            {page === 'model-detail' && <ModelDetail go={go} modelNo={detailModelNo} fallbackModel={detailModel} startEdit={detailEdit} />}
            {page === 'similarity' && <Similarity go={go} fromModelNo={similarityFrom} initialQuery={similarityQuery} />}
            {page === 'excel' && <ExcelImport go={go} />}
            {page === 'date-search' && <DateSearch go={go} initialFilter={dateSearchFilter} />}
            {page === 'orders' && <Orders go={go} tab={orderTab} setTab={setOrderTab} />}
            {page === 'samples' && <SampleDispatched go={go} initialModelNo={samplesModelNo} />}
            {page === 'order-tracing' && <OrderTracing go={go} initialModelNo={tracingModelNo} />}
            {page === 'pricing' && <PricingManagement go={go} initialModelNo={pricingModelNo} />}
            {page === 'allocations' && <Allocations />}
            {page === 'qr' && <QrLabels />}
            {page === 'qr-scan' && <QrScanner go={go} />}
            {page === 'users' && <UsersPage go={go} />}
            {page === 'reports' && <Reports />}
            {page === 'security' && <SecurityPage />}
            {page === 'settings' && <SettingsPage go={go} />}
          </div>

          <footer className="mt-12 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-5 text-[11.5px] text-slate-500">
            <span>
              {db.settings.company} <span className="mx-1.5 text-slate-300">·</span> Internal Operations Workspace
            </span>
            <span className="flex items-center gap-2">
              <span className={`h-2 w-2 rounded-full ${backendOnline ? 'bg-emerald-500' : 'bg-amber-500'}`} aria-hidden="true" />
              {backendOnline ? 'Connected to operations server' : 'Running in offline browser mode'}
            </span>
          </footer>
        </main>
      </div>

      <nav
        aria-label="Mobile bottom navigation"
        className="fixed inset-x-0 bottom-0 z-20 border-t border-slate-200/90 bg-white/95 pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] shadow-[0_-8px_24px_-12px_rgba(15,23,42,0.14)] backdrop-blur-xl lg:hidden"
      >
        <div className="grid grid-cols-5">
          {[
            { id: 'dashboard', label: 'Overview', icon: LayoutDashboard },
            { id: 'catalogue', label: 'Library', icon: Grid2X2 },
            { id: 'qr-scan', label: 'Scan QR', icon: ScanLine, featured: true },
            { id: 'orders', label: 'Orders', icon: Shirt },
          ].map(({ id, label, icon: Icon, featured }) => {
            const active = isActive(id)
            return (
              <button
                key={id}
                type="button"
                onClick={() => go(id)}
                aria-current={active ? 'page' : undefined}
                className={`relative flex min-h-[56px] flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[10.5px] font-semibold transition ${
                  active ? 'text-orange-600' : 'text-slate-500 hover:text-slate-900'
                }`}
              >
                {active && <span className="absolute top-0 h-[2.5px] w-8 rounded-b-full bg-orange-600" aria-hidden="true" />}
                <span
                  className={`flex h-7 w-10 items-center justify-center rounded-xl transition ${
                    featured
                      ? active
                        ? 'bg-orange-600 text-white shadow-sm'
                        : 'bg-orange-50 text-orange-600'
                      : active
                        ? 'bg-orange-50 text-orange-600'
                        : ''
                  }`}
                >
                  <Icon size={18} strokeWidth={active || featured ? 2.2 : 1.85} aria-hidden="true" />
                </span>
                <span className="truncate leading-tight">{label}</span>
              </button>
            )
          })}
          <button
            type="button"
            onClick={() => setMenuOpen(true)}
            aria-expanded={menuOpen}
            aria-label="Open full navigation menu"
            className="relative flex min-h-[56px] flex-col items-center justify-center gap-0.5 px-1 py-1.5 text-[10.5px] font-semibold text-slate-500 transition hover:text-slate-900"
          >
            <span className="relative flex h-7 w-10 items-center justify-center rounded-xl">
              <Menu size={18} strokeWidth={1.85} aria-hidden="true" />
              {((isOwner && pendingAllocations > 0) || currentUser?.must_change_password) && (
                <span className="absolute right-1.5 top-1 h-2 w-2 rounded-full bg-orange-600 ring-2 ring-white" />
              )}
            </span>
            <span className="truncate leading-tight">More</span>
          </button>
        </div>
      </nav>

      {installModalOpen && (
        <Modal
          title="Install Yindu Ops App"
          sub="Use this workspace as a standalone app on both desktop and mobile devices."
          onClose={() => setInstallModalOpen(false)}
        >
          <div className="space-y-4 text-[13px] text-slate-600">
            {canPrompt ? (
              <div className="rounded-2xl border border-orange-200 bg-orange-50/70 p-4">
                <p className="font-semibold text-slate-900">Ready for one-click install on this device</p>
                <p className="mt-1 text-[12px] text-slate-600">Install Yindu Ops to your applications menu or home screen for full-screen access.</p>
                <button
                  type="button"
                  onClick={async () => {
                    const res = await promptInstall()
                    if (res.outcome === 'accepted') {
                      setInstallModalOpen(false)
                      showToast('Yindu Ops installed successfully!')
                    }
                  }}
                  className={`${btnPrimary} mt-3`}
                >
                  <Download size={14} /> Install Now
                </button>
              </div>
            ) : (
              <>
                {ios ? (
                  <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                    <div className="flex items-center gap-2 font-semibold text-slate-900">
                      <Smartphone size={16} className="text-orange-600" /> iPhone &amp; iPad (Safari)
                    </div>
                    <ol className="mt-2.5 list-decimal space-y-1.5 pl-5 text-[12.5px] leading-relaxed text-slate-700">
                      <li>
                        Tap the <Share size={13} className="mx-0.5 inline text-slate-900" aria-hidden="true" /> <strong>Share</strong> button in Safari&apos;s toolbar.
                      </li>
                      <li>
                        Scroll down and tap <strong>Add to Home Screen</strong>.
                      </li>
                      <li>
                        Tap <strong>Add</strong> — launch <strong>Yindu Ops</strong> full-screen from your Home Screen.
                      </li>
                    </ol>
                  </div>
                ) : (
                  <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                    <div className="flex items-center gap-2 font-semibold text-slate-900">
                      <MonitorSmartphone size={16} className="text-orange-600" /> Desktop &amp; Android Install
                    </div>
                    <ul className="mt-2.5 list-disc space-y-1.5 pl-5 text-[12.5px] leading-relaxed text-slate-700">
                      <li>
                        <strong>Desktop (Chrome / Edge):</strong> Click the <strong>Install app</strong> icon on the right side of the address bar, or open browser menu → <strong>Save and share → Install page as app</strong>.
                      </li>
                      <li>
                        <strong>Android (Chrome):</strong> Tap the <strong>⋮ menu</strong> at the top-right and select <strong>Install app</strong> or <strong>Add to Home screen</strong>.
                      </li>
                      <li>
                        <strong>iPhone / iPad (Safari):</strong> Tap <strong>Share</strong> → <strong>Add to Home Screen</strong>.
                      </li>
                    </ul>
                  </div>
                )}
              </>
            )}
            <div className="flex justify-end">
              <button type="button" className={btnGhost} onClick={() => setInstallModalOpen(false)}>
                Done
              </button>
            </div>
          </div>
        </Modal>
      )}

      {pendingNav && (
        <ConfirmDialog
          title="Discard unsaved changes?"
          message={`You have unsaved changes in ${pendingNav.label || 'this form'}. If you leave now, those changes will be lost.`}
          confirmLabel="Discard & Go Back"
          cancelLabel="Keep Editing"
          danger
          onConfirm={() => {
            const run = pendingNav.run
            setPendingNav(null)
            clearDirty()
            run?.()
          }}
          onClose={() => setPendingNav(null)}
        />
      )}

      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="toast fixed bottom-[calc(4.75rem+env(safe-area-inset-bottom))] left-3 right-3 z-50 flex items-center gap-3 rounded-2xl border border-slate-700 bg-slate-900/95 px-4 py-3 text-[12.5px] font-medium text-white shadow-lift backdrop-blur-md sm:left-auto sm:right-5 sm:max-w-md lg:bottom-5"
        >
          <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-500/20 text-emerald-400">
            <Check size={13} />
          </span>
          <span className="min-w-0 flex-1">{toast}</span>
          <button
            type="button"
            aria-label="Dismiss notification"
            onClick={() => setToast('')}
            className="ml-1 rounded-lg p-1 text-slate-400 transition hover:bg-white/10 hover:text-white"
          >
            <X size={14} />
          </button>
        </div>
      )}
    </div>
    </NavigationProvider>
  )
}

class AppErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }
  static getDerivedStateFromError(error) {
    return { error }
  }
  render() {
    if (this.state.error) {
      return (
        <div className="flex min-h-dvh items-center justify-center bg-[var(--bg-canvas)] p-6">
          <div className="panel max-w-md space-y-3 p-6 text-center">
            <h1 className="font-display text-[20px] text-slate-900">Something went wrong</h1>
            <p className="text-[12.5px] text-slate-600">{String(this.state.error?.message || 'An unexpected UI error occurred.')}</p>
            <button type="button" className={btnPrimary} onClick={() => window.location.reload()}>
              Reload Page
            </button>
          </div>
        </div>
      )
    }
    return this.props.children
  }
}

export default function App() {
  return (
    <AppErrorBoundary>
      <StoreProvider>
        <Shell />
      </StoreProvider>
    </AppErrorBoundary>
  )
}
