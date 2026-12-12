import { useMemo, useState } from 'react'
import { Activity, BarChart3, Download, Search } from 'lucide-react'
import { exportRowsToExcel } from '../lib/excel.js'
import { dispatchedQty, fmtDate, fmtDateTime, orderStatus, useStore } from '../lib/store.jsx'
import { Badge, EmptyState, PageHeader, StatCard, btnPrimary, btnSmall, statusTone } from '../components/ui.jsx'

const groupCount = (items, keyFn) => {
  const m = new Map()
  for (const i of items) { const k = keyFn(i) || '—'; m.set(k, (m.get(k) || 0) + 1) }
  return [...m.entries()].sort((a, b) => b[1] - a[1])
}

function ReportTable({ title, sub, rows, cols, onExport, max = 10 }) {
  const maxVal = Math.max(1, ...rows.map((r) => r[1]))
  return (
    <section className="panel overflow-hidden">
      <div className="flex items-start justify-between gap-3 px-5 pb-3 pt-5 sm:px-6">
        <div><h3 className="font-display text-[16px]">{title}</h3><p className="mt-0.5 text-[10px] text-muted">{sub}</p></div>
        <button className={btnSmall} onClick={onExport}><Download size={12} /> Excel</button>
      </div>
      <div className="space-y-2.5 px-5 pb-5 sm:px-6">
        {rows.slice(0, max).map(([label, val]) => (
          <div key={label}>
            <div className="flex items-baseline justify-between gap-2 text-[11px]"><span className="truncate font-medium">{label}</span><span className="font-mono font-semibold">{val}</span></div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-[#efe9e0]"><div className="h-full rounded-full bg-clay" style={{ width: `${(val / maxVal) * 100}%` }} /></div>
          </div>
        ))}
        {!rows.length && <p className="py-4 text-[11px] text-muted">No data yet.</p>}
      </div>
      <span className="sr-only">{cols.join(',')}</span>
    </section>
  )
}

export default function Reports() {
  const { db, can } = useStore()
  const [logQuery, setLogQuery] = useState('')
  const [logPage, setLogPage] = useState(1)
  const canExport = can('reports:export')

  const byStatus = useMemo(() => groupCount(db.orders, (o) => orderStatus(o, db.dispatches)), [db])
  const byCategory = useMemo(() => groupCount(db.models, (m) => m.category), [db])
  const allocByStatus = useMemo(() => groupCount(db.allocations, (a) => a.status), [db])
  const dispatchesByMonth = useMemo(() => groupCount(db.dispatches, (d) => (d.date || '').slice(0, 7)).sort((a, b) => a[0].localeCompare(b[0])), [db])
  const totalRequired = db.orders.reduce((s, o) => s + Number(o.requiredQty || 0), 0)
  const totalDispatched = db.dispatches.reduce((s, d) => s + Number(d.qty || 0), 0)
  const completion = totalRequired ? Math.round((totalDispatched / totalRequired) * 100) : 0

  const logs = useMemo(() => {
    const q = logQuery.trim().toLowerCase()
    return db.activity.filter((a) => !q || `${a.action} ${a.detail} ${a.userName}`.toLowerCase().includes(q))
  }, [db.activity, logQuery])
  const pages = Math.max(1, Math.ceil(logs.length / 15))
  const pageLogs = logs.slice((logPage - 1) * 15, logPage * 15)

  const exp = (rows, sheet, file, cols) => canExport && exportRowsToExcel(rows.map((r) => cols.reduce((o, c, i) => ({ ...o, [c]: r[i] }), {})), sheet, file)

  return (
    <>
      <PageHeader
        eyebrow="Performance · Audit trail"
        title="Reports & activity"
        sub="Operational summaries computed live from orders, dispatches, allocations and the catalogue — each exportable to Excel. The activity log records every important operation with user and timestamp."
        actions={canExport && <button className={btnPrimary} onClick={() => exp(
          db.orders.map((o) => [o.id, o.modelNo, o.item, o.customer, o.orderDate, o.requiredQty, dispatchedQty(o.id, db.dispatches), Math.max(0, o.requiredQty - dispatchedQty(o.id, db.dispatches)), orderStatus(o, db.dispatches)]),
          'Orders', 'yindu-orders-report.xlsx', ['Order', 'Model No', 'Item', 'Customer', 'Order Date', 'Required', 'Dispatched', 'Pending', 'Status'],
        )}><Download size={14} /> Export orders report</button>}
      />

      <section className="mb-6 grid grid-cols-2 gap-3 xl:grid-cols-4 xl:gap-4">
        <StatCard label="Dispatch completion" value={`${completion}%`} hint={`${totalDispatched} of ${totalRequired} pcs dispatched`} icon={BarChart3} accent="clay" index={1} />
        <StatCard label="Models / photos" value={`${db.models.length} / ${db.models.reduce((s, m) => s + m.photos.length, 0)}`} hint={`${new Set(db.models.map((m) => m.category)).size} categories`} icon={BarChart3} accent="sage" index={2} />
        <StatCard label="Allocations decided" value={db.allocations.filter((a) => a.status !== 'Pending').length} hint={`${db.allocations.filter((a) => a.status === 'Pending').length} still pending`} icon={Activity} accent="blue" index={3} />
        <StatCard label="Activity events" value={db.activity.length} hint="Logged operations" icon={Activity} accent="gold" index={4} />
      </section>

      <section className="panel mb-6 overflow-hidden">
        <div className="px-5 pb-3 pt-5 sm:px-6">
          <h2 className="font-display text-[18px]">Excel Exports</h2>
          <p className="mt-0.5 text-[10px] text-muted">One-click workbooks for the three report groups — same data as the summaries below.</p>
        </div>
        <ul className="divide-y divide-line/70 border-t border-line/70">
          {[
            { title: 'Model Catalogue', sub: `${db.models.length} models · ${db.models.reduce((s, m) => s + m.photos.length, 0)} photographs`, fn: () => exp(db.models.map((m) => [m.modelNo, m.name, m.category, m.maker, m.material, m.cost, m.photos.length, m.qrId]), 'Model Catalogue', 'yindu-report-model-catalogue.xlsx', ['Model No', 'Design Name', 'Category', 'Maker', 'Material', 'Cost', 'Photos', 'QR ID']) },
            { title: 'Orders & Dispatches', sub: `${db.orders.length} orders · ${db.dispatches.length} dispatches`, fn: () => exp(db.orders.map((o) => [o.id, o.modelNo, o.item, o.customer, o.orderDate, o.requiredQty, dispatchedQty(o.id, db.dispatches), orderStatus(o, db.dispatches)]), 'Orders & Dispatches', 'yindu-report-orders-dispatches.xlsx', ['Order', 'Model No', 'Item', 'Customer', 'Order Date', 'Required', 'Dispatched', 'Status']) },
            { title: 'Material Allocations', sub: `${db.allocations.length} requests · ${db.allocations.filter((a) => a.status === 'Pending').length} pending`, fn: () => exp(db.allocations.map((a) => [a.id, a.material, a.qty, a.modelNo, a.requestedByName, fmtDateTime(a.createdAt), a.status, a.decidedByName, fmtDateTime(a.decidedAt)]), 'Material Allocations', 'yindu-report-allocations-list.xlsx', ['ID', 'Material', 'Qty', 'Model No', 'Requested By', 'Submitted', 'Status', 'Decided By', 'Decided At']) },
          ].map((r) => (
            <li key={r.title} className="flex items-center justify-between gap-3 px-5 py-3.5 sm:px-6">
              <span><span className="block text-[12px] font-semibold">{r.title}</span><span className="block text-[10px] text-muted">{r.sub}</span></span>
              <button className={btnSmall} disabled={!canExport} onClick={r.fn}><Download size={12} /> Export</button>
            </li>
          ))}
        </ul>
      </section>

      <div className="mb-6 grid gap-4 xl:grid-cols-2">
        <ReportTable title="Orders by status" sub="Pending · Partially dispatched · Completed" rows={byStatus} cols={['Status', 'Orders']}
          onExport={() => exp(byStatus, 'Orders by status', 'yindu-report-orders-by-status.xlsx', ['Status', 'Orders'])} />
        <ReportTable title="Catalogue by category" sub="Models per category" rows={byCategory} cols={['Category', 'Models']}
          onExport={() => exp(byCategory, 'Catalogue by category', 'yindu-report-catalogue.xlsx', ['Category', 'Models'])} />
        <ReportTable title="Allocations by status" sub="Pending · Approved · Rejected" rows={allocByStatus} cols={['Status', 'Requests']}
          onExport={() => exp(allocByStatus, 'Allocations', 'yindu-report-allocations.xlsx', ['Status', 'Requests'])} />
        <ReportTable title="Dispatches by month" sub="Dispatch records per month (YYYY-MM)" rows={dispatchesByMonth} cols={['Month', 'Dispatches']}
          onExport={() => exp(dispatchesByMonth, 'Dispatches by month', 'yindu-report-dispatches.xlsx', ['Month', 'Dispatches'])} />
      </div>

      <section className="panel overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-4 pt-5 sm:px-6">
          <div><h2 className="font-display text-[18px]">Activity log</h2><p className="mt-0.5 text-[10px] text-muted">Sign-ins, registrations, imports, dispatches, approvals, exports of backup… newest first.</p></div>
          <div className="flex items-center gap-2">
            <div className="flex h-9 items-center gap-2 rounded-xl border border-line bg-white/80 px-3">
              <Search size={13} className="text-[#91877e]" />
              <input aria-label="Search activity log" value={logQuery} onChange={(e) => { setLogQuery(e.target.value); setLogPage(1) }} placeholder="Search user or action…" className="w-[180px] border-0 bg-transparent p-0 text-[11px] focus:ring-0" />
            </div>
            {canExport && <button className={btnSmall} onClick={() => exp(logs.map((a) => [fmtDateTime(a.at), a.userName, a.action, a.detail]), 'Activity log', 'yindu-activity-log.xlsx', ['When', 'User', 'Action', 'Detail'])}><Download size={12} /> Excel</button>}
          </div>
        </div>
        {pageLogs.length ? (
          <>
            <div className="overflow-x-auto border-t border-line/70">
              <table className="tbl min-w-[720px]">
                <thead><tr><th>When</th><th>User</th><th>Action</th><th>Detail</th></tr></thead>
                <tbody>
                  {pageLogs.map((a) => (
                    <tr key={a.id}><td className="whitespace-nowrap font-mono text-[10px]">{fmtDateTime(a.at)}</td><td className="whitespace-nowrap font-medium">{a.userName}</td><td><Badge tone="stone">{a.action}</Badge></td><td className="text-[#6f665d]">{a.detail}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
            {pages > 1 && (
              <div className="flex items-center justify-between border-t border-line/70 px-5 py-3">
                <span className="font-mono text-[10px] text-muted">Page {logPage} / {pages} · {logs.length} events</span>
                <div className="flex gap-2"><button className={btnSmall} disabled={logPage <= 1} onClick={() => setLogPage(logPage - 1)}>Prev</button><button className={btnSmall} disabled={logPage >= pages} onClick={() => setLogPage(logPage + 1)}>Next</button></div>
              </div>
            )}
          </>
        ) : <EmptyState icon={Activity} title="No matching activity" sub="Try a different search — events appear here as soon as work happens in any section." />}
        <p className="border-t border-line/70 px-6 py-2 text-[9px] text-muted">Latest order dates in data: {db.orders.length ? fmtDate([...db.orders].sort((a, b) => b.orderDate.localeCompare(a.orderDate))[0].orderDate) : '—'} · <span className="sr-only">{statusTone('Pending')}</span></p>
      </section>
    </>
  )
}
