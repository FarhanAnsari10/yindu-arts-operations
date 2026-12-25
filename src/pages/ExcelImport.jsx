import { useEffect, useMemo, useRef, useState } from 'react'
import { CalendarDays, CalendarRange, Copy, Database, Download, FileSpreadsheet, FileUp, ImagePlus, Loader2, Search, Trash2, TriangleAlert, Upload, X } from 'lucide-react'
import { apiDownloadExcelExport, apiFetchRecycleBin, apiImportCatalogueExcel } from '../lib/api.js'
import { TARGET_FIELDS, autoMapHeaders, buildRecords, downloadTemplate, exportRecordsToExcel, findDuplicates, parseWorkbook, recognizedDateFields } from '../lib/excel.js'
import { fmtDateTime, useStore } from '../lib/store.jsx'
import MonthlyOrderManager from '../components/MonthlyOrderManager.jsx'
import RecycleBinPanel from '../components/RecycleBinPanel.jsx'
import { Badge, ConfirmDialog, PageHeader, StatCard, btnGhost, btnPrimary, btnSmall } from '../components/ui.jsx'

export default function ExcelImport({ go }) {
  const {
    db,
    backend,
    excelMeta,
    excelCount,
    refreshBackend,
    importExcelRecords,
    deleteExcelBatch,
    exportModelsExcel,
    addOrdersBulk,
    can,
    showToast,
    addActivity,
  } = useStore()
  const fileRef = useRef(null)
  const catFileRef = useRef(null)
  const [catBusy, setCatBusy] = useState(false)
  const [catProgress, setCatProgress] = useState('')
  const [catCategory, setCatCategory] = useState('')
  const [catRequirePhotos, setCatRequirePhotos] = useState(true)
  const [catSummary, setCatSummary] = useState(null)
  const [exportingAll, setExportingAll] = useState(false)
  const [exportingModels, setExportingModels] = useState(false)
  const [parsed, setParsed] = useState(null)
  const [mapping, setMapping] = useState({})
  const [activeSheet, setActiveSheet] = useState(0)
  const [skipDupes, setSkipDupes] = useState(db.settings.excelSkipDupes !== false)
  const [createOrders, setCreateOrders] = useState(false)
  const [busy, setBusy] = useState(false)
  const [importing, setImporting] = useState(false)
  const [importProgress, setImportProgress] = useState(null)
  const [dragOver, setDragOver] = useState(false)
  const [lastImport, setLastImport] = useState('')
  const [confirmBatch, setConfirmBatch] = useState(null)
  const [modeTab, setModeTab] = useState('monthly') // monthly | bulk | recycle
  const [binCount, setBinCount] = useState(null)
  const [sheetRefreshToken, setSheetRefreshToken] = useState(0)

  const canReadBin = can('recycle_bin:read')
  useEffect(() => {
    if (backend?.status !== 'online' || !canReadBin) return
    apiFetchRecycleBin({ status: 'deleted', limit: 1 })
      .then((res) => setBinCount(res?.stats?.deleted_count ?? 0))
      .catch(() => {})
  }, [backend?.status, canReadBin])

  const headers = useMemo(() => (parsed ? [...new Set(parsed.sheets.flatMap((s) => s.headers))] : []), [parsed])
  const built = useMemo(() => {
    if (!parsed) return []
    const out = []
    parsed.files.forEach((f, fi) => {
      out.push(...buildRecords(f.sheets, mapping, f.fileName, `imp${Date.now()}-${fi}`))
    })
    return out
  }, [parsed, mapping])

  const dupes = useMemo(() => (parsed ? findDuplicates(built, db.excelRecords) : []), [parsed, built, db.excelRecords])
  const dupeIds = useMemo(() => new Set(dupes.map((d) => d.record.id)), [dupes])
  const catalogueNos = useMemo(() => new Set(db.models.map((m) => m.modelNo.toLowerCase())), [db.models])
  const unmatched = useMemo(() => built.filter((r) => r.modelNo && !catalogueNos.has(r.modelNo.toLowerCase())), [built, catalogueNos])
  const sheet = parsed?.sheets[activeSheet]

  const dateFields = useMemo(() => {
    if (backend?.status === 'online' && excelMeta?.facets?.date_fields?.length) {
      return excelMeta.facets.date_fields
    }
    return recognizedDateFields(db.excelRecords)
  }, [backend?.status, excelMeta?.facets?.date_fields, db.excelRecords])

  const unmatchedStored = useMemo(() => {
    if (backend?.status === 'online') return excelMeta?.unmatchedCount ?? 0
    return db.excelRecords.filter((r) => r.modelNo && !catalogueNos.has(r.modelNo.toLowerCase())).length
  }, [backend?.status, excelMeta?.unmatchedCount, db.excelRecords, catalogueNos])

  const batches = useMemo(() => {
    if (backend?.status === 'online') return excelMeta?.batches || []
    const map = new Map()
    for (const r of db.excelRecords) {
      const key = r.batchId || `file:${r.sourceFile}`
      let entry = map.get(key)
      if (!entry) {
        entry = {
          batch_id: key,
          source_file: r.sourceFile || 'Workbook',
          row_count: 0,
          sheets: new Set(),
          min_order_date: '',
          max_order_date: '',
          created_at: r.createdAt || null,
        }
        map.set(key, entry)
      }
      entry.row_count += 1
      if (r.sheet) entry.sheets.add(r.sheet)
      if (r.orderDate) {
        if (!entry.min_order_date || r.orderDate < entry.min_order_date) entry.min_order_date = r.orderDate
        if (!entry.max_order_date || r.orderDate > entry.max_order_date) entry.max_order_date = r.orderDate
      }
    }
    return [...map.values()].map((b) => ({ ...b, sheets: [...b.sheets] }))
  }, [backend?.status, excelMeta?.batches, db.excelRecords])

  const onFiles = async (fileList) => {
    const files = [...(fileList || [])].filter((f) => f && /\.(xlsx|xls|csv)$/i.test(f.name))
    if (!files.length) {
      if (fileList?.length) showToast('Please select .xlsx, .xls, or .csv files.')
      return
    }
    setBusy(true)
    try {
      const parsedFiles = []
      const allSheets = []
      for (const file of files) {
        const sheets = await parseWorkbook(file)
        parsedFiles.push({ fileName: file.name, sheets })
        for (const s of sheets) {
          allSheets.push({
            ...s,
            displayName: files.length > 1 ? `${file.name} · ${s.name}` : s.name,
            sourceFile: file.name,
          })
        }
      }
      const allHeaders = [...new Set(allSheets.flatMap((s) => s.headers))]
      setMapping(autoMapHeaders(allHeaders))
      const label = files.length === 1 ? files[0].name : `${files.length} workbooks (${files.map((f) => f.name).join(', ')})`
      setParsed({ fileName: label, files: parsedFiles, sheets: allSheets })
      setActiveSheet(0)
      const totalRows = allSheets.reduce((s, x) => s + x.rowCount, 0)
      showToast(`Loaded ${files.length} file(s): ${allSheets.length} worksheet(s), ${totalRows.toLocaleString('en-IN')} rows`)
    } catch (err) {
      showToast(`Could not parse workbook: ${err?.message || err}`)
    } finally {
      setBusy(false)
    }
  }

  const onCatalogueWorkbooks = async (fileList) => {
    const files = [...(fileList || [])].filter((f) => f && /\.xlsx$/i.test(f.name))
    if (!files.length) return
    if (backend?.status !== 'online') {
      showToast('Connect to the backend server to bulk-import model workbooks.')
      return
    }
    setCatBusy(true)
    setCatSummary(null)
    const totals = {
      files: files.length,
      source_file: files.length === 1 ? files[0].name : `${files.length} workbooks`,
      created_models: 0,
      updated_models: 0,
      added_photos: 0,
      skipped_duplicate_photos: 0,
      skipped_no_photo: 0,
      errors: [],
    }
    try {
      for (let i = 0; i < files.length; i++) {
        const file = files[i]
        setCatProgress(`Importing ${i + 1} / ${files.length}: ${file.name}`)
        const res = await apiImportCatalogueExcel(file, catCategory.trim(), catRequirePhotos)
        totals.created_models += res.created_models || 0
        totals.updated_models += res.updated_models || 0
        totals.added_photos += res.added_photos || 0
        totals.skipped_duplicate_photos += res.skipped_duplicate_photos || 0
        totals.skipped_no_photo += res.skipped_no_photo || 0
        if (res.errors?.length) totals.errors.push(...res.errors)
      }
      await refreshBackend()
      setCatSummary(totals)
      addActivity('Model workbook imported', `${totals.source_file} · +${totals.created_models} models, +${totals.added_photos} photos`)
      showToast(`${totals.source_file}: ${totals.created_models} new model(s), ${totals.added_photos} photo(s) uploaded`)
    } catch (err) {
      showToast(`Catalogue import failed: ${err?.message || err}`)
    } finally {
      setCatBusy(false)
      setCatProgress('')
    }
  }

  const doImport = async () => {
    if (!parsed || importing) return
    const recs = skipDupes ? built.filter((r) => !dupeIds.has(r.id)) : built
    const skipped = built.length - recs.length
    if (!recs.length) {
      showToast('All rows in this selection were duplicates — nothing new to import.')
      return
    }
    setImporting(true)
    setImportProgress({ done: 0, total: recs.length })
    try {
      const groupedByFile = new Map()
      for (const r of recs) {
        const key = r.sourceFile || 'workbook.xlsx'
        if (!groupedByFile.has(key)) groupedByFile.set(key, [])
        groupedByFile.get(key).push(r)
      }

      let totalInserted = 0
      let totalDupes = skipped
      let doneSoFar = 0
      for (const [srcFile, fileRecs] of groupedByFile.entries()) {
        const res = await importExcelRecords(
          fileRecs,
          `${srcFile} · ${fileRecs.length} rows imported${skipped ? ` · ${skipped} duplicate(s) skipped` : ''}`,
          {
            skipDuplicates: skipDupes,
            sourceFile: srcFile,
            onProgress: ({ done }) => setImportProgress({ done: doneSoFar + done, total: recs.length }),
          },
        )
        doneSoFar += fileRecs.length
        totalInserted += res?.inserted ?? fileRecs.length
        totalDupes += res?.duplicateRows ?? 0
      }

      let created = 0
      if (createOrders) {
        const orders = recs
          .filter((r) => r.modelNo && catalogueNos.has(r.modelNo.toLowerCase()) && Number(r.qty) > 0 && r.orderDate)
          .map((r) => ({ modelNo: r.modelNo, item: r.designName, customer: r.customer, requiredQty: Number(r.qty), orderDate: r.orderDate }))
        created = addOrdersBulk(orders)
      }
      setLastImport(
        `${parsed.fileName} saved (${totalInserted.toLocaleString('en-IN')} rows stored${totalDupes ? `, ${totalDupes} duplicate(s) skipped` : ''}${created ? `, ${created} orders created` : ''}). Retrieve or export anytime in Search & Export.`,
      )
      setParsed(null)
      setMapping({})
    } catch (err) {
      showToast(`Import failed: ${err?.message || err}`)
    } finally {
      setImporting(false)
      setImportProgress(null)
    }
  }

  const handleExportAll = async () => {
    if (!excelCount || exportingAll) return
    setExportingAll(true)
    try {
      if (backend?.status === 'online') {
        await apiDownloadExcelExport({}, 'yindu-all-excel-records.xlsx')
      } else {
        exportRecordsToExcel(db.excelRecords, 'yindu-all-excel-records.xlsx')
      }
      showToast(`Exported ${excelCount.toLocaleString('en-IN')} record(s) to Excel`)
    } catch (err) {
      showToast(err?.message || 'Could not export Excel records.')
    } finally {
      setExportingAll(false)
    }
  }

  const handleExportBatch = async (batch) => {
    const safeName = (batch.source_file || 'workbook').replace(/\.[^.]+$/, '')
    try {
      if (backend?.status === 'online') {
        const params = batch.batch_id?.startsWith('file:')
          ? { sourceFile: batch.source_file }
          : { batchId: batch.batch_id }
        await apiDownloadExcelExport(params, `${safeName}-export.xlsx`)
      } else {
        const rows = db.excelRecords.filter((r) =>
          batch.batch_id?.startsWith('file:') ? r.sourceFile === batch.source_file : r.batchId === batch.batch_id,
        )
        exportRecordsToExcel(rows, `${safeName}-export.xlsx`)
      }
      showToast(`Exported ${batch.source_file}`)
    } catch (err) {
      showToast(err?.message || 'Export failed')
    }
  }

  const handleExportCatalogue = async () => {
    if (!db.models.length || exportingModels) return
    setExportingModels(true)
    try {
      await exportModelsExcel({ models: db.models })
      showToast(`Exported ${db.models.length} model(s) to Excel`)
    } catch (err) {
      showToast(err?.message || 'Could not export catalogue.')
    } finally {
      setExportingModels(false)
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="Bulk Upload & Retrieve"
        title="Excel Manager"
        sub="Upload one or many Excel/CSV workbooks at once — all rows & columns are stored in your database so you can retrieve, filter, or export them to Excel anytime."
        actions={
          <>
            <button type="button" className={btnGhost} onClick={downloadTemplate}>
              <Download size={14} /> Sample template
            </button>
            {excelCount > 0 && (
              <button type="button" className={btnGhost} disabled={exportingAll} onClick={handleExportAll}>
                {exportingAll ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
                Export All ({excelCount.toLocaleString('en-IN')})
              </button>
            )}
            <button type="button" className={btnGhost} onClick={() => go('date-search')}>
              <Search size={14} /> Search &amp; Export
            </button>
            {can('excel:import') && modeTab === 'bulk' && (
              <button type="button" className={btnPrimary} onClick={() => fileRef.current?.click()}>
                <FileUp size={15} /> {busy ? 'Reading…' : 'Choose Workbooks'}
              </button>
            )}
            <input
              ref={fileRef}
              type="file"
              accept=".xlsx,.xls,.csv"
              multiple
              className="hidden"
              onChange={(e) => {
                onFiles(e.target.files)
                e.target.value = ''
              }}
            />
          </>
        }
      />

      <div className="mb-5 inline-flex flex-wrap gap-1 rounded-2xl border border-slate-200 bg-white p-1.5 shadow-sm" role="tablist" aria-label="Excel Manager sections">
        <button
          type="button"
          role="tab"
          aria-selected={modeTab === 'monthly'}
          onClick={() => setModeTab('monthly')}
          className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-[12.5px] font-semibold transition ${
            modeTab === 'monthly' ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <CalendarDays size={14} /> Monthly Order Folders (Year → Month)
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={modeTab === 'bulk'}
          onClick={() => setModeTab('bulk')}
          className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-[12.5px] font-semibold transition ${
            modeTab === 'bulk' ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          <FileSpreadsheet size={14} /> Bulk Workbook &amp; Catalogue Import
        </button>
        {can('recycle_bin:read') && (
          <button
            type="button"
            role="tab"
            aria-selected={modeTab === 'recycle'}
            onClick={() => setModeTab('recycle')}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2 text-[12.5px] font-semibold transition ${
              modeTab === 'recycle' ? 'bg-rose-600 text-white shadow-sm' : 'text-slate-600 hover:text-rose-700'
            }`}
          >
            <Trash2 size={14} /> Recently Deleted (Recycle Bin)
            {binCount > 0 && (
              <span className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] font-bold ${modeTab === 'recycle' ? 'bg-white/25 text-white' : 'bg-rose-100 text-rose-700'}`}>
                {binCount}
              </span>
            )}
          </button>
        )}
      </div>

      {modeTab === 'monthly' ? (
        <MonthlyOrderManager
          go={go}
          refreshToken={sheetRefreshToken}
          onMovedToBin={() => setBinCount((c) => (c == null ? 1 : c + 1))}
        />
      ) : modeTab === 'recycle' ? (
        <RecycleBinPanel
          onCountChange={setBinCount}
          onRestored={() => {
            setSheetRefreshToken((t) => t + 1)
            refreshBackend()
          }}
        />
      ) : (
        <>

      <section className="mb-6 grid grid-cols-1 gap-3.5 min-[360px]:grid-cols-2 xl:grid-cols-4 xl:gap-4">
        <StatCard
          label="Stored Excel records"
          value={excelCount.toLocaleString('en-IN')}
          hint={backend?.status === 'online' ? `Persisted in database · ${batches.length} workbook(s)` : 'Saved in browser storage'}
          icon={Database}
          accent="clay"
          index={1}
        />
        <StatCard label="Duplicates detected" value={parsed ? dupes.length : '—'} hint="Same model + dates + qty + customer" icon={Copy} accent="gold" index={2} />
        <StatCard
          label="Unmatched models"
          value={parsed ? unmatched.length : unmatchedStored}
          hint="Model numbers not in library"
          icon={TriangleAlert}
          accent="rose"
          index={3}
        />
        <StatCard label="Date columns" value={dateFields.length} hint={dateFields.slice(0, 2).join(' · ') || 'Import to detect'} icon={CalendarRange} accent="sage" index={4} />
      </section>

      {lastImport && (
        <div className="panel mb-6 flex flex-wrap items-center justify-between gap-3 border-emerald-200 bg-emerald-50 px-5 py-4">
          <p className="text-[13px] font-medium text-emerald-900">{lastImport}</p>
          <button type="button" className={btnPrimary} onClick={() => go('date-search')}>
            <Search size={14} /> Retrieve &amp; Export Records
          </button>
        </div>
      )}

      {parsed ? (
        <section className="panel mb-6 p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="clay">Step 2 · Review &amp; Map</Badge>
                <h2 className="font-display text-[20px] text-slate-900">{parsed.fileName}</h2>
              </div>
              <p className="mt-1 text-[12px] text-slate-500">
                {parsed.files.length} file(s) · {parsed.sheets.length} worksheet(s) · {built.length.toLocaleString('en-IN')} data rows · verify column mapping before importing.
              </p>
            </div>
            <button type="button" className={btnGhost} disabled={importing} onClick={() => setParsed(null)}>
              <X size={14} /> Choose Other Files
            </button>
          </div>

          <div className="mt-5 rounded-2xl border border-slate-200 bg-slate-50 p-4 sm:p-5">
            <h3 className="text-[11px] font-bold uppercase tracking-[0.14em] text-slate-600">Column Mapping (all unmapped columns are preserved automatically)</h3>
            <div className="mt-3 grid gap-2.5 md:grid-cols-2 xl:grid-cols-3">
              {headers.map((h) => (
                <label key={h} className="flex flex-col items-stretch gap-2 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 shadow-sm sm:flex-row sm:items-center sm:gap-2.5">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-mono text-[11px] font-bold text-slate-900" title={h}>
                      {h}
                    </span>
                    <span className="block truncate text-[10.5px] text-slate-500">{built.find((r) => r.raw?.[h])?.raw[h] || '—'}</span>
                  </span>
                  <select
                    className={`inp !h-8 w-full shrink-0 !text-[11px] sm:!w-[168px] ${mapping[h] ? '!border-emerald-300 !bg-emerald-50/50' : ''}`}
                    value={mapping[h] || ''}
                    onChange={(e) => setMapping({ ...mapping, [h]: e.target.value || undefined })}
                    aria-label={`Map column ${h}`}
                  >
                    <option value="">Keep raw only</option>
                    {TARGET_FIELDS.map((t) => (
                      <option key={t.key} value={t.key}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
          </div>

          {(dupes.length > 0 || unmatched.length > 0) && (
            <div className="mt-4 grid gap-3.5 md:grid-cols-2">
              <div className="rounded-2xl border border-amber-200 bg-amber-50 p-4">
                <div className="text-[12px] font-bold text-amber-900">Duplicates ({dupes.length})</div>
                <ul className="mt-2 max-h-36 space-y-1.5 overflow-y-auto text-[11.5px] text-amber-800">
                  {dupes.slice(0, 8).map((d, i) => (
                    <li key={i}>
                      <span className="font-mono font-bold">{d.record.sheet} row {d.record.row}</span> · {d.record.modelNo} · {d.record.orderDate || '—'} · qty {d.record.qty}
                    </li>
                  ))}
                </ul>
              </div>
              <div className="rounded-2xl border border-rose-200 bg-rose-50 p-4">
                <div className="text-[12px] font-bold text-rose-900">Unmatched model numbers ({unmatched.length})</div>
                <ul className="mt-2 max-h-36 space-y-1.5 overflow-y-auto text-[11.5px] text-rose-800">
                  {unmatched.slice(0, 8).map((r, i) => (
                    <li key={i}>
                      <span className="font-mono font-bold">{r.modelNo}</span> · {r.sheet} row {r.row} — not yet in Model Library
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          <div className="mt-5 flex gap-1.5 overflow-x-auto pb-1" role="tablist" aria-label="Worksheets">
            {parsed.sheets.map((s, i) => (
              <button
                key={`${s.sourceFile}-${s.name}-${i}`}
                type="button"
                role="tab"
                aria-selected={activeSheet === i}
                onClick={() => setActiveSheet(i)}
                className={`whitespace-nowrap rounded-xl px-3.5 py-2 text-[11.5px] font-semibold transition ${
                  activeSheet === i ? 'bg-slate-900 text-white shadow-sm' : 'border border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                }`}
              >
                {s.displayName} <span className="font-mono opacity-70">({s.rowCount} rows)</span>
              </button>
            ))}
          </div>

          {sheet && sheet.headers.length > 0 && (
            <div className="table-wrapper mt-2.5 max-h-72 rounded-2xl border border-slate-200" tabIndex={0} role="region" aria-label="Worksheet preview">
              <table className="tbl min-w-[640px]">
                <thead className="sticky top-0 z-10">
                  <tr>
                    <th scope="col">Row</th>
                    {sheet.headers.map((h) => (
                      <th scope="col" key={h}>
                        {h}
                        {mapping[h] && <span className="ml-1.5 normal-case text-orange-600">→ {TARGET_FIELDS.find((t) => t.key === mapping[h])?.label}</span>}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {built
                    .filter((r) => r.sheet === sheet.name && r.sourceFile === sheet.sourceFile)
                    .slice(0, 25)
                    .map((r) => (
                      <tr key={r.id} className={dupeIds.has(r.id) ? 'opacity-55' : ''}>
                        <td className="font-mono text-[11px]">
                          {r.row}
                          {dupeIds.has(r.id) && (
                            <span className="ml-1.5">
                              <Badge tone="gold">dup</Badge>
                            </span>
                          )}
                        </td>
                        {sheet.headers.map((h) => (
                          <td key={h} className="max-w-[180px] truncate">
                            {r.raw[h] || '—'}
                          </td>
                        ))}
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )}

          {importing && importProgress && (
            <div className="mt-4 rounded-xl border border-orange-200 bg-orange-50 p-3.5">
              <div className="flex items-center justify-between text-[12px] font-semibold text-orange-900">
                <span>Saving rows to database…</span>
                <span className="font-mono tabular-nums">
                  {importProgress.done.toLocaleString('en-IN')} / {importProgress.total.toLocaleString('en-IN')}
                </span>
              </div>
              <div className="mt-2 h-2 overflow-hidden rounded-full bg-orange-200">
                <div
                  className="h-full rounded-full bg-orange-600 transition-all duration-200"
                  style={{ width: `${Math.min(100, Math.round((importProgress.done / Math.max(1, importProgress.total)) * 100))}%` }}
                />
              </div>
            </div>
          )}

          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-4">
            <div className="flex flex-wrap gap-5 text-[12px] text-slate-600">
              <label className="flex cursor-pointer items-center gap-2">
                <input type="checkbox" className="inp-check" checked={skipDupes} onChange={(e) => setSkipDupes(e.target.checked)} /> Skip {dupes.length} duplicate(s) on import
              </label>
              <label className="flex cursor-pointer items-center gap-2">
                <input type="checkbox" className="inp-check" checked={createOrders} onChange={(e) => setCreateOrders(e.target.checked)} /> Also create production orders for matched rows
              </label>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={btnGhost} disabled={importing} onClick={() => exportRecordsToExcel(built, `yindu-preview-export.xlsx`)}>
                <Download size={14} /> Export preview
              </button>
              <button type="button" className={btnPrimary} disabled={importing} onClick={doImport}>
                {importing ? <Loader2 size={14} className="animate-spin" /> : <Upload size={14} />}
                {importing ? 'Importing…' : `Confirm & Import ${(skipDupes ? built.length - dupes.length : built.length).toLocaleString('en-IN')} Rows`}
              </button>
            </div>
          </div>
        </section>
      ) : (
        <section
          className={`panel mb-6 border-2 border-dashed p-6 text-center transition sm:p-10 ${
            dragOver ? 'border-orange-500 bg-orange-50' : 'border-slate-300 hover:border-slate-400'
          }`}
          onDragOver={(e) => {
            e.preventDefault()
            setDragOver(true)
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault()
            setDragOver(false)
            onFiles(e.dataTransfer.files)
          }}
        >
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl border border-orange-200 bg-orange-50 text-orange-600">
            <FileUp size={26} />
          </div>
          <div className="mt-4 font-display text-[20px] text-slate-900">Drop one or multiple Excel workbooks here</div>
          <p className="mx-auto mt-1.5 max-w-[560px] text-[12.5px] leading-relaxed text-slate-500">
            Upload lots of rows at once across .xlsx, .xls, or .csv files and multiple worksheets. Every column is preserved and searchable — retrieve or export filtered results to Excel anytime.
          </p>
          {can('excel:import') && (
            <button type="button" className={`${btnPrimary} mx-auto mt-5`} onClick={() => fileRef.current?.click()}>
              <Upload size={15} /> Choose Workbooks (Multi-file)
            </button>
          )}
          <div className="mt-5">
            <button type="button" className="text-[12px] font-semibold text-orange-600 hover:underline" onClick={() => go('date-search')}>
              Already imported? Retrieve &amp; export stored records →
            </button>
          </div>
        </section>
      )}

      {batches.length > 0 && (
        <section className="panel mb-6 overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-3.5 pt-5 sm:px-6">
            <div>
              <h2 className="font-display text-[19px] text-slate-900">Uploaded Workbooks &amp; Data Batches ({batches.length})</h2>
              <p className="mt-0.5 text-[12px] text-slate-500">Click Retrieve to inspect or filter any uploaded sheet, or Export to download it back as an Excel workbook.</p>
            </div>
            <button type="button" className={btnSmall} onClick={() => go('date-search')}>
              <Search size={12} /> Search Across All
            </button>
          </div>
          <div className="divide-y divide-slate-200 border-t border-slate-200 md:hidden">
            {batches.map((b) => (
              <article key={b.batch_id} className="p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-[13.5px] font-semibold text-slate-900">{b.source_file}</div>
                    <div className="mt-0.5 truncate text-[11.5px] text-slate-500">{(b.sheets || []).join(', ') || 'Sheet1'}</div>
                  </div>
                  <span className="shrink-0 font-mono text-[12px] font-bold text-slate-900 tabular-nums">
                    {Number(b.row_count || 0).toLocaleString('en-IN')} rows
                  </span>
                </div>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
                  <span className="font-mono">
                    {b.min_order_date || b.max_order_date ? `${b.min_order_date || '—'} → ${b.max_order_date || '—'}` : '—'}
                  </span>
                  <span>{b.created_at ? fmtDateTime(b.created_at) : '—'}</span>
                </div>
                <div className="mt-3 flex flex-wrap justify-end gap-1.5">
                  <button
                    type="button"
                    className={btnSmall}
                    onClick={() =>
                      go('date-search', {
                        sourceFile: b.source_file,
                        batchId: b.batch_id?.startsWith('file:') ? '' : b.batch_id,
                      })
                    }
                  >
                    <Search size={12} /> Retrieve
                  </button>
                  <button type="button" className={btnSmall} onClick={() => handleExportBatch(b)}>
                    <Download size={12} /> Export
                  </button>
                  {can('excel:import') && (
                    <button
                      type="button"
                      aria-label={`Delete ${b.source_file}`}
                      onClick={() => setConfirmBatch(b)}
                      className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-400 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                    >
                      <Trash2 size={14} />
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
          <div className="table-wrapper hidden border-t border-slate-200 md:block" tabIndex={0} role="region" aria-label="Uploaded Excel batches">
            <table className="tbl min-w-[760px]">
              <thead>
                <tr>
                  <th scope="col">Workbook</th>
                  <th scope="col">Worksheets</th>
                  <th scope="col">Rows</th>
                  <th scope="col">Order Date Span</th>
                  <th scope="col">Uploaded</th>
                  <th scope="col" className="!text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {batches.map((b) => (
                  <tr key={b.batch_id}>
                    <td className="font-semibold text-slate-900">{b.source_file}</td>
                    <td className="max-w-[220px] truncate text-[12px] text-slate-600">{(b.sheets || []).join(', ') || 'Sheet1'}</td>
                    <td className="font-mono text-[12px] font-bold text-slate-900 tabular-nums">{Number(b.row_count || 0).toLocaleString('en-IN')}</td>
                    <td className="whitespace-nowrap font-mono text-[11.5px] text-slate-600">
                      {b.min_order_date || b.max_order_date ? `${b.min_order_date || '—'} → ${b.max_order_date || '—'}` : '—'}
                    </td>
                    <td className="whitespace-nowrap text-[11.5px] text-slate-500">{b.created_at ? fmtDateTime(b.created_at) : '—'}</td>
                    <td>
                      <div className="flex justify-end gap-1.5">
                        <button
                          type="button"
                          className={btnSmall}
                          onClick={() =>
                            go('date-search', {
                              sourceFile: b.source_file,
                              batchId: b.batch_id?.startsWith('file:') ? '' : b.batch_id,
                            })
                          }
                        >
                          <Search size={12} /> Retrieve
                        </button>
                        <button type="button" className={btnSmall} onClick={() => handleExportBatch(b)}>
                          <Download size={12} /> Export
                        </button>
                        {can('excel:import') && (
                          <button
                            type="button"
                            aria-label={`Delete ${b.source_file}`}
                            title="Delete uploaded batch"
                            onClick={() => setConfirmBatch(b)}
                            className="flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-slate-400 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                          >
                            <Trash2 size={14} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="panel mb-6 p-5 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex items-start gap-3.5">
            <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-orange-200 bg-orange-50 text-orange-600">
              <ImagePlus size={19} />
            </span>
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="font-display text-[18px] text-slate-900">Model Catalogue Workbook Import &amp; Export (.xlsx)</h2>
                <Badge tone={backend?.status === 'online' ? 'sage' : 'gold'}>
                  {backend?.status === 'online'
                    ? `Server ready · ${backend.storage?.mode === 'cloudinary' ? 'Cloudinary' : 'Local storage'}`
                    : 'Server offline'}
                </Badge>
              </div>
              <p className="mt-1 max-w-[640px] text-[12px] leading-relaxed text-slate-500">
                Upload one or multiple model catalogue .xlsx sheets at once (with embedded photos or text-only rows), or export your entire Model Library back to Excel.
              </p>
              <label className="mt-2.5 inline-flex cursor-pointer items-center gap-2 text-[12px] text-slate-600">
                <input
                  type="checkbox"
                  className="inp-check"
                  checked={catRequirePhotos}
                  onChange={(e) => setCatRequirePhotos(e.target.checked)}
                />
                Only import model rows that have embedded photos
              </label>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              className="inp !h-9 w-full sm:!w-[165px] !text-[11.5px]"
              value={catCategory}
              onChange={(e) => setCatCategory(e.target.value)}
              placeholder="Category (optional)"
              aria-label="Default category for imported models"
            />
            <button type="button" className={btnGhost} disabled={!db.models.length || exportingModels} onClick={handleExportCatalogue}>
              {exportingModels ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
              Export Catalogue
            </button>
            {can('excel:import') && (
              <button type="button" className={btnPrimary} disabled={catBusy} onClick={() => catFileRef.current?.click()}>
                {catBusy ? <><Loader2 size={14} className="animate-spin" /> Importing…</> : <><ImagePlus size={14} /> Import Model Workbooks</>}
              </button>
            )}
            <input
              ref={catFileRef}
              type="file"
              accept=".xlsx"
              multiple
              className="hidden"
              onChange={(e) => {
                onCatalogueWorkbooks(e.target.files)
                e.target.value = ''
              }}
            />
          </div>
        </div>
        {catProgress && (
          <p className="mt-3 text-[12px] font-medium text-orange-700">{catProgress}</p>
        )}
        {catSummary && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-[12px] text-emerald-800">
            <span>
              <strong>{catSummary.source_file}</strong>: {catSummary.created_models} new models, {catSummary.updated_models} updated, {catSummary.added_photos} photos saved ({catSummary.skipped_duplicate_photos} duplicate photos skipped).
            </span>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={btnGhost} onClick={() => go('catalogue')}>View Model Library</button>
              <button type="button" className={btnPrimary} onClick={() => go('similarity')}>Open AI Search</button>
            </div>
          </div>
        )}
      </section>

      <section className="panel flex flex-wrap items-center justify-between gap-4 p-5 sm:p-6">
        <div className="flex items-start gap-3.5">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-600">
            <CalendarRange size={20} />
          </span>
          <div>
            <h2 className="font-display text-[18px] text-slate-900">Search, Retrieve &amp; Export</h2>
            <p className="mt-0.5 max-w-[580px] text-[12.5px] leading-relaxed text-slate-500">
              {excelCount.toLocaleString('en-IN')} records stored across {dateFields.length} recognised date column(s). Filter by workbook, sheet, status, text, or date range and export matched rows to Excel.
            </p>
          </div>
        </div>
        <button type="button" className={btnPrimary} onClick={() => go('date-search')}>
          <Search size={14} /> Open Search &amp; Export
        </button>
      </section>

      {confirmBatch && (
        <ConfirmDialog
          title={`Move "${confirmBatch.source_file}" to Recycle Bin?`}
          message={`This moves ${Number(confirmBatch.row_count || 0).toLocaleString('en-IN')} imported record(s) from this batch to Recently Deleted. You can restore them within 30 days.`}
          confirmLabel="Move to Recycle Bin"
          onConfirm={async () => {
            await deleteExcelBatch(confirmBatch.batch_id, confirmBatch.source_file)
            setBinCount((c) => (c == null ? 1 : c + 1))
          }}
          onClose={() => setConfirmBatch(null)}
        />
      )}
        </>
      )}
    </>
  )
}
