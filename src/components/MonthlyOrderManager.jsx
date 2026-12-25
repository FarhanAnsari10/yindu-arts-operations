import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Columns3,
  Download,
  FileSpreadsheet,
  FileUp,
  Folder,
  FolderOpen,
  FolderPlus,
  Loader2,
  MessageSquareText,
  PackagePlus,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react'
import {
  apiBulkDeleteMonthlyRows,
  apiCreateMonthlyRow,
  apiCreateMonthlySheet,
  apiCreateSentEntry,
  apiDeleteMonthlyRow,
  apiDeleteMonthlySheet,
  apiDeleteSentEntry,
  apiDownloadMonthlySheetExport,
  apiEnsureYearFolders,
  apiFetchMonthlyOverview,
  apiFetchMonthlySheetRows,
  apiFetchMonthlyTree,
  apiFetchRemarksBatch,
  apiGetModelContext,
  apiImportMonthlySheet,
  apiSearchMonthlyAll,
  apiUpdateMonthlyRow,
  apiUpdateMonthlySheet,
  apiUpdateSentEntry,
} from '../lib/api.js'
import { todayISO, useStore } from '../lib/store.jsx'
import { AiImageSearchModal } from './ModelPicker.jsx'
import { RemarksButton, RemarksModal } from './RemarksPanel.jsx'
import { Badge, ConfirmDialog, EmptyState, Field, Modal, btnGhost, btnPrimary, btnSmall, inputCls } from './ui.jsx'

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

const UNIT_PRESETS = ['pcs', 'pairs', 'meters', 'sets', 'kg', 'g', 'roll', 'yard', 'dozen']

const COL_TYPE_OPTIONS = [
  { value: 'text', label: 'Text' },
  { value: 'number', label: 'Number' },
  { value: 'currency', label: 'Currency (₹)' },
  { value: 'date', label: 'Date' },
  { value: 'select', label: 'Select' },
  { value: 'multiline', label: 'Multi-line Text' },
]

function formatShortDDMM(iso) {
  if (!iso) return ''
  const m = String(iso).match(/^(\d{4})-(\d{2})-(\d{2})/)
  return m ? `${m[3]}/${m[2]}` : String(iso)
}

function formatQty(v) {
  const n = Number(v)
  if (!Number.isFinite(n)) return String(v ?? '')
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(4)))
}

