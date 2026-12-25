import { useEffect, useMemo, useState } from 'react'
import QRCode from 'qrcode'
import { CalendarRange, ChevronLeft, ChevronRight, Download, Filter, LayoutGrid, List, Loader2, Pencil, Plus, QrCode, RotateCcw, Search, Sparkles, Upload, X } from 'lucide-react'
import { apiFetchModelsPage } from '../lib/api.js'
import { CATEGORIES } from '../lib/seed.js'
import { fmtDate, fmtINR, useStore } from '../lib/store.jsx'
import { AiImageSearchModal } from '../components/ModelPicker.jsx'
import { Badge, EmptyState, PageHeader, btnGhost, btnPrimary, btnSmall } from '../components/ui.jsx'

export const qrPayload = (m) => `YINDUARTS|${m.qrId}|${m.modelNo}|${window.location.origin}/#/model/${m.modelNo}`

export function QrImage({ text, size = 150 }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    let alive = true
    QRCode.toDataURL(text, { width: 260, margin: 1 })
      .then((u) => {
        if (alive) setSrc(u)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [text])
  return src ? (
    <img src={src} alt="Model QR code" style={{ width: size, height: size }} className="h-auto max-w-full rounded-lg" />
  ) : (
    <div style={{ width: size, height: size }} className="max-w-full animate-pulse rounded-lg bg-slate-200" />
  )
}

export async function downloadQr(m) {
  const url = await QRCode.toDataURL(qrPayload(m), { width: 512, margin: 2 })
  const a = document.createElement('a')
  a.href = url
  a.download = `${m.modelNo}-qr.png`
  a.click()
}

const PAGE_SIZE = 12

export default function Catalogue({ go, query, setQuery }) {
  const { db, backend, catalogueMeta, exportModelsExcel, can, showToast } = useStore()
  const [category, setCategory] = useState('All Models')
  const [maker, setMaker] = useState('All')
  const [sort, setSort] = useState('newest')
  const [dateField, setDateField] = useState('model_date')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [monthYear, setMonthYear] = useState('')
  const [view, setView] = useState('grid')
  const [page, setPage] = useState(1)
  const [exporting, setExporting] = useState(false)
  const [aiSearchOpen, setAiSearchOpen] = useState(false)
  const [serverPage, setServerPage] = useState({ loading: false, items: [], total: 0, facets: null })

  const isOnline = backend?.status === 'online'

  const categories = useMemo(
    () => [
      'All Models',
      ...new Set([
        ...CATEGORIES,
        ...(serverPage.facets?.categories || catalogueMeta?.categories || []),
        ...db.models.map((m) => m.category).filter(Boolean),
      ]),
    ],
    [db.models, serverPage.facets, catalogueMeta],
  )
  const makers = useMemo(
    () => [
      ...new Set([
        ...(serverPage.facets?.makers || catalogueMeta?.makers || []),
        ...db.models.map((m) => m.maker).filter(Boolean),
      ]),
    ].sort(),
    [db.models, serverPage.facets, catalogueMeta],
  )

  useEffect(() => {
    if (!isOnline) return
    let cancelled = false
    const timer = setTimeout(async () => {
      setServerPage((s) => ({ ...s, loading: true }))
      const [yrStr, moStr] = monthYear ? monthYear.split('-') : ['', '']
      try {
        const res = await apiFetchModelsPage({
          q: (query || '').trim() || undefined,
          category: category === 'All Models' ? undefined : category,
          maker: maker === 'All' ? undefined : maker,
          dateField: fromDate || toDate || monthYear ? dateField : undefined,
          from: fromDate || undefined,
          to: toDate || undefined,
          year: yrStr ? Number(yrStr) : undefined,
          month: moStr ? Number(moStr) : undefined,
          sort,
          includeFacets: page === 1,
          limit: PAGE_SIZE,
          offset: (page - 1) * PAGE_SIZE,
        })
        if (!cancelled) {
          setServerPage((prev) => ({
            loading: false,
            items: res.items || [],
            total: res.total ?? 0,
            facets: res.facets || prev.facets,
          }))
        }
      } catch {
        if (!cancelled) setServerPage((s) => ({ ...s, loading: false }))
      }
    }, 140)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [isOnline, query, category, maker, sort, dateField, fromDate, toDate, monthYear, page, db.models.length])

  const localFiltered = useMemo(() => {
    if (isOnline) return []
    const q = (query || '').trim().toLowerCase()
    const list = db.models.filter((m) => {
      const am = m.aiMetadata || {}
      const hay = [
        m.modelNo,
        m.name,
        m.category,
        m.maker,
        m.material,
        m.description,
        m.qrId,
        am.name,
        am.category,
        am.work_type,
        am.material,
        am.description,
        ...(am.colors || []),
        ...(am.motifs || []),
        ...(am.tags || []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase()
      const mDate = m.modelDate || m.createdAt || ''
      if (fromDate && mDate < fromDate) return false
      if (toDate && mDate > toDate) return false
      if (monthYear && !mDate.startsWith(monthYear)) return false
      return (
        (!q || hay.includes(q)) &&
        (category === 'All Models' || m.category === category || am.category === category) &&
        (maker === 'All' || m.maker === maker)
      )
    })
    return [...list].sort((a, b) => {
      if (q && a.modelNo.toLowerCase() === q) return -1
      if (q && b.modelNo.toLowerCase() === q) return 1
      if (sort === 'oldest') return (a.createdAtFull || a.createdAt).localeCompare(b.createdAtFull || b.createdAt)
      if (sort === 'model_date') return (b.modelDate || b.createdAt || '').localeCompare(a.modelDate || a.createdAt || '')
      if (sort === 'updated') return (b.updatedAtFull || b.createdAtFull || '').localeCompare(a.updatedAtFull || a.createdAtFull || '')
      if (sort === 'modelNo') return a.modelNo.localeCompare(b.modelNo)
      if (sort === 'costHigh') return Number(b.cost) - Number(a.cost)
      return (b.createdAtFull || b.createdAt).localeCompare(a.createdAtFull || a.createdAt)
    })
  }, [isOnline, db.models, query, category, maker, sort, fromDate, toDate, monthYear])

  const totalCount = isOnline ? serverPage.total : localFiltered.length
  const pages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE))
  const pageItems = isOnline ? serverPage.items : localFiltered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
  const hasActiveFilters = Boolean(query || category !== 'All Models' || maker !== 'All' || fromDate || toDate || monthYear)

  useEffect(() => {
    setPage(1)
  }, [query, category, maker, sort, dateField, fromDate, toDate, monthYear])

  const resetFilters = () => {
    setQuery('')
    setCategory('All Models')
    setMaker('All')
    setSort('newest')
    setFromDate('')
    setToDate('')
    setMonthYear('')
  }

  const handleExportExcel = async () => {
    if (!totalCount || exporting) return
    setExporting(true)
    const [yrStr, moStr] = monthYear ? monthYear.split('-') : ['', '']
    try {
      await exportModelsExcel({
        models: localFiltered.length ? localFiltered : pageItems,
        q: query,
        category: category === 'All Models' ? '' : category,
        maker: maker === 'All' ? '' : maker,
        dateField: fromDate || toDate || monthYear ? dateField : '',
        from: fromDate,
        to: toDate,
        year: yrStr,
        month: moStr,
      })
      showToast(`Exported ${totalCount} model(s) with embedded photographs`)
    } catch (err) {
      showToast(err?.message || 'Could not export models to Excel.')
    } finally {
      setExporting(false)
    }
  }

  const totalLibraryModels = isOnline ? (catalogueMeta?.total || serverPage.total || db.models.length) : db.models.length
  const totalLibraryPhotos = isOnline
    ? (serverPage.facets?.total_photos || catalogueMeta?.totalPhotos || db.models.reduce((s, m) => s + (m.photoCount ?? m.photos.length), 0))
    : db.models.reduce((s, m) => s + (m.photoCount ?? m.photos.length), 0)

  return (
    <>
      <PageHeader
        eyebrow="Model Photo Catalogue"
        title="Model Library"
        sub={`${totalLibraryModels.toLocaleString('en-IN')} models · ${totalLibraryPhotos.toLocaleString('en-IN')} photographs. Open any model to inspect photos, orders, costing, and print its unique QR label.`}
        actions={
          <>
            <button type="button" className={btnGhost} disabled={exporting || !totalCount} onClick={handleExportExcel}>
              {exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              {exporting ? 'Exporting…' : 'Export Excel'}
            </button>
            <button
              type="button"
              className="inline-flex h-10 items-center justify-center gap-2 rounded-xl border border-orange-300 bg-orange-50 px-3.5 text-[12.5px] font-semibold text-orange-700 shadow-sm transition hover:bg-orange-100 active:scale-[0.98]"
              onClick={() => setAiSearchOpen(true)}
            >
              <Sparkles size={15} /> AI Image Search
            </button>
            {can('catalogue:write') && (
              <button type="button" className={btnGhost} onClick={() => go('add-model')}>
                <Upload size={14} /> Bulk Upload
              </button>
            )}
            {can('catalogue:write') && (
              <button type="button" className={btnPrimary} onClick={() => go('add-model')}>
                <Plus size={15} /> Add New Model
              </button>
            )}
          </>
        }
      />

      <div className="mb-4 flex items-center gap-2 overflow-x-auto pb-1.5" role="tablist" aria-label="Browse by category">
        {categories.map((c) => {
          const active = category === c
          return (
            <button
              key={c}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setCategory(c)}
              className={`whitespace-nowrap rounded-full px-3.5 py-2 text-[12px] font-semibold transition ${
                active
                  ? 'bg-slate-900 text-white shadow-sm'
                  : 'border border-slate-200 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900'
              }`}
            >
              {c}
            </button>
          )
        })}
        <button
          type="button"
          className="ml-auto flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-orange-200 bg-orange-50 px-3.5 py-2 text-[12px] font-semibold text-orange-700 transition hover:bg-orange-100"
          onClick={() => go('qr-scan')}
        >
          <QrCode size={13} /> Scan QR
        </button>
      </div>

      <search className="panel mb-5 space-y-3 p-3.5 sm:p-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center">
          <div className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50/70 px-3 focus-within:border-orange-500 focus-within:bg-white focus-within:ring-4 focus-within:ring-orange-500/15 sm:gap-2.5 sm:px-3.5">
            <Search size={15} className="shrink-0 text-slate-400" aria-hidden="true" />
            <input
              type="search"
              aria-label="Search models"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Model number, name, category, maker, or craft tag…"
              className="min-w-0 w-full border-0 bg-transparent p-0 text-[13px] text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-0"
            />
            <button
              type="button"
              onClick={() => setAiSearchOpen(true)}
              className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-orange-50 px-2.5 py-1 text-[11px] font-semibold text-orange-700 transition hover:bg-orange-100"
              title="Upload or pick a photo for AI Image Search"
            >
              <Sparkles size={12} /> <span className="hidden min-[380px]:inline">AI Image Search</span>
            </button>
            {query && (
              <button type="button" onClick={() => setQuery('')} aria-label="Clear search" className="shrink-0 rounded p-1 text-slate-400 hover:text-slate-700">
                <X size={14} />
              </button>
            )}
          </div>

          <div className="grid grid-cols-[1fr_1fr_auto] items-center gap-2 sm:flex sm:flex-wrap">
            <span className="hidden items-center gap-1.5 text-[11.5px] font-semibold text-slate-500 sm:flex">
              <Filter size={13} aria-hidden="true" /> Filters
            </span>
            <select className="inp min-w-0 sm:!w-[160px]" value={maker} onChange={(e) => setMaker(e.target.value)} aria-label="Filter by maker">
              <option value="All">All makers</option>
              {makers.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
            <select className="inp min-w-0 sm:!w-[155px]" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort models">
              <option value="newest">Newest first</option>
              <option value="oldest">Oldest first</option>
              <option value="model_date">Model date</option>
              <option value="updated">Recently updated</option>
              <option value="modelNo">Model number</option>
              <option value="costHigh">Cost: high → low</option>
            </select>
            <div className="flex h-10 items-center rounded-xl border border-slate-200 bg-slate-100 p-1" role="group" aria-label="View mode">
              <button
                type="button"
                onClick={() => setView('grid')}
                aria-label="Grid view"
                aria-pressed={view === 'grid'}
                className={`flex h-8 w-8 items-center justify-center rounded-lg transition ${view === 'grid' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-900'}`}
              >
                <LayoutGrid size={15} />
              </button>
              <button
                type="button"
                onClick={() => setView('list')}
                aria-label="List view"
                aria-pressed={view === 'list'}
                className={`flex h-8 w-8 items-center justify-center rounded-lg transition ${view === 'list' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-500 hover:text-slate-900'}`}
              >
                <List size={15} />
              </button>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-2.5 text-[12px]">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
            <CalendarRange size={13} /> Date Filter
          </span>
          <select className="inp !h-9 !w-auto !text-[12px]" value={dateField} onChange={(e) => setDateField(e.target.value)} aria-label="Date field">
            <option value="model_date">Model Date</option>
            <option value="created_at">Created Date</option>
            <option value="updated_at">Last Updated</option>
            <option value="order_date">Order Date</option>
            <option value="dispatch_date">Dispatch Date</option>
            <option value="delivery_date">Delivery Date</option>
          </select>
          <input
            type="month"
            className="inp !h-9 !w-auto !text-[12px]"
            value={monthYear}
            onChange={(e) => setMonthYear(e.target.value)}
            aria-label="Filter by month"
            title="Monthly view filter"
          />
          <input
            type="date"
            className="inp !h-9 !w-auto !text-[12px]"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            aria-label="From date"
            title="From date"
          />
          <span className="text-slate-400">to</span>
          <input
            type="date"
            className="inp !h-9 !w-auto !text-[12px]"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            aria-label="To date"
            title="To date"
          />
          {serverPage.loading && <Loader2 size={14} className="ml-auto animate-spin text-orange-600" />}
        </div>
      </search>

      <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
        <p className="text-[12.5px] text-slate-600">
          {totalCount > 0 ? (
            <>
              Showing <strong className="font-semibold text-slate-900 tabular-nums">{(page - 1) * PAGE_SIZE + 1}–{Math.min(page * PAGE_SIZE, totalCount)}</strong> of{' '}
              <strong className="font-semibold text-slate-900 tabular-nums">{totalCount.toLocaleString('en-IN')}</strong> model{totalCount === 1 ? '' : 's'}
            </>
          ) : (
            <>
              <strong className="font-semibold text-slate-900">0</strong> results
            </>
          )}
          {query ? (
            <>
              {' '}
              for “<span className="font-semibold text-slate-900">{query}</span>”
            </>
          ) : null}
          {category !== 'All Models' ? (
            <>
              {' '}
              in <span className="font-semibold text-slate-900">{category}</span>
            </>
          ) : null}
        </p>
        {hasActiveFilters && (
          <button type="button" onClick={resetFilters} className={btnSmall}>
            <RotateCcw size={12} /> Clear all filters
          </button>
        )}
      </div>

      {pageItems.length ? (
        view === 'grid' ? (
          <div className="grid grid-cols-1 gap-3.5 min-[380px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 xl:gap-4">
            {pageItems.map((m, i) => (
              <article
                key={m.id}
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                    e.preventDefault()
                    go('model-detail', { modelNo: m.modelNo })
                  }
                }}
                className="product-card group animate-in cursor-pointer"
                style={{ animationDelay: `${i * 25}ms` }}
                onClick={() => go('model-detail', { modelNo: m.modelNo })}
              >
                <div className="relative flex aspect-[4/4.2] items-center justify-center overflow-hidden bg-slate-50 p-2">
                  <img
                    src={m.thumbPhotos?.[0] || m.photos[0]}
                    alt={m.name}
                    loading="lazy"
                    className="h-full w-full rounded-lg object-contain transition duration-500 group-hover:scale-[1.03]"
                  />
                  <div className="absolute left-3 top-3 rounded-lg bg-white/95 px-2.5 py-1 font-mono text-[10.5px] font-bold text-slate-900 shadow-sm backdrop-blur-sm">
                    {m.modelNo}
                  </div>
                  <div className="absolute bottom-3 right-3 flex items-center gap-1.5 opacity-100 transition lg:opacity-0 lg:group-hover:opacity-100 focus-within:opacity-100">
                    {can('catalogue:write') && (
                      <button
                        type="button"
                        aria-label={`Edit ${m.modelNo}`}
                        title="Edit model"
                        onClick={(e) => {
                          e.stopPropagation()
                          go('model-detail', { modelNo: m.modelNo, model: m, startEdit: true })
                        }}
                        className="flex h-9 w-9 items-center justify-center rounded-full bg-white/95 text-slate-800 shadow-md backdrop-blur-sm transition hover:bg-orange-600 hover:text-white"
                      >
                        <Pencil size={14} />
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={`Open ${m.modelNo} QR details`}
                      title="Model QR & detail"
                      onClick={(e) => {
                        e.stopPropagation()
                        go('model-detail', { modelNo: m.modelNo })
                      }}
                      className="flex h-9 w-9 items-center justify-center rounded-full bg-slate-900/85 text-white shadow-md backdrop-blur-sm transition hover:bg-orange-600"
                    >
                      <QrCode size={14} />
                    </button>
                  </div>
                </div>
                  <div className="px-3.5 pb-3.5 pt-3 sm:px-4 sm:pb-4 sm:pt-3.5">
                    <h3 className="truncate text-[13.5px] font-semibold text-slate-900 group-hover:text-orange-600">{m.name}</h3>
                    <div className="mt-1 flex items-center justify-between gap-2 text-[11.5px] text-slate-500">
                      <span className="truncate">{m.category}</span>
                      <span className="whitespace-nowrap">
                        {(m.photoCount ?? m.photos.length)} photo{(m.photoCount ?? m.photos.length) === 1 ? '' : 's'}
                      </span>
                    </div>
                    {m.remarks && (
                      <div className="mt-1 truncate text-[11px] text-amber-800/90" title={m.remarks}>
                        Note: {m.remarks}
                      </div>
                    )}
                    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-1.5 border-t border-slate-100 pt-2.5 text-[11.5px]">
                      <span className="min-w-0 truncate text-slate-500">{m.maker || fmtDate(m.modelDate || m.createdAt)}</span>
                      <span className="flex shrink-0 items-center gap-1.5">
                        <span className="hidden min-[440px]:inline-flex">
                          <Badge tone="clay">
                            <QrCode size={10} /> QR
                          </Badge>
                        </span>
                        <span className="font-mono font-bold text-slate-900 tabular-nums">{fmtINR(m.cost)}</span>
                      </span>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <section className="panel overflow-hidden">
              <div className="divide-y divide-slate-200 md:hidden">
                {pageItems.map((m) => (
                  <article
                    key={m.id}
                    className="flex items-center gap-3 p-3.5 transition hover:bg-slate-50"
                    onClick={() => go('model-detail', { modelNo: m.modelNo })}
                  >
                    <img src={m.thumbPhotos?.[0] || m.photos[0]} alt="" loading="lazy" className="h-14 w-16 shrink-0 rounded-xl bg-slate-50 object-contain p-0.5 ring-1 ring-slate-200" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11px] font-bold text-orange-600">{m.modelNo}</span>
                        <span className="font-mono text-[12px] font-bold text-slate-900 tabular-nums">{fmtINR(m.cost)}</span>
                      </div>
                      <h3 className="mt-0.5 truncate text-[13.5px] font-semibold text-slate-900">{m.name}</h3>
                      <div className="mt-0.5 truncate text-[11.5px] text-slate-500">
                        {m.category} · {m.maker || '—'} · {m.photoCount ?? m.photos.length} photo{(m.photoCount ?? m.photos.length) === 1 ? '' : 's'}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      {can('catalogue:write') && (
                        <button
                          type="button"
                          className={btnSmall}
                          onClick={(e) => {
                            e.stopPropagation()
                            go('model-detail', { modelNo: m.modelNo, model: m, startEdit: true })
                          }}
                        >
                          <Pencil size={12} /> Edit
                        </button>
                      )}
                      <button
                        type="button"
                        className={btnSmall}
                        onClick={(e) => {
                          e.stopPropagation()
                          go('model-detail', { modelNo: m.modelNo })
                        }}
                      >
                        <QrCode size={12} /> Open
                      </button>
                    </div>
                  </article>
                ))}
              </div>
              <div className="table-wrapper hidden md:block" tabIndex={0} role="region" aria-label="Models table">
              <table className="tbl min-w-[760px]">
                <thead>
                  <tr>
                    <th scope="col">Model</th>
                    <th scope="col">Category</th>
                    <th scope="col">Maker</th>
                    <th scope="col">Material</th>
                    <th scope="col">Remarks</th>
                    <th scope="col">Photos</th>
                    <th scope="col">Cost</th>
                    <th scope="col" className="!text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {pageItems.map((m) => (
                    <tr key={m.id} className="cursor-pointer" onClick={() => go('model-detail', { modelNo: m.modelNo })}>
                      <td>
                        <div className="flex items-center gap-3">
                          <img src={m.thumbPhotos?.[0] || m.photos[0]} alt="" loading="lazy" className="h-11 w-14 rounded-lg bg-slate-50 object-contain p-0.5 ring-1 ring-slate-200" />
                          <span>
                            <span className="block font-mono text-[11.5px] font-bold text-orange-600">{m.modelNo}</span>
                            <span className="block text-[13px] font-semibold text-slate-900">{m.name}</span>
                          </span>
                        </div>
                      </td>
                      <td>{m.category}</td>
                      <td>{m.maker || '—'}</td>
                      <td className="max-w-[160px] truncate text-slate-600">{m.material || '—'}</td>
                      <td className="max-w-[180px] truncate text-[12px] text-slate-600">{m.remarks || '—'}</td>
                      <td className="font-mono tabular-nums">{m.photoCount ?? m.photos.length}</td>
                      <td className="font-mono font-bold text-slate-900 tabular-nums">{fmtINR(m.cost)}</td>
                      <td className="!text-right">
                        <span className="inline-flex items-center gap-1.5">
                          {can('catalogue:write') && (
                            <button
                              type="button"
                              className={btnSmall}
                              onClick={(e) => {
                                e.stopPropagation()
                                go('model-detail', { modelNo: m.modelNo, model: m, startEdit: true })
                              }}
                            >
                              <Pencil size={12} /> Edit
                            </button>
                          )}
                          <button
                            type="button"
                            className={btnSmall}
                            onClick={(e) => {
                              e.stopPropagation()
                              go('model-detail', { modelNo: m.modelNo })
                            }}
                          >
                            <QrCode size={12} /> Open
                          </button>
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )
      ) : (
        <EmptyState
          icon={Search}
          title="No models match your filters"
          sub="Try clearing a filter, searching a model number (e.g. YN-4821), or running an AI visual search."
          action={
            <div className="flex flex-wrap justify-center gap-2">
              {hasActiveFilters && (
                <button type="button" className={btnGhost} onClick={resetFilters}>
                  <RotateCcw size={14} /> Reset filters
                </button>
              )}
              {query && (
                <button type="button" className={btnPrimary} onClick={() => go('similarity', { initialQuery: query })}>
                  <Sparkles size={14} /> Try AI Semantic Search
                </button>
              )}
              {can('catalogue:write') && (
                <button type="button" className={btnGhost} onClick={() => go('add-model')}>
                  <Plus size={14} /> Register a model
                </button>
              )}
            </div>
          }
        />
      )}

      {pages > 1 && (
        <nav aria-label="Catalogue pagination" className="mt-7 flex items-center justify-center gap-2.5">
          <button type="button" className={btnSmall} disabled={page <= 1} onClick={() => setPage(page - 1)}>
            <ChevronLeft size={14} /> Prev
          </button>
          <span className="rounded-lg border border-slate-200 bg-white px-3 py-1 font-mono text-[11.5px] font-semibold text-slate-600 tabular-nums">
            Page {page} / {pages}
          </span>
          <button type="button" className={btnSmall} disabled={page >= pages} onClick={() => setPage(page + 1)}>
            Next <ChevronRight size={14} />
          </button>
        </nav>
      )}

      <AiImageSearchModal
        open={aiSearchOpen}
        onClose={() => setAiSearchOpen(false)}
        title="AI Image Search · Model Library"
        sub="Upload a photograph or pick an existing model photo to find matching designs. Click any result to open its full details."
        actionLabel="Open Model"
        onSelectModel={(m) => go('model-detail', { modelNo: m.modelNo, model: m })}
      />
    </>
  )
}
