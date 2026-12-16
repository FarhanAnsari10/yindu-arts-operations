import { useMemo, useState } from 'react'
import { Check, Download, Printer, QrCode, Search, X } from 'lucide-react'
import { downloadQr, QrImage, qrPayload } from './Catalogue.jsx'
import { useStore } from '../lib/store.jsx'
import { EmptyState, PageHeader, StatCard, btnGhost, btnPrimary, btnSmall } from '../components/ui.jsx'

export default function QrLabels() {
  const { db, showToast, can } = useStore()
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState(() => new Set(db.models.map((m) => m.id)))
  const [copies, setCopies] = useState(1)
  const [printIds, setPrintIds] = useState([])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return db.models.filter((m) => !q || `${m.modelNo} ${m.name} ${m.category} ${m.qrId}`.toLowerCase().includes(q))
  }, [db.models, query])

  const uniqueQr = new Set(db.models.map((m) => m.qrId)).size
  const chosen = db.models.filter((m) => selected.has(m.id))

  const toggle = (id) =>
    setSelected((prev) => {
      const n = new Set(prev)
      n.has(id) ? n.delete(id) : n.add(id)
      return n
    })

  const downloadAll = async () => {
    if (!chosen.length) return showToast('Select at least one model.')
    for (const m of chosen) {
      await downloadQr(m)
      await new Promise((r) => setTimeout(r, 350))
    }
    showToast(`${chosen.length} QR code(s) downloaded`)
  }

  const print = () => {
    if (!chosen.length) return showToast('Select at least one model.')
    setPrintIds(chosen.map((m) => m.id))
    setTimeout(() => window.print(), 450)
  }

  const Label = ({ m, forPrint }) => {
    const isSel = selected.has(m.id)
    return (
      <div
        onClick={!forPrint ? () => toggle(m.id) : undefined}
        onKeyDown={
          !forPrint
            ? (e) => {
                if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) {
                  e.preventDefault()
                  toggle(m.id)
                }
              }
            : undefined
        }
        tabIndex={!forPrint ? 0 : undefined}
        role={!forPrint ? 'checkbox' : undefined}
        aria-checked={!forPrint ? isSel : undefined}
        aria-label={!forPrint ? `Select ${m.modelNo} ${m.name}` : undefined}
        className={`flex flex-col items-center rounded-2xl border bg-white p-4 text-center transition ${
          !forPrint ? 'cursor-pointer select-none' : ''
        } ${
          !forPrint && isSel
            ? 'border-orange-500 shadow-card ring-1 ring-orange-500/20'
            : 'border-slate-200 shadow-sm hover:border-slate-300'
        }`}
        style={forPrint ? { breakInside: 'avoid' } : undefined}
      >
        <div className="rounded-xl border border-slate-200 bg-white p-2">
          <QrImage text={qrPayload(m)} size={forPrint ? 110 : 122} />
        </div>
        <div className="mt-2.5 font-mono text-[11.5px] font-bold text-slate-900">{m.modelNo}</div>
        <div className="w-full max-w-full truncate text-[12px] font-semibold text-slate-900">{m.name}</div>
        <div className="w-full max-w-full truncate text-[10.5px] text-slate-500">{m.category}</div>
        <div className="mt-0.5 font-mono text-[9.5px] text-slate-500">{m.qrId}</div>
        {!forPrint && (
          <div className="mt-3 flex gap-1.5">
            <button
              type="button"
              className={btnSmall}
              onClick={(e) => {
                e.stopPropagation()
                downloadQr(m)
              }}
            >
              <Download size={12} /> PNG
            </button>
          </div>
        )}
      </div>
    )
  }

  return (
    <>
      <PageHeader
        eyebrow="Automatic QR generation"
        title="QR labels"
        sub="Click any label card below to select it for printing or PNG download. Scanning a label opens that exact model for signed-in staff."
        actions={
          <>
            <button type="button" className={btnGhost} onClick={downloadAll} disabled={!chosen.length}>
              <Download size={14} /> Download selected ({chosen.length})
            </button>
            <button type="button" className={btnPrimary} onClick={print} disabled={!chosen.length}>
              <Printer size={15} /> Print labels
            </button>
          </>
        }
      />

      <section className="mb-6 grid grid-cols-1 gap-3.5 min-[360px]:grid-cols-2 xl:grid-cols-4 xl:gap-4">
        <StatCard label="Models with QR" value={db.models.length} hint="Auto-generated at registration" icon={QrCode} accent="clay" index={1} />
        <StatCard label="Unique QR codes" value={uniqueQr} hint={uniqueQr === db.models.length ? 'All codes unique' : 'Duplicate QR detected'} icon={QrCode} accent="sage" index={2} />
        <StatCard label="Selected for print" value={chosen.length} hint="Click any card to toggle" icon={Printer} accent="blue" index={3} />
        <StatCard label="Copies per label" value={copies} hint="Applied when printing" icon={CopyIcon} accent="gold" index={4} />
      </section>

      <div className="panel mb-5 flex flex-col gap-3 p-4 lg:flex-row lg:items-center">
        <div className="flex h-10 min-w-0 flex-1 items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50/70 px-3.5 focus-within:border-orange-500 focus-within:bg-white focus-within:ring-4 focus-within:ring-orange-500/15">
          <Search size={15} className="shrink-0 text-slate-400" aria-hidden="true" />
          <input
            type="search"
            aria-label="Search models for QR labels"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search model number, name, or QR ID…"
            className="min-w-0 w-full border-0 bg-transparent p-0 text-[13px] text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-0"
          />
          {query && (
            <button type="button" onClick={() => setQuery('')} aria-label="Clear search" className="rounded p-0.5 text-slate-400 hover:text-slate-700">
              <X size={14} />
            </button>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={btnSmall} onClick={() => setSelected(new Set(filtered.map((m) => m.id)))}>
            Select visible
          </button>
          <button type="button" className={btnSmall} onClick={() => setSelected(new Set())}>
            Clear
          </button>
          <label className="flex items-center gap-2 text-[11.5px] font-semibold text-slate-600">
            Copies
            <select
              className="inp !h-9 !w-[78px]"
              value={copies}
              onChange={(e) => setCopies(Number(e.target.value))}
              aria-label="Copies per label"
            >
              {[1, 2, 4, 6].map((n) => (
                <option key={n} value={n}>
                  {n}×
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {filtered.length ? (
        <div className="grid grid-cols-1 gap-3.5 min-[380px]:grid-cols-2 sm:grid-cols-3 xl:grid-cols-4">
          {filtered.map((m) => {
            const isSel = selected.has(m.id)
            return (
              <div key={m.id} className="relative">
                <Label m={m} />
                <span
                  aria-hidden="true"
                  className={`pointer-events-none absolute left-3 top-3 flex h-6 w-6 items-center justify-center rounded-full border shadow-sm transition ${
                    isSel ? 'border-orange-600 bg-orange-600 text-white' : 'border-slate-300 bg-white text-transparent'
                  }`}
                >
                  <Check size={13} strokeWidth={2.6} />
                </span>
              </div>
            )
          })}
        </div>
      ) : (
        <EmptyState icon={Search} title="No models match" sub="Try another model number or QR ID." />
      )}

      <p className="mt-5 text-[11.5px] leading-relaxed text-slate-500">
        Each QR encodes its unique ID, model number, and workspace deep link.{' '}
        {can('catalogue:write') ? 'New models automatically receive a unique QR code when saved.' : ''}
      </p>

      {/* Print-only label sheet */}
      <div className="print-area" aria-hidden="true">
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 12 }}>
          {printIds.flatMap((id) => {
            const m = db.models.find((x) => x.id === id)
            return m ? Array.from({ length: copies }, (_, i) => <Label key={`${id}-${i}`} m={m} forPrint />) : []
          })}
        </div>
      </div>
    </>
  )
}

function CopyIcon(props) {
  return <QrCode {...props} />
}
