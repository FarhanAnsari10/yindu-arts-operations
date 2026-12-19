import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CalendarDays,
  CalendarPlus,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Download,
  FileSpreadsheet,
  FileText,
  FileUp,
  Folder,
  FolderOpen,
  FolderPlus,
  Loader2,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
} from 'lucide-react'
import {
  apiBulkDeleteMonthlyRows,
  apiCreateDailyUnderMonth,
  apiCreateMonthlyRow,
  apiCreateMonthlySheet,
  apiDeleteMonthlyRow,
  apiDeleteMonthlySheet,
  apiDownloadMonthlySheetExport,
  apiEnsureDailySheet,
  apiFetchMonthlyOverview,
  apiFetchMonthlySheetRows,
  apiFetchMonthlyTree,
  apiGetModelContext,
  apiImportMonthlySheet,
  apiSearchMonthlyAll,
  apiUpdateMonthlyRow,
  apiUpdateMonthlySheet,
} from '../lib/api.js'
import { todayISO, useStore } from '../lib/store.jsx'
import { AiImageSearchModal } from './ModelPicker.jsx'
import { Badge, ConfirmDialog, EmptyState, Field, Modal, btnGhost, btnPrimary, btnSmall, inputCls } from './ui.jsx'

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

const PAGE_LIMIT = 100

