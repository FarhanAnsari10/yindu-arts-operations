import { useMemo } from 'react'
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Check,
  ChevronRight,
  FileSpreadsheet,
  Grid2X2,
  ImagePlus,
  PackageCheck,
  Plus,
  QrCode,
  ScanLine,
  Shirt,
  Sparkles,
  Truck,
  X,
} from 'lucide-react'
import { dispatchedQty, fmtDateTime, orderStatus, useStore } from '../lib/store.jsx'
import { Badge, PageHeader, StatCard, avatarCls, btnGhost, btnPrimary, statusTone } from '../components/ui.jsx'

export default function Dashboard({ go }) {
  const { db, currentUser, decideAllocation, isOwner } = useStore()

  const stats = useMemo(() => {
    const photos = db.models.reduce((s, m) => s + (m.photoCount ?? (m.photos?.length || 0)), 0)
    const active = db.orders.filter((o) => orderStatus(o, db.dispatches) !== 'Completed').length
    const pending = db.allocations.filter((a) => a.status === 'Pending')
    const dispatchedTotal = db.dispatches.reduce((s, d) => s + Number(d.qty || 0), 0)
    return { photos, active, pending, dispatchedTotal }
  }, [db])

  const months = useMemo(() => {
    const map = new Map()
    for (const m of db.models) {
      const key = (m.createdAt || '').slice(0, 7)
      if (key.length === 7) map.set(key, (map.get(key) || 0) + 1)
    }
    return [...map.entries()]
      .sort()
      .slice(-6)
      .map(([k, v]) => ({
        label: new Date(`${k}-02T00:00:00`).toLocaleDateString('en-IN', { month: 'short' }).toUpperCase(),
        value: v,
      }))
  }, [db.models])
  const maxMonth = Math.max(1, ...months.map((m) => m.value))

  const fresh = db.models.slice(0, 4)
  const hour = new Date().getHours()
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'

  if (currentUser?.role === 'employee') {
    const mine = db.allocations.filter((a) => a.requestedBy === currentUser.id)
    const weekAgo = Date.now() - 7 * 86400000
    const approvedWeek = mine.filter((a) => a.status === 'Approved' && a.decidedAt && new Date(a.decidedAt).getTime() >= weekAgo).length
    const myDispatches = db.dispatches.filter((d) => d.by === currentUser.name)
    const quick = [
      { label: 'Request Material Allocation', sub: 'Submit to owner for approval', icon: PackageCheck, go: 'allocations' },
      { label: 'AI Visual Search', sub: 'Find designs from a photo', icon: Sparkles, go: 'similarity' },
      { label: 'Add New Model', sub: 'Register a design + QR', icon: Plus, go: 'add-model' },
      { label: 'Scan Rack QR', sub: 'Open a model from its label', icon: QrCode, go: 'qr-scan' },
    ]
    return (
      <>
        <PageHeader
          eyebrow="Employee Workspace"
          title={
            <>
              {greeting}, {currentUser.name.split(' ')[0]}
              <span className="text-orange-600">.</span>
            </>
          }
          sub="Quick shortcuts for registering models, scanning QR labels, searching by photo, and requesting materials."
        />

        <section className="mb-7 grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 sm:gap-3.5 xl:grid-cols-4 xl:gap-4" aria-label="Quick actions">
          {quick.map((q) => (
            <button
              key={q.label}
              type="button"
              onClick={() => go(q.go)}
              className="panel group flex flex-col justify-between p-4 text-left transition duration-200 hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-lift sm:p-5"
            >
              <div className="flex items-start justify-between gap-2">
                <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-orange-200 bg-orange-50 text-orange-600 transition group-hover:bg-orange-600 group-hover:text-white">
                  <q.icon size={17} />
                </span>
                <ArrowUpRight size={16} className="text-slate-400 transition group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-orange-600" />
              </div>
              <div className="mt-4">
                <span className="block text-[13.5px] font-semibold leading-snug text-slate-900">{q.label}</span>
                <span className="mt-1 block text-[11.5px] text-slate-500">{q.sub}</span>
              </div>
            </button>
          ))}
        </section>

        <section className="mb-7 grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 sm:gap-3.5 xl:grid-cols-4 xl:gap-4" aria-label="My metrics">
          <StatCard label="Accessible Models" value={db.models.length} hint="Click to browse library" icon={Grid2X2} accent="clay" index={1} onClick={() => go('catalogue')} />
          <StatCard label="My Pending Requests" value={mine.filter((a) => a.status === 'Pending').length} hint="Waiting on owner" icon={Activity} accent="gold" index={2} onClick={() => go('allocations')} />
          <StatCard label="Approved This Week" value={approvedWeek} hint="Your requests cleared in 7 days" icon={Check} accent="sage" index={3} />
          <StatCard label="My Dispatches" value={myDispatches.length} hint={`${myDispatches.reduce((s, d) => s + Number(d.qty || 0), 0)} pcs recorded by you`} icon={Truck} accent="blue" index={4} />
        </section>

        <div className="grid items-start gap-5 xl:grid-cols-[1.5fr_1fr]">
          <section className="panel overflow-hidden">
            <div className="flex items-center justify-between px-5 pb-3.5 pt-5 sm:px-6">
              <div>
                <h2 className="font-display text-[19px] text-slate-900">My Material Allocation Requests</h2>
                <p className="mt-0.5 text-[12px] text-slate-500">Full history with timestamps lives in Material Approvals.</p>
              </div>
              <button type="button" className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12px] font-semibold text-orange-600 transition hover:bg-orange-50" onClick={() => go('allocations')}>
                Open <ChevronRight size={14} />
              </button>
            </div>
            {mine.length ? (
              <>
                <div className="divide-y divide-slate-200 border-t border-slate-200 sm:hidden">
                  {mine.slice(0, 6).map((a) => (
                    <div key={a.id} className="cursor-pointer p-4 transition hover:bg-slate-50" onClick={() => go('allocations')}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[11.5px] font-semibold text-orange-600">{a.id}</span>
                        <Badge tone={statusTone(a.status)} dot>{a.status}</Badge>
                      </div>
                      <div className="mt-1.5 text-[13.5px] font-semibold text-slate-900">{a.material}</div>
                      <div className="mt-1 flex items-center justify-between text-[11.5px] text-slate-500">
                        <span className="font-mono tabular-nums">{a.qty}</span>
                        <span>{fmtDateTime(a.createdAt)}</span>
                      </div>
                    </div>
                  ))}
                </div>
                <div className="table-wrapper hidden border-t border-slate-200 sm:block" tabIndex={0} role="region" aria-label="My material allocation requests">
                  <table className="tbl min-w-[520px]">
                    <thead>
                      <tr>
                        <th scope="col">Request</th>
                        <th scope="col">Material</th>
                        <th scope="col">Qty</th>
                        <th scope="col">Submitted</th>
                        <th scope="col">Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {mine.slice(0, 6).map((a) => (
                        <tr key={a.id} className="cursor-pointer" onClick={() => go('allocations')}>
                          <td className="font-mono text-[11.5px] font-semibold text-orange-600">{a.id}</td>
                          <td className="font-medium text-slate-900">{a.material}</td>
                          <td className="font-mono text-[12px] tabular-nums">{a.qty}</td>
                          <td className="whitespace-nowrap text-[12px] text-slate-500">{fmtDateTime(a.createdAt)}</td>
                          <td>
                            <Badge tone={statusTone(a.status)} dot>
                              {a.status}
                            </Badge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <p className="border-t border-slate-200 px-6 py-10 text-center text-[13px] text-slate-500">
                No requests yet — use “Request Material Allocation” above.
              </p>
            )}
          </section>

          <section className="panel p-5 sm:p-6">
            <h2 className="font-display text-[19px] text-slate-900">My recent activity</h2>
            <div className="mt-4 space-y-3.5">
              {db.activity
                .filter((a) => a.userName === currentUser.name)
                .slice(0, 5)
                .map((a) => (
                  <div key={a.id} className="flex items-start gap-3">
                    <span className="activity-icon-sage mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg">
                      <Activity size={13} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-[12.5px] font-semibold text-slate-900">{a.action}</p>
                      <p className="truncate text-[11.5px] text-slate-500">
                        {a.detail} · {fmtDateTime(a.at)}
                      </p>
                    </div>
                  </div>
                ))}
              {!db.activity.some((a) => a.userName === currentUser.name) && (
                <p className="text-[12.5px] text-slate-500">Your actions (logins, uploads, requests, scans) will appear here.</p>
              )}
            </div>
          </section>
        </div>

        <section className="mt-8">
          <div className="mb-3.5 flex items-center justify-between">
            <h2 className="font-display text-[21px] text-slate-900">Recently added models</h2>
            <button type="button" className="flex h-8 items-center gap-1 rounded-lg px-2.5 text-[12px] font-semibold text-orange-600 transition hover:bg-orange-50" onClick={() => go('catalogue')}>
              Browse all <ChevronRight size={14} />
            </button>
          </div>
          <div className="grid grid-cols-1 gap-3.5 min-[380px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-4 xl:gap-4">
            {fresh.map((m) => (
              <article
                key={m.id}
                tabIndex={0}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault()
                    go('model-detail', { modelNo: m.modelNo })
                  }
                }}
                className="product-card group cursor-pointer"
                onClick={() => go('model-detail', { modelNo: m.modelNo })}
              >
                <div className="relative flex aspect-[4/4.2] items-center justify-center overflow-hidden bg-slate-50 p-2">
                  <img src={m.photos[0]} alt={m.name} loading="lazy" className="h-full w-full rounded-lg object-contain transition duration-500 group-hover:scale-[1.03]" />
                  <div className="absolute left-3 top-3 rounded-lg bg-white/95 px-2.5 py-1 font-mono text-[10.5px] font-semibold text-slate-900 shadow-sm backdrop-blur-sm">
                    {m.modelNo}
                  </div>
                </div>
                <div className="px-4 pb-4 pt-3.5">
                  <h3 className="truncate text-[13.5px] font-semibold text-slate-900">{m.name}</h3>
                  <div className="mt-1 truncate text-[11.5px] text-slate-500">
                    {m.category} · {m.photoCount ?? m.photos.length} photo{(m.photoCount ?? m.photos.length) === 1 ? '' : 's'}
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>
      </>
    )
  }

  const managerQuick = [
    { label: 'Add New Model', sub: 'Photos + unique QR', icon: Plus, go: 'add-model' },
    { label: 'AI Visual Search', sub: 'Search by photo or prompt', icon: Sparkles, go: 'similarity' },
    { label: 'Orders & Dispatches', sub: 'Track live progress', icon: Truck, go: 'orders' },
    { label: 'Scan Rack QR', sub: 'Open floor label', icon: ScanLine, go: 'qr-scan' },
  ]

  return (
    <>
      <PageHeader
        eyebrow={new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
        title={
          <>
            {greeting}, {currentUser?.name.split(' ')[0]}
            <span className="text-orange-600">.</span>
          </>
        }
        sub="Live overview across your model catalogue, orders, dispatches, and material approvals."
        actions={
          <>
            <button type="button" className={`${btnGhost} hidden sm:inline-flex`} onClick={() => go('excel')}>
              <FileSpreadsheet size={14} /> Import Workbook
            </button>
            <button type="button" className={`${btnGhost} hidden sm:inline-flex`} onClick={() => go('add-model')}>
              <Plus size={14} /> Add Model
            </button>
            <button type="button" className={btnPrimary} onClick={() => go('catalogue')}>
              <Grid2X2 size={14} /> Open Model Library
            </button>
          </>
        }
      />

      <section className="mb-7 grid grid-cols-2 gap-3.5 xl:grid-cols-4 xl:gap-4" aria-label="Quick actions">
        {managerQuick.map((q) => (
          <button
            key={q.label}
            type="button"
            onClick={() => go(q.go)}
            className="panel group flex items-center gap-3.5 p-3.5 text-left transition duration-200 hover:-translate-y-0.5 hover:border-slate-300 hover:shadow-card sm:p-4"
          >
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-orange-200 bg-orange-50 text-orange-600 transition group-hover:bg-orange-600 group-hover:text-white">
              <q.icon size={17} />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-semibold text-slate-900">{q.label}</span>
              <span className="block truncate text-[11px] text-slate-500">{q.sub}</span>
            </span>
            <ArrowUpRight size={15} className="shrink-0 text-slate-400 transition group-hover:text-orange-600" />
          </button>
        ))}
      </section>

      <section className="mb-7 grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 sm:gap-3.5 xl:grid-cols-4 xl:gap-4" aria-label="Key metrics">
        <StatCard label="Total Models" value={db.models.length.toLocaleString('en-IN')} hint="Registered catalogue models" icon={Grid2X2} accent="clay" index={1} onClick={() => go('catalogue')} />
        <StatCard label="Total Photographs" value={stats.photos.toLocaleString('en-IN')} hint={`Capacity ${db.settings.photoCapacity.toLocaleString('en-IN')} photos`} icon={ImagePlus} accent="sage" index={2} />
        <StatCard label="Total Orders" value={db.orders.length} hint={`${stats.active} active · ${stats.dispatchedTotal} pcs dispatched`} icon={Shirt} accent="blue" index={3} onClick={() => go('orders')} />
        <StatCard label="Pending Requests" value={stats.pending.length} hint={isOwner ? 'Material approvals waiting' : 'Allocation requests pending'} icon={PackageCheck} accent="gold" index={4} onClick={() => go('allocations')} />
      </section>

      <section className="mb-7 grid gap-5 xl:grid-cols-[1.65fr_1fr]">
        <div className="panel flex flex-col justify-between p-5 sm:p-6">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="font-display text-[20px] text-slate-900">Models registered</h2>
              <p className="mt-0.5 text-[12px] text-slate-500">Monthly additions across the catalogue.</p>
            </div>
            <Badge tone="sage" dot>
              Live data
            </Badge>
          </div>

          {months.length ? (
            <div className="relative mt-6 pt-2">
              <div className="pointer-events-none absolute inset-x-0 bottom-7 top-4 flex flex-col justify-between" aria-hidden="true">
                <div className="border-b border-dashed border-slate-200" />
                <div className="border-b border-dashed border-slate-200" />
                <div className="border-b border-slate-200" />
              </div>
              <div className="relative flex h-[182px] items-end gap-1.5 sm:gap-6" role="img" aria-label="Bar chart of models registered by month">
                {months.map((m) => (
                  <div key={m.label} className="group flex flex-1 flex-col items-center gap-2">
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] font-bold text-slate-700 tabular-nums transition group-hover:bg-orange-600 group-hover:text-white">
                      {m.value}
                    </span>
                    <div
                      className="flex w-full max-w-[54px] items-end rounded-t-xl bg-gradient-to-t from-orange-600 to-amber-400 shadow-sm transition-all duration-300 group-hover:from-orange-700 group-hover:to-amber-500"
                      style={{ height: `${Math.max(12, (m.value / maxMonth) * 116)}px` }}
                    />
                    <span className="font-mono text-[10.5px] font-semibold text-slate-500">{m.label}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <p className="py-12 text-center text-[13px] text-slate-500">No models yet — register your first model in the Model Library.</p>
          )}

          <div className="mt-5 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3.5 text-[12px] text-slate-500">
            <span>
              <strong className="font-semibold text-slate-900">{db.orders.filter((o) => orderStatus(o, db.dispatches) === 'Completed').length}</strong> order(s) completed ·{' '}
              <strong className="font-semibold text-slate-900">{db.orders.length}</strong> total
            </span>
            <span>
              <strong className="font-semibold text-emerald-600">{db.allocations.filter((a) => a.status === 'Approved').length}</strong> allocations approved
            </span>
          </div>
        </div>

        <div className="dark-card relative flex min-h-[276px] flex-col justify-between overflow-hidden rounded-[20px] p-6 text-white sm:p-7">
          <div
            className="pointer-events-none absolute inset-0 opacity-20"
            style={{
              backgroundImage: 'radial-gradient(rgba(255,255,255,0.22) 1px, transparent 1px)',
              backgroundSize: '20px 20px',
            }}
          />
          <div className="pointer-events-none absolute -right-10 -top-14 h-48 w-48 rounded-full border border-white/10" />
          <div className="pointer-events-none absolute -bottom-16 right-14 h-44 w-44 rounded-full bg-orange-600/25 blur-3xl" />
          <div className="relative">
            <div className="mb-6 flex items-center justify-between">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl border border-white/15 bg-white/10 text-orange-300">
                <Sparkles size={18} />
              </span>
              <span className="rounded-full border border-white/15 bg-white/10 px-2.5 py-1 font-mono text-[10px] font-semibold tracking-wider text-orange-200">
                AI VISUAL SEARCH
              </span>
            </div>
            <div className="font-display text-[26px] leading-[1.2] tracking-tight">
              Find a design
              <br />
              <span className="font-serif font-semibold italic text-orange-300">from a photo.</span>
            </div>
            <p className="mt-3 max-w-[290px] text-[12.5px] leading-relaxed text-slate-300">
              Upload any customer sample or type a craft description to rank matching models across your entire catalogue.
            </p>
          </div>
          <button
            type="button"
            onClick={() => go('similarity')}
            className="relative mt-6 inline-flex w-fit items-center gap-2 rounded-xl bg-orange-600 px-4 py-2.5 text-[12px] font-semibold text-white shadow-sm transition hover:bg-orange-500"
          >
            Open AI Search <ArrowRight size={14} />
          </button>
        </div>
      </section>

      <section className="panel mb-7 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-3.5 pt-5 sm:px-6">
          <div className="flex items-center gap-3">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-600">
              <Truck size={17} />
            </span>
            <div>
              <h2 className="font-display text-[19px] text-slate-900">Recent Dispatches</h2>
              <p className="mt-0.5 text-[12px] text-slate-500">Latest material dispatches across orders</p>
            </div>
          </div>
          <div className="flex gap-2">
            <button type="button" className="flex h-8 items-center gap-1 rounded-lg px-2.5 text-[12px] font-semibold text-orange-600 transition hover:bg-orange-50" onClick={() => go('samples')}>
              Sample Dispatched <ChevronRight size={14} />
            </button>
            <button type="button" className="flex h-8 items-center gap-1 rounded-lg px-2.5 text-[12px] font-semibold text-orange-600 transition hover:bg-orange-50" onClick={() => go('order-tracing')}>
              Order Tracing <ChevronRight size={14} />
            </button>
          </div>
        </div>

        {db.dispatches.length ? (
          <>
            <div className="divide-y divide-slate-200 border-t border-slate-200 sm:hidden">
              {[...db.dispatches]
                .sort((a, b) => b.date.localeCompare(a.date))
                .slice(0, 5)
                .map((d) => {
                  const o = db.orders.find((x) => x.id === d.orderId)
                  return (
                    <div key={d.id} className="cursor-pointer p-4 transition hover:bg-slate-50" onClick={() => go('orders', { tab: 'dispatch' })}>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-[12px] font-semibold text-orange-600">{d.orderId}</span>
                        <Badge tone="sage" dot>{d.qty} pcs</Badge>
                      </div>
                      <div className="mt-1 truncate text-[12.5px] text-slate-900">
                        <span className="font-mono font-semibold">{o?.modelNo || '—'}</span>
                        <span className="text-slate-500"> · {o?.item || ''}</span>
                      </div>
                      <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500">
                        <span>{d.by || '—'}</span>
                        <span>{fmtDateTime(d.date)}</span>
                      </div>
                    </div>
                  )
                })}
            </div>
            <div className="table-wrapper hidden border-t border-slate-200 sm:block" tabIndex={0} role="region" aria-label="Latest dispatch records">
              <table className="tbl min-w-[640px]">
                <thead>
                  <tr>
                    <th scope="col">Date</th>
                    <th scope="col">Order</th>
                    <th scope="col">Model</th>
                    <th scope="col">Qty</th>
                    <th scope="col">Recorded by</th>
                  </tr>
                </thead>
                <tbody>
                  {[...db.dispatches]
                    .sort((a, b) => b.date.localeCompare(a.date))
                    .slice(0, 5)
                    .map((d) => {
                      const o = db.orders.find((x) => x.id === d.orderId)
                      return (
                        <tr key={d.id} className="cursor-pointer" onClick={() => go('orders', { tab: 'dispatch' })}>
                          <td className="whitespace-nowrap text-[12.5px] text-slate-600">{fmtDateTime(d.date)}</td>
                          <td className="font-mono text-[12px] font-semibold text-orange-600">{d.orderId}</td>
                          <td>
                            <span className="font-mono text-[12px] font-semibold text-slate-900">{o?.modelNo || '—'}</span>
                            <span className="text-slate-500"> · {o?.item || ''}</span>
                          </td>
                          <td>
                            <Badge tone="sage" dot>
                              {d.qty} pcs
                            </Badge>
                          </td>
                          <td className="font-medium text-slate-700">{d.by || '—'}</td>
                        </tr>
                      )
                    })}
                </tbody>
              </table>
            </div>
          </>
        ) : (
          <p className="border-t border-slate-200 px-6 py-8 text-center text-[13px] text-slate-500">No dispatches recorded yet.</p>
        )}
      </section>

      <section className="mb-7 grid gap-5 xl:grid-cols-[1.5fr_1fr]">
        <div className="panel flex flex-col justify-between overflow-hidden">
          <div>
            <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-4 pt-5 sm:px-6">
              <div className="flex items-center gap-3">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl border border-orange-200 bg-orange-50 text-orange-600">
                  <PackageCheck size={17} />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="font-display text-[19px] text-slate-900">Pending Material Approvals</h2>
                    <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-orange-100 px-2 font-mono text-[11px] font-bold text-orange-700 tabular-nums">
                      {stats.pending.length}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[12px] text-slate-500">Requests awaiting owner review</p>
                </div>
              </div>
              <button type="button" onClick={() => go('allocations')} className="flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12px] font-semibold text-slate-600 transition hover:bg-slate-100 hover:text-slate-900">
                View all <ChevronRight size={14} />
              </button>
            </div>

            {stats.pending.length ? (
              <>
                <div className="divide-y divide-slate-200 border-t border-slate-200 sm:hidden">
                  {stats.pending.slice(0, 5).map((r) => {
                    const mine = r.requestedBy === currentUser?.id
                    const requester = db.users.find((u) => u.id === r.requestedBy)
                    return (
                      <div key={r.id} className="p-4">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-mono text-[11.5px] font-semibold text-orange-600">
                              {r.id}{r.modelNo ? ` · ${r.modelNo}` : ''}
                            </div>
                            <div className="mt-0.5 text-[13px] font-medium text-slate-900">{r.material}</div>
                          </div>
                          <span className="shrink-0 font-mono text-[12px] font-semibold text-slate-700 tabular-nums">{r.qty}</span>
                        </div>
                        <div className="mt-2.5 flex items-center justify-between gap-2">
                          <div className="flex min-w-0 items-center gap-2">
                            <span className={avatarCls(requester?.tint)}>{requester?.initials || '—'}</span>
                            <span className="truncate text-[12px] text-slate-600">{r.requestedByName}</span>
                          </div>
                          {mine ? (
                            <span className="text-[11px] font-medium text-slate-500">Your request</span>
                          ) : isOwner ? (
                            <div className="flex shrink-0 gap-1.5">
                              <button
                                type="button"
                                aria-label={`Approve ${r.id}`}
                                onClick={() => decideAllocation(r.id, 'approve')}
                                className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-700"
                              >
                                <Check size={14} />
                              </button>
                              <button
                                type="button"
                                aria-label={`Reject ${r.id}`}
                                onClick={() => decideAllocation(r.id, 'reject')}
                                className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500"
                              >
                                <X size={14} />
                              </button>
                            </div>
                          ) : (
                            <span className="text-[11px] font-medium text-slate-500">Owner to decide</span>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
                <div className="table-wrapper hidden border-t border-slate-200 sm:block" tabIndex={0} role="region" aria-label="Pending allocation requests">
                  <table className="tbl min-w-[520px]">
                    <thead>
                      <tr>
                        <th scope="col">Request &amp; material</th>
                        <th scope="col">Requested by</th>
                        <th scope="col">Qty</th>
                        <th scope="col" className="!text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {stats.pending.slice(0, 5).map((r) => {
                        const mine = r.requestedBy === currentUser?.id
                        const requester = db.users.find((u) => u.id === r.requestedBy)
                        return (
                          <tr key={r.id}>
                            <td>
                              <div className="font-mono text-[11.5px] font-semibold text-orange-600">
                                {r.id}
                                {r.modelNo ? ` · ${r.modelNo}` : ''}
                              </div>
                              <div className="mt-0.5 text-[12.5px] font-medium text-slate-900">{r.material}</div>
                            </td>
                            <td>
                              <div className="flex items-center gap-2.5">
                                <span className={avatarCls(requester?.tint)}>{requester?.initials || '—'}</span>
                                <span>
                                  <span className="block whitespace-nowrap text-[12.5px] font-semibold text-slate-900">{r.requestedByName}</span>
                                  <span className="block whitespace-nowrap text-[11px] text-slate-500">{fmtDateTime(r.createdAt)}</span>
                                </span>
                              </div>
                            </td>
                            <td className="font-mono text-[12px] font-medium tabular-nums">{r.qty}</td>
                            <td>
                              {mine ? (
                                <span className="block text-right text-[11.5px] font-medium text-slate-500">Your request</span>
                              ) : isOwner ? (
                                <div className="flex justify-end gap-1.5">
                                  <button
                                    type="button"
                                    aria-label={`Approve ${r.id}`}
                                    title="Approve request"
                                    onClick={() => decideAllocation(r.id, 'approve')}
                                    className="flex h-8 w-8 items-center justify-center rounded-lg border border-emerald-200 bg-emerald-50 text-emerald-700 transition hover:bg-emerald-600 hover:text-white"
                                  >
                                    <Check size={14} />
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={`Reject ${r.id}`}
                                    title="Reject request"
                                    onClick={() => decideAllocation(r.id, 'reject')}
                                    className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 bg-white text-slate-500 transition hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700"
                                  >
                                    <X size={14} />
                                  </button>
                                </div>
                              ) : (
                                <span className="block text-right text-[11.5px] font-medium text-slate-500">Owner to decide</span>
                              )}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <p className="border-t border-slate-200 px-6 py-12 text-center text-[13px] text-slate-500">All caught up — no pending requests right now.</p>
            )}
          </div>

          <div className="flex items-center gap-2 border-t border-slate-200 bg-slate-50 px-6 py-3 text-[11.5px] text-slate-600">
            <span className="h-2 w-2 rounded-full bg-orange-500" aria-hidden="true" />
            Employees cannot approve their own requests; only the owner decides.
          </div>
        </div>

        <div className="panel flex flex-col justify-between p-5 sm:p-6">
          <div>
            <div className="mb-5">
              <h2 className="font-display text-[19px] text-slate-900">Latest activity</h2>
              <p className="mt-0.5 text-[12px] text-slate-500">Recent workspace actions, logged automatically.</p>
            </div>
            <div>
              {db.activity.slice(0, 5).map((a, i, arr) => (
                <div key={a.id} className="relative flex gap-3.5 pb-5 last:pb-0">
                  <div className="relative flex shrink-0 flex-col items-center">
                    <div className="activity-icon-sage flex h-8 w-8 items-center justify-center rounded-xl">
                      <Activity size={14} />
                    </div>
                    {i < arr.length - 1 && <span className="absolute top-9 h-[calc(100%-22px)] w-px bg-slate-200" aria-hidden="true" />}
                  </div>
                  <div className="min-w-0 flex-1 pt-0.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <p className="truncate text-[12.5px] font-semibold text-slate-900">{a.action}</p>
                      <time className="whitespace-nowrap font-mono text-[10.5px] text-slate-500">{fmtDateTime(a.at)}</time>
                    </div>
                    <p className="mt-0.5 truncate text-[11.5px] text-slate-500">
                      {a.userName} · {a.detail}
                    </p>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <button type="button" onClick={() => go('reports')} className={`${btnGhost} mt-5 w-full justify-center`}>
            Open reports &amp; logs <ChevronRight size={14} />
          </button>
        </div>
      </section>

      <section>
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="flex items-center gap-2.5">
              <h2 className="font-display text-[22px] text-slate-900">Fresh from the workroom</h2>
              <Badge tone="clay">Just added</Badge>
            </div>
            <p className="mt-1 text-[12.5px] text-slate-500">The newest pieces in your growing collection.</p>
          </div>
          <button type="button" onClick={() => go('catalogue')} className="flex h-8 items-center gap-1 rounded-lg px-2.5 text-[12px] font-semibold text-orange-600 transition hover:bg-orange-50">
            Browse all <ChevronRight size={14} />
          </button>
        </div>
        <div className="grid grid-cols-2 gap-3.5 xl:grid-cols-4 xl:gap-4">
          {fresh.map((m) => (
            <article
              key={m.id}
              tabIndex={0}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  go('model-detail', { modelNo: m.modelNo })
                }
              }}
              className="product-card group cursor-pointer"
              onClick={() => go('model-detail', { modelNo: m.modelNo })}
            >
              <div className="relative flex aspect-[4/4.2] items-center justify-center overflow-hidden bg-slate-50 p-2">
                <img src={m.photos[0]} alt={m.name} loading="lazy" className="h-full w-full rounded-lg object-contain transition duration-500 group-hover:scale-[1.03]" />
                <div className="absolute left-3 top-3 rounded-lg bg-white/95 px-2.5 py-1 font-mono text-[10.5px] font-semibold text-slate-900 shadow-sm backdrop-blur-sm">
                  {m.modelNo}
                </div>
              </div>
              <div className="px-4 pb-4 pt-3.5">
                <h3 className="truncate text-[13.5px] font-semibold text-slate-900">{m.name}</h3>
                <div className="mt-1.5 flex items-center justify-between gap-2 text-[11.5px]">
                  <span className="truncate text-slate-500">{m.category}</span>
                  <span className="whitespace-nowrap font-medium text-slate-600">
                    {m.photoCount ?? m.photos.length} photo{(m.photoCount ?? m.photos.length) === 1 ? '' : 's'}
                  </span>
                </div>
              </div>
            </article>
          ))}
        </div>
      </section>
    </>
  )
}
