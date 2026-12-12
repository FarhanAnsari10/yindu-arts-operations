import { useEffect, useMemo, useState } from 'react'
import QRCode from 'qrcode'
import { ChevronLeft, ChevronRight, Filter, Plus, QrCode, Search, Upload, X } from 'lucide-react'
import { CATEGORIES } from '../lib/seed.js'
import { fmtINR, useStore } from '../lib/store.jsx'
import { Badge, EmptyState, PageHeader, btnGhost, btnPrimary, btnSmall } from '../components/ui.jsx'

export const qrPayload = (m) => `YINDUARTS|${m.qrId}|${m.modelNo}|${window.location.origin}/#/model/${m.modelNo}`

export function QrImage({ text, size = 150 }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    let alive = true
    QRCode.toDataURL(text, { width: 260, margin: 1 }).then((u) => { if (alive) setSrc(u) }).catch(() => {})
    return () => { alive = false }
  }, [text])
  return src ? <img src={src} alt="Model QR code" style={{ width: size, height: size }} /> : <div style={{ width: size, height: size }} className="animate-pulse rounded-lg bg-[#efe9e0]" />
}

export async function downloadQr(m) {
  const url = await QRCode.toDataURL(qrPayload(m), { width: 512, margin: 2 })
  const a = document.createElement('a'); a.href = url; a.download = `${m.modelNo}-qr.png`; a.click()
}

const PAGE_SIZE = 12