export default function MonthlyOrderManager({ go }) {
  const { backend, currentUser, can, showToast } = useStore()
  const isOnline = backend?.status === 'online'
  const canEdit = can('orders:write')
  const canImport = can('excel:import')
  const canExport = can('reports:export')

  const now = new Date()
  const [treeYears, setTreeYears] = useState([])
  const [expandedYears, setExpandedYears] = useState({})
  const [expandedMonths, setExpandedMonths] = useState({})
  const [activeSheetId, setActiveSheetId] = useState(null)
  const [activeSheet, setActiveSheet] = useState(null)
  const [viewMode, setViewMode] = useState('sheet') // sheet | overview | global-search
  const [overview, setOverview] = useState(null)
  const [rows, setRows] = useState([])
  const [totalRows, setTotalRows] = useState(0)
  const [page, setPage] = useState(0)
  const [selectedRowIds, setSelectedRowIds] = useState([])
  const [loadingTree, setLoadingTree] = useState(false)
  const [loadingRows, setLoadingRows] = useState(false)
  const [saveState, setSaveState] = useState('') // '' | 'saving' | 'saved'

  // Sheet search, sort & date filter
  const [q, setQ] = useState('')
  const [dateField, setDateField] = useState('order_date')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [sortBy, setSortBy] = useState('row_order')
  const [sortDir, setSortDir] = useState('asc')

  // Cross-month & cross-day search state
  const [globalQ, setGlobalQ] = useState('')
  const [globalYear, setGlobalYear] = useState('')
  const [globalMonth, setGlobalMonth] = useState('')
  const [globalFrom, setGlobalFrom] = useState('')
  const [globalTo, setGlobalTo] = useState('')
  const [globalField, setGlobalField] = useState('order_date')
  const [globalResults, setGlobalResults] = useState({ items: [], total: 0, loading: false, offset: 0 })

  // Quick date picker to open/auto-create a Daily file
  const [quickDailyDate, setQuickDailyDate] = useState(todayISO())

  // Modals
  const [newSheetOpen, setNewSheetOpen] = useState(false)
  const [newSheetForm, setNewSheetForm] = useState({
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    title: '',
    copy_from_sheet_id: '',
    notes: '',
  })
  const [renameSheetOpen, setRenameSheetOpen] = useState(false)
  const [renameTitle, setRenameTitle] = useState('')
  const [colModalOpen, setColModalOpen] = useState(false)
  const [newColLabel, setNewColLabel] = useState('')
  const [newColType, setNewColType] = useState('text')
  const [colDrafts, setColDrafts] = useState([])
  const [confirmDeleteSheet, setConfirmDeleteSheet] = useState(null)
  const [aiRowTarget, setAiRowTarget] = useState(null)
  const [importing, setImporting] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [generatingDays, setGeneratingDays] = useState(false)
  const importRef = useRef(null)

  const flatMonths = useMemo(() => treeYears.flatMap((y) => y.months || []), [treeYears])

  const loadTree = useCallback(async (selectId = null) => {
    if (!isOnline) return
    setLoadingTree(true)
    try {
      const res = await apiFetchMonthlyTree()
      const yrs = res.years || []
      setTreeYears(yrs)
      if (yrs.length) {
        setExpandedYears((prev) => {
          const next = { ...prev }
          if (Object.keys(next).length === 0) next[yrs[0].year] = true
          return next
        })
      }
      const allIds = []
      yrs.forEach((y) => {
        ;(y.months || []).forEach((m) => {
          allIds.push(m.id)
          ;(m.daily_sheets || []).forEach((d) => allIds.push(d.id))
        })
      })
      if (selectId) {
        setActiveSheetId(selectId)
        setViewMode('sheet')
        // Ensure parent year/month are expanded for the selected sheet
        for (const y of yrs) {
          for (const m of y.months || []) {
            if (m.id === selectId || (m.daily_sheets || []).some((d) => d.id === selectId)) {
              setExpandedYears((p) => ({ ...p, [y.year]: true }))
              setExpandedMonths((p) => ({ ...p, [m.id]: true }))
            }
          }
        }
      } else if (allIds.length && (!activeSheetId || !allIds.includes(activeSheetId))) {
        const firstM = yrs[0]?.months?.[0]
        if (firstM) {
          setActiveSheetId(firstM.id)
          setExpandedMonths((p) => ({ ...p, [firstM.id]: true }))
        }
      } else if (!allIds.length) {
        setActiveSheetId(null)
        setActiveSheet(null)
        setRows([])
        setTotalRows(0)
      }
    } catch (err) {
      showToast(err?.message || 'Could not load folder structure.')
    } finally {
      setLoadingTree(false)
    }
  }, [isOnline, activeSheetId, showToast])

  useEffect(() => {
    loadTree()
  }, [isOnline]) // eslint-disable-line react-hooks/exhaustive-deps

  const loadRows = useCallback(async () => {
    if (!isOnline || !activeSheetId) return
    setLoadingRows(true)
    try {
      const res = await apiFetchMonthlySheetRows(activeSheetId, {
        q: q.trim() || undefined,
        dateField,
        from: fromDate || undefined,
        to: toDate || undefined,
        sortBy,
        sortDir,
        limit: PAGE_LIMIT,
        offset: page * PAGE_LIMIT,
      })
      setActiveSheet(res.sheet || null)
      setRows(res.items || [])
      setTotalRows(res.total || 0)
      setSelectedRowIds([])
    } catch (err) {
      showToast(err?.message || 'Could not load sheet rows.')
    } finally {
      setLoadingRows(false)
    }
  }, [isOnline, activeSheetId, q, dateField, fromDate, toDate, sortBy, sortDir, page, showToast])

  useEffect(() => {
    if (!activeSheetId || viewMode !== 'sheet') return
    const timer = setTimeout(loadRows, 140)
    return () => clearTimeout(timer)
  }, [activeSheetId, viewMode, loadRows])

  useEffect(() => {
    if (!activeSheetId || viewMode !== 'overview' || !isOnline) return
    apiFetchMonthlyOverview(activeSheetId)
      .then((res) => setOverview(res))
      .catch((err) => showToast(err?.message || 'Could not load monthly overview.'))
  }, [activeSheetId, viewMode, isOnline, showToast])

  const runGlobalSearch = useCallback(async (offset = 0) => {
    if (!isOnline) return
    setGlobalResults((p) => ({ ...p, loading: true }))
    try {
      const res = await apiSearchMonthlyAll({
        q: globalQ.trim() || undefined,
        year: globalYear || undefined,
        month: globalMonth || undefined,
        dateField: globalField,
        from: globalFrom || undefined,
        to: globalTo || undefined,
        limit: 100,
        offset,
      })
      setGlobalResults({ items: res.items || [], total: res.total || 0, loading: false, offset })
    } catch (err) {
      setGlobalResults((p) => ({ ...p, loading: false }))
      showToast(err?.message || 'Search failed.')
    }
  }, [isOnline, globalQ, globalYear, globalMonth, globalField, globalFrom, globalTo, showToast])

  useEffect(() => {
    if (viewMode !== 'global-search') return
    const t = setTimeout(() => runGlobalSearch(0), 180)
    return () => clearTimeout(t)
  }, [viewMode, runGlobalSearch])

  const patchRowLocalAndDb = async (rowId, patchPayload) => {
    const existing = rows.find((r) => r.id === rowId)
    setRows((prev) =>
      prev.map((r) => {
        if (r.id !== rowId) return r
        const next = { ...r, ...patchPayload }
        if (patchPayload.extra_cols) {
          next.extra_cols = { ...(r.extra_cols || {}), ...patchPayload.extra_cols }
        }
        return next
      }),
    )
    if (!canEdit || !activeSheetId) return
    setSaveState('saving')
    try {
      const res = await apiUpdateMonthlyRow(activeSheetId, rowId, {
        ...patchPayload,
        expected_version: existing?.version,
      })
      if (res?.row) {
        setRows((prev) => prev.map((r) => (r.id === rowId ? res.row : r)))
      }
      setSaveState('saved')
    } catch (err) {
      setSaveState('')
      showToast(err?.message || 'Auto-save failed for row edit.')
      loadRows()
    }
  }

  const autoFillRowFromModel = async (rowId, modelNo) => {
    if (!modelNo) return
    try {
      const ctx = await apiGetModelContext(modelNo)
      const m = ctx?.model
      const latestOrd = ctx?.orders?.[0]
      const latestCost = ctx?.latest_costing
      const patch = {
        model_no: m?.modelNo || modelNo,
        image_url: m?.thumbPhotos?.[0] || m?.photos?.[0] || '',
      }
      const existingRow = rows.find((r) => r.id === rowId)
      if (existingRow) {
        if (!existingRow.quantity && latestOrd?.required_qty) patch.quantity = String(latestOrd.required_qty)
        if (!existingRow.order_date && latestOrd?.order_date) patch.order_date = latestOrd.order_date
        if (!existingRow.material_dispatch_date && latestOrd?.dispatch_date) patch.material_dispatch_date = latestOrd.dispatch_date
        if (!existingRow.delivery_date && latestOrd?.delivery_date) patch.delivery_date = latestOrd.delivery_date
        if (!existingRow.costing_by && (latestCost?.costing_by || m?.maker)) {
          patch.costing_by = latestCost?.costing_by || currentUser?.name || ''
        }
        if (latestCost?.id) patch.costing_id = latestCost.id
      }
      await patchRowLocalAndDb(rowId, patch)
    } catch {
      await patchRowLocalAndDb(rowId, { model_no: modelNo })
    }
  }

  const handleAddRow = async () => {
    if (!activeSheetId || !canEdit) return
    setSaveState('saving')
    try {
      const res = await apiCreateMonthlyRow(activeSheetId, {
        order_date: activeSheet?.record_date || todayISO(),
        delivery_status: 'Estimated',
        costing_by: currentUser?.name || '',
      })
      if (res?.row) {
        setRows((prev) => [...prev, res.row])
        setTotalRows((t) => t + 1)
        setSaveState('saved')
        loadTree(activeSheetId)
      }
    } catch (err) {
      setSaveState('')
      showToast(err?.message || 'Could not add row.')
    }
  }

  const handleDeleteRow = async (rowId) => {
    if (!activeSheetId || !canEdit) return
    try {
      await apiDeleteMonthlyRow(activeSheetId, rowId)
      setRows((prev) => prev.filter((r) => r.id !== rowId))
      setTotalRows((t) => Math.max(0, t - 1))
      showToast('Row removed')
    } catch (err) {
      showToast(err?.message || 'Could not delete row.')
    }
  }

  const handleBulkDelete = async () => {
    if (!activeSheetId || !selectedRowIds.length || !canEdit) return
    try {
      await apiBulkDeleteMonthlyRows(activeSheetId, selectedRowIds)
      setSelectedRowIds([])
      await loadRows()
      loadTree(activeSheetId)
      showToast(`Deleted ${selectedRowIds.length} row(s)`)
    } catch (err) {
      showToast(err?.message || 'Bulk delete failed.')
    }
  }

  const handleCreateSheet = async (e) => {
    e.preventDefault()
    try {
      const res = await apiCreateMonthlySheet({
        year: Number(newSheetForm.year),
        month: Number(newSheetForm.month),
        title: newSheetForm.title.trim() || `${MONTHS[Number(newSheetForm.month) - 1]} ${newSheetForm.year} Order Status`,
        copy_from_sheet_id: newSheetForm.copy_from_sheet_id ? Number(newSheetForm.copy_from_sheet_id) : undefined,
        notes: newSheetForm.notes.trim(),
      })
      setNewSheetOpen(false)
      setNewSheetForm({ year: now.getFullYear(), month: now.getMonth() + 1, title: '', copy_from_sheet_id: '', notes: '' })
      await loadTree(res.sheet.id)
      showToast(`Created monthly folder: ${res.sheet.title}`)
    } catch (err) {
      showToast(err?.message || 'Could not create monthly folder.')
    }
  }

  const handleOpenDailyByDate = async (dateStr) => {
    if (!dateStr || !canEdit) return
    try {
      const res = await apiEnsureDailySheet(dateStr)
      await loadTree(res.sheet.id)
      showToast(res.created ? `Created daily file: ${res.sheet.title} (${dateStr})` : `Opened ${res.sheet.title}`)
    } catch (err) {
      showToast(err?.message || 'Could not open daily record.')
    }
  }

  const handleGenerateAllDays = async (monthSheetId) => {
    if (!monthSheetId || !canEdit) return
    setGeneratingDays(true)
    try {
      const res = await apiCreateDailyUnderMonth(monthSheetId, { generate_all_days: true, inherit_columns: true })
      await loadTree(monthSheetId)
      showToast(`Generated ${res.created_count} new daily record(s) for this month`)
    } catch (err) {
      showToast(err?.message || 'Could not generate daily records.')
    } finally {
      setGeneratingDays(false)
    }
  }

  const handleRenameSheet = async (e) => {
    e.preventDefault()
    if (!activeSheet || !renameTitle.trim()) return
    try {
      const res = await apiUpdateMonthlySheet(activeSheet.id, {
        title: renameTitle.trim(),
        expected_version: activeSheet.version,
      })
      setActiveSheet(res.sheet)
      setRenameSheetOpen(false)
      await loadTree(activeSheet.id)
      showToast('Renamed successfully')
    } catch (err) {
      showToast(err?.message || 'Could not rename.')
    }
  }

  const openColumnManager = () => {
    setColDrafts((activeSheet?.custom_columns || []).map((c) => ({ ...c })))
    setColModalOpen(true)
  }

  const saveColumns = async (nextCols) => {
    if (!activeSheet) return
    try {
      const res = await apiUpdateMonthlySheet(activeSheet.id, {
        custom_columns: nextCols,
        expected_version: activeSheet.version,
      })
      setActiveSheet(res.sheet)
      setColDrafts((res.sheet.custom_columns || []).map((c) => ({ ...c })))
      showToast('Columns updated')
    } catch (err) {
      showToast(err?.message || 'Could not save columns.')
    }
  }

  const addCustomColumn = async (e) => {
    e.preventDefault()
    if (!activeSheet || !newColLabel.trim()) return
    const key = newColLabel.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `col_${Date.now()}`
    const existing = colDrafts
    if (existing.some((c) => c.key === key)) {
      return showToast('A column with that name already exists.')
    }
    const nextCols = [...existing, { key, label: newColLabel.trim(), type: newColType }]
    await saveColumns(nextCols)
    setNewColLabel('')
  }

  const moveColumnDraft = (idx, delta) => {
    const next = [...colDrafts]
    const target = idx + delta
    if (target < 0 || target >= next.length) return
    const [item] = next.splice(idx, 1)
    next.splice(target, 0, item)
    setColDrafts(next)
  }

  const handleImportFile = async (file) => {
    if (!file || !activeSheetId) return
    setImporting(true)
    try {
      const res = await apiImportMonthlySheet(activeSheetId, file)
      await loadRows()
      loadTree(activeSheetId)
      showToast(`Imported ${res.inserted} row(s) into ${activeSheet?.title}`)
    } catch (err) {
      showToast(err?.message || 'Could not import Excel file.')
    } finally {
      setImporting(false)
    }
  }

  const handleExport = async () => {
    if (!activeSheet) return
    setExporting(true)
    try {
      const slug = (activeSheet.title || 'order-status').toLowerCase().replace(/[^a-z0-9]+/g, '-')
      await apiDownloadMonthlySheetExport(activeSheet.id, `${slug}.xlsx`, true, activeSheet.record_type === 'monthly')
      showToast(`Exported ${activeSheet.title}`)
    } catch (err) {
      showToast(err?.message || 'Export failed.')
    } finally {
      setExporting(false)
    }
  }

  const toggleSort = (col) => {
    if (sortBy === col) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortBy(col)
      setSortDir('asc')
    }
    setPage(0)
  }

  const customCols = useMemo(() => activeSheet?.custom_columns || [], [activeSheet])
  const totalPages = Math.max(1, Math.ceil(totalRows / PAGE_LIMIT))

  if (!isOnline) {
    return (
      <EmptyState
        icon={FileSpreadsheet}
        title="Server connection required"
        sub="Monthly folders and daily order records sync directly with your PostgreSQL/SQLite database."
      />
    )
  }

  return (
    <div className="space-y-4">
      {/* Top Toolbar */}
      <section className="panel p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {canEdit && (
              <button type="button" className={btnPrimary} onClick={() => setNewSheetOpen(true)}>
                <FolderPlus size={14} /> New Monthly Folder
              </button>
            )}
            {canEdit && (
              <div className="flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-1">
                <input
                  type="date"
                  value={quickDailyDate}
                  onChange={(e) => setQuickDailyDate(e.target.value)}
                  className="inp !h-8 !w-auto !bg-white !text-[12px]"
                  aria-label="Pick date for daily record"
                />
                <button
                  type="button"
                  onClick={() => handleOpenDailyByDate(quickDailyDate)}
                  className={btnSmall}
                >
                  <CalendarPlus size={12} /> Open Daily File
                </button>
              </div>
            )}
            <button
              type="button"
              onClick={() => setViewMode(viewMode === 'global-search' ? 'sheet' : 'global-search')}
              className={viewMode === 'global-search' ? btnPrimary : btnGhost}
            >
              <Search size={14} /> Search All Months &amp; Days
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {saveState === 'saving' && <Badge tone="gold">Auto-saving…</Badge>}
            {saveState === 'saved' && (
              <Badge tone="sage">
                <Check size={11} /> Saved to DB
              </Badge>
            )}
            {activeSheet && canImport && viewMode === 'sheet' && (
              <>
                <button type="button" className={btnGhost} disabled={importing} onClick={() => importRef.current?.click()}>
                  {importing ? <Loader2 size={14} className="animate-spin" /> : <FileUp size={14} />}
                  {importing ? 'Importing…' : 'Import Excel'}
                </button>
                <input
                  ref={importRef}
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0]
                    e.target.value = ''
                    if (f) handleImportFile(f)
                  }}
                />
              </>
            )}
            {activeSheet && canExport && viewMode !== 'global-search' && (
              <button type="button" className={btnGhost} disabled={exporting} onClick={handleExport}>
                {exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
                Export .xlsx
              </button>
            )}
          </div>
        </div>
      </section>

      <div className="grid items-start gap-4 lg:grid-cols-[270px_minmax(0,1fr)]">
        {/* Left Folder Tree: Year -> Month -> Daily Files */}
        <aside className="panel p-3.5 lg:sticky lg:top-24">
          <div className="mb-2.5 flex items-center justify-between px-1">
            <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-600">
              <Folder size={13} className="text-orange-600" /> Year → Month → Day
            </span>
            {loadingTree && <Loader2 size={13} className="animate-spin text-orange-600" />}
          </div>

          {!treeYears.length ? (
            <div className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-[11.5px] text-slate-500">
              No folders yet. Create a monthly folder or open a daily file by date.
            </div>
          ) : (
            <div className="max-h-[65vh] space-y-1.5 overflow-y-auto pr-1">
              {treeYears.map((yr) => {
                const yrOpen = Boolean(expandedYears[yr.year])
                return (
                  <div key={yr.year} className="rounded-xl border border-slate-200/80 bg-slate-50/50 p-1.5">
                    <button
                      type="button"
                      onClick={() => setExpandedYears((p) => ({ ...p, [yr.year]: !p[yr.year] }))}
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[12.5px] font-bold text-slate-900 hover:bg-white"
                    >
                      {yrOpen ? <ChevronDown size={14} className="text-slate-400" /> : <ChevronRight size={14} className="text-slate-400" />}
                      <FolderOpen size={14} className="text-orange-600" />
                      <span>{yr.year}</span>
                      <span className="ml-auto font-mono text-[10px] font-medium text-slate-500">{yr.total_rows}</span>
                    </button>

                    {yrOpen && (
                      <div className="mt-1 space-y-1 pl-2">
                        {(yr.months || []).map((m) => {
                          const mOpen = Boolean(expandedMonths[m.id])
                          const isSelectedMonth = activeSheetId === m.id && viewMode !== 'global-search'
                          return (
                            <div key={m.id}>
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  aria-label="Toggle daily files"
                                  onClick={() => setExpandedMonths((p) => ({ ...p, [m.id]: !p[m.id] }))}
                                  className="flex h-7 w-6 shrink-0 items-center justify-center rounded text-slate-400 hover:bg-white hover:text-slate-700"
                                >
                                  {mOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setActiveSheetId(m.id)
                                    setViewMode('sheet')
                                    setPage(0)
                                    setExpandedMonths((p) => ({ ...p, [m.id]: true }))
                                  }}
                                  className={`flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-[12px] font-semibold transition ${
                                    isSelectedMonth ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-700 hover:bg-white'
                                  }`}
                                >
                                  <CalendarDays size={12} className={isSelectedMonth ? 'text-orange-400' : 'text-slate-400'} />
                                  <span className="truncate">{m.month_name}</span>
                                  <span className={`ml-auto font-mono text-[10px] ${isSelectedMonth ? 'text-slate-300' : 'text-slate-400'}`}>
                                    {m.total_rows_incl_daily ?? m.row_count}
                                  </span>
                                </button>
                              </div>

                              {mOpen && (
                                <div className="ml-6 mt-1 space-y-0.5 border-l border-slate-200 pl-2">
                                  {(m.daily_sheets || []).map((d) => {
                                    const activeDay = activeSheetId === d.id && viewMode !== 'global-search'
                                    return (
                                      <button
                                        key={d.id}
                                        type="button"
                                        onClick={() => {
                                          setActiveSheetId(d.id)
                                          setViewMode('sheet')
                                          setPage(0)
                                        }}
                                        className={`flex w-full items-center gap-1.5 rounded-lg px-2 py-1 text-left text-[11.5px] transition ${
                                          activeDay
                                            ? 'bg-orange-600 font-semibold text-white'
                                            : 'text-slate-600 hover:bg-white hover:text-slate-900'
                                        }`}
                                      >
                                        <FileText size={11} className={activeDay ? 'text-white' : 'text-slate-400'} />
                                        <span className="truncate">{d.title}</span>
                                        <span className={`ml-auto font-mono text-[10px] ${activeDay ? 'text-orange-100' : 'text-slate-400'}`}>
                                          {d.row_count}
                                        </span>
                                      </button>
                                    )
                                  })}
                                  {canEdit && (
                                    <button
                                      type="button"
                                      disabled={generatingDays}
                                      onClick={() => handleGenerateAllDays(m.id)}
                                      className="flex w-full items-center gap-1 rounded-lg px-2 py-1 text-[10.5px] font-semibold text-orange-700 hover:bg-orange-50"
                                    >
                                      {generatingDays ? <Loader2 size={10} className="animate-spin" /> : <Plus size={10} />}
                                      {m.daily_sheets?.length ? 'Ensure all days' : 'Generate all days'}
                                    </button>
                                  )}
                                </div>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </aside>

        {/* Main Workspace Panel */}
        <div className="min-w-0 space-y-4">
          {viewMode === 'global-search' ? (
            <section className="panel overflow-hidden">
              <div className="space-y-3 border-b border-slate-200 px-5 py-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="font-display text-[20px] text-slate-900">Search Across All Months &amp; Days</h2>
                    <p className="text-[12px] text-slate-500">Find any order row across every year, month folder, and daily file.</p>
                  </div>
                  <button type="button" className={btnGhost} onClick={() => setViewMode('sheet')}>
                    Back to Sheet
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative min-w-[200px] flex-1">
                    <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input
                      type="search"
                      className="inp !h-9 w-full !pl-8 !text-[12px]"
                      value={globalQ}
                      onChange={(e) => setGlobalQ(e.target.value)}
                      placeholder="Model no, factory, costing by, remarks, sheet name…"
                    />
                  </div>
                  <select className="inp !h-9 !w-auto !text-[12px]" value={globalYear} onChange={(e) => setGlobalYear(e.target.value)}>
                    <option value="">All years</option>
                    {treeYears.map((y) => <option key={y.year} value={y.year}>{y.year}</option>)}
                  </select>
                  <select className="inp !h-9 !w-auto !text-[12px]" value={globalMonth} onChange={(e) => setGlobalMonth(e.target.value)}>
                    <option value="">All months</option>
                    {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
                  </select>
                  <select className="inp !h-9 !w-auto !text-[12px]" value={globalField} onChange={(e) => setGlobalField(e.target.value)}>
                    <option value="order_date">Order Date</option>
                    <option value="material_dispatch_date">Dispatch Date</option>
                    <option value="delivery_date">Delivery Date</option>
                    <option value="record_date">Daily File Date</option>
                  </select>
                  <input type="date" className="inp !h-9 !w-auto !text-[12px]" value={globalFrom} onChange={(e) => setGlobalFrom(e.target.value)} />
                  <input type="date" className="inp !h-9 !w-auto !text-[12px]" value={globalTo} onChange={(e) => setGlobalTo(e.target.value)} />
                </div>
              </div>
              <div className="table-wrapper" tabIndex={0}>
                <table className="tbl min-w-[1000px]">
                  <thead>
                    <tr>
                      <th>Folder / File</th>
                      <th>Model</th>
                      <th>Image</th>
                      <th>Qty</th>
                      <th>Order Date</th>
                      <th>Dispatch Date</th>
                      <th>Delivery</th>
                      <th>Factory / Pax</th>
                      <th>Costing By</th>
                      <th>Remarks</th>
                    </tr>
                  </thead>
                  <tbody>
                    {globalResults.items.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <button
                            type="button"
                            onClick={() => {
                              setActiveSheetId(r.sheet_id)
                              setViewMode('sheet')
                            }}
                            className="text-left hover:text-orange-700"
                          >
                            <div className="font-semibold text-slate-900">{r.sheet_title}</div>
                            <div className="font-mono text-[10.5px] text-slate-500">
                              {r.year} / {r.month_name}{r.day ? ` / Day ${r.day}` : ''}
                            </div>
                          </button>
                        </td>
                        <td className="font-mono font-bold text-orange-700">{r.model_no || '—'}</td>
                        <td>
                          {r.image_url ? (
                            <img src={r.image_url} alt="" loading="lazy" className="h-9 w-10 rounded bg-slate-50 object-contain ring-1 ring-slate-200" />
                          ) : '—'}
                        </td>
                        <td>{r.quantity || '—'}</td>
                        <td className="font-mono text-[11.5px]">{r.order_date || '—'}</td>
                        <td className="font-mono text-[11.5px]">{r.material_dispatch_date || '—'}</td>
                        <td className="font-mono text-[11.5px]">{r.delivery_date || '—'}</td>
                        <td>{r.factory_pax || '—'}</td>
                        <td>{r.costing_by || '—'}</td>
                        <td className="max-w-[200px] truncate">{r.remarks || '—'}</td>
                      </tr>
                    ))}
                    {!globalResults.items.length && (
                      <tr>
                        <td colSpan={10} className="py-10 text-center text-[12.5px] text-slate-500">
                          {globalResults.loading ? 'Searching…' : 'No matching records found across monthly or daily files.'}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              {globalResults.total > 100 && (
                <div className="flex items-center justify-between border-t border-slate-200 px-5 py-3 text-[12px]">
                  <span>Showing {globalResults.offset + 1}–{Math.min(globalResults.total, globalResults.offset + globalResults.items.length)} of {globalResults.total}</span>
                  <div className="flex gap-2">
                    <button type="button" className={btnSmall} disabled={globalResults.offset === 0} onClick={() => runGlobalSearch(Math.max(0, globalResults.offset - 100))}>
                      <ChevronLeft size={12} /> Prev
                    </button>
                    <button type="button" className={btnSmall} disabled={globalResults.offset + 100 >= globalResults.total} onClick={() => runGlobalSearch(globalResults.offset + 100)}>
                      Next <ChevronRight size={12} />
                    </button>
                  </div>
                </div>
              )}
            </section>
          ) : activeSheet ? (
            <section className="panel overflow-hidden">
              <div className="space-y-3 px-5 pb-4 pt-5 sm:px-6">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={activeSheet.record_type === 'daily' ? 'blue' : 'clay'}>
                        {activeSheet.record_type === 'daily' ? `Daily Record · ${activeSheet.record_date}` : 'Monthly Folder'}
                      </Badge>
                      <span className="font-mono text-[11px] text-slate-500">
                        {activeSheet.year} → {MONTHS[(activeSheet.month || 1) - 1]}
                        {activeSheet.day ? ` → Day ${String(activeSheet.day).padStart(2, '0')}` : ''}
                      </span>
                    </div>
                    <h2 className="mt-1 font-display text-[20px] text-slate-900">{activeSheet.title}</h2>
                    <p className="mt-0.5 text-[12px] text-slate-500">
                      Unlimited rows &amp; dynamic columns · Auto-saved to database · {totalRows.toLocaleString('en-IN')} row(s)
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {activeSheet.record_type === 'monthly' && (
                      <button
                        type="button"
                        className={viewMode === 'overview' ? btnPrimary : btnSmall}
                        onClick={() => setViewMode(viewMode === 'overview' ? 'sheet' : 'overview')}
                      >
                        <CalendarDays size={13} /> {viewMode === 'overview' ? 'Open Sheet' : 'Monthly Overview'}
                      </button>
                    )}
                    {canEdit && (
                      <button
                        type="button"
                        className={btnSmall}
                        onClick={() => {
                          setRenameTitle(activeSheet.title)
                          setRenameSheetOpen(true)
                        }}
                      >
                        <Pencil size={12} /> Rename
                      </button>
                    )}
                    {canEdit && (
                      <button type="button" className={btnSmall} onClick={openColumnManager}>
                        <Columns3 size={13} /> Columns ({11 + customCols.length})
                      </button>
                    )}
                    {canEdit && viewMode === 'sheet' && (
                      <button type="button" className={btnPrimary} onClick={handleAddRow}>
                        <Plus size={14} /> Add Row
                      </button>
                    )}
                    {canImport && (
                      <button
                        type="button"
                        className={`${btnSmall} hover:!border-rose-300 hover:!bg-rose-50 hover:!text-rose-700`}
                        onClick={() => setConfirmDeleteSheet(activeSheet)}
                      >
                        <Trash2 size={12} />
                      </button>
                    )}
                  </div>
                </div>

                {viewMode === 'sheet' && (
                  <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-[12px]">
                    <div className="relative min-w-[200px] flex-1">
                      <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                      <input
                        type="search"
                        className="inp !h-9 w-full !bg-white !pl-8 !text-[12px]"
                        value={q}
                        onChange={(e) => {
                          setQ(e.target.value)
                          setPage(0)
                        }}
                        placeholder="Search model no, factory, costing by, remarks, custom columns…"
                      />
                    </div>
                    <select className="inp !h-9 !w-auto !bg-white !text-[12px]" value={dateField} onChange={(e) => setDateField(e.target.value)}>
                      <option value="order_date">Order Date</option>
                      <option value="material_dispatch_date">Material Dispatch Date</option>
                      <option value="sent_pieces_date">Sent Pieces Date</option>
                      <option value="delivery_date">Delivery Date</option>
                    </select>
                    <input type="date" className="inp !h-9 !w-auto !bg-white !text-[12px]" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
                    <input type="date" className="inp !h-9 !w-auto !bg-white !text-[12px]" value={toDate} onChange={(e) => setToDate(e.target.value)} />
                    {(q || fromDate || toDate) && (
                      <button
                        type="button"
                        className={btnSmall}
                        onClick={() => {
                          setQ('')
                          setFromDate('')
                          setToDate('')
                          setPage(0)
                        }}
                      >
                        <RotateCcw size={12} /> Clear
                      </button>
                    )}
                    {selectedRowIds.length > 0 && canEdit && (
                      <button type="button" className={`${btnSmall} !border-rose-300 !bg-rose-50 !text-rose-700`} onClick={handleBulkDelete}>
                        <Trash2 size={12} /> Delete {selectedRowIds.length} Selected
                      </button>
                    )}
                    {loadingRows && <Loader2 size={14} className="animate-spin text-orange-600" />}
                  </div>
                )}
              </div>

              {viewMode === 'overview' ? (
                <div className="border-t border-slate-200 p-5 sm:p-6 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h3 className="text-[15px] font-bold text-slate-900">
                        Daily Records Overview ({overview?.daily_count ?? 0} daily file{overview?.daily_count === 1 ? '' : 's'})
                      </h3>
                      <p className="text-[12px] text-slate-500">
                        {overview?.total_rows ?? 0} total rows · {overview?.unique_models ?? 0} unique models across this month.
                      </p>
                    </div>
                    {canEdit && (
                      <button type="button" className={btnPrimary} disabled={generatingDays} onClick={() => handleGenerateAllDays(activeSheet.id)}>
                        {generatingDays ? <Loader2 size={14} className="animate-spin" /> : <CalendarPlus size={14} />}
                        Generate All Days
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
                    {(overview?.daily_summaries || []).map((d) => (
                      <button
                        key={d.id}
                        type="button"
                        onClick={() => {
                          setActiveSheetId(d.id)
                          setViewMode('sheet')
                          setPage(0)
                        }}
                        className="rounded-xl border border-slate-200 bg-white p-3 text-left transition hover:border-orange-500 hover:shadow-sm"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-mono text-[11px] font-bold text-orange-700">{d.record_date?.slice(5) || `Day ${d.day}`}</span>
                          <Badge tone={d.row_count > 0 ? 'sage' : 'stone'}>{d.row_count}</Badge>
                        </div>
                        <div className="mt-1 truncate text-[12px] font-semibold text-slate-900">{d.title}</div>
                        <div className="mt-1 text-[10.5px] text-slate-500">
                          {d.unique_models} model(s)
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                <>
                  <div className="table-wrapper max-h-[68vh]" tabIndex={0} role="region" aria-label="Order Status spreadsheet table">
                    <table className="tbl min-w-[1520px]">
                      <thead className="sticky top-0 z-20">
                        <tr>
                          <th scope="col" className="sticky left-0 z-30 w-10 bg-slate-50">
                            {canEdit && (
                              <input
                                type="checkbox"
                                checked={rows.length > 0 && selectedRowIds.length === rows.length}
                                onChange={(e) => setSelectedRowIds(e.target.checked ? rows.map((r) => r.id) : [])}
                                aria-label="Select all rows"
                              />
                            )}
                          </th>
                          <th scope="col" className="w-10">#</th>
                          <SortableTh label="Model Number" field="model_no" sortBy={sortBy} sortDir={sortDir} onSort={toggleSort} className="min-w-[175px]" />
                          <th scope="col" className="w-20">Model Image</th>
                          <th scope="col" className="min-w-[130px]">Quantity / Requirement</th>
                          <SortableTh label="Order Date" field="order_date" sortBy={sortBy} sortDir={sortDir} onSort={toggleSort} className="min-w-[135px]" />
                          <SortableTh label="Material Dispatch Date" field="material_dispatch_date" sortBy={sortBy} sortDir={sortDir} onSort={toggleSort} className="min-w-[140px]" />
                          <th scope="col" className="min-w-[130px]">Received Designs</th>
                          <th scope="col" className="min-w-[180px]">Sent Pieces / Qty &amp; Date</th>
                          <SortableTh label="Est / Conf Delivery Date" field="delivery_date" sortBy={sortBy} sortDir={sortDir} onSort={toggleSort} className="min-w-[225px]" />
                          <SortableTh label="Factory / Name / Pax" field="factory_pax" sortBy={sortBy} sortDir={sortDir} onSort={toggleSort} className="min-w-[160px]" />
                          <SortableTh label="Costing By" field="costing_by" sortBy={sortBy} sortDir={sortDir} onSort={toggleSort} className="min-w-[125px]" />
                          <th scope="col" className="min-w-[180px]">Remarks</th>
                          {customCols.map((c) => (
                            <th scope="col" key={c.key} className="min-w-[145px]">
                              {c.label}
                              <span className="ml-1 font-mono text-[9.5px] font-normal text-slate-400">({c.type})</span>
                            </th>
                          ))}
                          {canEdit && <th scope="col" className="!text-right">Row</th>}
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r, idx) => (
                          <MonthlyRowTr
                            key={r.id}
                            index={page * PAGE_LIMIT + idx + 1}
                            row={r}
                            selected={selectedRowIds.includes(r.id)}
                            onToggleSelect={() =>
                              setSelectedRowIds((prev) =>
                                prev.includes(r.id) ? prev.filter((x) => x !== r.id) : [...prev, r.id],
                              )
                            }
                            customCols={customCols}
                            canEdit={canEdit}
                            onPatch={(patch) => patchRowLocalAndDb(r.id, patch)}
                            onAutoFillModel={(mno) => autoFillRowFromModel(r.id, mno)}
                            onOpenModel={() => r.model_no && go?.('model-detail', { modelNo: r.model_no })}
                            onAiPick={() => setAiRowTarget(r)}
                            onDelete={() => handleDeleteRow(r.id)}
                          />
                        ))}
                        {!rows.length && (
                          <tr>
                            <td colSpan={14 + customCols.length} className="py-10 text-center text-[13px] text-slate-500">
                              No rows yet in <strong>{activeSheet.title}</strong>. Click <strong>Add Row</strong> or <strong>Import Excel</strong> to populate unlimited rows and columns.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>

                  {totalPages > 1 && (
                    <div className="flex items-center justify-between border-t border-slate-200 px-5 py-3 text-[12px]">
                      <span className="text-slate-600">
                        Page <strong>{page + 1}</strong> of <strong>{totalPages}</strong> ({totalRows.toLocaleString('en-IN')} rows)
                      </span>
                      <div className="flex gap-2">
                        <button type="button" className={btnSmall} disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>
                          <ChevronLeft size={13} /> Prev
                        </button>
                        <button type="button" className={btnSmall} disabled={page + 1 >= totalPages} onClick={() => setPage((p) => p + 1)}>
                          Next <ChevronRight size={13} />
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </section>
          ) : (
            <EmptyState
              icon={FileSpreadsheet}
              title="No monthly or daily order sheets yet"
              sub="Create a monthly folder (e.g. 2026 → December) and generate individual daily files (December 01, December 02, ...) with unlimited rows and dynamic columns."
              action={
                canEdit && (
                  <button type="button" className={btnPrimary} onClick={() => setNewSheetOpen(true)}>
                    <FolderPlus size={15} /> Create Monthly Folder
                  </button>
                )
              }
            />
          )}
        </div>
      </div>

      {newSheetOpen && (
        <Modal title="Create Monthly Folder" sub="Organize orders by Year → Month → Daily files without overwriting previous months." onClose={() => setNewSheetOpen(false)}>
          <form onSubmit={handleCreateSheet} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Month *">
                <select className={inputCls} value={newSheetForm.month} onChange={(e) => setNewSheetForm({ ...newSheetForm, month: e.target.value })}>
                  {MONTHS.map((m, i) => (
                    <option key={m} value={i + 1}>{m}</option>
                  ))}
                </select>
              </Field>
              <Field label="Year *">
                <input type="number" min="2020" max="2050" required className={inputCls} value={newSheetForm.year} onChange={(e) => setNewSheetForm({ ...newSheetForm, year: e.target.value })} />
              </Field>
            </div>
            <Field label="Folder Title">
              <input
                className={inputCls}
                value={newSheetForm.title}
                onChange={(e) => setNewSheetForm({ ...newSheetForm, title: e.target.value })}
                placeholder={`${MONTHS[Number(newSheetForm.month) - 1]} ${newSheetForm.year} Order Status`}
              />
            </Field>
            {flatMonths.length > 0 && (
              <Field label="Carry Forward From Existing Month (optional)">
                <select className={inputCls} value={newSheetForm.copy_from_sheet_id} onChange={(e) => setNewSheetForm({ ...newSheetForm, copy_from_sheet_id: e.target.value })}>
                  <option value="">Start blank folder</option>
                  {flatMonths.map((s) => (
                    <option key={s.id} value={s.id}>Copy rows &amp; custom columns from {s.title}</option>
                  ))}
                </select>
              </Field>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" className={btnGhost} onClick={() => setNewSheetOpen(false)}>Cancel</button>
              <button type="submit" className={btnPrimary}>Create Monthly Folder</button>
            </div>
          </form>
        </Modal>
      )}

      {renameSheetOpen && activeSheet && (
        <Modal title="Rename Folder / Daily Record" onClose={() => setRenameSheetOpen(false)}>
          <form onSubmit={handleRenameSheet} className="space-y-4">
            <Field label="New Name *">
              <input required autoFocus className={inputCls} value={renameTitle} onChange={(e) => setRenameTitle(e.target.value)} />
            </Field>
            <div className="flex justify-end gap-2">
              <button type="button" className={btnGhost} onClick={() => setRenameSheetOpen(false)}>Cancel</button>
              <button type="submit" className={btnPrimary}>Save Name</button>
            </div>
          </form>
        </Modal>
      )}

      {colModalOpen && activeSheet && (
        <Modal wide title="Manage Unlimited Dynamic Columns" sub={`Add, rename, change data type, reorder, or remove custom columns specifically for "${activeSheet.title}". All 11 company order-status fields stay intact.`} onClose={() => setColModalOpen(false)}>
          <div className="space-y-4">
            <form onSubmit={addCustomColumn} className="flex flex-wrap items-end gap-2.5">
              <Field label="New Column Name *" className="min-w-[180px] flex-1">
                <input required className={inputCls} value={newColLabel} onChange={(e) => setNewColLabel(e.target.value)} placeholder="e.g. Buyer PO, Sample Approved, Fabric Color…" />
              </Field>
              <Field label="Data Type">
                <select className={inputCls} value={newColType} onChange={(e) => setNewColType(e.target.value)}>
                  <option value="text">Text</option>
                  <option value="number">Number</option>
                  <option value="currency">Currency (₹)</option>
                  <option value="date">Date</option>
                  <option value="select">Select / Status</option>
                </select>
              </Field>
              <button type="submit" className={btnPrimary}><Plus size={14} /> Add Column</button>
            </form>

            <div className="space-y-2 border-t border-slate-100 pt-3">
              {colDrafts.length ? colDrafts.map((c, idx) => (
                <div key={c.key} className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                  <div className="flex items-center gap-1">
                    <button type="button" disabled={idx === 0} onClick={() => moveColumnDraft(idx, -1)} className="flex h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white text-slate-600 disabled:opacity-35">
                      <ArrowUp size={12} />
                    </button>
                    <button type="button" disabled={idx === colDrafts.length - 1} onClick={() => moveColumnDraft(idx, 1)} className="flex h-7 w-7 items-center justify-center rounded border border-slate-200 bg-white text-slate-600 disabled:opacity-35">
                      <ArrowDown size={12} />
                    </button>
                  </div>
                  <input
                    className="inp !h-8 min-w-[140px] flex-1 !bg-white !text-[12px]"
                    value={c.label}
                    onChange={(e) => setColDrafts((prev) => prev.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x)))}
                  />
                  <select
                    className="inp !h-8 !w-auto !bg-white !text-[12px]"
                    value={c.type || 'text'}
                    onChange={(e) => setColDrafts((prev) => prev.map((x, i) => (i === idx ? { ...x, type: e.target.value } : x)))}
                  >
                    <option value="text">Text</option>
                    <option value="number">Number</option>
                    <option value="currency">Currency</option>
                    <option value="date">Date</option>
                    <option value="select">Select</option>
                  </select>
                  <button
                    type="button"
                    className={btnSmall}
                    onClick={() => setColDrafts((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
              )) : (
                <p className="text-[12px] text-slate-500">No custom columns added yet — all 11 standard order-status columns are active.</p>
              )}
            </div>

            <div className="flex justify-end gap-2 border-t border-slate-200 pt-3">
              <button type="button" className={btnGhost} onClick={() => setColModalOpen(false)}>Close</button>
              <button
                type="button"
                className={btnPrimary}
                onClick={async () => {
                  await saveColumns(colDrafts)
                  setColModalOpen(false)
                }}
              >
                Save Column Changes
              </button>
            </div>
          </div>
        </Modal>
      )}

      {confirmDeleteSheet && (
        <ConfirmDialog
          title={`Delete ${confirmDeleteSheet.title}?`}
          message={`This removes "${confirmDeleteSheet.title}"${confirmDeleteSheet.daily_count ? ` and its ${confirmDeleteSheet.daily_count} daily record(s)` : ''}. Other months and years stay untouched.`}
          confirmLabel="Delete"
          onConfirm={async () => {
            await apiDeleteMonthlySheet(confirmDeleteSheet.id)
            setConfirmDeleteSheet(null)
            await loadTree()
            showToast('Deleted successfully')
          }}
          onClose={() => setConfirmDeleteSheet(null)}
        />
      )}

      <AiImageSearchModal
        open={!!aiRowTarget}
        onClose={() => setAiRowTarget(null)}
        title="AI Image Search · Fill Order Status Row"
        sub="Match a design photograph to auto-populate this row's model number, thumbnail, and dates."
        actionLabel="Fill Row"
        onSelectModel={(m) => {
          if (aiRowTarget) autoFillRowFromModel(aiRowTarget.id, m.modelNo)
        }}
      />
    </div>
  )
}

function SortableTh({ label, field, sortBy, sortDir, onSort, className = '' }) {
  const active = sortBy === field
  return (
    <th scope="col" className={className}>
      <button type="button" onClick={() => onSort(field)} className="inline-flex items-center gap-1 hover:text-orange-700">
        <span>{label}</span>
        <ArrowUpDown size={11} className={active ? 'text-orange-600' : 'text-slate-400'} />
        {active && <span className="sr-only">{sortDir}</span>}
      </button>
    </th>
  )
}

function MonthlyRowTr({ index, row, selected, onToggleSelect, customCols, canEdit, onPatch, onAutoFillModel, onOpenModel, onAiPick, onDelete }) {
  const [draft, setDraft] = useState(row)
  useEffect(() => {
    setDraft(row)
  }, [row])

  const commit = (field, value) => {
    if ((row[field] ?? '') === (value ?? '')) return
    onPatch({ [field]: value })
  }

  const commitExtra = (key, value) => {
    if ((row.extra_cols?.[key] ?? '') === (value ?? '')) return
    onPatch({ extra_cols: { [key]: value } })
  }

  return (
    <tr>
      <td className="sticky left-0 z-10 bg-white">
        {canEdit && (
          <input type="checkbox" checked={selected} onChange={onToggleSelect} aria-label={`Select row ${index}`} />
        )}
      </td>
      <td className="font-mono text-[11px] text-slate-400">{index}</td>
      <td>
        <div className="flex items-center gap-1">
          <input
            disabled={!canEdit}
            className="inp !h-8 min-w-[110px] font-mono !text-[11.5px]"
            value={draft.model_no || ''}
            onChange={(e) => setDraft({ ...draft, model_no: e.target.value })}
            onBlur={() => {
              const trimmed = (draft.model_no || '').trim()
              if (trimmed !== (row.model_no || '')) onAutoFillModel(trimmed)
            }}
            placeholder="YN-…"
          />
          {canEdit && (
            <button
              type="button"
              onClick={onAiPick}
              title="AI Photo Search for this row"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-orange-200 bg-orange-50 text-orange-700 hover:bg-orange-100"
            >
              <Sparkles size={12} />
            </button>
          )}
        </div>
      </td>
      <td>
        {draft.image_url ? (
          <button type="button" onClick={onOpenModel} className="block h-11 w-12 overflow-hidden rounded-lg border border-slate-200 bg-slate-50 p-0.5 hover:border-orange-400">
            <img src={draft.image_url} alt={draft.model_no} loading="lazy" decoding="async" className="h-full w-full object-contain" />
          </button>
        ) : (
          <div className="flex h-11 w-12 items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50 text-[10px] text-slate-400">—</div>
        )}
      </td>
      <td>
        <input
          disabled={!canEdit}
          className="inp !h-8 !text-[12px]"
          value={draft.quantity || ''}
          onChange={(e) => setDraft({ ...draft, quantity: e.target.value })}
          onBlur={() => commit('quantity', draft.quantity)}
          placeholder="Qty"
        />
      </td>
      <td>
        <input
          type="date"
          disabled={!canEdit}
          className="inp !h-8 !text-[11.5px]"
          value={draft.order_date || ''}
          onChange={(e) => {
            setDraft({ ...draft, order_date: e.target.value })
            onPatch({ order_date: e.target.value })
          }}
        />
      </td>
      <td>
        <input
          type="date"
          disabled={!canEdit}
          className="inp !h-8 !text-[11.5px]"
          value={draft.material_dispatch_date || ''}
          onChange={(e) => {
            setDraft({ ...draft, material_dispatch_date: e.target.value })
            onPatch({ material_dispatch_date: e.target.value })
          }}
        />
      </td>
      <td>
        <input
          disabled={!canEdit}
          className="inp !h-8 !text-[12px]"
          value={draft.received_designs || ''}
          onChange={(e) => setDraft({ ...draft, received_designs: e.target.value })}
          onBlur={() => commit('received_designs', draft.received_designs)}
          placeholder="Designs"
        />
      </td>
      <td>
        <input
          disabled={!canEdit}
          className="inp !h-8 !text-[12px]"
          value={draft.sent_pieces || ''}
          onChange={(e) => setDraft({ ...draft, sent_pieces: e.target.value })}
          onBlur={() => commit('sent_pieces', draft.sent_pieces)}
          placeholder="e.g. 20 pcs / 2026-12-14"
        />
      </td>
      <td>
        <div className="flex items-center gap-1">
          <input
            type="date"
            disabled={!canEdit}
            className="inp !h-8 flex-1 !text-[11.5px]"
            value={draft.delivery_date || ''}
            onChange={(e) => {
              setDraft({ ...draft, delivery_date: e.target.value })
              onPatch({ delivery_date: e.target.value })
            }}
          />
          <select
            disabled={!canEdit}
            className="inp !h-8 !w-[86px] !px-1.5 !text-[11px]"
            value={draft.delivery_status || 'Estimated'}
            onChange={(e) => {
              setDraft({ ...draft, delivery_status: e.target.value })
              onPatch({ delivery_status: e.target.value })
            }}
          >
            <option value="Estimated">Est</option>
            <option value="Confirmed">Conf</option>
          </select>
        </div>
      </td>
      <td>
        <input
          disabled={!canEdit}
          className="inp !h-8 !text-[12px]"
          value={draft.factory_pax || ''}
          onChange={(e) => setDraft({ ...draft, factory_pax: e.target.value })}
          onBlur={() => commit('factory_pax', draft.factory_pax)}
          placeholder="Factory / Karigar"
        />
      </td>
      <td>
        <input
          disabled={!canEdit}
          className="inp !h-8 !text-[12px]"
          value={draft.costing_by || ''}
          onChange={(e) => setDraft({ ...draft, costing_by: e.target.value })}
          onBlur={() => commit('costing_by', draft.costing_by)}
          placeholder="Costing by"
        />
      </td>
      <td>
        <input
          disabled={!canEdit}
          className="inp !h-8 !text-[12px]"
          value={draft.remarks || ''}
          onChange={(e) => setDraft({ ...draft, remarks: e.target.value })}
          onBlur={() => commit('remarks', draft.remarks)}
          placeholder="Remarks"
        />
      </td>
      {customCols.map((c) => {
        const val = draft.extra_cols?.[c.key] ?? ''
        const inputType = c.type === 'date' ? 'date' : (c.type === 'number' || c.type === 'currency') ? 'number' : 'text'
        return (
          <td key={c.key}>
            <input
              type={inputType}
              step={inputType === 'number' ? 'any' : undefined}
              disabled={!canEdit}
              className={`inp !h-8 !text-[12px] ${inputType === 'number' ? 'font-mono' : ''}`}
              value={val}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  extra_cols: { ...(draft.extra_cols || {}), [c.key]: e.target.value },
                })
              }
              onBlur={() => commitExtra(c.key, draft.extra_cols?.[c.key] ?? '')}
              placeholder={c.label}
            />
          </td>
        )
      })}
      {canEdit && (
        <td className="!text-right">
          <button
            type="button"
            onClick={onDelete}
            title="Delete row"
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-slate-400 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
          >
            <Trash2 size={13} />
          </button>
        </td>
      )}
    </tr>
  )
}
