import { useEffect, useRef, useState } from 'react'
import { BarChart3, Bell, CalendarDays, Check, ChevronDown, ChevronRight, FileSpreadsheet, Grid2X2, LayoutDashboard, LogOut, Menu, PackageCheck, Plus, QrCode, ScanLine, Search, Settings2, Shirt, Sparkles, Truck, Users, X } from 'lucide-react'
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
import AddModel from './pages/AddModel.jsx'
import ModelDetail from './pages/ModelDetail.jsx'
import QrScanner from './pages/QrScanner.jsx'
import DateSearch from './pages/DateSearch.jsx'

const avatarCls = (tint = 'sage') => `avatar avatar-${tint}`

function Shell() {
  const { db, currentUser, logout, toast, setToast, showToast, isOwner } = useStore()
  const [page, setPage] = useState('dashboard')
  const [orderTab, setOrderTab] = useState('orders')
  const [menuOpen, setMenuOpen] = useState(false)
  const [userMenu, setUserMenu] = useState(false)
  const [catalogueQuery, setCatalogueQuery] = useState('')
  const [detailModelNo, setDetailModelNo] = useState('')
  const [similarityFrom, setSimilarityFrom] = useState('')
  const searchRef = useRef(null)

  const photoCount = db.models.reduce((s, m) => s + m.photos.length, 0)
  const capacityPct = Math.min(100, Math.round((photoCount / Math.max(1, db.settings.photoCapacity)) * 100))
  const pendingAllocations = db.allocations.filter((a) => a.status === 'Pending').length

  const go = (target, params = {}) => {
    if (params.openModelNo || params.modelNo) { setDetailModelNo(params.openModelNo || params.modelNo); setPage('model-detail'); setMenuOpen(false); setUserMenu(false); window.scrollTo({ top: 0, behavior: 'smooth' }); return }
    if (params.fromModelNo) setSimilarityFrom(params.fromModelNo)
    if (target === 'dispatch') { setOrderTab('dispatch'); setPage('orders') }
    else if (target === 'calendar') { setOrderTab('calendar'); setPage('orders') }
    else if (target === 'orders') { setOrderTab(params.tab || 'orders'); setPage('orders') }
    else setPage(target)
    setMenuOpen(false); setUserMenu(false)
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  // QR deep links: /#/model/YN-4821 (only resolves to the model once signed in)
  useEffect(() => {
    const parseHash = () => {
      const m = window.location.hash.match(/^#\/model\/([^/]+)/)
      if (m) { setDetailModelNo(decodeURIComponent(m[1])); setPage('model-detail') }
    }
    parseHash()
    window.addEventListener('hashchange', parseHash)
    return () => window.removeEventListener('hashchange', parseHash)
  }, [])

  useEffect(() => {
    const onKey = (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); searchRef.current?.focus(); searchRef.current?.select() }
      if (e.key === 'Escape') { setMenuOpen(false); setUserMenu(false) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  if (!currentUser) return <Login />

  const navGroups = [
    {
      heading: 'Workspace',
      items: [
        { id: 'dashboard', label: 'Overview', icon: LayoutDashboard },
        { id: 'catalogue', label: 'Model Library', icon: Grid2X2, count: db.models.length },
        { id: 'add-model', label: 'Add New Model', icon: Plus },
        { id: 'similarity', label: 'AI Visual Search', icon: Sparkles },
        { id: 'qr', label: 'QR Labels', icon: QrCode, count: db.models.length },
        { id: 'qr-scan', label: 'QR Scanner', icon: ScanLine },
      ],
    },
    {
      heading: 'Operations',
      items: [
        { id: 'excel', label: 'Excel Manager', icon: FileSpreadsheet, count: db.excelRecords.length },
        { id: 'date-search', label: 'Advanced Search', icon: Search },
        { id: 'orders', label: 'Order Management', icon: Shirt, count: db.orders.length },
        { id: 'dispatch', label: 'Dispatch Management', icon: Truck },
        { id: 'calendar', label: 'Dispatch Calendar', icon: CalendarDays },
        { id: 'allocations', label: 'Material Approvals', icon: PackageCheck, count: pendingAllocations || undefined, alert: isOwner && pendingAllocations > 0 },
      ],
    },
    {
      heading: 'Manage',
      items: [
        { id: 'reports', label: 'Reports & Logs', icon: BarChart3 },
        { id: 'users', label: 'Users & Permissions', icon: Users },
        { id: 'settings', label: 'Settings', icon: Settings2 },
      ],
    },
  ]
  const isActive = (id) => page === id
    || (page === 'model-detail' && id === 'catalogue')
    || (page === 'orders' && ['orders', 'dispatch', 'calendar'].includes(id) && ((id === 'orders' && orderTab === 'orders') || (id === 'dispatch' && orderTab === 'dispatch') || (id === 'calendar' && orderTab === 'calendar')))
  const currentLabel = page === 'model-detail' ? 'Model Detail & QR'
    : page === 'orders' ? (orderTab === 'calendar' ? 'Dispatch Calendar' : orderTab === 'dispatch' ? 'Dispatch Management' : 'Order Management')
    : navGroups.flatMap((g) => g.items).find((i) => i.id === page)?.label || 'Overview'

  const onGlobalSearch = (v) => { setCatalogueQuery(v); if (page !== 'catalogue') setPage('catalogue') }

  return (
    <div className="app-shell min-h-screen bg-paper text-ink">
      <aside className={`fixed inset-y-0 left-0 z-40 flex w-[248px] flex-col bg-[#141414] text-white transition-transform duration-300 lg:translate-x-0 ${menuOpen ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="flex h-[88px] items-center gap-3 border-b border-white/[0.08] px-6">
          <div className="brand-mark overflow-hidden border-0 bg-white"><img src="/yindu-arts-logo.png" alt="Yindu Arts Ygr emblem" className="h-full w-full object-contain" /></div>
          <div className="min-w-0">
            <div className="truncate font-display text-[15px] leading-tight tracking-wide">Yindu Arts Ygr</div>
            <div className="mt-1 truncate text-[8px] font-semibold uppercase tracking-[.22em] text-[#b5aaa0]">{db.settings.tagline}</div>
          </div>
          <button className="ml-auto rounded-lg p-2 text-stone-400 hover:bg-white/10 lg:hidden" onClick={() => setMenuOpen(false)} aria-label="Close menu"><X size={18} /></button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 pb-4 pt-6">
          {navGroups.map((g, gi) => (
            <div key={g.heading} className={gi > 0 ? 'mt-7' : ''}>
              <div className="mb-2.5 px-3 text-[10px] font-semibold uppercase tracking-[.2em] text-[#81786f]">{g.heading}</div>
              <nav className="space-y-1" aria-label={g.heading}>
                {g.items.map(({ id, label, icon: Icon, count, alert }) => (
                  <button key={id} onClick={() => go(id)} className={`nav-item ${isActive(id) ? 'nav-active' : ''}`} aria-current={isActive(id) ? 'page' : undefined}>
                    <Icon size={17} strokeWidth={1.8} /><span>{label}</span>
                    {count != null && <span className={`ml-auto rounded-md px-1.5 py-0.5 font-mono text-[10px] ${alert ? 'bg-clay text-white' : 'bg-white/[0.08] text-[#c6bbb1]'}`}>{count.toLocaleString('en-IN')}</span>}
                    {isActive(id) && <span className="nav-indicator" />}
                  </button>
                ))}
              </nav>
            </div>
          ))}
        </div>

        <div className="px-5 pb-5">
          <div className="mb-4 overflow-hidden rounded-2xl border-white/[0.09] bg-white/[0.045] p-4">
            <div className="flex items-start justify-between">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#ca704d]/15 text-[#e7a17f]"><Sparkles size={16} /></div>
              <span className="rounded-full bg-[#78836c]/20 px-2 py-1 text-[9px] font-semibold uppercase tracking-wider text-[#bbc5ad]">Local · ₹0</span>
            </div>
            <p className="mt-3 text-[12px] font-medium">Catalogue photographs</p>
            <p className="mt-0.5 text-[10px] text-[#9c9288]">{photoCount.toLocaleString('en-IN')} of {db.settings.photoCapacity.toLocaleString('en-IN')} ({capacityPct}%)</p>
            <div className="mt-2.5 h-1 overflow-hidden rounded-full bg-white/10"><div className="h-full rounded-full bg-[#d58a67] transition-all" style={{ width: `${Math.max(2, capacityPct)}%` }} /></div>
          </div>
          <div className="relative">
            <button className="flex w-full items-center gap-3 rounded-xl p-2 text-left hover:bg-white/[0.06]" onClick={() => setUserMenu(!userMenu)} aria-haspopup="menu" aria-expanded={userMenu}>
              <span className={avatarCls(currentUser.tint)}>{currentUser.initials}</span>
              <span className="min-w-0 flex-1"><span className="block truncate text-[12px] font-medium">{currentUser.name}</span><span className="block truncate text-[10px] capitalize text-[#9c9288]">{currentUser.role}{currentUser.designation ? ` · ${currentUser.designation}` : ''}</span></span>
              <ChevronDown size={15} className="text-[#887f76]" />
            </button>
            {userMenu && (
              <div className="absolute bottom-full left-0 right-0 mb-2 rounded-xl border border-line bg-white p-1.5 text-ink shadow-soft" role="menu">
                <button className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-[11px] font-medium hover:bg-paper" onClick={() => go('users')}><Users size={13} /> Team &amp; access</button>
                <button className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-[11px] font-medium text-[#ba6245] hover:bg-[#f9e9e4]" onClick={() => { setUserMenu(false); logout() }}><LogOut size={13} /> Sign out</button>
              </div>
            )}
          </div>
        </div>
      </aside>
      {menuOpen && <button aria-label="Close navigation overlay" onClick={() => setMenuOpen(false)} className="fixed inset-0 z-30 bg-black/35 lg:hidden" />}

      <div className="min-h-screen lg:pl-[248px]">
        <header className="sticky top-0 z-20 flex h-[72px] items-center justify-between border-b border-line/80 bg-paper/90 px-5 backdrop-blur-xl sm:px-8 xl:px-11">
          <div className="flex items-center gap-3">
            <button onClick={() => setMenuOpen(true)} aria-label="Open menu" className="rounded-lg p-2 hover:bg-[#eee8df] lg:hidden"><Menu size={19} /></button>
            <div className="hidden items-center gap-2 text-[11px] text-muted sm:flex"><span>Workspace</span><ChevronRight size={13} /><span className="font-medium text-ink">{currentLabel}</span></div>
            <div className="font-display text-lg sm:hidden">Yindu Arts Ygr</div>
          </div>
          <div className="flex items-center gap-2 sm:gap-3">
            <div className="hidden h-9 w-[230px] items-center gap-2 rounded-xl border border-line bg-white/70 px-3 md:flex">
              <Search size={15} className="shrink-0 text-[#91877e]" />
              <input ref={searchRef} aria-label="Search catalogue" value={catalogueQuery} onChange={(e) => onGlobalSearch(e.target.value)} placeholder="Search model no / design…" className="w-full border-0 bg-transparent p-0 text-[11px] placeholder:text-[#a49b92] focus:ring-0" />
              <kbd className="whitespace-nowrap rounded border border-line px-1 py-0.5 font-mono text-[9px] text-[#9a9189]">Ctrl K</kbd>
            </div>
            <button aria-label="Notifications" onClick={() => showToast(pendingAllocations ? `${pendingAllocations} allocation request(s) pending${isOwner ? ' — review in Allocations' : ''}` : 'You are all caught up')} className="relative rounded-xl p-2.5 text-muted hover:bg-[#eee8df]">
              <Bell size={17} />{pendingAllocations > 0 && <span className="absolute right-[8px] top-[8px] h-2 w-2 rounded-full bg-clay ring-2 ring-paper" />}
            </button>
            <div className="ml-1 h-8 w-px bg-line" />
            <button className="flex items-center gap-2 rounded-xl p-1.5 hover:bg-[#eee8df]" aria-label={`Signed in as ${currentUser.name}`} onClick={() => go('users')}>
              <span className={`${avatarCls(currentUser.tint)} !h-8 !w-8 !text-[10px]`}>{currentUser.initials}</span>
            </button>
          </div>
        </header>

        <main className="mx-auto max-w-[1500px] px-5 pb-12 pt-8 sm:px-8 sm:pt-9 xl:px-11">
          <div className="mb-5 flex gap-2 md:hidden">
            <div className="flex h-10 w-full items-center gap-2 rounded-xl border border-line bg-white/75 px-3">
              <Search size={14} className="text-muted" />
              <input aria-label="Search catalogue mobile" value={catalogueQuery} onChange={(e) => onGlobalSearch(e.target.value)} placeholder="Search models, orders…" className="w-full border-0 bg-transparent p-0 text-xs focus:ring-0" />
            </div>
          </div>

          {page === 'dashboard' && <Dashboard go={go} />}
          {page === 'catalogue' && <Catalogue go={go} query={catalogueQuery} setQuery={setCatalogueQuery} />}
          {page === 'add-model' && <AddModel go={go} />}
          {page === 'model-detail' && <ModelDetail go={go} modelNo={detailModelNo} />}
          {page === 'similarity' && <Similarity go={go} fromModelNo={similarityFrom} />}
          {page === 'excel' && <ExcelImport go={go} />}
          {page === 'date-search' && <DateSearch go={go} />}
          {page === 'orders' && <Orders go={go} tab={orderTab} setTab={setOrderTab} />}
          {page === 'allocations' && <Allocations />}
          {page === 'qr' && <QrLabels />}
          {page === 'qr-scan' && <QrScanner go={go} />}
          {page === 'users' && <UsersPage />}
          {page === 'reports' && <Reports />}
          {page === 'settings' && <SettingsPage go={go} />}

          <footer className="mt-10 flex flex-wrap items-center justify-between gap-2 border-t border-line/80 pt-4 text-[9px] text-[#a49b92]">
            <span>{db.settings.company} <span className="mx-1">·</span> Internal system — owner &amp; employees only</span>
            <span className="flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-sage" />Local build · PostgreSQL/pgvector production path in docs/BACKEND.md</span>
          </footer>
        </main>
      </div>

      {toast && (
        <div role="status" className="toast fixed bottom-5 right-5 z-50 flex max-w-[92vw] items-center gap-2.5 rounded-xl bg-ink px-4 py-3 text-[11px] font-medium text-white shadow-soft">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white/10 text-[#a8ba98]"><Check size={12} /></span>
          <span>{toast}</span>
          <button aria-label="Dismiss notification" onClick={() => setToast('')} className="ml-1 text-white/55 hover:text-white"><X size={14} /></button>
        </div>
      )}
    </div>
  )
}

export default function App() {
  return (
    <StoreProvider>
      <Shell />
    </StoreProvider>
  )
}