export default function Catalogue({ go, query, setQuery }) {
  const { db, can } = useStore()
  const [category, setCategory] = useState('All Models')
  const [maker, setMaker] = useState('All')
  const [sort, setSort] = useState('newest')
  const [page, setPage] = useState(1)

  const makers = useMemo(() => [...new Set(db.models.map((m) => m.maker).filter(Boolean))].sort(), [db.models])
  const filtered = useMemo(() => {
    const q = (query || '').trim().toLowerCase()
    let list = db.models.filter((m) => {
      const hay = `${m.modelNo} ${m.name} ${m.category} ${m.maker} ${m.material} ${m.qrId}`.toLowerCase()
      return (!q || hay.includes(q))
        && (category === 'All Models' || m.category === category)
        && (maker === 'All' || m.maker === maker)
    })
    return [...list].sort((a, b) => {
      if (q && a.modelNo.toLowerCase() === q) return -1
      if (q && b.modelNo.toLowerCase() === q) return 1
      if (sort === 'oldest') return a.createdAt.localeCompare(b.createdAt)
      if (sort === 'modelNo') return a.modelNo.localeCompare(b.modelNo)
      if (sort === 'costHigh') return Number(b.cost) - Number(a.cost)
      return b.createdAt.localeCompare(a.createdAt)
    })
  }, [db.models, query, category, maker, sort])
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const pageItems = filtered.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)

  useEffect(() => { setPage(1) }, [query, category, maker, sort])

  return (
    <>
      <PageHeader
        eyebrow="Model Photo Catalogue"
        title="Model Library"
        sub={`${db.models.length} models · ${db.models.reduce((s, m) => s + m.photos.length, 0)} photographs · designed for up to ${db.settings.photoCapacity.toLocaleString('en-IN')}. Every model carries a unique QR — open a model to download or print its label.`}
        actions={<>
          <button className={btnGhost} onClick={() => go('similarity')}><Search size={14} /> Search by Photo</button>
          {can('catalogue:write') && <button className={btnGhost} onClick={() => go('add-model')}><Upload size={14} /> Bulk Upload</button>}
          {can('catalogue:write') && <button className={btnPrimary} onClick={() => go('add-model')}><Plus size={15} /> Add New Model</button>}
        </>}
      />

      <div className="mb-4 flex gap-1.5 overflow-x-auto pb-1" role="tablist" aria-label="Browse by category">
        {['All Models', ...CATEGORIES].map((c) => (
          <button key={c} role="tab" aria-selected={category === c} onClick={() => setCategory(c)}
            className={`whitespace-nowrap rounded-full px-3.5 py-2 text-[10px] font-semibold transition ${category === c ? 'bg-ink text-white shadow-sm' : 'border border-line bg-white/70 text-[#716960] hover:bg-white'}`}>{c}</button>
        ))}
        <button className="ml-auto flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-clay/40 bg-[#fdf3ec] px-3.5 py-2 text-[10px] font-semibold text-clay transition hover:bg-[#fbe9dc]" onClick={() => go('qr-scan')}><QrCode size={12} /> Scan QR</button>
      </div>

      <div className="panel mb-5 flex flex-col gap-3 p-4 lg:flex-row lg:items-center">
        <div className="flex h-10 flex-1 items-center gap-2 rounded-xl border border-line bg-white/80 px-3">
          <Search size={15} className="shrink-0 text-[#91877e]" />
          <input aria-label="Search models" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Model number, name, category, or maker…" className="w-full border-0 bg-transparent p-0 text-[12px] placeholder:text-[#a49b92] focus:ring-0" />
          {query && <button onClick={() => setQuery('')} aria-label="Clear search" className="text-muted hover:text-ink"><X size={14} /></button>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="flex items-center gap-1.5 text-[10px] font-semibold text-muted"><Filter size={12} /> Filters</span>
          <select className="inp !w-[160px]" value={maker} onChange={(e) => setMaker(e.target.value)} aria-label="Filter by maker">
            <option>All</option>{makers.map((c) => <option key={c}>{c}</option>)}
          </select>
          <select className="inp !w-[150px]" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Sort models">
            <option value="newest">Newest first</option><option value="oldest">Oldest first</option><option value="modelNo">Model number</option><option value="costHigh">Cost: high → low</option>
          </select>
        </div>
      </div>

      <p className="mb-3 text-[11px] text-muted">{filtered.length} result{filtered.length === 1 ? '' : 's'}{query ? <> for “<span className="font-semibold text-ink">{query}</span>”</> : null}{category !== 'All Models' ? <> in <span className="font-semibold text-ink">{category}</span></> : null}</p>

      {pageItems.length ? (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4 xl:gap-4">
          {pageItems.map((m, i) => (
            <article key={m.id} className="product-card group animate-in cursor-pointer" style={{ animationDelay: `${i * 40}ms` }} onClick={() => go('model-detail', { modelNo: m.modelNo })}>
              <div className="relative aspect-[1.48] overflow-hidden bg-[#efe9e0]">
                <img src={m.photos[0]} alt={m.name} loading="lazy" className="h-full w-full object-cover transition duration-700 group-hover:scale-[1.055]" />
                <div className="absolute left-3 top-3 rounded-md bg-[#fbf8f2]/90 px-2 py-1 font-mono text-[9px] text-[#60574e]">{m.modelNo}</div>
                <button aria-label={`Open ${m.modelNo} QR details`} title="Model QR & detail"
                  onClick={(e) => { e.stopPropagation(); go('model-detail', { modelNo: m.modelNo }) }}
                  className="absolute bottom-3 right-3 flex h-8 w-8 items-center justify-center rounded-full bg-ink/75 text-white opacity-0 shadow-sm transition hover:bg-clay group-hover:opacity-100"><QrCode size={14} /></button>
              </div>
              <div className="px-3.5 pb-3.5 pt-3">
                <h3 className="truncate text-[11px] font-semibold">{m.name}</h3>
                <div className="mt-1 flex items-center justify-between gap-1 text-[9px] text-muted"><span className="truncate">{m.category}</span><span className="whitespace-nowrap">{m.photos.length} photo{m.photos.length === 1 ? '' : 's'}</span></div>
                <div className="mt-1.5 flex items-center justify-between text-[9px]"><span className="truncate text-[#9b9188]">{m.maker || '—'}</span><span className="flex items-center gap-1.5"><Badge tone="clay"><QrCode size={9} /> QR</Badge><span className="font-mono font-semibold text-[#716960]">{fmtINR(m.cost)}</span></span></div>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <EmptyState icon={Search} title="No models match your search" sub="Try a model number (e.g. YN-4821) or clear the category/maker filters." action={can('catalogue:write') && <button className={btnPrimary} onClick={() => go('add-model')}><Plus size={14} /> Register a model</button>} />
      )}

      {pages > 1 && (
        <div className="mt-6 flex items-center justify-center gap-2">
          <button className={btnSmall} disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={13} /> Prev</button>
          <span className="px-2 font-mono text-[11px] text-muted">Page {page} / {pages}</span>
          <button className={btnSmall} disabled={page >= pages} onClick={() => setPage(page + 1)}>Next <ChevronRight size={13} /></button>
        </div>
      )}
    </>
  )
}
