import { useMemo, useState } from 'react'
import { Activity, BarChart3, Download, FileSpreadsheet, Search } from 'lucide-react'
import { apiDownloadAllocationsExport, apiDownloadOrdersExport } from '../lib/api.js'
import { exportRowsToExcel } from '../lib/excel.js'
import { dispatchedQty, fmtDate, fmtDateTime, orderStatus, useStore } from '../lib/store.jsx'
import { Badge, EmptyState, PageHeader, StatCard, btnPrimary, btnSmall } from '../components/ui.jsx'

const groupCount = (items, keyFn) => {
  const m = new Map()
  for (const i of items) {
    const k = keyFn(i) || '—'
    m.set(k, (m.get(k) || 0) + 1)
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1])
}

function ReportTable({ title, sub, rows, cols, onExport, canExport, max = 10 }) {
  const maxVal = Math.max(1, ...rows.map((r) => r[1]))
  return (
    <section className="panel overflow-hidden">
      <div className="flex items-start justify-between gap-3 px-5 pb-3.5 pt-5 sm:px-6">
        <div>
          <h3 className="font-display text-[17px] text-slate-900">{title}</h3>
          <p className="mt-0.5 text-[11.5px] text-slate-500">{sub}</p>
        </div>
        {canExport && (
          <button type="button" className={btnSmall} onClick={onExport}>
            <Download size={12} /> Excel
          </button>
        )}
      </div>
      <div className="space-y-3 border-t border-slate-200 px-5 pb-5 pt-4 sm:px-6">
        {rows.slice(0, max).map(([label, val]) => (
          <div key={label}>
            <div className="flex items-baseline justify-between gap-2 text-[12px]">
              <span className="truncate font-semibold text-slate-900">{label}</span>
              <span className="font-mono font-bold text-slate-700 tabular-nums">{val}</span>
            </div>
            <div className="mt-1.5 h-2 overflow-hidden rounded-full bg-slate-100">
              <div
                className="h-full rounded-full bg-gradient-to-r from-orange-600 to-amber-400 transition-all duration-300"
                style={{ width: `${(val / maxVal) * 100}%` }}
              />
            </div>
          </div>
        ))}
        {!rows.length && <p className="py-4 text-[12px] text-slate-500">No data yet.</p>}
      </div>
      <span className="sr-only">{cols.join(',')}</span>
    </section>
  )
}

