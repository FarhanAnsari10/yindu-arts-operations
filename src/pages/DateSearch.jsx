import { useEffect, useMemo, useState } from 'react'
import { CalendarRange, Columns3, Download, Eye, FileSpreadsheet, Loader2, RotateCcw, Search, TriangleAlert } from 'lucide-react'
import { apiDownloadExcelExport, apiFetchExcelRecords } from '../lib/api.js'
import { exportRecordsToExcel, recognizedDateFields, recordDateValue } from '../lib/excel.js'
import { fmtDate, useStore } from '../lib/store.jsx'
import { RemarksPanel } from '../components/RemarksPanel.jsx'
import { Badge, EmptyState, Field, Modal, PageHeader, StatCard, btnGhost, btnPrimary, btnSmall, inputCls } from '../components/ui.jsx'

const PAGE = 25
const isoDay = (d) => d.toISOString().slice(0, 10)

export default function DateSearch({ go, initialFilter }) {
  const { db, backend, excelMeta, excelCount, can, showToast } = useStore()
  const [dateField, setDateField] = useState('Order Date')
  const [mode, setMode] = useState('range')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [exact, setExact] = useState('')
  const [text, setText] = useState('')
  const [sourceFile, setSourceFile] = useState(initialFilter?.sourceFile || '')
  const [sheetFilter, setSheetFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [batchId, setBatchId] = useState(initialFilter?.batchId || '')
  const [activePreset, setActivePreset] = useState('')
  const [page, setPage] = useState(1)
  const [showAllCols, setShowAllCols] = useState(false)
  const [inspectRow, setInspectRow] = useState(null)
  const [exporting, setExporting] = useState(false)

  // Server-backed query state when backend is online
  const [serverState, setServerState] = useState({
    loading: false,
    items: [],
    total: 0,
    matchedQty: 0,
    facets: null,
  })

  useEffect(() => {
    if (initialFilter) {
      setSourceFile(initialFilter.sourceFile || '')
      setBatchId(initialFilter.batchId || '')
      setPage(1)
    }
  }, [initialFilter])

  const isOnline = backend?.status === 'online'
  const catalogueNos = useMemo(() => new Set(db.models.map((m) => m.modelNo.toLowerCase())), [db.models])

  useEffect(() => {
    if (!isOnline) return
    let cancelled = false
    const timer = setTimeout(async () => {
      setServerState((s) => ({ ...s, loading: true }))
      try {
        const res = await apiFetchExcelRecords({
          q: text.trim() || undefined,
          sourceFile: sourceFile || undefined,
          sheet: sheetFilter || undefined,
          status: statusFilter || undefined,
          batchId: batchId || undefined,
          field: dateField,
          from: mode === 'exact' ? exact || undefined : from || undefined,
          to: mode === 'exact' ? undefined : to || undefined,
          exact: mode === 'exact' && Boolean(exact),
          limit: PAGE,
          offset: (page - 1) * PAGE,
          includeFacets: true,
        })
        if (!cancelled) {
          setServerState({
            loading: false,
            items: res.items || [],
            total: res.total ?? 0,
            matchedQty: res.matched_qty ?? 0,
            facets: res.facets || null,
          })
        }
      } catch {
        if (!cancelled) setServerState((s) => ({ ...s, loading: false }))
      }
    }, 150)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [isOnline, text, sourceFile, sheetFilter, statusFilter, batchId, dateField, mode, from, to, exact, page, excelCount])

  const localFacets = useMemo(() => {
    const sourceFiles = [...new Set(db.excelRecords.map((r) => r.sourceFile).filter(Boolean))].sort()
    const sheets = [...new Set(db.excelRecords.map((r) => r.sheet).filter(Boolean))].sort()
    const statuses = [...new Set(db.excelRecords.map((r) => r.status).filter(Boolean))].sort()
    const dateCols = recognizedDateFields(db.excelRecords)
    return {
      source_files: sourceFiles,
      sheets,
      statuses,
      date_fields: dateCols.length ? dateCols : ['Order Date', 'Material Dispatch Date'],
    }
  }, [db.excelRecords])

  const facets = isOnline ? (serverState.facets || excelMeta?.facets || localFacets) : localFacets
  const dateFields = facets.date_fields?.length ? facets.date_fields : ['Order Date', 'Material Dispatch Date']

  const localFiltered = useMemo(() => {
    if (isOnline) return []
    const q = text.trim().toLowerCase()
    return db.excelRecords.filter((r) => {
      if (sourceFile && r.sourceFile !== sourceFile) return false
      if (sheetFilter && r.sheet !== sheetFilter) return false
      if (statusFilter && r.status !== statusFilter) return false
      if (batchId && r.batchId !== batchId) return false
      const v = recordDateValue(r, dateField)
      if (mode === 'exact' && exact && v !== exact) return false
      if (mode === 'range') {
        if (from && (!v || v < from)) return false
        if (to && (!v || v > to)) return false
      }
      if (q && !`${r.modelNo} ${r.designName} ${r.customer} ${r.material} ${r.maker || ''} ${r.sheet} ${r.sourceFile} ${Object.values(r.raw || {}).join(' ')}`.toLowerCase().includes(q)) return false
      return true
    })
  }, [isOnline, db.excelRecords, sourceFile, sheetFilter, statusFilter, batchId, dateField, mode, exact, from, to, text])

  const totalMatched = isOnline ? serverState.total : localFiltered.length
  const pages = Math.max(1, Math.ceil(totalMatched / PAGE))
  const pageRows = isOnline ? serverState.items : localFiltered.slice((page - 1) * PAGE, page * PAGE)
  const unmatchedCount = isOnline
    ? (excelMeta?.unmatchedCount ?? 0)
    : db.excelRecords.filter((r) => r.modelNo && !catalogueNos.has(r.modelNo.toLowerCase())).length
  const totalQty = useMemo(
    () => (isOnline ? serverState.matchedQty : localFiltered.reduce((s, r) => s + (Number(r.qty) || 0), 0)),
    [isOnline, serverState.matchedQty, localFiltered],
  )

  const extraColumns = useMemo(() => {
    if (!showAllCols) return []
    const cols = []
    const seen = new Set()
    for (const r of pageRows) {
      for (const k of Object.keys(r.raw || {})) {
        if (!seen.has(k)) {
          seen.add(k)
          cols.push(k)
        }
      }
    }
    return cols
  }, [showAllCols, pageRows])

  const preset = (kind) => {
    const now = new Date()
    const startOf = (d) => {
      const x = new Date(d)
      x.setHours(0, 0, 0, 0)
      return x
    }
    setPage(1)
    setActivePreset(kind === 'reset' ? '' : kind)
    if (kind === 'today') {
      setMode('range')
      setFrom(isoDay(now))
      setTo(isoDay(now))
    }
    if (kind === '7') {
      setMode('range')
      const a = startOf(now)
      a.setDate(a.getDate() - 6)
      setFrom(isoDay(a))
      setTo(isoDay(now))
    }
    if (kind === '30') {
      setMode('range')
      const a = startOf(now)
      a.setDate(a.getDate() - 29)
      setFrom(isoDay(a))
      setTo(isoDay(now))
    }
    if (kind === 'reset') {
      setMode('range')
      setFrom('')
      setTo('')
      setExact('')
      setText('')
      setSourceFile('')
      setSheetFilter('')
      setStatusFilter('')
      setBatchId('')
    }
  }

  const handleExport = async () => {
    if (!totalMatched || exporting) return
    setExporting(true)
    const slug = (sourceFile || dateField || 'records').replace(/[^a-z0-9]+/gi, '-').toLowerCase()
    const filename = `yindu-export-${slug}.xlsx`
    try {
      if (isOnline) {
        await apiDownloadExcelExport(
          {
            q: text.trim() || undefined,
            sourceFile: sourceFile || undefined,
            sheet: sheetFilter || undefined,
            status: statusFilter || undefined,
            batchId: batchId || undefined,
            field: dateField,
            from: mode === 'exact' ? exact || undefined : from || undefined,
            to: mode === 'exact' ? undefined : to || undefined,
            exact: mode === 'exact' && Boolean(exact),
          },
          filename,
        )
      } else {
        exportRecordsToExcel(localFiltered, filename)
      }
      showToast(`Exported ${totalMatched.toLocaleString('en-IN')} matched record(s) to Excel`)
    } catch (err) {
      showToast(err?.message || 'Could not export matched records.')
    } finally {
      setExporting(false)
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="Retrieve & Export"
        title="Search & Export Excel Data"
        sub="Retrieve any uploaded Excel data by workbook, worksheet, status, text, or exact/range dates, and export matched rows back to a clean .xlsx sheet."
        actions={
          <>
            <button type="button" className={btnGhost} onClick={() => go('excel')}>
              <FileSpreadsheet size={14} /> Excel Manager
            </button>
            <button
              type="button"
              className={btnGhost}
              onClick={() => setShowAllCols((v) => !v)}
            >
              <Columns3 size={14} /> {showAllCols ? 'Summary Columns' : 'All Excel Columns'}
            </button>
            <button
              type="button"
              className={btnPrimary}
              disabled={!totalMatched || exporting}
              onClick={handleExport}
            >
              {exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              {exporting ? 'Exporting…' : `Export Matched (${totalMatched.toLocaleString('en-IN')})`}
            </button>
          </>
        }
      />

      <section className="mb-6 grid grid-cols-1 gap-3.5 min-[360px]:grid-cols-2 xl:grid-cols-4 xl:gap-4">
        <StatCard label="Stored records" value={excelCount.toLocaleString('en-IN')} hint={`${facets.source_files?.length || 0} workbook(s)`} icon={FileSpreadsheet} accent="clay" index={1} />
        <StatCard label="Matched records" value={totalMatched.toLocaleString('en-IN')} hint={totalQty ? `${totalQty.toLocaleString('en-IN')} total qty` : 'Current filters'} icon={Search} accent="sage" index={2} />
        <StatCard label="Date columns" value={dateFields.length} hint={dateFields[0] || '—'} icon={CalendarRange} accent="blue" index={3} />
        <StatCard label="Unmatched models" value={unmatchedCount.toLocaleString('en-IN')} hint="Model not in library" icon={TriangleAlert} accent="gold" index={4} />
      </section>

      <section className="panel overflow-hidden">
        <div className="px-5 pb-5 pt-5 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <div>
                <h2 className="font-display text-[20px] text-slate-900">
                  Matched Records ({totalMatched.toLocaleString('en-IN')})
                </h2>
                <p className="mt-0.5 text-[12px] text-slate-500">Filter across all uploaded sheets or inspect every original Excel column.</p>
              </div>
              {serverState.loading && <Loader2 size={16} className="animate-spin text-orange-600" />}
            </div>
            <div className="flex flex-wrap gap-1.5">
              {[
                ['today', 'Today'],
                ['7', 'Last 7 Days'],
                ['30', 'Last 30 Days'],
              ].map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => preset(k)}
                  className={`${btnSmall} ${activePreset === k ? '!border-slate-900 !bg-slate-900 !text-white' : ''}`}
                >
                  {label}
                </button>
              ))}
              <button type="button" className={btnSmall} onClick={() => preset('reset')}>
                <RotateCcw size={12} /> Reset Filters
              </button>
            </div>
          </div>

          <div className="mt-4 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <Field label="Search model, customer, material, or any cell">
              <div className="relative">
                <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true">
                  <Search size={14} />
                </span>
                <input
                  type="search"
                  className="inp !pl-9"
                  value={text}
                  onChange={(e) => {
                    setText(e.target.value)
                    setPage(1)
                  }}
                  placeholder="Model no, party, or text…"
                />
              </div>
            </Field>

            <Field label="Workbook">
              <select
                className={inputCls}
                value={sourceFile}
                onChange={(e) => {
                  setSourceFile(e.target.value)
                  setBatchId('')
                  setPage(1)
                }}
              >
                <option value="">All workbooks</option>
                {(facets.source_files || []).map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Worksheet">
              <select
                className={inputCls}
                value={sheetFilter}
                onChange={(e) => {
                  setSheetFilter(e.target.value)
                  setPage(1)
                }}
              >
                <option value="">All worksheets</option>
                {(facets.sheets || []).map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Status">
              <select
                className={inputCls}
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value)
                  setPage(1)
                }}
              >
                <option value="">All statuses</option>
                {(facets.statuses || []).map((st) => (
                  <option key={st} value={st}>
                    {st}
                  </option>
                ))}
              </select>
            </Field>
          </div>

          <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
            <Field label="Date column">
              <select
                className={inputCls}
                value={dateField}
                onChange={(e) => {
                  setDateField(e.target.value)
                  setPage(1)
                }}
              >
                {dateFields.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Date filter mode">
              <select className={inputCls} value={mode} onChange={(e) => { setMode(e.target.value); setActivePreset(''); setPage(1) }}>
                <option value="range">Date range (inclusive)</option>
                <option value="exact">Exact date</option>
              </select>
            </Field>
            {mode === 'exact' ? (
              <Field label="Exact date" className="xl:col-span-2">
                <input
                  className={inputCls}
                  type="date"
                  value={exact}
                  onChange={(e) => {
                    setExact(e.target.value)
                    setActivePreset('')
                    setPage(1)
                  }}
                />
              </Field>
            ) : (
              <>
                <Field label="From (inclusive)">
                  <input
                    className={inputCls}
                    type="date"
                    value={from}
                    onChange={(e) => {
                      setFrom(e.target.value)
                      setActivePreset('')
                      setPage(1)
                    }}
                  />
                </Field>
                <Field label="To (inclusive)">
                  <input
                    className={inputCls}
                    type="date"
                    value={to}
                    onChange={(e) => {
                      setTo(e.target.value)
                      setActivePreset('')
                      setPage(1)
                    }}
                  />
                </Field>
              </>
            )}
          </div>
        </div>

        {pageRows.length ? (
          <>
            {!showAllCols && (
              <div className="divide-y divide-slate-200 border-t border-slate-200 md:hidden">
                {pageRows.map((r) => {
                  const unmatchedRow = r.modelNo && !catalogueNos.has(r.modelNo.toLowerCase())
                  return (
                    <article key={r.id} className="p-4">
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-mono text-[11px] font-semibold text-slate-500">
                            {r.sheet} · row {r.row}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-[12.5px] font-bold text-orange-600">{r.modelNo || '—'}</span>
                            {unmatchedRow && <Badge tone="rose">not in library</Badge>}
                          </div>
                        </div>
                        {r.status && (
                          <Badge tone={r.status.toLowerCase().includes('complet') ? 'sage' : 'gold'} dot>
                            {r.status}
                          </Badge>
                        )}
                      </div>
                      <div className="mt-1.5 truncate text-[13px] font-medium text-slate-900">{r.designName || '—'}</div>
                      <div className="mt-0.5 truncate text-[11.5px] text-slate-500">
                        {r.customer || r.material || r.sourceFile}
                      </div>
                      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-slate-600">
                        <span>Qty: <strong className="font-mono">{r.qty || '—'}</strong></span>
                        <span>Order: {fmtDate(r.orderDate)}</span>
                        <span>Dispatch: {fmtDate(r.dispatchDate)}</span>
                      </div>
                      <div className="mt-3 flex flex-wrap justify-end gap-1.5">
                        <button type="button" className={btnSmall} onClick={() => setInspectRow(r)}>
                          <Eye size={12} /> Inspect
                        </button>
                        {r.modelNo && !unmatchedRow && (
                          <button type="button" className={btnSmall} onClick={() => go('model-detail', { modelNo: r.modelNo })}>
                            Model
                          </button>
                        )}
                      </div>
                    </article>
                  )
                })}
              </div>
            )}
            <div className={`table-wrapper max-h-[540px] border-t border-slate-200 ${!showAllCols ? 'hidden md:block' : ''}`} tabIndex={0} role="region" aria-label="Matched Excel records">
              <table className="tbl min-w-[920px]">
                <thead className="sticky top-0 z-10">
                  <tr>
                    <th scope="col">Source (sheet · row)</th>
                    {showAllCols ? (
                      extraColumns.map((col) => (
                        <th scope="col" key={col}>
                          {col}
                        </th>
                      ))
                    ) : (
                      <>
                        <th scope="col">Model</th>
                        <th scope="col">Design / Party</th>
                        <th scope="col">Qty</th>
                        <th scope="col">Order Date</th>
                        <th scope="col">Material Dispatch Date</th>
                        <th scope="col">Status</th>
                      </>
                    )}
                    <th scope="col" className="!text-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {pageRows.map((r) => {
                    const unmatchedRow = r.modelNo && !catalogueNos.has(r.modelNo.toLowerCase())
                    const inRange = recordDateValue(r, dateField)
                    const highlighted =
                      inRange &&
                      ((mode === 'range' && (from || to) && (!from || inRange >= from) && (!to || inRange <= to)) ||
                        (mode === 'exact' && exact && inRange === exact))
                    return (
                      <tr key={r.id} className={highlighted ? 'bg-orange-50/60' : ''}>
                        <td>
                          <div className="whitespace-nowrap font-mono text-[11px] font-semibold text-slate-700">
                            {r.sheet} · row {r.row}
                          </div>
                          <div className="max-w-[180px] truncate text-[10.5px] text-slate-500">{r.sourceFile}</div>
                        </td>
                        {showAllCols ? (
                          extraColumns.map((col) => (
                            <td key={col} className="max-w-[200px] truncate text-[12px] text-slate-700">
                              {r.raw?.[col] !== undefined && r.raw?.[col] !== '' ? String(r.raw[col]) : '—'}
                            </td>
                          ))
                        ) : (
                          <>
                            <td>
                              {r.modelNo && !unmatchedRow ? (
                                <button
                                  type="button"
                                  onClick={() => go('model-detail', { modelNo: r.modelNo })}
                                  className="font-mono text-[11.5px] font-bold text-orange-600 hover:underline"
                                >
                                  {r.modelNo}
                                </button>
                              ) : (
                                <span className="font-mono text-[11.5px] font-bold text-orange-600">{r.modelNo || '—'}</span>
                              )}
                              {unmatchedRow && (
                                <span className="mt-0.5 block">
                                  <Badge tone="rose">not in library</Badge>
                                </span>
                              )}
                            </td>
                            <td>
                              <span className="block max-w-[210px] truncate font-medium text-slate-900">{r.designName || '—'}</span>
                              <span className="block max-w-[210px] truncate text-[11px] text-slate-500">{r.customer || r.material || ''}</span>
                            </td>
                            <td className="font-mono text-[12px] tabular-nums">{r.qty || '—'}</td>
                            <td className="whitespace-nowrap text-[12px] text-slate-600">{fmtDate(r.orderDate)}</td>
                            <td className="whitespace-nowrap text-[12px] text-slate-600">{fmtDate(r.dispatchDate)}</td>
                            <td>
                              {r.status ? (
                                <Badge tone={r.status.toLowerCase().includes('complet') ? 'sage' : 'gold'} dot>
                                  {r.status}
                                </Badge>
                              ) : (
                                '—'
                              )}
                            </td>
                          </>
                        )}
                        <td className="!text-right">
                          <div className="flex justify-end gap-1.5">
                            <button type="button" className={btnSmall} onClick={() => setInspectRow(r)}>
                              <Eye size={12} /> Inspect
                            </button>
                            {r.modelNo && !unmatchedRow && (
                              <button type="button" className={btnSmall} onClick={() => go('model-detail', { modelNo: r.modelNo })}>
                                Model
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
            {pages > 1 && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3.5 sm:px-5">
                <span className="font-mono text-[11.5px] text-slate-500 tabular-nums">
                  Page {page} / {pages} · {totalMatched.toLocaleString('en-IN')} matched
                </span>
                <div className="flex gap-2">
                  <button type="button" className={btnSmall} disabled={page <= 1} onClick={() => setPage(page - 1)}>
                    Prev
                  </button>
                  <button type="button" className={btnSmall} disabled={page >= pages} onClick={() => setPage(page + 1)}>
                    Next
                  </button>
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="border-t border-slate-200">
            <EmptyState
              icon={CalendarRange}
              title="No records match"
              sub={
                excelCount
                  ? 'Widen the date range, clear workbook/status filters, or clear the text search.'
                  : 'Nothing imported yet — upload Excel workbooks in Excel Manager first, then retrieve or export them here.'
              }
              action={
                !excelCount && can('excel:import') ? (
                  <button type="button" className={btnPrimary} onClick={() => go('excel')}>
                    <FileSpreadsheet size={14} /> Go to Excel Manager
                  </button>
                ) : (
                  <button type="button" className={btnGhost} onClick={() => preset('reset')}>
                    <RotateCcw size={14} /> Reset Filters
                  </button>
                )
              }
            />
          </div>
        )}
      </section>

      {inspectRow && (
        <Modal
          wide
          title={`${inspectRow.sourceFile} · ${inspectRow.sheet} (Row ${inspectRow.row})`}
          sub={inspectRow.modelNo ? `Model ${inspectRow.modelNo}` : 'Full original Excel row data'}
          onClose={() => setInspectRow(null)}
        >
          <div className="grid gap-3 sm:grid-cols-2">
            {Object.entries(inspectRow.raw || {}).map(([k, v]) => (
              <div key={k} className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500">{k}</div>
                <div className="mt-1 break-words text-[13px] font-medium text-slate-900">
                  {v !== undefined && v !== null && String(v) !== '' ? String(v) : '—'}
                </div>
              </div>
            ))}
          </div>
          {inspectRow.apiId && (
            <div className="mt-4 border-t border-slate-200 pt-4">
              <RemarksPanel
                entityType="excel_record"
                entityId={inspectRow.apiId}
                entityLabel={`${inspectRow.sourceFile} · row ${inspectRow.row}`}
                title="Record Remarks & History"
              />
            </div>
          )}
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            {inspectRow.modelNo && catalogueNos.has(inspectRow.modelNo.toLowerCase()) && (
              <button
                type="button"
                className={btnGhost}
                onClick={() => {
                  const mno = inspectRow.modelNo
                  setInspectRow(null)
                  go('model-detail', { modelNo: mno })
                }}
              >
                Open Model {inspectRow.modelNo}
              </button>
            )}
            <button type="button" className={btnPrimary} onClick={() => setInspectRow(null)}>
              Close
            </button>
          </div>
        </Modal>
      )}
    </>
  )
}