export default function MonthlyOrderManager({ go, refreshToken = 0, onMovedToBin }) {
  const { backend, currentUser, can, showToast } = useStore()
  const isOnline = backend?.status === 'online'
  const canEdit = can('orders:write')
  const canImport = can('excel:import')
  const canExport = can('reports:export')

  const now = new Date()
  const [treeYears, setTreeYears] = useState([])
  const [expandedYears, setExpandedYears] = useState({})
  const [activeSheetId, setActiveSheetId] = useState(null)
  const [activeSheet, setActiveSheet] = useState(null)
  const [viewMode, setViewMode] = useState('sheet') // sheet | overview | global-search
  const [overview, setOverview] = useState(null)
  const [rows, setRows] = useState([])
  const [totalRows, setTotalRows] = useState(0)
  const [page, setPage] = useState(0)
  const [pageLimit, setPageLimit] = useState(250)
  const [selectedRowIds, setSelectedRowIds] = useState([])
  const [loadingTree, setLoadingTree] = useState(false)
  const [loadingRows, setLoadingRows] = useState(false)
  const [saveState, setSaveState] = useState('')
  const [rowRemarkCounts, setRowRemarkCounts] = useState({})

  // Sheet search, sort & date filter
  const [q, setQ] = useState('')
  const [dateField, setDateField] = useState('entry_date')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [exactDay, setExactDay] = useState('')
  const [sortBy, setSortBy] = useState('row_order')
  const [sortDir, setSortDir] = useState('asc')

  // Cross-year & cross-month search
  const [globalQ, setGlobalQ] = useState('')
  const [globalYear, setGlobalYear] = useState('')
  const [globalMonth, setGlobalMonth] = useState('')
  const [globalFrom, setGlobalFrom] = useState('')
  const [globalTo, setGlobalTo] = useState('')
  const [globalField, setGlobalField] = useState('entry_date')
  const [globalResults, setGlobalResults] = useState({ items: [], total: 0, loading: false, offset: 0 })

  // Modals
  const [newSheetOpen, setNewSheetOpen] = useState(false)
  const [newSheetForm, setNewSheetForm] = useState({
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    title: '',
    copy_from_sheet_id: '',
    notes: '',
  })
  const [newYearOpen, setNewYearOpen] = useState(false)
  const [newYearVal, setNewYearVal] = useState(now.getFullYear())
  const [renameSheetOpen, setRenameSheetOpen] = useState(false)
  const [renameTitle, setRenameTitle] = useState('')
  const [colModalOpen, setColModalOpen] = useState(false)
  const [newColLabel, setNewColLabel] = useState('')
  const [newColType, setNewColType] = useState('text')
  const [colDrafts, setColDrafts] = useState([])
  const [confirmDeleteSheet, setConfirmDeleteSheet] = useState(null)
  const [aiRowTarget, setAiRowTarget] = useState(null)
  const [sentModalRow, setSentModalRow] = useState(null)
  const [remarkTarget, setRemarkTarget] = useState(null)
  const [importing, setImporting] = useState(false)
  const [exporting, setExporting] = useState(false)
  const importRef = useRef(null)

  const flatMonths = useMemo(() => treeYears.flatMap((y) => y.months || []), [treeYears])
  const sheetColumns = useMemo(() => activeSheet?.columns || [], [activeSheet])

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
      yrs.forEach((y) => (y.months || []).forEach((m) => allIds.push(m.id)))
      if (selectId) {
        setActiveSheetId(selectId)
        setViewMode('sheet')
        for (const y of yrs) {
          if ((y.months || []).some((m) => m.id === selectId)) {
            setExpandedYears((p) => ({ ...p, [y.year]: true }))
          }
        }
      } else if (allIds.length && (!activeSheetId || !allIds.includes(activeSheetId))) {
        const firstM = yrs[0]?.months?.[0]
        if (firstM) setActiveSheetId(firstM.id)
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
  }, [isOnline, refreshToken]) // eslint-disable-line react-hooks/exhaustive-deps

  const loadRows = useCallback(async () => {
    if (!isOnline || !activeSheetId) return
    setLoadingRows(true)
    try {
      const res = await apiFetchMonthlySheetRows(activeSheetId, {
        q: q.trim() || undefined,
        day: exactDay ? Number(exactDay) : undefined,
        dateField,
        from: fromDate || undefined,
        to: toDate || undefined,
        sortBy,
        sortDir,
        limit: pageLimit,
        offset: page * pageLimit,
      })
      setActiveSheet(res.sheet || null)
      const list = res.items || []
      setRows(list)
      setTotalRows(res.total || 0)
      setSelectedRowIds([])
      if (list.length) {
        apiFetchRemarksBatch('monthly_row', list.map((x) => x.id))
          .then((b) => setRowRemarkCounts(b.counts || {}))
          .catch(() => {})
      } else {
        setRowRemarkCounts({})
      }
    } catch (err) {
      showToast(err?.message || 'Could not load monthly rows.')
    } finally {
      setLoadingRows(false)
    }
  }, [isOnline, activeSheetId, q, exactDay, dateField, fromDate, toDate, sortBy, sortDir, page, pageLimit, showToast])

  useEffect(() => {
    if (!activeSheetId || viewMode !== 'sheet') return
    const timer = setTimeout(loadRows, 140)
    return () => clearTimeout(timer)
  }, [activeSheetId, viewMode, loadRows, refreshToken])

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
        limit: 200,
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
        if (patchPayload.extra_cols) next.extra_cols = { ...(r.extra_cols || {}), ...patchPayload.extra_cols }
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
        if (patchPayload.remarks !== undefined) {
          apiFetchRemarksBatch('monthly_row', [rowId]).then((b) => setRowRemarkCounts((p) => ({ ...p, ...(b.counts || {}) }))).catch(() => {})
        }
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
      const defaultEntryDate =
        activeSheet && `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}` === `${activeSheet.year}-${String(activeSheet.month).padStart(2, '0')}`
          ? todayISO()
          : `${activeSheet.year}-${String(activeSheet.month).padStart(2, '0')}-${exactDay ? String(exactDay).padStart(2, '0') : '01'}`
      const res = await apiCreateMonthlyRow(activeSheetId, {
        entry_date: defaultEntryDate,
        order_date: defaultEntryDate,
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
      onMovedToBin?.()
      showToast('Row moved to Recently Deleted (Recycle Bin)')
    } catch (err) {
      showToast(err?.message || 'Could not delete row.')
    }
  }

  const handleBulkDelete = async () => {
    if (!activeSheetId || !selectedRowIds.length || !canEdit) return
    try {
      const count = selectedRowIds.length
      await apiBulkDeleteMonthlyRows(activeSheetId, selectedRowIds)
      setSelectedRowIds([])
      await loadRows()
      loadTree(activeSheetId)
      onMovedToBin?.()
      showToast(`Moved ${count} row(s) to Recently Deleted (Recycle Bin)`)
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

  const handleCreateYear = async (e) => {
    e.preventDefault()
    try {
      const res = await apiEnsureYearFolders(Number(newYearVal))
      setNewYearOpen(false)
      setExpandedYears((p) => ({ ...p, [res.year]: true }))
      await loadTree(res.months?.[0]?.id || null)
      showToast(`${res.year}: ${res.created_count} new month folder(s) created (January–December ready)`)
    } catch (err) {
      showToast(err?.message || 'Could not create year folders.')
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
    setColDrafts((activeSheet?.columns || []).map((c) => ({ ...c })))
    setColModalOpen(true)
  }

  const saveColumns = async (nextCols) => {
    if (!activeSheet) return
    const prevCount = (activeSheet.columns || []).length
    try {
      const res = await apiUpdateMonthlySheet(activeSheet.id, {
        columns: nextCols,
        expected_version: activeSheet.version,
      })
      setActiveSheet(res.sheet)
      setColDrafts((res.sheet.columns || []).map((c) => ({ ...c })))
      if (nextCols.length < prevCount) {
        onMovedToBin?.()
        showToast('Columns saved (removed column moved to Recycle Bin with its data)')
      } else {
        showToast('Columns updated and saved to database')
      }
    } catch (err) {
      showToast(err?.message || 'Could not save columns.')
    }
  }

  const addDynamicColumn = async (e) => {
    e.preventDefault()
    if (!activeSheet || !newColLabel.trim()) return
    const key = newColLabel.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `col_${Date.now()}`
    if (colDrafts.some((c) => c.key === key)) {
      return showToast('A column with that name already exists.')
    }
    const nextCols = [...colDrafts, { key, label: newColLabel.trim(), type: newColType, is_standard: false }]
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
      await apiDownloadMonthlySheetExport(activeSheet.id, `${slug}.xlsx`, true)
      showToast(`Exported ${activeSheet.title} with embedded model images`)
    } catch (err) {
      showToast(err?.message || 'Export failed.')
    } finally {
      setExporting(false)
    }
  }

  const toggleSort = (col) => {
    if (sortBy === col) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    else {
      setSortBy(col)
      setSortDir('asc')
    }
    setPage(0)
  }

  const totalPages = Math.max(1, Math.ceil(totalRows / pageLimit))

  if (!isOnline) {
    return (
      <EmptyState
        icon={FileSpreadsheet}
        title="Server connection required"
        sub="Monthly folders (Year → Month), Sent PCS entries, and Recycle Bin sync directly with the database."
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
              <>
                <button type="button" className={btnPrimary} onClick={() => setNewSheetOpen(true)}>
                  <FolderPlus size={14} /> New Month Folder
                </button>
                <button type="button" className={btnGhost} onClick={() => setNewYearOpen(true)}>
                  <CalendarDays size={14} /> Create Full Year (Jan–Dec)
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setViewMode(viewMode === 'global-search' ? 'sheet' : 'global-search')}
              className={viewMode === 'global-search' ? btnPrimary : btnGhost}
            >
              <Search size={14} /> Search All Years &amp; Months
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
                Export Excel (with Images)
              </button>
            )}
          </div>
        </div>
      </section>

      <div className="grid items-start gap-4 lg:grid-cols-[260px_minmax(0,1fr)]">
        {/* Left Folder Tree: STRICTLY Year -> Month */}
        <aside className="panel p-3.5 lg:sticky lg:top-24">
          <div className="mb-2.5 flex items-center justify-between px-1">
            <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-600">
              <Folder size={13} className="text-orange-600" /> Year → Month
            </span>
            {loadingTree && <Loader2 size={13} className="animate-spin text-orange-600" />}
          </div>

          {!treeYears.length ? (
            <div className="rounded-xl border border-dashed border-slate-200 p-4 text-center text-[11.5px] text-slate-500">
              No year folders yet. Create a year (January–December) or a monthly folder.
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
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[13px] font-bold text-slate-900 hover:bg-white"
                    >
                      {yrOpen ? <ChevronDown size={14} className="text-slate-400" /> : <ChevronRight size={14} className="text-slate-400" />}
                      <FolderOpen size={15} className="text-orange-600" />
                      <span>{yr.year}</span>
                      <span className="ml-auto font-mono text-[10.5px] font-medium text-slate-500">{yr.total_rows}</span>
                    </button>

                    {yrOpen && (
                      <div className="mt-1 space-y-0.5 pl-3">
                        {(yr.months || []).map((m) => {
                          const isSelected = activeSheetId === m.id && viewMode !== 'global-search'
                          return (
                            <button
                              key={m.id}
                              type="button"
                              onClick={() => {
                                setActiveSheetId(m.id)
                                setViewMode('sheet')
                                setExactDay('')
                                setPage(0)
                              }}
                              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-[12px] font-semibold transition ${
                                isSelected ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-700 hover:bg-white'
                              }`}
                            >
                              <CalendarDays size={12} className={isSelected ? 'text-orange-400' : 'text-slate-400'} />
                              <span className="truncate">{m.month_name}</span>
                              <span className={`ml-auto font-mono text-[10px] ${isSelected ? 'text-slate-300' : 'text-slate-400'}`}>
                                {m.row_count}
                              </span>
                            </button>
                          )
                        })}
                        {canEdit && (yr.months || []).length < 12 && (
                          <button
                            type="button"
                            onClick={async () => {
                              const res = await apiEnsureYearFolders(yr.year)
                              await loadTree(activeSheetId)
                              showToast(`Added ${res.created_count} missing month folder(s) for ${yr.year}`)
                            }}
                            className="flex w-full items-center gap-1.5 rounded-lg px-2.5 py-1 text-[10.5px] font-semibold text-orange-700 hover:bg-orange-50"
                          >
                            <Plus size={10} /> Add missing months (Jan–Dec)
                          </button>
                        )}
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
                    <h2 className="font-display text-[20px] text-slate-900">Search Across All Years &amp; Months</h2>
                    <p className="text-[12px] text-slate-500">Find any monthly record, model, Sent PCS entry, or historical remark across all folders.</p>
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
                      placeholder="Model no, factory, costing by, remarks, Sent PCS…"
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
                    <option value="entry_date">Entry Date</option>
                    <option value="order_date">Order Date</option>
                    <option value="material_dispatch_date">Dispatch Date</option>
                    <option value="sent_pieces_date">Sent PCS Date</option>
                    <option value="delivery_date">Delivery Date</option>
                  </select>
                  <input type="date" className="inp !h-9 !w-auto !text-[12px]" value={globalFrom} onChange={(e) => setGlobalFrom(e.target.value)} />
                  <input type="date" className="inp !h-9 !w-auto !text-[12px]" value={globalTo} onChange={(e) => setGlobalTo(e.target.value)} />
                </div>
              </div>
              <div className="table-wrapper" tabIndex={0}>
                <table className="tbl min-w-[1060px]">
                  <thead>
                    <tr>
                      <th>Year / Month</th>
                      <th>Entry Date</th>
                      <th>Model</th>
                      <th>Image</th>
                      <th>Qty</th>
                      <th>Sent PCS</th>
                      <th>Delivery</th>
                      <th>Factory / Pax</th>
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
                            <div className="font-semibold text-slate-900">{r.year} / {r.month_name}</div>
                            <div className="text-[10.5px] text-slate-500">{r.sheet_title}</div>
                          </button>
                        </td>
                        <td className="whitespace-nowrap font-mono text-[11.5px]">{r.entry_date || r.order_date || '—'}</td>
                        <td className="font-mono font-bold text-orange-700">{r.model_no || '—'}</td>
                        <td>
                          {r.image_url ? (
                            <img src={r.image_url} alt="" loading="lazy" className="h-9 w-10 rounded bg-slate-50 object-contain ring-1 ring-slate-200" />
                          ) : '—'}
                        </td>
                        <td>{r.quantity || '—'}</td>
                        <td className="whitespace-pre-line font-mono text-[11.5px]">{r.sent_pieces || '—'}</td>
                        <td className="font-mono text-[11.5px]">{r.delivery_date || '—'}</td>
                        <td>{r.factory_pax || '—'}</td>
                        <td className="max-w-[220px] truncate">{r.remarks || '—'}</td>
                      </tr>
                    ))}
                    {!globalResults.items.length && (
                      <tr>
                        <td colSpan={9} className="py-10 text-center text-[12.5px] text-slate-500">
                          {globalResults.loading ? 'Searching…' : 'No matching records found across years and months.'}
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              {globalResults.total > 200 && (
                <div className="flex items-center justify-between border-t border-slate-200 px-5 py-3 text-[12px]">
                  <span>Showing {globalResults.offset + 1}–{Math.min(globalResults.total, globalResults.offset + globalResults.items.length)} of {globalResults.total}</span>
                  <div className="flex gap-2">
                    <button type="button" className={btnSmall} disabled={globalResults.offset === 0} onClick={() => runGlobalSearch(Math.max(0, globalResults.offset - 200))}>
                      <ChevronLeft size={12} /> Prev
                    </button>
                    <button type="button" className={btnSmall} disabled={globalResults.offset + 200 >= globalResults.total} onClick={() => runGlobalSearch(globalResults.offset + 200)}>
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
                      <Badge tone="clay">Monthly Record Folder</Badge>
                      <span className="font-mono text-[11.5px] font-semibold text-slate-600">
                        {activeSheet.year} → {MONTHS[(activeSheet.month || 1) - 1]}
                      </span>
                    </div>
                    <h2 className="mt-1 font-display text-[20px] text-slate-900">{activeSheet.title}</h2>
                    <p className="mt-0.5 text-[12px] text-slate-500">
                      All daily entries stay together in this monthly sheet with their actual Entry Date · Unlimited columns ({sheetColumns.length}) &amp; rows ({totalRows.toLocaleString('en-IN')})
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className={btnSmall}
                      onClick={() =>
                        setRemarkTarget({
                          entityType: 'monthly_sheet',
                          entityId: activeSheet.id,
                          entityLabel: activeSheet.title,
                          title: `Sheet Remarks · ${activeSheet.title}`,
                        })
                      }
                    >
                      <MessageSquareText size={13} /> Sheet Remarks
                    </button>
                    <button
                      type="button"
                      className={viewMode === 'overview' ? btnPrimary : btnSmall}
                      onClick={() => setViewMode(viewMode === 'overview' ? 'sheet' : 'overview')}
                    >
                      <CalendarDays size={13} /> {viewMode === 'overview' ? 'Open Sheet' : 'By Date Summary'}
                    </button>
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
                        <Columns3 size={13} /> Columns ({sheetColumns.length})
                      </button>
                    )}
                    {canEdit && viewMode === 'sheet' && (
                      <button type="button" className={btnPrimary} onClick={handleAddRow}>
                        <Plus size={14} /> Add Entry
                      </button>
                    )}
                    {canImport && (
                      <button
                        type="button"
                        className={`${btnSmall} hover:!border-rose-300 hover:!bg-rose-50 hover:!text-rose-700`}
                        onClick={() => setConfirmDeleteSheet(activeSheet)}
                        title="Move monthly folder to Recycle Bin"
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
                        placeholder="Search model no, factory, Sent PCS, remarks, custom columns…"
                      />
                    </div>
                    <select className="inp !h-9 !w-auto !bg-white !text-[12px]" value={dateField} onChange={(e) => setDateField(e.target.value)}>
                      <option value="entry_date">Entry Date</option>
                      <option value="order_date">Order Date</option>
                      <option value="material_dispatch_date">Material Dispatch Date</option>
                      <option value="sent_pieces_date">Sent PCS Date</option>
                      <option value="delivery_date">Delivery Date</option>
                    </select>
                    <input
                      type="number"
                      min="1"
                      max="31"
                      className="inp !h-9 !w-[74px] !bg-white !text-[12px]"
                      placeholder="Day"
                      value={exactDay}
                      onChange={(e) => {
                        setExactDay(e.target.value)
                        setPage(0)
                      }}
                      title="Filter by day of month (1-31)"
                    />
                    <input type="date" className="inp !h-9 !w-auto !bg-white !text-[12px]" value={fromDate} onChange={(e) => { setFromDate(e.target.value); setPage(0) }} />
                    <input type="date" className="inp !h-9 !w-auto !text-[12px]" value={toDate} onChange={(e) => { setToDate(e.target.value); setPage(0) }} />
                    {(q || exactDay || fromDate || toDate) && (
                      <button
                        type="button"
                        className={btnSmall}
                        onClick={() => {
                          setQ('')
                          setExactDay('')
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
                <div className="space-y-4 border-t border-slate-200 p-5 sm:p-6">
                  <div>
                    <h3 className="text-[15px] font-bold text-slate-900">
                      Entries Grouped by Date ({overview?.active_dates ?? 0} active date{overview?.active_dates === 1 ? '' : 's'})
                    </h3>
                    <p className="text-[12px] text-slate-500">
                      All entries live together inside {activeSheet.title}. Click any date card to filter the sheet to that day.
                    </p>
                  </div>
                  {(overview?.date_breakdown || []).length ? (
                    <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
                      {overview.date_breakdown.map((d) => (
                        <button
                          key={d.entry_date}
                          type="button"
                          onClick={() => {
                            if (/^\d{4}-\d{2}-\d{2}$/.test(d.entry_date)) {
                              setDateField('entry_date')
                              setFromDate(d.entry_date)
                              setToDate(d.entry_date)
                              setExactDay('')
                            }
                            setViewMode('sheet')
                            setPage(0)
                          }}
                          className="rounded-xl border border-slate-200 bg-white p-3 text-left transition hover:border-orange-500 hover:shadow-sm"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-mono text-[11px] font-bold text-orange-700">{d.entry_date}</span>
                            <Badge tone="sage">{d.row_count}</Badge>
                          </div>
                          <div className="mt-1 text-[11px] text-slate-500">{d.unique_models} model(s)</div>
                          {d.sample_models?.length > 0 && (
                            <div className="mt-0.5 truncate font-mono text-[10px] text-slate-400">{d.sample_models.join(', ')}</div>
                          )}
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[12.5px] text-slate-500">No entries recorded inside this month yet.</p>
                  )}
                </div>
              ) : (
                <>
                  <div className="table-wrapper max-h-[68vh]" tabIndex={0} role="region" aria-label="Order Status spreadsheet table">
                    <table className="tbl min-w-[1400px]">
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
                          {sheetColumns.map((col) => {
                            const sortable = ['entry_date', 'model_no', 'order_date', 'material_dispatch_date', 'delivery_date', 'factory_pax', 'costing_by'].includes(col.key)
                            const widthCls =
                              col.type === 'image' ? 'w-20'
                                : col.type === 'sent_pcs' ? 'min-w-[205px]'
                                : col.type === 'remarks' ? 'min-w-[230px]'
                                : col.key === 'delivery_date' ? 'min-w-[155px]'
                                : col.key === 'model_no' ? 'min-w-[175px]'
                                : 'min-w-[140px]'
                            if (sortable) {
                              return <SortableTh key={col.key} label={col.label} field={col.key} sortBy={sortBy} sortDir={sortDir} onSort={toggleSort} className={widthCls} />
                            }
                            return (
                              <th scope="col" key={col.key} className={widthCls}>
                                <span>{col.label}</span>
                                {!col.is_standard && (
                                  <span className="ml-1 font-mono text-[9.5px] font-normal text-slate-400">({col.type})</span>
                                )}
                              </th>
                            )
                          })}
                          {canEdit && (
                            <th scope="col" className="min-w-[110px] !text-right">
                              <button
                                type="button"
                                onClick={openColumnManager}
                                className="inline-flex items-center gap-1 rounded-lg border border-orange-200 bg-orange-50 px-2 py-1 text-[10.5px] font-bold text-orange-700 hover:bg-orange-100"
                              >
                                <Plus size={11} /> Column
                              </button>
                            </th>
                          )}
                        </tr>
                      </thead>
                      <tbody>
                        {rows.map((r, idx) => (
                          <MonthlyRowTr
                            key={r.id}
                            index={page * pageLimit + idx + 1}
                            row={r}
                            columns={sheetColumns}
                            remarkCount={rowRemarkCounts[String(r.id)] || 0}
                            selected={selectedRowIds.includes(r.id)}
                            onToggleSelect={() =>
                              setSelectedRowIds((prev) =>
                                prev.includes(r.id) ? prev.filter((x) => x !== r.id) : [...prev, r.id],
                              )
                            }
                            canEdit={canEdit}
                            onPatch={(patch) => patchRowLocalAndDb(r.id, patch)}
                            onAutoFillModel={(mno) => autoFillRowFromModel(r.id, mno)}
                            onOpenModel={() => r.model_no && go?.('model-detail', { modelNo: r.model_no })}
                            onAiPick={() => setAiRowTarget(r)}
                            onOpenSentPcs={() => setSentModalRow(r)}
                            onOpenRemarks={() =>
                              setRemarkTarget({
                                entityType: 'monthly_row',
                                entityId: r.id,
                                entityLabel: `${activeSheet.year}/${MONTHS[(activeSheet.month || 1) - 1]} · ${r.model_no || `Row ${idx + 1}`}`,
                                title: `Remarks History · ${r.model_no || `Row ${idx + 1}`}`,
                              })
                            }
                            onDelete={() => handleDeleteRow(r.id)}
                          />
                        ))}
                        {!rows.length && (
                          <tr>
                            <td colSpan={sheetColumns.length + 3} className="py-10 text-center text-[13px] text-slate-500">
                              No entries yet in <strong>{activeSheet.title}</strong>. Click <strong>Add Entry</strong> or <strong>Import Excel</strong> to add unlimited rows and columns.
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-5 py-3 text-[12px]">
                    <div className="flex items-center gap-2 text-slate-600">
                      <span>
                        Showing <strong>{rows.length}</strong> of <strong>{totalRows.toLocaleString('en-IN')}</strong> rows · Page <strong>{page + 1}</strong> / <strong>{totalPages}</strong>
                      </span>
                      <select
                        className="inp !h-8 !w-auto !text-[11.5px]"
                        value={pageLimit}
                        onChange={(e) => {
                          setPageLimit(Number(e.target.value))
                          setPage(0)
                        }}
                        aria-label="Rows per page"
                      >
                        {[100, 250, 500, 1000, 2500].map((n) => (
                          <option key={n} value={n}>{n} / page</option>
                        ))}
                      </select>
                    </div>
                    {totalPages > 1 && (
                      <div className="flex gap-2">
                        <button type="button" className={btnSmall} disabled={page === 0} onClick={() => setPage((p) => Math.max(0, p - 1))}>
                          <ChevronLeft size={13} /> Prev
                        </button>
                        <button type="button" className={btnSmall} disabled={page + 1 >= totalPages} onClick={() => setPage((p) => p + 1)}>
                          Next <ChevronRight size={13} />
                        </button>
                      </div>
                    )}
                  </div>
                </>
              )}
            </section>
          ) : (
            <EmptyState
              icon={FileSpreadsheet}
              title="No year / month folders yet"
              sub="Create a full year (January–December) or an individual monthly folder. All daily entries stay organized together inside their respective monthly folder."
              action={
                canEdit && (
                  <div className="flex flex-wrap gap-2">
                    <button type="button" className={btnPrimary} onClick={() => setNewYearOpen(true)}>
                      <CalendarDays size={15} /> Create Full Year (Jan–Dec)
                    </button>
                    <button type="button" className={btnGhost} onClick={() => setNewSheetOpen(true)}>
                      <FolderPlus size={15} /> New Month Folder
                    </button>
                  </div>
                )
              }
            />
          )}
        </div>
      </div>

      {/* Create Full Year Modal */}
      {newYearOpen && (
        <Modal title="Create Full Year Folder (Jan–Dec)" sub="Creates monthly folders for January through December without duplicating existing months." onClose={() => setNewYearOpen(false)}>
          <form onSubmit={handleCreateYear} className="space-y-4">
            <Field label="Year *">
              <input type="number" min="2020" max="2100" required className={inputCls} value={newYearVal} onChange={(e) => setNewYearVal(e.target.value)} />
            </Field>
            <div className="flex justify-end gap-2">
              <button type="button" className={btnGhost} onClick={() => setNewYearOpen(false)}>Cancel</button>
              <button type="submit" className={btnPrimary}>Create 12 Monthly Folders</button>
            </div>
          </form>
        </Modal>
      )}

      {/* Create Month Folder Modal */}
      {newSheetOpen && (
        <Modal title="Create Monthly Folder" sub="Organize all daily entries strictly inside Year → Month folders." onClose={() => setNewSheetOpen(false)}>
          <form onSubmit={handleCreateSheet} className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Month *">
                <select className={inputCls} value={newSheetForm.month} onChange={(e) => setNewSheetForm({ ...newSheetForm, month: e.target.value })}>
                  {MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}
                </select>
              </Field>
              <Field label="Year *">
                <input type="number" min="2020" max="2100" required className={inputCls} value={newSheetForm.year} onChange={(e) => setNewSheetForm({ ...newSheetForm, year: e.target.value })} />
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
            <Field label="Initial Remarks / Notes">
              <textarea rows={2} className={inputCls} value={newSheetForm.notes} onChange={(e) => setNewSheetForm({ ...newSheetForm, notes: e.target.value })} />
            </Field>
            {flatMonths.length > 0 && (
              <Field label="Carry Forward From Existing Month (optional)">
                <select className={inputCls} value={newSheetForm.copy_from_sheet_id} onChange={(e) => setNewSheetForm({ ...newSheetForm, copy_from_sheet_id: e.target.value })}>
                  <option value="">Start blank folder</option>
                  {flatMonths.map((s) => <option key={s.id} value={s.id}>Copy rows &amp; columns from {s.title}</option>)}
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

      {/* Rename Modal */}
      {renameSheetOpen && activeSheet && (
        <Modal title="Rename Monthly Folder" onClose={() => setRenameSheetOpen(false)}>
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

      {/* Unified Unlimited Columns Manager */}
      {colModalOpen && activeSheet && (
        <Modal
          wide
          title="Manage Columns (Unlimited)"
          sub={`Add, rename, reorder, change data types, or delete any column in "${activeSheet.title}". Deleted columns move to Recycle Bin with their values intact.`}
          onClose={() => setColModalOpen(false)}
        >
          <div className="space-y-4">
            <form onSubmit={addDynamicColumn} className="flex flex-wrap items-end gap-2.5">
              <Field label="New Column Name *" className="min-w-[180px] flex-1">
                <input required className={inputCls} value={newColLabel} onChange={(e) => setNewColLabel(e.target.value)} placeholder="e.g. Buyer PO, Fabric Color, Rate, Sample Approved…" />
              </Field>
              <Field label="Data Type">
                <select className={inputCls} value={newColType} onChange={(e) => setNewColType(e.target.value)}>
                  {COL_TYPE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
              </Field>
              <button type="submit" className={btnPrimary}><Plus size={14} /> Add Column</button>
            </form>

            <div className="max-h-[50vh] space-y-2 overflow-y-auto border-t border-slate-100 pt-3 pr-1">
              {colDrafts.map((c, idx) => {
                const lockedType = c.type === 'image' || c.type === 'sent_pcs' || c.type === 'remarks'
                return (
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
                      className="inp !h-8 min-w-[150px] flex-1 !bg-white !text-[12px]"
                      value={c.label}
                      onChange={(e) => setColDrafts((prev) => prev.map((x, i) => (i === idx ? { ...x, label: e.target.value } : x)))}
                    />
                    {lockedType ? (
                      <Badge tone="stone">{c.type}</Badge>
                    ) : (
                      <select
                        className="inp !h-8 !w-auto !bg-white !text-[12px]"
                        value={c.type || 'text'}
                        onChange={(e) => setColDrafts((prev) => prev.map((x, i) => (i === idx ? { ...x, type: e.target.value } : x)))}
                      >
                        {COL_TYPE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </select>
                    )}
                    <Badge tone={c.is_standard ? 'blue' : 'clay'}>{c.is_standard ? 'Built-in' : 'Custom'}</Badge>
                    <button
                      type="button"
                      className={`${btnSmall} hover:!border-rose-300 hover:!bg-rose-50 hover:!text-rose-700`}
                      onClick={() => setColDrafts((prev) => prev.filter((_, i) => i !== idx))}
                      title="Delete column (moves to Recycle Bin)"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                )
              })}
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
                <Save size={14} /> Save Column Changes
              </button>
            </div>
          </div>
        </Modal>
      )}

      {/* Sent PCS Multi-Entry Modal */}
      {sentModalRow && activeSheet && (
        <SentPcsModal
          sheetId={activeSheet.id}
          row={sentModalRow}
          canEdit={canEdit}
          onRowUpdated={(updatedRow) => {
            setSentModalRow(updatedRow)
            setRows((prev) => prev.map((r) => (r.id === updatedRow.id ? updatedRow : r)))
          }}
          onMovedToBin={onMovedToBin}
          onOpenEntryRemarks={(entry) =>
            setRemarkTarget({
              entityType: 'sent_entry',
              entityId: entry.id,
              entityLabel: `${sentModalRow.model_no || 'Row'} · ${entry.formatted}`,
              defaultType: 'dispatch',
              title: `Sent PCS Remarks · ${entry.formatted}`,
            })
          }
          onClose={() => setSentModalRow(null)}
        />
      )}

      {/* Historical Remarks Modal */}
      <RemarksModal
        open={Boolean(remarkTarget)}
        onClose={() => {
          const prev = remarkTarget
          setRemarkTarget(null)
          if (prev?.entityType === 'monthly_row' && prev.entityId) {
            apiFetchRemarksBatch('monthly_row', [prev.entityId])
              .then((b) => setRowRemarkCounts((p) => ({ ...p, ...(b.counts || {}) })))
              .catch(() => {})
          }
        }}
        entityType={remarkTarget?.entityType}
        entityId={remarkTarget?.entityId}
        entityLabel={remarkTarget?.entityLabel}
        defaultType={remarkTarget?.defaultType || 'general'}
        title={remarkTarget?.title}
      />

      {confirmDeleteSheet && (
        <ConfirmDialog
          title={`Move "${confirmDeleteSheet.title}" to Recycle Bin?`}
          message={`This moves "${confirmDeleteSheet.title}" and its ${confirmDeleteSheet.row_count} row(s) to Recently Deleted. You can restore everything within 30 days.`}
          confirmLabel="Move to Recycle Bin"
          onConfirm={async () => {
            await apiDeleteMonthlySheet(confirmDeleteSheet.id)
            setConfirmDeleteSheet(null)
            onMovedToBin?.()
            await loadTree()
            showToast('Monthly folder moved to Recently Deleted (Recycle Bin)')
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

function SentPcsModal({ sheetId, row, canEdit, onRowUpdated, onMovedToBin, onOpenEntryRemarks, onClose }) {
  const { showToast } = useStore()
  const entries = row.sent_entries || []
  const [qty, setQty] = useState('')
  const [unit, setUnit] = useState('pcs')
  const [customUnit, setCustomUnit] = useState('')
  const [sentDate, setSentDate] = useState(todayISO())
  const [remarks, setRemarks] = useState('')
  const [saving, setSaving] = useState(false)
  const [editingId, setEditingId] = useState(null)
  const [editForm, setEditForm] = useState({ quantity: '', unit: 'pcs', sent_date: '', remarks: '' })

  const addEntry = async (e) => {
    e.preventDefault()
    const numQty = Number(qty)
    if (!Number.isFinite(numQty) || numQty <= 0) return showToast('Enter a quantity greater than zero.')
    const finalUnit = unit === '__custom__' ? (customUnit.trim() || 'pcs') : unit
    setSaving(true)
    try {
      const res = await apiCreateSentEntry(sheetId, row.id, {
        quantity: numQty,
        unit: finalUnit,
        sent_date: sentDate || todayISO(),
        remarks: remarks.trim(),
      })
      if (res?.row) onRowUpdated(res.row)
      setQty('')
      setRemarks('')
      showToast(`Added ${formatQty(numQty)} ${finalUnit} - ${formatShortDDMM(sentDate)}`)
    } catch (err) {
      showToast(err?.message || 'Could not add Sent PCS entry.')
    } finally {
      setSaving(false)
    }
  }

  const saveEdit = async (entryId) => {
    setSaving(true)
    try {
      const res = await apiUpdateSentEntry(sheetId, row.id, entryId, {
        quantity: Number(editForm.quantity),
        unit: editForm.unit.trim() || 'pcs',
        sent_date: editForm.sent_date,
        remarks: editForm.remarks,
      })
      if (res?.row) onRowUpdated(res.row)
      setEditingId(null)
      showToast('Entry updated')
    } catch (err) {
      showToast(err?.message || 'Could not update entry.')
    } finally {
      setSaving(false)
    }
  }

  const deleteEntry = async (entryId) => {
    setSaving(true)
    try {
      const res = await apiDeleteSentEntry(sheetId, row.id, entryId)
      if (res?.row) onRowUpdated(res.row)
      onMovedToBin?.()
      showToast('Sent PCS entry moved to Recycle Bin')
    } catch (err) {
      showToast(err?.message || 'Could not delete entry.')
    } finally {
      setSaving(false)
    }
  }

  const excelPreview = entries.length
    ? entries.map((e) => e.formatted).join('\n')
    : (row.sent_pieces || 'No entries yet')

  const totalsByUnit = Object.entries(row.sent_total_by_unit || {})

  return (
    <Modal
      wide
      title={`Sent PCS Entries · ${row.model_no || `Row #${row.id}`}`}
      sub="Add unlimited dispatch quantities with individual units and dates. Previous entries are always preserved."
      onClose={onClose}
    >
      <div className="space-y-4">
        <div className="rounded-xl border border-orange-200 bg-orange-50/70 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-bold uppercase tracking-wider text-orange-800">Excel Cell Preview</span>
            {totalsByUnit.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {totalsByUnit.map(([u, tot]) => (
                  <Badge key={u} tone="sage">Total: {formatQty(tot)} {u}</Badge>
                ))}
              </div>
            )}
          </div>
          <pre className="mt-2 whitespace-pre-wrap rounded-lg border border-orange-200/80 bg-white px-3 py-2 font-mono text-[12.5px] leading-relaxed text-slate-900">
            {excelPreview}
          </pre>
        </div>

        {canEdit && (
          <form onSubmit={addEntry} className="grid gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-4 sm:grid-cols-12">
            <div className="sm:col-span-12 text-[12px] font-bold text-slate-800">Add New Sent Quantity Entry</div>
            <Field label="Quantity *" className="sm:col-span-3">
              <input required type="number" min="0.01" step="any" className={`${inputCls} font-mono`} value={qty} onChange={(e) => setQty(e.target.value)} placeholder="100" />
            </Field>
            <Field label="Unit *" className="sm:col-span-3">
              <select className={inputCls} value={unit} onChange={(e) => setUnit(e.target.value)}>
                {UNIT_PRESETS.map((u) => <option key={u} value={u}>{u}</option>)}
                <option value="__custom__">Custom…</option>
              </select>
            </Field>
            {unit === '__custom__' && (
              <Field label="Custom Unit" className="sm:col-span-3">
                <input className={inputCls} value={customUnit} onChange={(e) => setCustomUnit(e.target.value)} placeholder="e.g. panels" />
              </Field>
            )}
            <Field label="Dispatch Date *" className={unit === '__custom__' ? 'sm:col-span-3' : 'sm:col-span-6'}>
              <input required type="date" className={inputCls} value={sentDate} onChange={(e) => setSentDate(e.target.value)} />
            </Field>
            <Field label="Entry Remarks (optional)" className="sm:col-span-9">
              <input className={inputCls} value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="Lot info, courier, packaging note…" />
            </Field>
            <div className="flex items-end sm:col-span-3">
              <button type="submit" disabled={saving} className={`${btnPrimary} w-full justify-center`}>
                {saving ? <Loader2 size={14} className="animate-spin" /> : <PackagePlus size={14} />} Add Entry
              </button>
            </div>
          </form>
        )}

        <div className="space-y-2">
          <h3 className="text-[12px] font-bold uppercase tracking-wider text-slate-600">Stored Database Entries ({entries.length})</h3>
          {entries.length ? (
            <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
              {entries.map((entry) => {
                const isEd = editingId === entry.id
                return (
                  <div key={entry.id} className="rounded-xl border border-slate-200 bg-white p-3 text-[12px]">
                    {isEd ? (
                      <div className="grid gap-2 sm:grid-cols-12">
                        <input type="number" step="any" min="0.01" className="inp !h-8 font-mono sm:col-span-2" value={editForm.quantity} onChange={(e) => setEditForm({ ...editForm, quantity: e.target.value })} />
                        <input className="inp !h-8 sm:col-span-2" value={editForm.unit} onChange={(e) => setEditForm({ ...editForm, unit: e.target.value })} />
                        <input type="date" className="inp !h-8 sm:col-span-3" value={editForm.sent_date} onChange={(e) => setEditForm({ ...editForm, sent_date: e.target.value })} />
                        <input className="inp !h-8 sm:col-span-3" value={editForm.remarks} onChange={(e) => setEditForm({ ...editForm, remarks: e.target.value })} placeholder="Remarks" />
                        <div className="flex items-center justify-end gap-1 sm:col-span-2">
                          <button type="button" className={btnSmall} onClick={() => setEditingId(null)}><X size={12} /></button>
                          <button type="button" className={btnPrimary} style={{ height: 32 }} onClick={() => saveEdit(entry.id)}><Check size={12} /></button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-mono text-[13px] font-bold text-slate-900">{entry.formatted}</span>
                          <span className="ml-2 font-mono text-[11px] text-slate-500">({entry.sent_date})</span>
                          {entry.remarks && <div className="mt-0.5 text-[11.5px] text-slate-600">{entry.remarks}</div>}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <RemarksButton label="Remarks" count={entry.remarks ? 1 : 0} onClick={() => onOpenEntryRemarks(entry)} />
                          {canEdit && (
                            <>
                              <button
                                type="button"
                                className={btnSmall}
                                onClick={() => {
                                  setEditingId(entry.id)
                                  setEditForm({
                                    quantity: String(entry.quantity),
                                    unit: entry.unit,
                                    sent_date: entry.sent_date,
                                    remarks: entry.remarks || '',
                                  })
                                }}
                              >
                                <Pencil size={11} /> Edit
                              </button>
                              <button
                                type="button"
                                className={`${btnSmall} hover:!border-rose-300 hover:!bg-rose-50 hover:!text-rose-700`}
                                onClick={() => deleteEntry(entry.id)}
                              >
                                <Trash2 size={11} />
                              </button>
                            </>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          ) : (
            <p className="text-[12px] text-slate-500">No structured Sent PCS entries yet. Add your first dispatch entry above.</p>
          )}
        </div>

        <div className="flex justify-end border-t border-slate-100 pt-3">
          <button type="button" className={btnGhost} onClick={onClose}>Done</button>
        </div>
      </div>
    </Modal>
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

function MonthlyRowTr({
  index,
  row,
  columns,
  remarkCount,
  selected,
  onToggleSelect,
  canEdit,
  onPatch,
  onAutoFillModel,
  onOpenModel,
  onAiPick,
  onOpenSentPcs,
  onOpenRemarks,
  onDelete,
}) {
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

  const renderCell = (col) => {
    const key = col.key
    const ctype = col.type || 'text'

    if (key === 'image_url' || ctype === 'image') {
      return draft.image_url ? (
        <button type="button" onClick={onOpenModel} className="block h-11 w-12 overflow-hidden rounded-lg border border-slate-200 bg-slate-50 p-0.5 hover:border-orange-400">
          <img src={draft.image_url} alt={draft.model_no} loading="lazy" decoding="async" className="h-full w-full object-contain" />
        </button>
      ) : (
        <div className="flex h-11 w-12 items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50 text-[10px] text-slate-400">—</div>
      )
    }

    if (key === 'model_no') {
      return (
        <div className="flex items-center gap-1">
          <input
            disabled={!canEdit}
            className="inp !h-8 min-w-[105px] font-mono !text-[11.5px]"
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
      )
    }

    if (key === 'sent_pieces' || ctype === 'sent_pcs') {
      const seList = row.sent_entries || []
      const hasLegacy = !seList.length && Boolean(row.sent_pieces)
      return (
        <div className="space-y-1">
          {seList.length > 0 ? (
            <div className="space-y-0.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-[11px] leading-snug text-slate-900">
              {seList.map((se) => (
                <div key={se.id} className="whitespace-nowrap">{se.formatted}</div>
              ))}
            </div>
          ) : hasLegacy ? (
            <div className="whitespace-pre-line rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 font-mono text-[11px] text-slate-700">
              {row.sent_pieces}
            </div>
          ) : null}
          <button
            type="button"
            onClick={onOpenSentPcs}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-orange-200 bg-orange-50 px-2 text-[10.5px] font-semibold text-orange-700 hover:bg-orange-100"
          >
            <PackagePlus size={11} />
            {seList.length > 0 ? `Manage (${seList.length})` : 'Add Sent PCS'}
          </button>
        </div>
      )
    }

    if (key === 'remarks' || ctype === 'remarks') {
      return (
        <div className="flex items-center gap-1">
          <input
            disabled={!canEdit}
            className="inp !h-8 min-w-[130px] flex-1 !text-[12px]"
            value={draft.remarks || ''}
            onChange={(e) => setDraft({ ...draft, remarks: e.target.value })}
            onBlur={() => commit('remarks', draft.remarks)}
            placeholder="Remarks"
          />
          <RemarksButton count={remarkCount} onClick={onOpenRemarks} />
        </div>
      )
    }

    if (key === 'delivery_status') {
      return (
        <select
          disabled={!canEdit}
          className="inp !h-8 !text-[11.5px]"
          value={draft.delivery_status || 'Estimated'}
          onChange={(e) => {
            setDraft({ ...draft, delivery_status: e.target.value })
            onPatch({ delivery_status: e.target.value })
          }}
        >
          <option value="Estimated">Estimated</option>
          <option value="Confirmed">Confirmed</option>
        </select>
      )
    }

    if (col.is_standard) {
      const inputType = ctype === 'date' ? 'date' : (ctype === 'number' || ctype === 'currency') ? 'number' : 'text'
      return (
        <input
          type={inputType}
          disabled={!canEdit}
          className={`inp !h-8 !text-[11.5px] ${inputType === 'number' ? 'font-mono' : ''}`}
          value={draft[key] ?? ''}
          onChange={(e) => {
            setDraft({ ...draft, [key]: e.target.value })
            if (inputType === 'date') onPatch({ [key]: e.target.value })
          }}
          onBlur={() => {
            if (inputType !== 'date') commit(key, draft[key] ?? '')
          }}
          placeholder={col.label}
        />
      )
    }

    // Custom / dynamic column
    const val = draft.extra_cols?.[key] ?? ''
    if (ctype === 'multiline') {
      return (
        <textarea
          rows={1}
          disabled={!canEdit}
          className="inp !min-h-[32px] !py-1 !text-[12px]"
          value={val}
          onChange={(e) => setDraft({ ...draft, extra_cols: { ...(draft.extra_cols || {}), [key]: e.target.value } })}
          onBlur={() => commitExtra(key, draft.extra_cols?.[key] ?? '')}
          placeholder={col.label}
        />
      )
    }
    const inputType = ctype === 'date' ? 'date' : (ctype === 'number' || ctype === 'currency') ? 'number' : 'text'
    return (
      <input
        type={inputType}
        step={inputType === 'number' ? 'any' : undefined}
        disabled={!canEdit}
        className={`inp !h-8 !text-[12px] ${inputType === 'number' ? 'font-mono' : ''}`}
        value={val}
        onChange={(e) => setDraft({ ...draft, extra_cols: { ...(draft.extra_cols || {}), [key]: e.target.value } })}
        onBlur={() => commitExtra(key, draft.extra_cols?.[key] ?? '')}
        placeholder={col.label}
      />
    )
  }

  return (
    <tr>
      <td className="sticky left-0 z-10 bg-white">
        {canEdit && <input type="checkbox" checked={selected} onChange={onToggleSelect} aria-label={`Select row ${index}`} />}
      </td>
      <td className="font-mono text-[11px] text-slate-400">{index}</td>
      {columns.map((col) => (
        <td key={col.key} className="align-top">{renderCell(col)}</td>
      ))}
      {canEdit && (
        <td className="align-top !text-right">
          <button
            type="button"
            onClick={onDelete}
            title="Move row to Recycle Bin"
            className="flex h-8 w-8 items-center justify-center rounded-lg border border-transparent text-slate-400 hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600"
          >
            <Trash2 size={13} />
          </button>
        </td>
      )}
    </tr>
  )
}
