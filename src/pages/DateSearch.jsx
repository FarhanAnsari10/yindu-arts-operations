import { useMemo, useState } from 'react'
import { CalendarRange, Download, FileSpreadsheet, RotateCcw, Search, TriangleAlert } from 'lucide-react'
import { exportRecordsToExcel, recognizedDateFields, recordDateValue } from '../lib/excel.js'
import { fmtDate, useStore } from '../lib/store.jsx'
import { Badge, EmptyState, Field, PageHeader, StatCard, btnGhost, btnPrimary, btnSmall, inputCls } from '../components/ui.jsx'

const PAGE = 25
const isoDay = (d) => d.toISOString().slice(0, 10)

export default function DateSearch({ go }) {
  const { db, can } = useStore()
  const [dateField, setDateField] = useState('Order Date')
  const [mode, setMode] = useState('range')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [exact, setExact] = useState('')
  const [text, setText] = useState('')
  const [page, setPage] = useState(1)

  const catalogueNos = useMemo(() => new Set(db.models.map((m) => m.modelNo.toLowerCase())), [db.models])
  const dateFields = useMemo(() => {
    const f = recognizedDateFields(db.excelRecords)
    return f.length ? f : ['Order Date', 'Material Dispatch Date']
  }, [db.excelRecords])

  const filtered = useMemo(() => {
    const q = text.trim().toLowerCase()
    return db.excelRecords.filter((r) => {
      const v = recordDateValue(r, dateField)
      if (mode === 'exact' && exact && v !== exact) return false
      if (mode === 'range') {
        if (from && (!v || v < from)) return false
        if (to && (!v || v > to)) return false
      }
      if (q && !`${r.modelNo} ${r.designName} ${r.customer} ${r.material} ${r.maker || ''} ${r.sheet} ${Object.values(r.raw || {}).join(' ')}`.toLowerCase().includes(q)) return false
      return true
    })
  }, [db.excelRecords, dateField, mode, exact, from, to, text])

  const pages = Math.max(1, Math.ceil(filtered.length / PAGE))
  const pageRows = filtered.slice((page - 1) * PAGE, page * PAGE)
  const unmatchedCount = db.excelRecords.filter((r) => r.modelNo && !catalogueNos.has(r.modelNo.toLowerCase())).length

  const preset = (kind) => {
    const now = new Date(); const startOf = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x }
    setMode('range'); setPage(1)
    if (kind === 'today') { setFrom(isoDay(now)); setTo(isoDay(now)) }
    if (kind === '7') { const a = startOf(now); a.setDate(a.getDate() - 6); setFrom(isoDay(a)); setTo(isoDay(now)) }
    if (kind === '30') { const a = startOf(now); a.setDate(a.getDate() - 29); setFrom(isoDay(a)); setTo(isoDay(now)) }
    if (kind === 'reset') { setFrom(''); setTo(''); setExact(''); setText('') }
  }

  return (
    <>
      <PageHeader
        eyebrow="Advanced Search"
        title="Advanced Date Search"
        sub="Search imported Excel records by exact date or inclusive range on Order Date, Material Dispatch Date — or any recognised date column from your workbook. Original worksheet + row references stay visible on every match."
        actions={<>
          <button className={btnGhost} onClick={() => go('excel')}><FileSpreadsheet size={14} /> Excel Manager</button>
          <button className={btnPrimary} disabled={!filtered.length} onClick={() => exportRecordsToExcel(filtered, `yindu-date-search-${dateField.replace(/\s+/g, '-').toLowerCase()}.xlsx`)}><Download size={14} /> Export Matched Records</button>
        </>}
      />

      <section className="mb-6 grid grid-cols-2 gap-3 xl:grid-cols-4 xl:gap-4">
        <StatCard label="Imported records" value={db.excelRecords.length} hint="All workbooks" icon={FileSpreadsheet} accent="clay" index={1} />
        <StatCard label="Matched records" value={filtered.length} hint="Current filters" icon={Search} accent="sage" index={2} />
        <StatCard label="Date columns" value={dateFields.length} hint={dateFields[0] || '—'} icon={CalendarRange} accent="blue" index={3} />
        <StatCard label="Unmatched photos" value={unmatchedCount} hint="Model not in catalogue" icon={TriangleAlert} accent="gold" index={4} />
      </section>

      <section className="panel overflow-hidden">
        <div className="px-5 pb-4 pt-5 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-[19px]">Matched Records ({filtered.length})</h2>
              <p className="mt-0.5 text-[11px] text-muted">Exact-date mode jumps to one day; range mode is inclusive on both ends.</p>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button className={btnSmall} onClick={() => preset('today')}>Today</button>
              <button className={btnSmall} onClick={() => preset('7')}>Last 7 Days</button>
              <button className={btnSmall} onClick={() => preset('30')}>Last 30 Days</button>
              <button className={btnSmall} onClick={() => preset('reset')}><RotateCcw size={11} /> Reset Filters</button>
            </div>
          </div>

          <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-[1.3fr_.9fr_.8fr_1fr_1fr]">
            <Field label="Code, artisan, or material">
              <div className="relative"><span className="absolute left-3 top-1/2 -translate-y-1/2 text-[#91877e]"><Search size={14} /></span>
                <input className="inp !pl-9" value={text} onChange={(e) => { setText(e.target.value); setPage(1) }} placeholder="Code, artisan, or material" /></div>
            </Field>
            <Field label="Date column">
              <select className={inputCls} value={dateField} onChange={(e) => { setDateField(e.target.value); setPage(1) }}>
                {dateFields.map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
            </Field>
            <Field label="Mode">
              <select className={inputCls} value={mode} onChange={(e) => setMode(e.target.value)}>
                <option value="range">Date range (inclusive)</option><option value="exact">Exact date</option>
              </select>
            </Field>
            {mode === 'exact' ? (
              <Field label="Exact date"><input className={inputCls} type="date" value={exact} onChange={(e) => { setExact(e.target.value); setPage(1) }} /></Field>
            ) : (
              <>
                <Field label="From (inclusive)"><input className={inputCls} type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(1) }} /></Field>
                <Field label="To (inclusive)"><input className={inputCls} type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(1) }} /></Field>
              </>
            )}
          </div>
        </div>

        {pageRows.length ? (
          <>
            <div className="max-h-[520px] overflow-auto border-t border-line/70">
              <table className="tbl min-w-[900px]">
                <thead className="sticky top-0"><tr><th>Source (sheet · row)</th><th>Model</th><th>Design / Party</th><th>Qty</th><th>Order Date</th><th>Material Dispatch Date</th><th>Status</th><th></th></tr></thead>
                <tbody>
                  {pageRows.map((r) => {
                    const unmatchedRow = r.modelNo && !catalogueNos.has(r.modelNo.toLowerCase())
                    const inRange = recordDateValue(r, dateField)
                    return (
                      <tr key={r.id} className={inRange && ((mode === 'range' && (!from || inRange >= from) && (!to || inRange <= to)) || (mode === 'exact' && exact && inRange === exact)) ? 'bg-[#fdf6ef]' : ''}>
                        <td><div className="whitespace-nowrap font-mono text-[10px] text-[#716960]">{r.sheet} · row {r.row}</div><div className="max-w-[170px] truncate text-[9px] text-[#a49b92]">{r.sourceFile}</div></td>
                        <td><span className="font-mono text-[10px] font-semibold text-clay">{r.modelNo || '—'}</span>{unmatchedRow && <span className="block"><Badge tone="rose">photo unmatched</Badge></span>}</td>
                        <td><span className="block max-w-[200px] truncate">{r.designName || '—'}</span><span className="block max-w-[200px] truncate text-[10px] text-muted">{r.customer || r.material || ''}</span></td>
                        <td className="font-mono text-[10px]">{r.qty || '—'}</td>
                        <td className="whitespace-nowrap">{fmtDate(r.orderDate)}</td>
                        <td className="whitespace-nowrap">{fmtDate(r.dispatchDate)}</td>
                        <td>{r.status ? <Badge tone={r.status.toLowerCase().includes('complet') ? 'sage' : 'gold'}>{r.status}</Badge> : '—'}</td>
                        <td>{r.modelNo && !unmatchedRow && <button className={btnSmall} onClick={() => go('model-detail', { modelNo: r.modelNo })}>Open</button>}</td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {pages > 1 && (
              <div className="flex items-center justify-between border-t border-line/70 px-5 py-3">
                <span className="font-mono text-[10px] text-muted">Page {page} / {pages} · {filtered.length} matched</span>
                <div className="flex gap-2"><button className={btnSmall} disabled={page <= 1} onClick={() => setPage(page - 1)}>Prev</button><button className={btnSmall} disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</button></div>
              </div>
            )}
          </>
        ) : (
          <div className="border-t border-line/70">
            <EmptyState icon={CalendarRange} title="No records match" sub={db.excelRecords.length ? 'Widen the range, pick another date column, or clear the text search.' : 'Nothing imported yet — import a workbook in Excel Manager first, then search it here by date.'}
              action={!db.excelRecords.length && can('excel:import') ? <button className={btnPrimary} onClick={() => go('excel')}><FileSpreadsheet size={14} /> Go to Excel Manager</button> : undefined} />
          </div>
        )}
      </section>
    </>
  )
}
