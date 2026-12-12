import { useMemo, useState } from 'react'
import { Download, Printer, QrCode, Search, X } from 'lucide-react'
import { downloadQr, QrImage, qrPayload } from './Catalogue.jsx'
import { useStore } from '../lib/store.jsx'
import { Badge, EmptyState, PageHeader, StatCard, btnGhost, btnPrimary, inputCls } from '../components/ui.jsx'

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

  const toggle = (id) => setSelected((prev) => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n })
  const downloadAll = async () => {
    if (!chosen.length) return showToast('Select at least one model.')
    for (const m of chosen) { await downloadQr(m); await new Promise((r) => setTimeout(r, 350)) }
    showToast(`${chosen.length} QR code(s) downloaded`)
  }
  const print = () => {
    if (!chosen.length) return showToast('Select at least one model.')
    setPrintIds(chosen.map((m) => m.id))
    setTimeout(() => window.print(), 450)
  }

  const Label = ({ m, forPrint }) => (
    <div className="flex flex-col items-center rounded-xl border border-line bg-white p-3 text-center" style={forPrint ? { breakInside: 'avoid' } : undefined}>
      <QrImage text={qrPayload(m)} size={forPrint ? 110 : 120} />
      <div className="mt-2 font-mono text-[10px] font-bold">{m.modelNo}</div>
      <div className="max-w-[160px] truncate text-[10px] font-medium">{m.name}</div>
      <div className="truncate text-[9px] text-muted">{m.category}</div>
      <div className="mt-0.5 font-mono text-[8px] text-[#a49b92]">{m.qrId}</div>
      {!forPrint && (
        <div className="mt-2 flex gap-1.5">
          <button className="flex h-7 items-center gap-1 rounded-lg border border-line px-2 text-[9px] font-medium text-[#716960] hover:bg-paper" onClick={() => downloadQr(m)}><Download size={11} /> PNG</button>
        </div>
      )}
    </div>
  )

  return (
    <>
      <PageHeader
        eyebrow="Automatic QR generation"
        title="QR labels"
        sub="Every registered model receives one unique QR (duplicates are prevented at registration). Scanning it after sign-in opens that exact model — try it: the payload links to /#/model/<MODEL-NO>."
        actions={<>
          <button className={btnGhost} onClick={downloadAll} disabled={!chosen.length}><Download size={14} /> Download selected ({chosen.length})</button>
          <button className={btnPrimary} onClick={print} disabled={!chosen.length}><Printer size={15} /> Print labels</button>
        </>}
      />

      <section className="mb-6 grid grid-cols-2 gap-3 xl:grid-cols-4 xl:gap-4">
        <StatCard label="Models with QR" value={db.models.length} hint="Auto-generated at registration" icon={QrCode} accent="clay" index={1} />
        <StatCard label="Unique QR codes" value={uniqueQr} hint={uniqueQr === db.models.length ? 'No duplicates ✓' : '⚠ Duplicate QR detected'} icon={QrCode} accent="sage" index={2} />
        <StatCard label="Selected for print" value={chosen.length} hint="Tick labels below" icon={Printer} accent="blue" index={3} />
        <StatCard label="Copies per label" value={copies} hint="Applied when printing" icon={CopyIcon} accent="gold" index={4} />
      </section>

      <div className="panel mb-5 flex flex-col gap-3 p-4 lg:flex-row lg:items-center">
        <div className="flex h-10 flex-1 items-center gap-2 rounded-xl border border-line bg-white/80 px-3">
          <Search size={15} className="shrink-0 text-[#91877e]" />
          <input aria-label="Search models for QR labels" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Search model number, name or QR id…" className="w-full border-0 bg-transparent p-0 text-[12px] placeholder:text-[#a49b92] focus:ring-0" />
          {query && <button onClick={() => setQuery('')} aria-label="Clear search" className="text-muted hover:text-ink"><X size={14} /></button>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button className="flex h-9 items-center rounded-lg border border-line bg-white/70 px-3 text-[10px] font-medium text-[#716960] hover:bg-white" onClick={() => setSelected(new Set(filtered.map((m) => m.id)))}>Select visible</button>
          <button className="flex h-9 items-center rounded-lg border border-line bg-white/70 px-3 text-[10px] font-medium text-[#716960] hover:bg-white" onClick={() => setSelected(new Set())}>Clear</button>
          <label className="flex items-center gap-2 text-[10px] font-semibold text-muted">Copies
            <select className="inp !h-9 !w-[76px]" value={copies} onChange={(e) => setCopies(Number(e.target.value))} aria-label="Copies per label">
              {[1, 2, 4, 6].map((n) => <option key={n} value={n}>{n}×</option>)}
            </select>
          </label>
        </div>
      </div>

      {filtered.length ? (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4">
          {filtered.map((m) => (
            <div key={m.id} className="relative">
              <Label m={m} />
              <label className={`absolute left-2.5 top-2.5 flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border text-white shadow-sm transition ${selected.has(m.id) ? 'border-clay bg-clay' : 'border-line bg-white/85 text-transparent hover:border-clay'}`} title={selected.has(m.id) ? 'Selected for print/download' : 'Select for print/download'}>
                <input type="checkbox" className="sr-only" checked={selected.has(m.id)} onChange={() => toggle(m.id)} aria-label={`Select ${m.modelNo} labels`} />
                <QrCode size={12} className={selected.has(m.id) ? 'text-white' : 'text-[#b7aa9d]'} />
              </label>
            </div>
          ))}
        </div>
      ) : <EmptyState icon={Search} title="No models match" sub="Try another model number or QR id." />}

      <p className="mt-4 text-[10px] leading-relaxed text-muted">
        Payload format: <span className="font-mono">YINDUARTS|&lt;QR-ID&gt;|&lt;MODEL-NO&gt;|&lt;app-url&gt;/#/model/&lt;MODEL-NO&gt;</span>. Deep links resolve only for signed-in users — sign out and open a QR link to see the login gate, then sign in and the model opens directly. {can('catalogue:write') ? 'New models get a QR automatically from Model Library → Add new model.' : ''}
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

function CopyIcon(props) { return <QrCode {...props} /> }
