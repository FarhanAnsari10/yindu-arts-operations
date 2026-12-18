import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CalendarDays, Check, Columns3, Download, FileSpreadsheet, FileUp, Loader2, Plus, RotateCcw, Search, Sparkles, Trash2, X } from 'lucide-react'
import {
  apiCreateMonthlyRow,
  apiCreateMonthlySheet,
  apiDeleteMonthlyRow,
  apiDeleteMonthlySheet,
  apiDownloadMonthlySheetExport,
  apiFetchMonthlySheetRows,
  apiFetchMonthlySheets,
  apiGetModelContext,
  apiImportMonthlySheet,
  apiUpdateMonthlyRow,
  apiUpdateMonthlySheet,
} from '../lib/api.js'
import { todayISO, useStore } from '../lib/store.jsx'
import { AiImageSearchModal, ModelSelector } from './ModelPicker.jsx'
import { Badge, ConfirmDialog, EmptyState, Field, Modal, btnGhost, btnPrimary, btnSmall, inputCls } from './ui.jsx'

const MONTHS = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

export default function MonthlyOrderManager({ go }) {
  const { backend, currentUser, can, showToast } = useStore()
  const isOnline = backend?.status === 'online'
  const canEdit = can('orders:write')
  const canImport = can('excel:import')
  const canExport = can('reports:export')

  const now = new Date()
  const [filterYear, setFilterYear] = useState('')
  const [filterMonth, setFilterMonth] = useState('')
  const [sheets, setSheets] = useState([])
  const [activeSheetId, setActiveSheetId] = useState(null)
  const [activeSheet, setActiveSheet] = useState(null)
  const [rows, setRows] = useState([])
  const [loadingSheets, setLoadingSheets] = useState(false)
  const [loadingRows, setLoadingRows] = useState(false)
  const [saveState, setSaveState] = useState('') // '' | 'saving' | 'saved'

  // Search & date filter inside monthly sheet
  const [q, setQ] = useState('')
  const [dateField, setDateField] = useState('order_date')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')

  // Modals
  const [newSheetOpen, setNewSheetOpen] = useState(false)
  const [newSheetForm, setNewSheetForm] = useState({
    year: now.getFullYear(),
    month: now.getMonth() + 1,
    title: '',
    copy_from_sheet_id: '',
    notes: '',
  })
  const [colModalOpen, setColModalOpen] = useState(false)
  const [newColLabel, setNewColLabel] = useState('')
  const [newColType, setNewColType] = useState('text')
  const [confirmDeleteSheet, setConfirmDeleteSheet] = useState(null)
  const [aiRowTarget, setAiRowTarget] = useState(null)
  const [importing, setImporting] = useState(false)
  const [exporting, setExporting] = useState(false)
  const importRef = useRef(null)

  const loadSheets = useCallback(async (selectId = null) => {
    if (!isOnline) return
    setLoadingSheets(true)
    try {
      const res = await apiFetchMonthlySheets({
        year: filterYear || undefined,
        month: filterMonth || undefined,
      })
      const list = res.items || []
      setSheets(list)
      if (selectId) {
        setActiveSheetId(selectId)
      } else if (list.length && (!activeSheetId || !list.some((s) => s.id === activeSheetId))) {
        setActiveSheetId(list[0].id)
      } else if (!list.length) {
        setActiveSheetId(null)
        setActiveSheet(null)
        setRows([])
      }
    } catch (err) {
      showToast(err?.message || 'Could not load monthly sheets.')
    } finally {
      setLoadingSheets(false)
    }
  }, [isOnline, filterYear, filterMonth, activeSheetId, showToast])

  useEffect(() => {
    loadSheets()
  }, [filterYear, filterMonth, isOnline]) // eslint-disable-line react-hooks/exhaustive-deps

  const loadRows = useCallback(async () => {
    if (!isOnline || !activeSheetId) return
    setLoadingRows(true)
    try {
      const res = await apiFetchMonthlySheetRows(activeSheetId, {
        q: q.trim() || undefined,
        dateField,
        from: fromDate || undefined,
        to: toDate || undefined,
        limit: 1000,
      })
      setActiveSheet(res.sheet || null)
      setRows(res.items || [])
    } catch (err) {
      showToast(err?.message || 'Could not load sheet rows.')
    } finally {
      setLoadingRows(false)
    }
  }, [isOnline, activeSheetId, q, dateField, fromDate, toDate, showToast])

  useEffect(() => {
    if (!activeSheetId) return
    const timer = setTimeout(loadRows, 150)
    return () => clearTimeout(timer)
  }, [activeSheetId, loadRows])

  const patchRowLocalAndDb = async (rowId, patchPayload) => {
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
      const res = await apiUpdateMonthlyRow(activeSheetId, rowId, patchPayload)
      if (res?.row) {
        setRows((prev) => prev.map((r) => (r.id === rowId ? res.row : r)))
      }
      setSaveState('saved')
    } catch (err) {
      setSaveState('')
      showToast(err?.message || 'Auto-save failed for row edit.')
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
        order_date: todayISO(),
        delivery_status: 'Estimated',
        costing_by: currentUser?.name || '',
      })
      if (res?.row) {
        setRows((prev) => [...prev, res.row])
        setSaveState('saved')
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
      showToast('Row removed')
    } catch (err) {
      showToast(err?.message || 'Could not delete row.')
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
      await loadSheets(res.sheet.id)
      showToast(`Created monthly sheet: ${res.sheet.title}`)
    } catch (err) {
      showToast(err?.message || 'Could not create monthly sheet.')
    }
  }

  const addCustomColumn = async (e) => {
    e.preventDefault()
    if (!activeSheet || !newColLabel.trim()) return
    const key = newColLabel.trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || `col_${Date.now()}`
    const existing = activeSheet.custom_columns || []
    if (existing.some((c) => c.key === key)) {
      return showToast('A column with that name already exists.')
    }
    const nextCols = [...existing, { key, label: newColLabel.trim(), type: newColType }]
    try {
      const res = await apiUpdateMonthlySheet(activeSheet.id, { custom_columns: nextCols })
      setActiveSheet(res.sheet)
      setNewColLabel('')
      setColModalOpen(false)
      showToast('Column added')
    } catch (err) {
      showToast(err?.message || 'Could not add column.')
    }
  }

  const removeCustomColumn = async (key) => {
    if (!activeSheet) return
    const nextCols = (activeSheet.custom_columns || []).filter((c) => c.key !== key)
    try {
      const res = await apiUpdateMonthlySheet(activeSheet.id, { custom_columns: nextCols })
      setActiveSheet(res.sheet)
      showToast('Column removed')
    } catch (err) {
      showToast(err?.message || 'Could not remove column.')
    }
  }

  const handleImportFile = async (file) => {
    if (!file || !activeSheetId) return
    setImporting(true)
    try {
      const res = await apiImportMonthlySheet(activeSheetId, file)
      await loadRows()
      showToast(`Imported ${res.inserted} row(s) into ${activeSheet?.title}`)
    } catch (err) {
      showToast(err?.message || 'Could not import Excel into monthly sheet.')
    } finally {
      setImporting(false)
    }
  }

  const handleExport = async () => {
    if (!activeSheet) return
    setExporting(true)
    try {
      const slug = (activeSheet.title || 'monthly-order-status').toLowerCase().replace(/[^a-z0-9]+/g, '-')
      await apiDownloadMonthlySheetExport(activeSheet.id, `${slug}.xlsx`, true)
      showToast(`Exported ${activeSheet.title}`)
    } catch (err) {
      showToast(err?.message || 'Export failed.')
    } finally {
      setExporting(false)
    }
  }

  const customCols = useMemo(() => activeSheet?.custom_columns || [], [activeSheet])

  if (!isOnline) {
    return (
      <EmptyState
        icon={FileSpreadsheet}
        title="Server connection required"
        sub="Monthly Order Status sheets sync directly with your PostgreSQL/SQLite database. Connect to the backend server to create or edit monthly records."
      />
    )
  }

  return (
    <div className="space-y-5">
      {/* Top Toolbar: Month/Year Selector & Sheet Management */}
      <section className="panel p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <div className="flex items-center gap-2">
              <CalendarDays size={16} className="text-orange-600" />
              <span className="text-[12px] font-bold uppercase tracking-wider text-slate-600">Month &amp; Year</span>
            </div>
            <select
              className="inp !h-9 !w-auto !text-[12.5px]"
              value={filterYear}
              onChange={(e) => setFilterYear(e.target.value)}
              aria-label="Filter year"
            >
              <option value="">All Years</option>
              {[2024, 2025, 2026, 2027, 2028].map((y) => (
                <option key={y} value={y}>{y}</option>
              ))}
            </select>
            <select
              className="inp !h-9 !w-auto !text-[12.5px]"
              value={filterMonth}
              onChange={(e) => setFilterMonth(e.target.value)}
              aria-label="Filter month"
            >
              <option value="">All Months</option>
              {MONTHS.map((m, i) => (
                <option key={m} value={i + 1}>{m}</option>
              ))}
            </select>
            <select
              className="inp !h-9 min-w-[220px] font-semibold !text-[12.5px]"
              value={activeSheetId || ''}
              onChange={(e) => setActiveSheetId(Number(e.target.value) || null)}
              aria-label="Select monthly order sheet"
            >
              {!sheets.length && <option value="">No monthly sheets yet</option>}
              {sheets.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.title} ({s.row_count} rows)
                </option>
              ))}
            </select>
            {loadingSheets && <Loader2 size={14} className="animate-spin text-orange-600" />}
            {saveState === 'saving' && <Badge tone="gold">Auto-saving…</Badge>}
            {saveState === 'saved' && (
              <Badge tone="sage">
                <Check size={11} /> Saved to DB
              </Badge>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {canEdit && (
              <button type="button" className={btnPrimary} onClick={() => setNewSheetOpen(true)}>
                <Plus size={14} /> New Monthly Sheet
              </button>
            )}
            {activeSheet && canImport && (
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
            {activeSheet && canExport && (
              <button type="button" className={btnGhost} disabled={exporting} onClick={handleExport}>
                {exporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
                Export .xlsx
              </button>
            )}
          </div>
        </div>

        {/* Historical Month Pills */}
        {sheets.length > 0 && (
          <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-3">
            <span className="mr-1 text-[11px] font-semibold text-slate-500">Monthly Records:</span>
            {sheets.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setActiveSheetId(s.id)}
                className={`rounded-full px-3 py-1 text-[11.5px] font-semibold transition ${
                  activeSheetId === s.id
                    ? 'bg-slate-900 text-white shadow-sm'
                    : 'border border-slate-200 bg-white text-slate-600 hover:border-slate-300'
                }`}
              >
                {s.month_name} {s.year} <span className="ml-1 font-mono opacity-75">({s.row_count})</span>
              </button>
            ))}
          </div>
        )}
      </section>

      {activeSheet ? (
        <section className="panel overflow-hidden">
          <div className="space-y-3 px-5 pb-4 pt-5 sm:px-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-[20px] text-slate-900">{activeSheet.title}</h2>
                <p className="mt-0.5 text-[12px] text-slate-500">
                  {MONTHS[(activeSheet.month || 1) - 1]} {activeSheet.year} · All edits auto-save directly to the database without altering past months.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {canEdit && (
                  <button type="button" className={btnSmall} onClick={() => setColModalOpen(true)}>
                    <Columns3 size={13} /> Manage Columns
                  </button>
                )}
                {canEdit && (
                  <button type="button" className={btnPrimary} onClick={handleAddRow}>
                    <Plus size={14} /> Add Order Row
                  </button>
                )}
                {canImport && (
                  <button
                    type="button"
                    className={`${btnSmall} hover:!border-rose-300 hover:!bg-rose-50 hover:!text-rose-700`}
                    onClick={() => setConfirmDeleteSheet(activeSheet)}
                  >
                    <Trash2 size={12} /> Delete Sheet
                  </button>
                )}
              </div>
            </div>

            {/* Search & Date Range Filter */}
            <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-2.5 text-[12px]">
              <div className="relative min-w-[200px] flex-1">
                <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="search"
                  className="inp !h-9 w-full !bg-white !pl-8 !text-[12px]"
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  placeholder="Search model no, factory, costing by, remarks…"
                />
              </div>
              <select className="inp !h-9 !w-auto !bg-white !text-[12px]" value={dateField} onChange={(e) => setDateField(e.target.value)}>
                <option value="order_date">Order Date</option>
                <option value="material_dispatch_date">Material Dispatch Date</option>
                <option value="sent_pieces_date">Sent Pieces Date</option>
                <option value="delivery_date">Delivery Date</option>
              </select>
              <input type="date" className="inp !h-9 !w-auto !bg-white !text-[12px]" value={fromDate} onChange={(e) => setFromDate(e.target.value)} />
              <span className="text-slate-400">to</span>
              <input type="date" className="inp !h-9 !w-auto !bg-white !text-[12px]" value={toDate} onChange={(e) => setToDate(e.target.value)} />
              {(q || fromDate || toDate) && (
                <button
                  type="button"
                  className={btnSmall}
                  onClick={() => {
                    setQ('')
                    setFromDate('')
                    setToDate('')
                  }}
                >
                  <RotateCcw size={12} /> Clear
                </button>
              )}
              {loadingRows && <Loader2 size={14} className="animate-spin text-orange-600" />}
            </div>
          </div>

          <div className="table-wrapper" tabIndex={0} role="region" aria-label="Monthly Order Status table">
            <table className="tbl min-w-[1460px]">
              <thead>
                <tr>
                  <th scope="col" className="w-10">#</th>
                  <th scope="col" className="min-w-[170px]">Model Number</th>
                  <th scope="col" className="w-20">Model Image</th>
                  <th scope="col" className="min-w-[130px]">Quantity / Requirement</th>
                  <th scope="col" className="min-w-[135px]">Order Date</th>
                  <th scope="col" className="min-w-[140px]">Material Dispatch Date</th>
                  <th scope="col" className="min-w-[130px]">Received Designs</th>
                  <th scope="col" className="min-w-[180px]">Sent Pieces / Qty &amp; Date</th>
                  <th scope="col" className="min-w-[225px]">Est / Conf Delivery Date</th>
                  <th scope="col" className="min-w-[160px]">Factory / Name / Pax</th>
                  <th scope="col" className="min-w-[125px]">Costing By</th>
                  <th scope="col" className="min-w-[180px]">Remarks</th>
                  {customCols.map((c) => (
                    <th scope="col" key={c.key} className="min-w-[135px]">{c.label}</th>
                  ))}
                  {canEdit && <th scope="col" className="!text-right">Row</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((r, idx) => (
                  <MonthlyRowTr
                    key={r.id}
                    index={idx + 1}
                    row={r}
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
                    <td colSpan={13 + customCols.length} className="py-10 text-center text-[13px] text-slate-500">
                      No rows match the current filter. Click <strong>Add Order Row</strong> or <strong>Import Excel</strong> to populate {activeSheet.title}.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      ) : (
        <EmptyState
          icon={FileSpreadsheet}
          title="No monthly order status sheets yet"
          sub="Create a monthly sheet (e.g. December 2026 Order Status) to track model numbers, images, dispatch dates, delivery estimates, and export clean Excel files."
          action={
            canEdit && (
              <button type="button" className={btnPrimary} onClick={() => setNewSheetOpen(true)}>
                <Plus size={15} /> Create December 2026 Sheet
              </button>
            )
          }
        />
      )}

      {newSheetOpen && (
        <Modal title="Create Monthly Order Status Sheet" sub="Each month stays isolated in the database without overwriting previous monthly records." onClose={() => setNewSheetOpen(false)}>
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
                <input type="number" min="2020" max="2040" required className={inputCls} value={newSheetForm.year} onChange={(e) => setNewSheetForm({ ...newSheetForm, year: e.target.value })} />
              </Field>
            </div>
            <Field label="Sheet Title">
              <input
                className={inputCls}
                value={newSheetForm.title}
                onChange={(e) => setNewSheetForm({ ...newSheetForm, title: e.target.value })}
                placeholder={`${MONTHS[Number(newSheetForm.month) - 1]} ${newSheetForm.year} Order Status`}
              />
            </Field>
            {sheets.length > 0 && (
              <Field label="Carry Forward From Existing Month (optional)">
                <select className={inputCls} value={newSheetForm.copy_from_sheet_id} onChange={(e) => setNewSheetForm({ ...newSheetForm, copy_from_sheet_id: e.target.value })}>
                  <option value="">Start blank sheet</option>
                  {sheets.map((s) => (
                    <option key={s.id} value={s.id}>Copy rows &amp; custom columns from {s.title}</option>
                  ))}
                </select>
              </Field>
            )}
            <div className="flex justify-end gap-2">
              <button type="button" className={btnGhost} onClick={() => setNewSheetOpen(false)}>Cancel</button>
              <button type="submit" className={btnPrimary}>Create Monthly Sheet</button>
            </div>
          </form>
        </Modal>
      )}

      {colModalOpen && activeSheet && (
        <Modal title="Manage Additional Columns" sub={`Add or remove company-specific columns for ${activeSheet.title}.`} onClose={() => setColModalOpen(false)}>
          <div className="space-y-4">
            <form onSubmit={addCustomColumn} className="flex flex-wrap items-end gap-2.5">
              <Field label="Column Header Name *" className="min-w-[180px] flex-1">
                <input required className={inputCls} value={newColLabel} onChange={(e) => setNewColLabel(e.target.value)} placeholder="e.g. Buyer PO / Sample Status" />
              </Field>
              <Field label="Type">
                <select className={inputCls} value={newColType} onChange={(e) => setNewColType(e.target.value)}>
                  <option value="text">Text</option>
                  <option value="number">Number</option>
                  <option value="date">Date</option>
                </select>
              </Field>
              <button type="submit" className={btnPrimary}><Plus size={14} /> Add</button>
            </form>
            <div className="space-y-2 border-t border-slate-100 pt-3">
              {customCols.length ? customCols.map((c) => (
                <div key={c.key} className="flex items-center justify-between rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-[12.5px]">
                  <span>
                    <strong className="font-semibold text-slate-900">{c.label}</strong>{' '}
                    <span className="font-mono text-[11px] text-slate-500">({c.type})</span>
                  </span>
                  <button type="button" className={btnSmall} onClick={() => removeCustomColumn(c.key)}>
                    <Trash2 size={12} /> Remove
                  </button>
                </div>
              )) : (
                <p className="text-[12px] text-slate-500">No custom columns added yet — all 11 standard columns are active.</p>
              )}
            </div>
          </div>
        </Modal>
      )}

      {confirmDeleteSheet && (
        <ConfirmDialog
          title={`Delete ${confirmDeleteSheet.title}?`}
          message={`This removes "${confirmDeleteSheet.title}" and its ${confirmDeleteSheet.row_count} row(s). Other monthly sheets stay intact.`}
          confirmLabel="Delete Sheet"
          onConfirm={async () => {
            await apiDeleteMonthlySheet(confirmDeleteSheet.id)
            setConfirmDeleteSheet(null)
            await loadSheets()
            showToast('Monthly sheet deleted')
          }}
          onClose={() => setConfirmDeleteSheet(null)}
        />
      )}

      <AiImageSearchModal
        open={!!aiRowTarget}
        onClose={() => setAiRowTarget(null)}
        title="AI Image Search · Fill Order Status Row"
        sub="Match a garment/motif photo to auto-populate this row's model number, image, and details."
        actionLabel="Fill Row"
        onSelectModel={(m) => {
          if (aiRowTarget) autoFillRowFromModel(aiRowTarget.id, m.modelNo)
        }}
      />
    </div>
  )
}

function MonthlyRowTr({ index, row, customCols, canEdit, onPatch, onAutoFillModel, onOpenModel, onAiPick, onDelete }) {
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
            <img src={draft.image_url} alt={draft.model_no} loading="lazy" className="h-full w-full object-contain" />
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
          placeholder="Remarks…"
        />
      </td>
      {customCols.map((c) => {
        const val = draft.extra_cols?.[c.key] ?? ''
        return (
          <td key={c.key}>
            <input
              type={c.type === 'number' ? 'number' : c.type === 'date' ? 'date' : 'text'}
              disabled={!canEdit}
              className="inp !h-8 !text-[12px]"
              value={val}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  extra_cols: { ...(draft.extra_cols || {}), [c.key]: e.target.value },
                })
              }
              onBlur={() => commitExtra(c.key, val)}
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
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:border-rose-300 hover:bg-rose-50 hover:text-rose-700"
          >
            <Trash2 size={12} />
          </button>
        </td>
      )}
    </tr>
  )
}