export default function Reports() {
  const { db, backend, exportModelsExcel, can, showToast } = useStore()
  const [logQuery, setLogQuery] = useState('')
  const [logPage, setLogPage] = useState(1)
  const canExport = can('reports:export')

  const byStatus = useMemo(() => groupCount(db.orders, (o) => orderStatus(o, db.dispatches)), [db])
  const byCategory = useMemo(() => groupCount(db.models, (m) => m.category), [db])
  const allocByStatus = useMemo(() => groupCount(db.allocations, (a) => a.status), [db])
  const dispatchesByMonth = useMemo(
    () => groupCount(db.dispatches, (d) => (d.date || '').slice(0, 7)).sort((a, b) => a[0].localeCompare(b[0])),
    [db],
  )
  const totalRequired = db.orders.reduce((s, o) => s + Number(o.requiredQty || 0), 0)
  const totalDispatched = db.dispatches.reduce((s, d) => s + Number(d.qty || 0), 0)
  const completion = totalRequired ? Math.round((totalDispatched / totalRequired) * 100) : 0

  const logs = useMemo(() => {
    const q = logQuery.trim().toLowerCase()
    return db.activity.filter((a) => !q || `${a.action} ${a.detail} ${a.userName}`.toLowerCase().includes(q))
  }, [db.activity, logQuery])
  const pages = Math.max(1, Math.ceil(logs.length / 15))
  const pageLogs = logs.slice((logPage - 1) * 15, logPage * 15)

  const exp = (rows, sheet, file, cols) =>
    canExport && exportRowsToExcel(rows.map((r) => cols.reduce((o, c, i) => ({ ...o, [c]: r[i] }), {})), sheet, file)

  return (
    <>
      <PageHeader
        eyebrow="Performance · Audit trail"
        title="Reports & activity"
        sub="Live operational summaries across orders, dispatches, approvals, and the catalogue — exportable to Excel."
        actions={
          canExport && (
            <button
              type="button"
              className={btnPrimary}
              onClick={async () => {
                try {
                  if (backend?.status === 'online') {
                    await apiDownloadOrdersExport({ includeImages: true }, 'yindu-orders-report.xlsx')
                    showToast('Orders report exported with embedded model images')
                    return
                  }
                  exp(
                    db.orders.map((o) => [
                      o.id, o.modelNo, o.item, o.customer, o.orderDate, o.requiredQty, o.unit || 'pcs',
                      dispatchedQty(o.id, db.dispatches), Math.max(0, o.requiredQty - dispatchedQty(o.id, db.dispatches)), orderStatus(o, db.dispatches),
                    ]),
                    'Orders',
                    'yindu-orders-report.xlsx',
                    ['Order', 'Model No', 'Item', 'Customer', 'Order Date', 'Required', 'Unit', 'Dispatched', 'Pending', 'Status'],
                  )
                } catch (err) {
                  showToast(err?.message || 'Could not export orders report.')
                }
              }}
            >
              <Download size={14} /> Export orders report
            </button>
          )
        }
      />

      <section className="mb-6 grid grid-cols-1 gap-3.5 min-[360px]:grid-cols-2 xl:grid-cols-4 xl:gap-4">
        <StatCard label="Dispatch completion" value={`${completion}%`} hint={`${totalDispatched} of ${totalRequired} pcs dispatched`} icon={BarChart3} accent="clay" index={1} />
        <StatCard label="Models / photos" value={`${db.models.length} / ${db.models.reduce((s, m) => s + (m.photoCount ?? m.photos.length), 0)}`} hint={`${new Set(db.models.map((m) => m.category)).size} categories`} icon={BarChart3} accent="sage" index={2} />
        <StatCard label="Allocations decided" value={db.allocations.filter((a) => a.status !== 'Pending').length} hint={`${db.allocations.filter((a) => a.status === 'Pending').length} still pending`} icon={Activity} accent="blue" index={3} />
        <StatCard label="Activity events" value={db.activity.length} hint="Logged operations" icon={Activity} accent="gold" index={4} />
      </section>

      <section className="panel mb-6 overflow-hidden">
        <div className="px-5 pb-3.5 pt-5 sm:px-6">
          <h2 className="font-display text-[19px] text-slate-900">Excel Exports</h2>
          <p className="mt-0.5 text-[11.5px] text-slate-500">One-click Excel downloads for each operational area.</p>
        </div>
        <ul className="divide-y divide-slate-200 border-t border-slate-200">
          {[
            {
              title: 'Model Catalogue',
              sub: `${db.models.length} models · ${db.models.reduce((s, m) => s + (m.photoCount ?? m.photos.length), 0)} photographs`,
              fn: async () => {
                try {
                  await exportModelsExcel({ models: db.models, filename: 'yindu-report-model-catalogue.xlsx' })
                  showToast('Model catalogue exported to Excel')
                } catch (err) {
                  showToast(err?.message || 'Could not export model catalogue.')
                }
              },
            },
            {
              title: 'Orders & Dispatches',
              sub: `${db.orders.length} orders · ${db.dispatches.length} dispatches (includes embedded photos)`,
              fn: async () => {
                try {
                  if (backend?.status === 'online') {
                    await apiDownloadOrdersExport({ includeImages: true }, 'yindu-report-orders-dispatches.xlsx')
                    showToast('Orders & Dispatches exported with embedded model images')
                    return
                  }
                  exp(
                    db.orders.map((o) => [o.id, o.modelNo, o.item, o.customer, o.orderDate, o.requiredQty, o.unit || 'pcs', dispatchedQty(o.id, db.dispatches), orderStatus(o, db.dispatches)]),
                    'Orders & Dispatches',
                    'yindu-report-orders-dispatches.xlsx',
                    ['Order', 'Model No', 'Item', 'Customer', 'Order Date', 'Required', 'Unit', 'Dispatched', 'Status'],
                  )
                } catch (err) {
                  showToast(err?.message || 'Could not export orders.')
                }
              },
            },
            {
              title: 'Material Allocations',
              sub: `${db.allocations.length} requests · ${db.allocations.filter((a) => a.status === 'Pending').length} pending`,
              fn: async () => {
                try {
                  if (backend?.status === 'online') {
                    await apiDownloadAllocationsExport('yindu-report-allocations-list.xlsx')
                    showToast('Material Allocations exported with embedded images & remarks')
                    return
                  }
                  exp(
                    db.allocations.map((a) => [a.id, a.material, a.qty, a.modelNo, a.requestedByName, fmtDateTime(a.createdAt), a.status, a.decidedByName, fmtDateTime(a.decidedAt)]),
                    'Material Allocations',
                    'yindu-report-allocations-list.xlsx',
                    ['ID', 'Material', 'Qty', 'Model No', 'Requested By', 'Submitted', 'Status', 'Decided By', 'Decided At'],
                  )
                } catch (err) {
                  showToast(err?.message || 'Could not export allocations.')
                }
              },
            },
          ].map((r) => (
            <li key={r.title} className="flex flex-wrap items-center justify-between gap-3 px-4 py-4 transition hover:bg-slate-50 sm:flex-nowrap sm:px-6">
              <div className="flex min-w-0 items-center gap-3">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-600">
                  <FileSpreadsheet size={16} />
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-[13px] font-semibold text-slate-900">{r.title}</span>
                  <span className="block text-[11.5px] text-slate-500">{r.sub}</span>
                </span>
              </div>
              <button type="button" className={`${btnSmall} shrink-0`} disabled={!canExport} onClick={r.fn}>
                <Download size={12} /> Export
              </button>
            </li>
          ))}
        </ul>
      </section>

      <div className="mb-6 grid gap-5 xl:grid-cols-2">
        <ReportTable
          title="Orders by status"
          sub="Pending · Partially dispatched · Completed"
          rows={byStatus}
          cols={['Status', 'Orders']}
          canExport={canExport}
          onExport={() => exp(byStatus, 'Orders by status', 'yindu-report-orders-by-status.xlsx', ['Status', 'Orders'])}
        />
        <ReportTable
          title="Catalogue by category"
          sub="Models per category"
          rows={byCategory}
          cols={['Category', 'Models']}
          canExport={canExport}
          onExport={() => exp(byCategory, 'Catalogue by category', 'yindu-report-catalogue.xlsx', ['Category', 'Models'])}
        />
        <ReportTable
          title="Allocations by status"
          sub="Pending · Approved · Rejected"
          rows={allocByStatus}
          cols={['Status', 'Requests']}
          canExport={canExport}
          onExport={() => exp(allocByStatus, 'Allocations', 'yindu-report-allocations.xlsx', ['Status', 'Requests'])}
        />
        <ReportTable
          title="Dispatches by month"
          sub="Dispatch records per month (YYYY-MM)"
          rows={dispatchesByMonth}
          cols={['Month', 'Dispatches']}
          canExport={canExport}
          onExport={() => exp(dispatchesByMonth, 'Dispatches by month', 'yindu-report-dispatches.xlsx', ['Month', 'Dispatches'])}
        />
      </div>

      <section className="panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-4 pt-5 sm:px-6">
          <div>
            <h2 className="font-display text-[19px] text-slate-900">Activity log</h2>
            <p className="mt-0.5 text-[11.5px] text-slate-500">
              Sign-ins, registrations, imports, dispatches, and approvals — newest first.
            </p>
          </div>
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <div className="flex h-9 min-w-0 flex-1 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 px-3 focus-within:border-orange-500 focus-within:bg-white focus-within:ring-4 focus-within:ring-orange-500/15 sm:flex-none">
              <Search size={14} className="shrink-0 text-slate-400" aria-hidden="true" />
              <input
                type="search"
                aria-label="Search activity log"
                value={logQuery}
                onChange={(e) => {
                  setLogQuery(e.target.value)
                  setLogPage(1)
                }}
                placeholder="Search user or action…"
                className="min-w-0 w-full border-0 bg-transparent p-0 text-[12px] text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-0 sm:w-[180px]"
              />
            </div>
            {canExport && (
              <button
                type="button"
                className={btnSmall}
                onClick={() =>
                  exp(
                    logs.map((a) => [fmtDateTime(a.at), a.userName, a.action, a.detail]),
                    'Activity log',
                    'yindu-activity-log.xlsx',
                    ['When', 'User', 'Action', 'Detail'],
                  )
                }
              >
                <Download size={12} /> Excel
              </button>
            )}
          </div>
        </div>

        {pageLogs.length ? (
          <>
            <div className="divide-y divide-slate-200 border-t border-slate-200 md:hidden">
              {pageLogs.map((a) => (
                <article key={a.id} className="p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Badge tone="stone">{a.action}</Badge>
                    <time className="font-mono text-[10.5px] text-slate-500">{fmtDateTime(a.at)}</time>
                  </div>
                  <div className="mt-1.5 text-[12.5px] font-semibold text-slate-900">{a.userName}</div>
                  <div className="mt-0.5 break-words text-[12px] text-slate-600">{a.detail}</div>
                </article>
              ))}
            </div>
            <div className="table-wrapper hidden border-t border-slate-200 md:block" tabIndex={0} role="region" aria-label="Activity log">
              <table className="tbl min-w-[720px]">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">User</th>
                    <th scope="col">Action</th>
                    <th scope="col">Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {pageLogs.map((a) => (
                    <tr key={a.id}>
                      <td className="whitespace-nowrap font-mono text-[11px] text-slate-500">{fmtDateTime(a.at)}</td>
                      <td className="whitespace-nowrap font-semibold text-slate-900">{a.userName}</td>
                      <td>
                        <Badge tone="stone">{a.action}</Badge>
                      </td>
                      <td className="text-slate-600">{a.detail}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {pages > 1 && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3.5 sm:px-5">
                <span className="font-mono text-[11.5px] text-slate-500 tabular-nums">
                  Page {logPage} / {pages} · {logs.length} events
                </span>
                <div className="flex gap-2">
                  <button type="button" className={btnSmall} disabled={logPage <= 1} onClick={() => setLogPage(logPage - 1)}>
                    Prev
                  </button>
                  <button type="button" className={btnSmall} disabled={logPage >= pages} onClick={() => setLogPage(logPage + 1)}>
                    Next
                  </button>
                </div>
              </div>
            )}
          </>
        ) : (
          <EmptyState
            icon={Activity}
            title="No matching activity"
            sub="Try a different search — events appear here as work happens across the workspace."
          />
        )}
        <p className="border-t border-slate-200 bg-slate-50 px-6 py-2.5 text-[11px] text-slate-500">
          Latest order date:{' '}
          {db.orders.length ? fmtDate([...db.orders].sort((a, b) => b.orderDate.localeCompare(a.orderDate))[0].orderDate) : '—'}
        </p>
      </section>
    </>
  )
}
