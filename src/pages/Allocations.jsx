import { useMemo, useState } from 'react'
import { Check, Clock, History, PackageCheck, Plus, ShieldAlert, X } from 'lucide-react'
import { fmtDateTime, useStore } from '../lib/store.jsx'
import { Badge, EmptyState, Field, PageHeader, StatCard, btnGhost, btnPrimary, btnSmall, inputCls, avatarCls, statusTone } from '../components/ui.jsx'

const FILTERS = ['All', 'Pending', 'Approved', 'Rejected']

export default function Allocations() {
  const { db, currentUser, submitAllocation, decideAllocation, isOwner } = useStore()
  const [filter, setFilter] = useState('Pending')
  const [mineOnly, setMineOnly] = useState(false)
  const [form, setForm] = useState({ material: '', qty: '', modelNo: '', note: '' })
  const [expanded, setExpanded] = useState({})
  const [deciding, setDeciding] = useState(null)
  const [decisionNote, setDecisionNote] = useState('')

  const visible = useMemo(() => db.allocations.filter((a) =>
    (filter === 'All' || a.status === filter) && (!mineOnly || a.requestedBy === currentUser?.id),
  ), [db.allocations, filter, mineOnly, currentUser])

  const counts = useMemo(() => ({
    pending: db.allocations.filter((a) => a.status === 'Pending').length,
    approved: db.allocations.filter((a) => a.status === 'Approved').length,
    rejected: db.allocations.filter((a) => a.status === 'Rejected').length,
  }), [db.allocations])

  const submit = (e) => {
    e.preventDefault()
    submitAllocation(form)
    setForm({ material: '', qty: '', modelNo: '', note: '' })
  }
  const decide = (id, decision) => { decideAllocation(id, decision, decisionNote); setDeciding(null); setDecisionNote('') }

  return (
    <>
      <PageHeader
        eyebrow="Material Approval Queue"
        title="Material Approvals"
        sub="Employees submit allocation requests; only the owner can approve or reject them — and never their own request. Every decision is timestamped with full history."
      />

      <section className="mb-6 grid grid-cols-2 gap-3 xl:grid-cols-4 xl:gap-4">
        <StatCard label="Pending your decision" value={counts.pending} hint={isOwner ? 'Owner approval queue' : 'Awaiting owner'} icon={Clock} accent="gold" index={1} />
        <StatCard label="Approved" value={counts.approved} hint="Cleared for allocation" icon={Check} accent="sage" index={2} />
        <StatCard label="Rejected" value={counts.rejected} hint="With recorded reasons" icon={X} accent="rose" index={3} />
        <StatCard label="My requests" value={db.allocations.filter((a) => a.requestedBy === currentUser?.id).length} hint={`Submitted by ${currentUser?.name || 'you'}`} icon={PackageCheck} accent="clay" index={4} />
      </section>

      <div className="mb-5 grid gap-4 xl:grid-cols-[1fr_1.8fr]">
        <form onSubmit={submit} className="panel h-fit p-5 sm:p-6">
          <h2 className="font-display text-[18px]">New allocation request</h2>
          <p className="mt-1 text-[11px] text-muted">Goes to the owner as <Badge tone="gold">Pending</Badge>. You will be able to track its history here.</p>
          <div className="mt-4 grid gap-3.5">
            <Field label="Material required *"><input required className={inputCls} value={form.material} onChange={(e) => setForm({ ...form, material: e.target.value })} placeholder="e.g. Antique zari thread" /></Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Quantity *"><input required className={inputCls} value={form.qty} onChange={(e) => setForm({ ...form, qty: e.target.value })} placeholder="24 pcs / 15 m" /></Field>
              <Field label="For model (optional)">
                <input className={inputCls} list="alloc-model-nos" value={form.modelNo} onChange={(e) => setForm({ ...form, modelNo: e.target.value })} placeholder="YN-…" />
                <datalist id="alloc-model-nos">{db.models.map((m) => <option key={m.id} value={m.modelNo}>{m.name}</option>)}</datalist>
              </Field>
            </div>
            <Field label="Note for owner"><textarea className={inputCls} rows={2} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} placeholder="Why is this needed, and by when?" /></Field>
            <button className={`${btnPrimary} justify-center`}><Plus size={14} /> Submit to owner</button>
          </div>
          <p className="mt-3 flex items-start gap-1.5 text-[9px] leading-relaxed text-muted"><ShieldAlert size={12} className="mt-px shrink-0" /> Rule enforced: a requester can never approve or reject their own request, and non-owners have no decision controls.</p>
        </form>

        <section className="panel overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-4 pt-5 sm:px-6">
            <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Filter requests">
              {FILTERS.map((f) => (
                <button key={f} role="tab" aria-selected={filter === f} onClick={() => setFilter(f)} className={`rounded-lg px-3 py-1.5 text-[10px] font-semibold transition ${filter === f ? 'bg-ink text-white' : 'border border-line bg-white/70 text-muted hover:bg-white'}`}>{f}{f !== 'All' && <span className="ml-1 font-mono opacity-60">{counts[f.toLowerCase()]}</span>}</button>
              ))}
            </div>
            <label className="flex items-center gap-2 text-[11px] text-[#655d56]"><input type="checkbox" className="inp-check" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} /> Only mine</label>
          </div>

          {visible.length ? (
            <div className="divide-y divide-line/70 border-t border-line/70">
              {visible.map((a) => {
                const mine = a.requestedBy === currentUser?.id
                const requester = db.users.find((u) => u.id === a.requestedBy)
                const open = expanded[a.id]
                return (
                  <article key={a.id} className="px-5 py-4 transition hover:bg-[#fdfbf8] sm:px-6">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex items-start gap-3">
                        <span className={avatarCls(requester?.tint)}>{requester?.initials || '—'}</span>
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-[10px] font-semibold text-clay">{a.id}</span>
                            <Badge tone={statusTone(a.status)}>{a.status}</Badge>
                            {a.modelNo && <Badge tone="stone">{a.modelNo}</Badge>}
                            {mine && <Badge tone="blue">Your request</Badge>}
                          </div>
                          <div className="mt-1 text-[12px] font-semibold">{a.material} <span className="font-normal text-muted">· {a.qty}</span></div>
                          <div className="mt-0.5 text-[10px] text-muted">{a.requestedByName} · {fmtDateTime(a.createdAt)}{a.note ? ` · “${a.note}”` : ''}</div>
                          {a.status !== 'Pending' && <div className="mt-0.5 text-[10px] text-muted">Decided by {a.decidedByName} · {fmtDateTime(a.decidedAt)}</div>}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button className={btnSmall} onClick={() => setExpanded({ ...expanded, [a.id]: !open })}><History size={12} /> History</button>
                        {a.status === 'Pending' && (mine
                          ? <span className="px-1 text-[9px] font-medium text-muted">Cannot decide own request</span>
                          : isOwner
                            ? deciding === a.id
                              ? <span className="flex items-center gap-1.5"><button className="flex h-8 items-center gap-1 rounded-lg bg-sage px-2.5 text-[10px] font-semibold text-white" onClick={() => decide(a.id, 'approve')}><Check size={12} /> Approve</button><button className="flex h-8 items-center gap-1 rounded-lg bg-[#ba6245] px-2.5 text-[10px] font-semibold text-white" onClick={() => decide(a.id, 'reject')}><X size={12} /> Reject</button><button className={btnSmall} onClick={() => setDeciding(null)}>Back</button></span>
                              : <button className={btnPrimary} style={{ height: 32 }} onClick={() => setDeciding(a.id)}>Review request</button>
                            : <span className="px-1 text-[9px] font-medium text-muted">Owner to decide</span>)}
                      </div>
                    </div>

                    {deciding === a.id && isOwner && !mine && (
                      <div className="mt-3 rounded-xl border border-line bg-[#fbfaf8] p-3">
                        <label className="lbl">Decision note (stored in history — especially useful when rejecting)</label>
                        <textarea className={inputCls} rows={2} value={decisionNote} onChange={(e) => setDecisionNote(e.target.value)} placeholder="e.g. Approved — please collect from Jaipur godown tomorrow." />
                      </div>
                    )}
                    {open && (
                      <ol className="mt-3 space-y-2 border-l-2 border-line pl-4">
                        {a.history.map((h, i) => (
                          <li key={i} className="relative text-[11px]">
                            <span className="absolute -left-[21px] top-1 h-2 w-2 rounded-full bg-clay" />
                            <span className="font-semibold">{h.event}</span> <span className="text-muted">by {h.byName} · {fmtDateTime(h.at)}</span>
                            {h.note && <span className="block text-[#80776e]">“{h.note}”</span>}
                          </li>
                        ))}
                      </ol>
                    )}
                  </article>
                )
              })}
            </div>
          ) : (
            <EmptyState icon={PackageCheck} title="No requests here" sub={filter === 'Pending' ? 'Nothing is waiting for a decision in this view.' : 'Try another status filter, or submit a new request.'} />
          )}
          <div className="border-t border-line/70 px-6 py-2.5 text-[9px] text-muted">Every submission and decision stays in the request’s history with timestamps — also mirrored in Reports → Activity log.</div>
        </section>
      </div>
    </>
  )
}
