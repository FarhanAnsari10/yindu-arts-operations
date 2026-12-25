import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, Clock, History, Loader2, RotateCcw, Search, Trash2 } from 'lucide-react'
import {
  apiBulkDeletePermanentRecycleBin,
  apiDeletePermanentRecycleBinItem,
  apiEmptyRecycleBin,
  apiFetchRecycleBin,
  apiRestoreAllRecycleBin,
  apiRestoreRecycleBinItem,
} from '../lib/api.js'
import { fmtDateTime, useStore } from '../lib/store.jsx'
import { Badge, ConfirmDialog, EmptyState, StatCard, btnDanger, btnDangerSolid, btnGhost, btnPrimary, btnSmall } from './ui.jsx'

const MONTHS = [
  '', 'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
]

export default function RecycleBinPanel({ onRestored, onCountChange }) {
  const { backend, can, showToast } = useStore()
  const isOnline = backend?.status === 'online'
  const canRead = can('recycle_bin:read')
  const canRestore = can('recycle_bin:restore')
  const canPurge = can('recycle_bin:delete_permanent')

  const [statusTab, setStatusTab] = useState('deleted') // deleted | all
  const [items, setItems] = useState([])
  const [stats, setStats] = useState({ deleted_count: 0, expiring_soon: 0, restored_count: 0, purged_count: 0 })
  const [facets, setFacets] = useState({ sections: [], years: [] })
  const [loading, setLoading] = useState(false)
  const [selectedIds, setSelectedIds] = useState([])

  const [q, setQ] = useState('')
  const [sectionFilter, setSectionFilter] = useState('')
  const [yearFilter, setYearFilter] = useState('')
  const [monthFilter, setMonthFilter] = useState('')

  const [confirmItem, setConfirmItem] = useState(null)
  const [confirmBulkPurge, setConfirmBulkPurge] = useState(false)
  const [confirmEmptyAll, setConfirmEmptyAll] = useState(false)
  const [confirmRestoreAll, setConfirmRestoreAll] = useState(false)
  const [busy, setBusy] = useState(false)

  const loadBin = useCallback(async () => {
    if (!isOnline || !canRead) return
    setLoading(true)
    try {
      const res = await apiFetchRecycleBin({
        q: q.trim() || undefined,
        section: sectionFilter || undefined,
        year: yearFilter || undefined,
        month: monthFilter || undefined,
        status: statusTab,
        limit: 300,
      })
      setItems(res.items || [])
      setStats(res.stats || { deleted_count: 0, expiring_soon: 0, restored_count: 0, purged_count: 0 })
      setFacets(res.facets || { sections: [], years: [] })
      setSelectedIds([])
      onCountChange?.(res.stats?.deleted_count ?? 0)
    } catch (err) {
      showToast(err?.message || 'Could not load Recycle Bin.')
    } finally {
      setLoading(false)
    }
  }, [isOnline, canRead, q, sectionFilter, yearFilter, monthFilter, statusTab, showToast, onCountChange])

  useEffect(() => {
    const t = setTimeout(loadBin, 150)
    return () => clearTimeout(t)
  }, [loadBin])

  const handleRestoreOne = async (item) => {
    if (!canRestore || busy) return
    setBusy(true)
    try {
      const res = await apiRestoreRecycleBinItem(item.id)
      showToast(res.message || `Restored ${item.item_name}`)
      await loadBin()
      onRestored?.()
    } catch (err) {
      showToast(err?.message || 'Could not restore item.')
    } finally {
      setBusy(false)
    }
  }

  const handleRestoreAll = async (onlyIds = null) => {
    if (!canRestore || busy) return
    setBusy(true)
    try {
      const res = await apiRestoreAllRecycleBin(onlyIds)
      const errSuffix = res.errors?.length ? ` (${res.errors.length} skipped)` : ''
      showToast(`Restored ${res.restored_count} item(s)${errSuffix}`)
      await loadBin()
      onRestored?.()
    } catch (err) {
      showToast(err?.message || 'Restore failed.')
    } finally {
      setBusy(false)
      setConfirmRestoreAll(false)
    }
  }

  const handlePurgeOne = async () => {
    if (!confirmItem || !canPurge) return
    await apiDeletePermanentRecycleBinItem(confirmItem.id)
    showToast(`Permanently deleted "${confirmItem.item_name}"`)
    setConfirmItem(null)
    await loadBin()
  }

  const handleBulkPurge = async () => {
    if (!selectedIds.length || !canPurge) return
    const res = await apiBulkDeletePermanentRecycleBin(selectedIds)
    showToast(`Permanently deleted ${res.purged_count} item(s)`)
    setConfirmBulkPurge(false)
    await loadBin()
  }

  const handleEmptyAll = async () => {
    if (!canPurge) return
    const res = await apiEmptyRecycleBin()
    showToast(`Recycle Bin emptied (${res.purged_count} item(s) permanently deleted)`)
    setConfirmEmptyAll(false)
    await loadBin()
  }

  if (!canRead) {
    return (
      <EmptyState
        icon={Trash2}
        title="Restricted — Recycle Bin"
        sub="Only Afzal (Owner/Admin) and authorized administrators can view and manage Recently Deleted records."
      />
    )
  }

  const deletedRows = items.filter((it) => it.status === 'deleted')

  return (
    <div className="space-y-4">
      <section className="grid grid-cols-1 gap-3.5 min-[360px]:grid-cols-2 xl:grid-cols-4 xl:gap-4">
        <StatCard label="In Recycle Bin" value={stats.deleted_count} hint="Auto-removed after 30 days" icon={Trash2} accent="rose" />
        <StatCard label="Expiring Within 7 Days" value={stats.expiring_soon} hint="Restore soon if needed" icon={AlertTriangle} accent="gold" />
        <StatCard label="Restored History" value={stats.restored_count} hint="Items brought back" icon={RotateCcw} accent="sage" />
        <StatCard label="Permanently Deleted" value={stats.purged_count} hint="Audit trail retained" icon={History} accent="blue" />
      </section>

      <section className="panel overflow-hidden">
        <div className="space-y-3 border-b border-slate-200 px-5 py-4 sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-xl bg-slate-100 p-1" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={statusTab === 'deleted'}
                  onClick={() => setStatusTab('deleted')}
                  className={`rounded-lg px-3 py-1.5 text-[12px] font-semibold transition ${
                    statusTab === 'deleted' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Recently Deleted ({stats.deleted_count})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={statusTab === 'all'}
                  onClick={() => setStatusTab('all')}
                  className={`rounded-lg px-3 py-1.5 text-[12px] font-semibold transition ${
                    statusTab === 'all' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Deletion &amp; Restoration History
                </button>
              </div>
              {loading && <Loader2 size={14} className="animate-spin text-orange-600" />}
            </div>

            {statusTab === 'deleted' && (
              <div className="flex flex-wrap items-center gap-2">
                {selectedIds.length > 0 && canRestore && (
                  <button type="button" className={btnGhost} disabled={busy} onClick={() => handleRestoreAll(selectedIds)}>
                    <RotateCcw size={13} /> Restore Selected ({selectedIds.length})
                  </button>
                )}
                {selectedIds.length > 0 && canPurge && (
                  <button type="button" className={btnDanger} disabled={busy} onClick={() => setConfirmBulkPurge(true)}>
                    <Trash2 size={13} /> Delete Selected Permanently
                  </button>
                )}
                {stats.deleted_count > 0 && canRestore && (
                  <button type="button" className={btnPrimary} disabled={busy} onClick={() => setConfirmRestoreAll(true)}>
                    <RotateCcw size={13} /> Restore All
                  </button>
                )}
                {stats.deleted_count > 0 && canPurge && (
                  <button type="button" className={btnDangerSolid} disabled={busy} onClick={() => setConfirmEmptyAll(true)}>
                    <Trash2 size={13} /> Delete All Permanently
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative min-w-[200px] flex-1">
              <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="search"
                className="inp !h-9 w-full !pl-8 !text-[12px]"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                placeholder="Search item name, section, location, or employee…"
              />
            </div>
            <select className="inp !h-9 !w-auto !text-[12px]" value={sectionFilter} onChange={(e) => setSectionFilter(e.target.value)}>
              <option value="">All sections</option>
              {(facets.sections || []).map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <select className="inp !h-9 !w-auto !text-[12px]" value={yearFilter} onChange={(e) => setYearFilter(e.target.value)}>
              <option value="">All years</option>
              {(facets.years || []).map((y) => <option key={y} value={y}>{y}</option>)}
            </select>
            <select className="inp !h-9 !w-auto !text-[12px]" value={monthFilter} onChange={(e) => setMonthFilter(e.target.value)}>
              <option value="">All months</option>
              {MONTHS.slice(1).map((m, idx) => <option key={m} value={idx + 1}>{m}</option>)}
            </select>
            {(q || sectionFilter || yearFilter || monthFilter) && (
              <button type="button" className={btnSmall} onClick={() => { setQ(''); setSectionFilter(''); setYearFilter(''); setMonthFilter('') }}>
                Clear
              </button>
            )}
          </div>

          <p className="text-[11.5px] text-slate-500">
            Items stay in Recently Deleted for <strong>30 days</strong> with photos and data intact before automatic permanent removal.
            {!canPurge && ' Only Afzal (Owner/Admin) can permanently delete records.'}
          </p>
        </div>

        {items.length ? (
          <div className="table-wrapper" tabIndex={0}>
            <table className="tbl min-w-[1060px]">
              <thead>
                <tr>
                  <th scope="col" className="w-10">
                    {statusTab === 'deleted' && deletedRows.length > 0 && (
                      <input
                        type="checkbox"
                        checked={deletedRows.length > 0 && selectedIds.length === deletedRows.length}
                        onChange={(e) => setSelectedIds(e.target.checked ? deletedRows.map((x) => x.id) : [])}
                        aria-label="Select all deleted items"
                      />
                    )}
                  </th>
                  <th>Preview</th>
                  <th>Deleted Item Name</th>
                  <th>Original Section</th>
                  <th>Year / Month / Location</th>
                  <th>Deletion Date</th>
                  <th>Deletion Time</th>
                  <th>Deleted By</th>
                  <th>Status / Retention</th>
                  <th className="!text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it) => {
                  const isDel = it.status === 'deleted'
                  const yrMo = it.original_year
                    ? `${it.original_year}${it.original_month ? ` / ${MONTHS[it.original_month] || it.original_month}` : ''}`
                    : ''
                  return (
                    <tr key={it.id}>
                      <td>
                        {isDel && (
                          <input
                            type="checkbox"
                            checked={selectedIds.includes(it.id)}
                            onChange={() =>
                              setSelectedIds((prev) =>
                                prev.includes(it.id) ? prev.filter((x) => x !== it.id) : [...prev, it.id],
                              )
                            }
                            aria-label={`Select ${it.item_name}`}
                          />
                        )}
                      </td>
                      <td>
                        {it.image_preview_url ? (
                          <img src={it.image_preview_url} alt="" loading="lazy" className="h-10 w-11 rounded-lg bg-slate-50 object-contain ring-1 ring-slate-200" />
                        ) : (
                          <span className="flex h-10 w-11 items-center justify-center rounded-lg border border-dashed border-slate-200 bg-slate-50 text-[10px] text-slate-400">—</span>
                        )}
                      </td>
                      <td>
                        <div className="font-semibold text-slate-900">{it.item_name}</div>
                        <div className="font-mono text-[10px] text-slate-400">{it.item_type}</div>
                      </td>
                      <td><Badge tone="stone">{it.section}</Badge></td>
                      <td>
                        <div className="text-[12px] font-medium text-slate-800">{yrMo || it.original_location || '—'}</div>
                        {yrMo && it.original_location && it.original_location !== yrMo && (
                          <div className="text-[10.5px] text-slate-500">{it.original_location}</div>
                        )}
                      </td>
                      <td className="whitespace-nowrap font-mono text-[11.5px]">{it.deleted_date}</td>
                      <td className="whitespace-nowrap font-mono text-[11.5px] text-slate-600">{it.deleted_time}</td>
                      <td className="whitespace-nowrap font-medium text-slate-800">{it.deleted_by_name || '—'}</td>
                      <td>
                        {isDel ? (
                          <Badge tone={it.days_remaining <= 7 ? 'rose' : 'gold'} dot>
                            <Clock size={10} /> {it.days_remaining}d left
                          </Badge>
                        ) : it.status === 'restored' ? (
                          <div>
                            <Badge tone="sage">Restored</Badge>
                            <div className="mt-0.5 text-[10px] text-slate-500">
                              {it.restored_by_name} · {fmtDateTime(it.restored_at)}
                            </div>
                          </div>
                        ) : (
                          <div>
                            <Badge tone="rose">Purged</Badge>
                            <div className="mt-0.5 text-[10px] text-slate-500">
                              {it.purged_by_name} · {fmtDateTime(it.purged_at)}
                            </div>
                          </div>
                        )}
                      </td>
                      <td className="!text-right">
                        {isDel ? (
                          <span className="inline-flex items-center gap-1.5">
                            {canRestore && (
                              <button type="button" className={btnSmall} disabled={busy} onClick={() => handleRestoreOne(it)}>
                                <RotateCcw size={12} /> Restore
                              </button>
                            )}
                            {canPurge && (
                              <button
                                type="button"
                                className={`${btnSmall} hover:!border-rose-300 hover:!bg-rose-50 hover:!text-rose-700`}
                                disabled={busy}
                                onClick={() => setConfirmItem(it)}
                                title="Delete permanently"
                              >
                                <Trash2 size={12} /> Delete
                              </button>
                            )}
                          </span>
                        ) : (
                          <span className="text-[11px] text-slate-400">Logged</span>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <EmptyState
            icon={Trash2}
            title={statusTab === 'deleted' ? 'Recycle Bin is empty' : 'No history entries yet'}
            sub={
              statusTab === 'deleted'
                ? 'Deleted rows, columns, monthly sheets, Sent PCS entries, models, photos, samples, pricing, and orders will appear here for 30 days.'
                : 'No deletion or restoration events match your current filters.'
            }
          />
        )}
      </section>

      {confirmItem && (
        <ConfirmDialog
          title={`Permanently delete "${confirmItem.item_name}"?`}
          message="This action cannot be undone. Associated data and unreferenced photographs will be permanently deleted from storage."
          confirmLabel="Delete Permanently"
          onConfirm={handlePurgeOne}
          onClose={() => setConfirmItem(null)}
        />
      )}

      {confirmBulkPurge && (
        <ConfirmDialog
          title={`Permanently delete ${selectedIds.length} selected item(s)?`}
          message="Selected items and their unreferenced photographs will be permanently erased. This cannot be undone."
          confirmLabel="Delete Permanently"
          onConfirm={handleBulkPurge}
          onClose={() => setConfirmBulkPurge(false)}
        />
      )}

      {confirmEmptyAll && (
        <ConfirmDialog
          title="Delete ALL items permanently?"
          message={`You are about to permanently remove all ${stats.deleted_count} item(s) in the Recycle Bin. This cannot be undone.`}
          confirmLabel="Delete All Permanently"
          onConfirm={handleEmptyAll}
          onClose={() => setConfirmEmptyAll(false)}
        />
      )}

      {confirmRestoreAll && (
        <ConfirmDialog
          danger={false}
          title="Restore all items from Recycle Bin?"
          message={`Restore all ${stats.deleted_count} deleted item(s) back to their original sections, years, months, and locations.`}
          confirmLabel="Restore All"
          onConfirm={() => handleRestoreAll(null)}
          onClose={() => setConfirmRestoreAll(false)}
        />
      )}
    </div>
  )
}
