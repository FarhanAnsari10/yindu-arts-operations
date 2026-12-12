import { useMemo } from 'react'
import { Activity, ArrowRight, Check, ChevronRight, Grid2X2, ImagePlus, LayoutDashboard, PackageCheck, Plus, QrCode, Shirt, Sparkles, Truck, X } from 'lucide-react'
import { dispatchedQty, fmtDateTime, orderStatus, useStore } from '../lib/store.jsx'
import { Badge, PageHeader, StatCard, avatarCls, statusTone } from '../components/ui.jsx'

export default function Dashboard({ go }) {
  const { db, currentUser, decideAllocation, isOwner } = useStore()

  const stats = useMemo(() => {
    const photos = db.models.reduce((s, m) => s + (m.photos?.length || 0), 0)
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
    return [...map.entries()].sort().slice(-6).map(([k, v]) => ({ label: new Date(`${k}-02T00:00:00`).toLocaleDateString('en-IN', { month: 'short' }).toUpperCase(), value: v }))
  }, [db.models])
  const maxMonth = Math.max(1, ...months.map((m) => m.value))

  const pendingMine = stats.pending.filter((a) => a.requestedBy !== currentUser?.id)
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
      { label: 'AI Visual Similarity Search', sub: 'Find designs from a photo', icon: Sparkles, go: 'similarity' },
      { label: 'Add New Model', sub: 'Register a design + QR', icon: Plus, go: 'add-model' },
      { label: 'Scan Rack QR', sub: 'Open a model from its label', icon: QrCode, go: 'qr-scan' },
    ]
    return (
      <>
        <PageHeader
          eyebrow="Employee Dashboard · Staff Workspace"
          title={<>{greeting}, {currentUser.name.split(' ')[0]}<span className="text-clay">.</span></>}
          sub="Your accessible models, your allocation requests and workshop shortcuts. Approvals are decided by the owner."
        />
        <section className="mb-7 grid grid-cols-2 gap-3 xl:grid-cols-4 xl:gap-4" aria-label="Quick actions">
          {quick.map((q) => (
            <button key={q.label} onClick={() => go(q.go)} className="panel group p-4 text-left transition hover:-translate-y-0.5 hover:shadow-soft">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#fbefe5] text-clay"><q.icon size={16} /></span>
              <span className="mt-3 block text-[12px] font-semibold leading-snug">{q.label}</span>
              <span className="mt-0.5 block text-[10px] text-muted">{q.sub}</span>
            </button>
          ))}
        </section>
        <section className="mb-7 grid grid-cols-2 gap-3 xl:grid-cols-4 xl:gap-4" aria-label="My metrics">
          <StatCard label="Accessible Models" value={db.models.length} hint="Catalogue you can search & open" icon={Grid2X2} accent="clay" index={1} />
          <StatCard label="My Pending Requests" value={mine.filter((a) => a.status === 'Pending').length} hint="Waiting on owner" icon={Activity} accent="gold" index={2} />
          <StatCard label="Approved This Week" value={approvedWeek} hint="Your requests cleared in 7 days" icon={Check} accent="sage" index={3} />
          <StatCard label="My Dispatches" value={myDispatches.length} hint={`${myDispatches.reduce((s, d) => s + Number(d.qty || 0), 0)} pcs recorded by you`} icon={Truck} accent="blue" index={4} />
        </section>
        <div className="grid items-start gap-4 xl:grid-cols-[1.5fr_1fr]">
          <section className="panel overflow-hidden">
            <div className="flex items-center justify-between px-5 pb-3 pt-5 sm:px-6">
              <div><h2 className="font-display text-[18px]">My Material Allocation Requests</h2><p className="mt-0.5 text-[10px] text-muted">Full history with timestamps lives in Allocations.</p></div>
              <button className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-[10px] font-semibold text-muted hover:bg-paper" onClick={() => go('allocations')}>Open <ChevronRight size={13} /></button>
            </div>
            {mine.length ? (
              <div className="overflow-x-auto border-t border-line/70"><table className="tbl min-w-[520px]"><thead><tr><th>Request</th><th>Material</th><th>Qty</th><th>Submitted</th><th>Status</th></tr></thead>
                <tbody>{mine.slice(0, 6).map((a) => <tr key={a.id}><td className="font-mono text-[10px] font-semibold text-clay">{a.id}</td><td>{a.material}</td><td className="font-mono text-[10px]">{a.qty}</td><td className="whitespace-nowrap text-[10px] text-muted">{fmtDateTime(a.createdAt)}</td><td><Badge tone={statusTone(a.status)}>{a.status}</Badge></td></tr>)}</tbody></table></div>
            ) : <p className="border-t border-line/70 px-6 py-8 text-center text-[11px] text-muted">No requests yet — use “Request Material Allocation” above.</p>}
          </section>
          <section className="panel p-5 sm:p-6">
            <h2 className="font-display text-[18px]">My recent activity</h2>
            <div className="mt-4 space-y-3">
              {db.activity.filter((a) => a.userName === currentUser.name).slice(0, 5).map((a) => (
                <div key={a.id} className="flex items-start gap-2.5"><span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg bg-[#edf1e9] text-sage"><Activity size={12} /></span><div className="min-w-0"><p className="truncate text-[11px] font-semibold">{a.action}</p><p className="truncate text-[10px] text-muted">{a.detail} · {fmtDateTime(a.at)}</p></div></div>
              ))}
              {!db.activity.some((a) => a.userName === currentUser.name) && <p className="text-[11px] text-muted">Your actions (logins, uploads, requests, scans) will appear here.</p>}
            </div>
          </section>
        </div>
        <section className="mt-7">
          <div className="mb-3 flex items-center justify-between"><h2 className="font-display text-[19px]">Recently added models</h2><button className="flex h-8 items-center gap-1 rounded-lg px-2 text-[10px] font-semibold text-clay hover:bg-[#f6eae3]" onClick={() => go('catalogue')}>Browse all <ChevronRight size={13} /></button></div>
          <div className="grid grid-cols-2 gap-3 xl:grid-cols-4 xl:gap-4">
            {fresh.map((m) => (
              <article key={m.id} className="product-card group cursor-pointer" onClick={() => go('model-detail', { modelNo: m.modelNo })}>
                <div className="relative aspect-[1.48] overflow-hidden bg-[#efe9e0]"><img src={m.photos[0]} alt={m.name} loading="lazy" className="h-full w-full object-cover transition group-hover:scale-[1.055]" /><div className="absolute left-3 top-3 rounded-md bg-[#fbf8f2]/90 px-2 py-1 font-mono text-[9px] text-[#60574e]">{m.modelNo}</div></div>
                <div className="px-3.5 pb-3.5 pt-3"><h3 className="truncate text-[11px] font-semibold">{m.name}</h3><div className="mt-1 truncate text-[9px] text-muted">{m.category} · {m.photos.length} photos</div></div>
              </article>
            ))}
          </div>
        </section>
      </>
    )
  }

  return (
    <>
      <PageHeader
        eyebrow={new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
        title={<>{greeting}, {currentUser?.name.split(' ')[0]}<span className="text-clay">.</span></>}
        sub="Live view across your model catalogue, orders, dispatches and allocation approvals."
        actions={currentUser?.role === 'employee'
          ? <button className="flex h-10 items-center gap-2 rounded-xl bg-ink px-4 text-[11px] font-semibold text-white shadow-sm transition hover:bg-clay" onClick={() => go('allocations')}><PackageCheck size={14} /> Request Material</button>
          : <><button className="hidden h-10 items-center gap-2 rounded-xl border border-line bg-white/70 px-3.5 text-[11px] font-medium text-[#655d56] transition hover:bg-white sm:flex" onClick={() => go('add-model')}><Plus size={14} /> Upload Photographs</button><button className="hidden h-10 items-center gap-2 rounded-xl border border-line bg-white/70 px-3.5 text-[11px] font-medium text-[#655d56] transition hover:bg-white sm:flex" onClick={() => go('excel')}><Sparkles size={14} /> Import Workbook</button><button className="flex h-10 items-center gap-2 rounded-xl bg-ink px-4 text-[11px] font-semibold text-white shadow-sm transition hover:bg-clay" onClick={() => go('catalogue')}><Sparkles size={14} /> Open model library</button></>}
      />

      <section className="mb-7 grid grid-cols-2 gap-3 xl:grid-cols-4 xl:gap-4" aria-label="Key metrics">
        <StatCard label="Total Models" value={db.models.length.toLocaleString('en-IN')} hint="Registered catalogue models" icon={Grid2X2} accent="clay" index={1} />
        <StatCard label="Total Photographs" value={stats.photos.toLocaleString('en-IN')} hint={`Capacity ${db.settings.photoCapacity.toLocaleString('en-IN')} photos`} icon={ImagePlus} accent="sage" index={2} />
        <StatCard label="Total Orders" value={db.orders.length} hint={`${stats.active} still active · ${stats.dispatchedTotal} pcs dispatched`} icon={Shirt} accent="blue" index={3} />
        <StatCard label="Pending Requests" value={stats.pending.length} hint={isOwner ? 'Material approvals waiting' : 'Allocation requests pending'} icon={Activity} accent="gold" index={4} />
      </section>

      <section className="mb-7 grid gap-4 xl:grid-cols-[1.65fr_1fr]">
        <div className="panel p-5 sm:p-6">
          <div className="mb-1 flex items-start justify-between">
            <div>
              <h2 className="font-display text-[20px]">Models registered</h2>
              <p className="mt-1 text-[11px] text-muted">By month, from catalogue created dates.</p>
            </div>
            <Badge tone="sage">Live data</Badge>
          </div>
          {months.length ? (
            <div className="mt-6 flex h-[170px] items-end gap-3 sm:gap-5" role="img" aria-label="Bar chart of models registered by month">
              {months.map((m) => (
                <div key={m.label} className="flex flex-1 flex-col items-center gap-2">
                  <span className="font-mono text-[10px] text-[#9b9188]">{m.value}</span>
                  <div className="flex w-full max-w-[52px] items-end rounded-t-lg bg-gradient-to-t from-clay/85 to-clay/45 transition-all" style={{ height: `${Math.max(8, (m.value / maxMonth) * 118)}px` }} />
                  <span className="font-mono text-[9px] text-[#a49b92]">{m.label}</span>
                </div>
              ))}
            </div>
          ) : <p className="py-10 text-center text-[12px] text-muted">No models yet — register your first model in the Model Library.</p>}
          <div className="mt-4 border-t border-line/70 pt-3 text-[10px] text-muted">
            {db.orders.filter((o) => orderStatus(o, db.dispatches) === 'Completed').length} order(s) completed · {db.orders.length} total · {db.allocations.filter((a) => a.status === 'Approved').length} allocations approved
          </div>
        </div>

        <div className="dark-card relative flex min-h-[264px] flex-col justify-between overflow-hidden rounded-2xl p-6 text-white">
          <div className="absolute -right-9 -top-14 h-48 w-48 rounded-full border-white/[0.07]" />
          <div className="absolute -bottom-16 right-16 h-40 w-40 rounded-full bg-[#c96b43]/20 blur-3xl" />
          <div className="relative">
            <div className="mb-6 flex items-center justify-between">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/10 text-[#e4a17e]"><Sparkles size={17} /></span>
              <span className="font-mono text-[9px] tracking-wider text-white/45">AI / SEARCH</span>
            </div>
            <div className="font-display text-[24px] leading-[1.25]">Find a design<br /><span className="italic text-[#e4a17e]">from a photo.</span></div>
            <p className="mt-3 max-w-[270px] text-[11px] leading-relaxed text-white/55">The inbuilt CLIP engine embeds each photograph once and ranks the catalogue by visual similarity — no paid API.</p>
          </div>
          <button onClick={() => go('similarity')} className="relative mt-5 flex w-fit items-center gap-2 text-[10px] font-semibold text-white/80 transition hover:text-white">Try image search <ArrowRight size={13} /></button>
        </div>
      </section>

      <section className="panel mb-7 overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-3 pt-5 sm:px-6">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#edf2e9] text-sage"><Truck size={16} /></span>
            <div><h2 className="font-display text-[18px]">Dispatch Records</h2><p className="mt-0.5 text-[10px] text-muted">Latest material dispatches across orders</p></div>
          </div>
          <div className="flex gap-1.5">
            <button className="flex h-8 items-center gap-1 rounded-lg px-2.5 text-[10px] font-semibold text-clay hover:bg-[#f6eae3]" onClick={() => go('dispatch')}>Dispatch register <ChevronRight size={13} /></button>
            <button className="flex h-8 items-center gap-1 rounded-lg px-2.5 text-[10px] font-semibold text-clay hover:bg-[#f6eae3]" onClick={() => go('calendar')}>Calendar <ChevronRight size={13} /></button>
          </div>
        </div>
        {db.dispatches.length ? (
          <div className="overflow-x-auto border-t border-line/70">
            <table className="tbl min-w-[640px]"><thead><tr><th>Date</th><th>Order</th><th>Model</th><th>Qty</th><th>Recorded by</th></tr></thead>
              <tbody>{[...db.dispatches].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 5).map((d) => { const o = db.orders.find((x) => x.id === d.orderId); return <tr key={d.id}><td className="whitespace-nowrap">{fmtDateTime(d.date)}</td><td className="font-mono text-[10px] font-semibold text-clay">{d.orderId}</td><td><span className="font-mono text-[10px]">{o?.modelNo || '—'}</span> <span className="text-muted">· {o?.item || ''}</span></td><td className="font-mono text-[11px] font-semibold text-sage">{d.qty} pcs</td><td>{d.by || '—'}</td></tr> })}</tbody></table>
          </div>
        ) : <p className="border-t border-line/70 px-6 py-6 text-center text-[11px] text-muted">No dispatches recorded yet.</p>}
      </section>

      <section className="mb-7 grid gap-4 xl:grid-cols-[1.5fr_1fr]">
        <div className="panel overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-4 pt-5 sm:px-6">
            <div className="flex items-center gap-2.5">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#fbefe5] text-clay"><PackageCheck size={16} /></div>
              <div><h2 className="font-display text-[18px]">Waiting for your okay</h2><p className="mt-0.5 text-[10px] text-muted">Material allocation requests</p></div>
              <span className="ml-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-[#fbefe5] px-1.5 font-mono text-[9px] font-medium text-clay">{stats.pending.length}</span>
            </div>
            <button onClick={() => go('allocations')} className="flex items-center gap-1 rounded-lg px-2 py-1.5 text-[10px] font-semibold text-muted transition hover:bg-paper">View all <ChevronRight size={13} /></button>
          </div>
          {stats.pending.length ? (
            <div className="overflow-x-auto">
              <table className="tbl min-w-[520px]">
                <thead><tr><th>Request &amp; material</th><th>Requested by</th><th>Qty</th><th className="!text-right">Action</th></tr></thead>
                <tbody>
                  {stats.pending.slice(0, 5).map((r) => {
                    const mine = r.requestedBy === currentUser?.id
                    const requester = db.users.find((u) => u.id === r.requestedBy)
                    return (
                      <tr key={r.id}>
                        <td><div className="font-mono text-[10px] text-clay">{r.id}{r.modelNo ? ` · ${r.modelNo}` : ''}</div><div className="mt-0.5 text-[10px] text-[#80776e]">{r.material}</div></td>
                        <td><div className="flex items-center gap-2"><span className={avatarCls(requester?.tint)}>{requester?.initials || '—'}</span><span><span className="block whitespace-nowrap text-[10px] font-medium">{r.requestedByName}</span><span className="block whitespace-nowrap text-[9px] text-[#a49b92]">{fmtDateTime(r.createdAt)}</span></span></div></td>
                        <td className="font-mono text-[10px]">{r.qty}</td>
                        <td>
                          {mine
                            ? <span className="block text-right text-[9px] font-medium text-muted">Your request</span>
                            : isOwner
                              ? <div className="flex justify-end gap-1.5"><button aria-label={`Approve ${r.id}`} onClick={() => decideAllocation(r.id, 'approve')} className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#edf2e9] text-sage transition hover:bg-sage hover:text-white"><Check size={13} /></button><button aria-label={`Reject ${r.id}`} onClick={() => decideAllocation(r.id, 'reject')} className="flex h-7 w-7 items-center justify-center rounded-lg text-[#a49b92] transition hover:bg-[#f9e9e4] hover:text-[#ba6245]"><X size={13} /></button></div>
                              : <span className="block text-right text-[9px] font-medium text-muted">Owner to decide</span>}
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          ) : <p className="px-6 py-10 text-center text-xs text-muted">All caught up — nothing needs your attention.</p>}
          <div className="flex items-center gap-2 border-t border-line/70 px-6 py-2.5 text-[9px] text-muted"><span className="h-1.5 w-1.5 rounded-full bg-clay" />Employees cannot approve their own requests; only the owner decides.</div>
        </div>

        <div className="panel p-5 sm:p-6">
          <div className="mb-5"><h2 className="font-display text-[18px]">Latest activity</h2><p className="mt-1 text-[10px] text-muted">Important operations, logged automatically.</p></div>
          <div>
            {db.activity.slice(0, 5).map((a, i, arr) => (
              <div key={a.id} className="relative flex gap-3 pb-5 last:pb-0">
                <div className="relative flex shrink-0 flex-col items-center">
                  <div className="activity-icon activity-icon-sage flex h-8 w-8 items-center justify-center rounded-xl"><Activity size={14} /></div>
                  {i < arr.length - 1 && <span className="absolute top-9 h-[calc(100%-16px)] w-px bg-line" />}
                </div>
                <div className="min-w-0 flex-1 pt-0.5">
                  <div className="flex items-baseline justify-between gap-2"><p className="truncate text-[11px] font-semibold">{a.action}</p><time className="whitespace-nowrap font-mono text-[9px] text-[#a49b92]">{fmtDateTime(a.at)}</time></div>
                  <p className="mt-1 truncate text-[10px] text-muted">{a.userName} · {a.detail}</p>
                </div>
              </div>
            ))}
          </div>
          <button onClick={() => go('reports')} className="mt-5 flex w-full items-center justify-center gap-1 rounded-xl border border-line py-2.5 text-[10px] font-semibold text-[#766e66] transition hover:bg-paper">Open reports &amp; logs <ChevronRight size={13} /></button>
        </div>
      </section>

      <section>
        <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="flex items-center gap-2"><h2 className="font-display text-[21px]">Fresh from the workroom</h2><Badge>Just added</Badge></div>
            <p className="mt-1 text-[11px] text-muted">The newest pieces in your growing collection.</p>
          </div>
          <button onClick={() => go('catalogue')} className="flex h-8 items-center gap-1 rounded-lg px-2 text-[10px] font-semibold text-clay transition hover:bg-[#f6eae3]">Browse all <ChevronRight size={13} /></button>
        </div>
        <div className="grid grid-cols-2 gap-3 xl:grid-cols-4 xl:gap-4">
          {fresh.map((m) => (
            <article key={m.id} className="product-card group cursor-pointer" onClick={() => go('catalogue', { openModelNo: m.modelNo })}>
              <div className="relative aspect-[1.48] overflow-hidden bg-[#efe9e0]">
                <img src={m.photos[0]} alt={m.name} loading="lazy" className="h-full w-full object-cover transition duration-700 group-hover:scale-[1.055]" />
                <div className="absolute left-3 top-3 rounded-md bg-[#fbf8f2]/90 px-2 py-1 font-mono text-[9px] text-[#60574e]">{m.modelNo}</div>
              </div>
              <div className="px-3.5 pb-3.5 pt-3">
                <h3 className="truncate text-[11px] font-semibold">{m.name}</h3>
                <div className="mt-1.5 flex items-center justify-between gap-1"><span className="truncate text-[9px] text-muted">{m.category}</span><span className="whitespace-nowrap text-[9px] text-[#9b9188]">{m.photos.length} photograph{m.photos.length === 1 ? '' : 's'}</span></div>
              </div>
            </article>
          ))}
        </div>
      </section>
    </>
  )
}
