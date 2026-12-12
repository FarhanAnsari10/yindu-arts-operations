import { useMemo, useRef, useState } from 'react'
import { CalendarRange, Copy, Download, FileSpreadsheet, FileUp, TriangleAlert, Upload, X } from 'lucide-react'
import { TARGET_FIELDS, autoMapHeaders, buildRecords, downloadTemplate, exportRecordsToExcel, findDuplicates, parseWorkbook, recognizedDateFields } from '../lib/excel.js'
import { useStore } from '../lib/store.jsx'
import { Badge, Field, PageHeader, StatCard, btnGhost, btnPrimary, inputCls } from '../components/ui.jsx'

export default function ExcelImport({ go }) {
  const { db, importExcelRecords, addOrdersBulk, can, showToast } = useStore()
  const fileRef = useRef(null)
  const [parsed, setParsed] = useState(null)
  const [mapping, setMapping] = useState({})
  const [activeSheet, setActiveSheet] = useState(0)
  const [skipDupes, setSkipDupes] = useState(db.settings.excelSkipDupes !== false)
  const [createOrders, setCreateOrders] = useState(false)
  const [busy, setBusy] = useState(false)
  const [lastImport, setLastImport] = useState('')

  const headers = useMemo(() => (parsed ? [...new Set(parsed.sheets.flatMap((s) => s.headers))] : []), [parsed])
  const built = useMemo(() => (parsed ? buildRecords(parsed.sheets, mapping, parsed.fileName, `imp${Date.now()}`) : []), [parsed, mapping])
  const dupes = useMemo(() => (parsed ? findDuplicates(built, db.excelRecords) : []), [parsed, built, db.excelRecords])
  const dupeIds = useMemo(() => new Set(dupes.map((d) => d.record.id)), [dupes])
  const catalogueNos = useMemo(() => new Set(db.models.map((m) => m.modelNo.toLowerCase())), [db.models])
  const unmatched = useMemo(() => built.filter((r) => r.modelNo && !catalogueNos.has(r.modelNo.toLowerCase())), [built, catalogueNos])
  const sheet = parsed?.sheets[activeSheet]
  const dateFields = useMemo(() => recognizedDateFields(db.excelRecords), [db.excelRecords])

  const onFile = async (file) => {
    if (!file) return
    setBusy(true)
    try {
      const sheets = await parseWorkbook(file)
      setMapping(autoMapHeaders([...new Set(sheets.flatMap((s) => s.headers))]))
      setParsed({ fileName: file.name, sheets }); setActiveSheet(0)
      showToast(`${file.name}: ${sheets.length} worksheet(s), ${sheets.reduce((s, x) => s + x.rowCount, 0)} rows`)
    } catch (err) { showToast(`Could not parse workbook: ${err?.message || err}`) }
    finally { setBusy(false) }
  }

  const doImport = () => {
    const recs = skipDupes ? built.filter((r) => !dupeIds.has(r.id)) : built
    const skipped = built.length - recs.length
    importExcelRecords(recs, `${parsed.fileName} · ${recs.length} rows imported${skipped ? ` · ${skipped} duplicate(s) skipped` : ''}`)
    let created = 0
    if (createOrders) {
      const orders = recs.filter((r) => r.modelNo && catalogueNos.has(r.modelNo.toLowerCase()) && Number(r.qty) > 0 && r.orderDate)
        .map((r) => ({ modelNo: r.modelNo, item: r.designName, customer: r.customer, requiredQty: Number(r.qty), orderDate: r.orderDate }))
      created = addOrdersBulk(orders)
    }
    setLastImport(`${parsed.fileName} imported (${recs.length} records${created ? `, ${created} orders created` : ''}). Search them now by exact date or range in Advanced Date Search.`)
    setParsed(null); setMapping({})
  }

  return (
    <>
      <PageHeader
        eyebrow="Import Manager"
        title="Excel Manager"
        sub="Import multi-worksheet company workbooks — columns auto-map, original workbook/worksheet/row references are preserved, duplicates and unmatched model photos are flagged before anything is saved. Then search by date in Advanced Search."
        actions={<>
          <button className={btnGhost} onClick={downloadTemplate}><Download size={14} /> Sample template</button>
          <button className={btnGhost} onClick={() => go('date-search')}><CalendarRange size={14} /> Advanced Date Search</button>
          {can('excel:import') && <button className={btnPrimary} onClick={() => fileRef.current?.click()}><FileUp size={15} /> {busy ? 'Reading…' : 'Choose Workbook'}</button>}
          <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" className="hidden" onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = '' }} />
        </>}
      />

      <section className="mb-6 grid grid-cols-2 gap-3 xl:grid-cols-4 xl:gap-4">
        <StatCard label="Imported records" value={db.excelRecords.length} hint="Across all workbooks" icon={FileSpreadsheet} accent="clay" index={1} />
        <StatCard label="Duplicates detected" value={parsed ? dupes.length : '—'} hint="Same model + dates + qty + customer" icon={Copy} accent="gold" index={2} />
        <StatCard label="Unmatched photos" value={parsed ? unmatched.length : db.excelRecords.filter((r) => r.modelNo && !catalogueNos.has(r.modelNo.toLowerCase())).length} hint="Model numbers not in catalogue" icon={TriangleAlert} accent="rose" index={3} />
        <StatCard label="Date columns recognised" value={dateFields.length} hint={dateFields.slice(0, 2).join(' · ') || 'Import to detect'} icon={CalendarRange} accent="sage" index={4} />
      </section>

      {lastImport && (
        <div className="panel mb-6 flex flex-wrap items-center justify-between gap-3 border-sage/40 bg-[#f4f7f0] px-5 py-4">
          <p className="text-[12px] font-medium text-[#4c5a43]">{lastImport}</p>
          <button className={btnPrimary} onClick={() => go('date-search')}><CalendarRange size={14} /> Open Advanced Date Search</button>
        </div>
      )}

      {parsed ? (
        <section className="panel mb-6 p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-[18px]">{parsed.fileName}</h2>
              <p className="mt-0.5 text-[11px] text-muted">{parsed.sheets.length} worksheet(s) · {built.length} data rows · review mapping, duplicates and unmatched photos before importing.</p>
            </div>
            <button className={btnGhost} onClick={() => setParsed(null)}><X size={13} /> Choose Another Workbook</button>
          </div>

          <div className="panel mt-5 p-4">
            <h3 className="text-[11px] font-semibold uppercase tracking-[.12em] text-muted">Column Mapping &amp; Row Preview</h3>
            <div className="mt-3 grid gap-2 md:grid-cols-2 xl:grid-cols-3">
              {headers.map((h) => (
                <label key={h} className="flex items-center gap-2 rounded-lg border border-line bg-white/70 px-3 py-2">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-mono text-[10px] font-semibold" title={h}>{h}</span>
                    <span className="block truncate text-[9px] text-muted">{built.find((r) => r.raw?.[h])?.raw[h] || '—'}</span>
                  </span>
                  <select className="inp !h-8 !w-[168px] shrink-0 !text-[10px]" value={mapping[h] || ''} onChange={(e) => setMapping({ ...mapping, [h]: e.target.value || undefined })} aria-label={`Map column ${h}`}>
                    <option value="">Ignore (keep raw)</option>
                    {TARGET_FIELDS.map((t) => <option key={t.key} value={t.key}>{t.label}</option>)}
                  </select>
                </label>
              ))}
            </div>
          </div>

          {(dupes.length > 0 || unmatched.length > 0) && (
            <div className="mt-4 grid gap-3 md:grid-cols-2">
              <div className="rounded-xl border border-[#f0dfba] bg-[#fdf8ec] p-4">
                <div className="text-[11px] font-semibold text-[#ab7a2d]">Duplicates ({dupes.length})</div>
                <ul className="mt-2 max-h-32 space-y-1 overflow-y-auto text-[10px] text-[#6f665d]">
                  {dupes.slice(0, 8).map((d, i) => <li key={i}><span className="font-mono">{d.record.sheet} row {d.record.row}</span> · {d.record.modelNo} · {d.record.orderDate || '—'} · qty {d.record.qty} — duplicates an existing record</li>)}
                </ul>
              </div>
              <div className="rounded-xl border border-[#f3d9d0] bg-[#fdf3f0] p-4">
                <div className="text-[11px] font-semibold text-[#ba6245]">Unmatched model photos ({unmatched.length})</div>
                <ul className="mt-2 max-h-32 space-y-1 overflow-y-auto text-[10px] text-[#6f665d]">
                  {unmatched.slice(0, 8).map((r, i) => <li key={i}><span className="font-mono">{r.modelNo}</span> · {r.sheet} row {r.row} — no such model in catalogue (register it via Add New Model or correct the sheet)</li>)}
                </ul>
              </div>
            </div>
          )}

          <div className="mt-5 flex gap-1.5 overflow-x-auto pb-1" role="tablist" aria-label="Worksheets">
            {parsed.sheets.map((s, i) => (
              <button key={s.name} role="tab" aria-selected={activeSheet === i} onClick={() => setActiveSheet(i)} className={`whitespace-nowrap rounded-lg px-3 py-2 text-[10px] font-semibold transition ${activeSheet === i ? 'bg-ink text-white' : 'border border-line bg-white/70 text-muted hover:bg-white'}`}>{s.name} <span className="font-mono opacity-60">({s.rowCount} rows)</span></button>
            ))}
          </div>
          {sheet && sheet.headers.length > 0 && (
            <div className="panel mt-2 max-h-64 overflow-auto">
              <table className="tbl min-w-[640px]">
                <thead><tr><th>Row</th>{sheet.headers.slice(0, 8).map((h) => <th key={h}>{h}{mapping[h] && <span className="ml-1 normal-case text-clay">→ {TARGET_FIELDS.find((t) => t.key === mapping[h])?.label}</span>}</th>)}</tr></thead>
                <tbody>
                  {built.filter((r) => r.sheet === sheet.name).slice(0, 10).map((r) => (
                    <tr key={r.id} className={dupeIds.has(r.id) ? 'opacity-50' : ''}>
                      <td className="font-mono text-[10px]">{r.row}{dupeIds.has(r.id) && <Badge tone="gold"> dup</Badge>}</td>
                      {sheet.headers.slice(0, 8).map((h) => <td key={h} className="max-w-[180px] truncate">{r.raw[h] || '—'}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-line/80 pt-4">
            <div className="flex flex-wrap gap-4 text-[11px] text-[#655d56]">
              <label className="flex items-center gap-2"><input type="checkbox" className="inp-check" checked={skipDupes} onChange={(e) => setSkipDupes(e.target.checked)} /> Skip {dupes.length} duplicate(s) on import</label>
              <label className="flex items-center gap-2"><input type="checkbox" className="inp-check" checked={createOrders} onChange={(e) => setCreateOrders(e.target.checked)} /> Also create production orders for matched rows (model + qty + order date)</label>
            </div>
            <div className="flex gap-2">
              <button className={btnGhost} onClick={() => exportRecordsToExcel(built, `yindu-${parsed.fileName}-preview.xlsx`)}><Download size={13} /> Export preview</button>
              <button className={btnPrimary} onClick={doImport}><Upload size={14} /> Confirm &amp; Import {skipDupes ? built.length - dupes.length : built.length} Rows</button>
            </div>
          </div>
        </section>
      ) : (
        <section className="panel mb-6 border-dashed p-8 text-center" onDragOver={(e) => e.preventDefault()} onDrop={(e) => { e.preventDefault(); onFile(e.dataTransfer.files?.[0]) }}>
          <FileUp size={26} className="mx-auto text-clay" />
          <div className="mt-3 font-display text-[18px]">Drop a workbook here or browse</div>
          <p className="mx-auto mt-1 max-w-[520px] text-[11px] leading-relaxed text-muted">.xlsx / .xls / .csv with any number of worksheets. Columns are auto-recognised (Model No, Order Date, Material Dispatch Date, Qty, Customer…); unrecognised columns are preserved exactly as-is with their sheet + row reference.</p>
          {can('excel:import') && <button className={`${btnPrimary} mx-auto mt-4`} onClick={() => fileRef.current?.click()}><Upload size={14} /> Choose Workbook</button>}
          <div className="mt-5">
            <button className="text-[11px] font-semibold text-clay hover:underline" onClick={() => go('date-search')}>Already imported? Search records by date →</button>
          </div>
        </section>
      )}

      <section className="panel flex flex-wrap items-center justify-between gap-4 p-5 sm:p-6">
        <div className="flex items-start gap-3">
          <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#edf2e9] text-sage"><CalendarRange size={18} /></span>
          <div>
            <h2 className="font-display text-[17px]">Advanced Date Search</h2>
            <p className="mt-0.5 max-w-[560px] text-[11px] leading-relaxed text-muted">{db.excelRecords.length} records imported so far across {dateFields.length} recognised date column(s). Search by exact date or inclusive range — with Today / Last 7 / Last 30 presets — and export the matched set.</p>
          </div>
        </div>
        <button className={btnPrimary} onClick={() => go('date-search')}><CalendarRange size={14} /> Open Advanced Date Search</button>
      </section>
    </>
  )
}
