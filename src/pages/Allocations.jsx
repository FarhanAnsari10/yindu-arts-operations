import { useMemo, useState } from 'react'
import { Check, Clock, History, PackageCheck, Plus, ShieldAlert, X } from 'lucide-react'
import { fmtDateTime, useStore } from '../lib/store.jsx'
import { Badge, EmptyState, Field, PageHeader, StatCard, avatarCls, btnPrimary, btnSmall, inputCls, statusTone } from '../components/ui.jsx'

const FILTERS = ['All', 'Pending', 'Approved', 'Rejected']

export default function Allocations() {
  const { db, currentUser, submitAllocation, decideAllocation, isOwner } = useStore()
  const [filter, setFilter] = useState('Pending')
  const [mineOnly, setMineOnly] = useState(false)
  const [form, setForm] = useState({ material: '', qty: '', modelNo: '', note: '' })
  const [expanded, setExpanded] = useState({})
  const [deciding, setDeciding] = useState(null)
  const [decisionNote, setDecisionNote] = useState('')

  const visible = useMemo(
    () =>
      db.allocations.filter(
        (a) => (filter === 'All' || a.status === filter) && (!mineOnly || a.requestedBy === currentUser?.id),
      ),
    [db.allocations, filter, mineOnly, currentUser],
  )

  const counts = useMemo(
    () => ({
      pending: db.allocations.filter((a) => a.status === 'Pending').length,
      approved: db.allocations.filter((a) => a.status === 'Approved').length,
      rejected: db.allocations.filter((a) => a.status === 'Rejected').length,
    }),
    [db.allocations],
  )

  const submit = (e) => {
    e.preventDefault()
    submitAllocation(form)
    setForm({ material: '', qty: '', modelNo: '', note: '' })
  }

  const decide = (id, decision) => {
    decideAllocation(id, decision, decisionNote)
    setDeciding(null)
    setDecisionNote('')
  }

  return (
    <>
      <PageHeader
        eyebrow="Material Approval Queue"
        title="Material Approvals"
        sub="Staff submit material requests here; only the owner can approve or reject them. Every decision is recorded with a timestamp."
      />

      <section className="mb-6 grid grid-cols-1 gap-3.5 min-[360px]:grid-cols-2 xl:grid-cols-4 xl:gap-4">
        <StatCard
          label={isOwner ? 'Pending your decision' : 'Pending approval'}
          value={counts.pending}
          hint={isOwner ? 'Ready for review' : 'Waiting on owner'}
          icon={Clock}
          accent="gold"
          index={1}
          onClick={() => setFilter('Pending')}
        />
        <StatCard label="Approved" value={counts.approved} hint="Cleared for allocation" icon={Check} accent="sage" index={2} onClick={() => setFilter('Approved')} />
        <StatCard label="Rejected" value={counts.rejected} hint="With recorded notes" icon={X} accent="rose" index={3} onClick={() => setFilter('Rejected')} />
        <StatCard
          label="My requests"
          value={db.allocations.filter((a) => a.requestedBy === currentUser?.id).length}
          hint={`Submitted by ${currentUser?.name || 'you'}`}
          icon={PackageCheck}
          accent="clay"
          index={4}
        />
      </section>

      <div className="mb-5 grid items-start gap-5 xl:grid-cols-[1fr_1.8fr]">
        <form onSubmit={submit} className="panel p-5 sm:p-6">
          <h2 className="font-display text-[19px] text-slate-900">New allocation request</h2>
          <p className="mt-1 text-[12px] text-slate-500">
            Sent to the owner as <Badge tone="gold" dot>Pending</Badge> with live status updates.
          </p>
          <div className="mt-4 grid gap-3.5">
            <Field label="Material required *">
              <input
                required
                className={inputCls}
                value={form.material}
                onChange={(e) => setForm({ ...form, material: e.target.value })}
                placeholder="e.g. Antique zari thread"
              />
            </Field>
            <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2">
              <Field label="Quantity *">
                <input
                  required
                  className={inputCls}
                  value={form.qty}
                  onChange={(e) => setForm({ ...form, qty: e.target.value })}
                  placeholder="24 pcs / 15 m"
                />
              </Field>
              <Field label="For model (optional)">
                <input
                  className={inputCls}
                  list="alloc-model-nos"
                  value={form.modelNo}
                  onChange={(e) => setForm({ ...form, modelNo: e.target.value })}
                  placeholder="YN-…"
                />
                <datalist id="alloc-model-nos">
                  {db.models.map((m) => (
                    <option key={m.id} value={m.modelNo}>
                      {m.name}
                    </option>
                  ))}
                </datalist>
              </Field>
            </div>
            <Field label="Note for owner">
              <textarea
                className={inputCls}
                rows={3}
                value={form.note}
                onChange={(e) => setForm({ ...form, note: e.target.value })}
                placeholder="Why is this needed, and by when?"
              />
            </Field>
            <button type="submit" className={`${btnPrimary} justify-center`}>
              <Plus size={15} /> Submit Request
            </button>
          </div>
          <p className="mt-3.5 flex items-start gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-[11px] leading-relaxed text-slate-600">
            <ShieldAlert size={14} className="mt-0.5 shrink-0 text-orange-600" aria-hidden="true" />
            <span>A requester can never approve or reject their own request; only the owner decides.</span>
          </p>
        </form>

        <section className="panel overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-4 pt-5 sm:px-6">
            <div className="inline-flex flex-wrap gap-1 rounded-xl bg-slate-100 p-1" role="tablist" aria-label="Filter requests">
              {FILTERS.map((f) => (
                <button
                  key={f}
                  type="button"
                  role="tab"
                  aria-selected={filter === f}
                  onClick={() => setFilter(f)}
                  className={`rounded-lg px-3 py-1.5 text-[11.5px] font-semibold transition ${
                    filter === f
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {f}
                  {f !== 'All' && <span className="ml-1.5 font-mono opacity-70 tabular-nums">{counts[f.toLowerCase()]}</span>}
                </button>
              ))}
            </div>
            <label className="flex cursor-pointer items-center gap-2 text-[12px] font-medium text-slate-600">
              <input type="checkbox" className="inp-check" checked={mineOnly} onChange={(e) => setMineOnly(e.target.checked)} /> Only mine
            </label>
          </div>

          {visible.length ? (
            <div className="divide-y divide-slate-200 border-t border-slate-200">
              {visible.map((a) => {
                const mine = a.requestedBy === currentUser?.id
                const requester = db.users.find((u) => u.id === a.requestedBy)
                const open = expanded[a.id]
                return (
                  <article key={a.id} className="px-5 py-4 transition hover:bg-slate-50/70 sm:px-6">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex min-w-0 flex-1 items-start gap-3">
                        <span className={avatarCls(requester?.tint)}>{requester?.initials || '—'}</span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-[11.5px] font-bold text-orange-600">{a.id}</span>
                            <Badge tone={statusTone(a.status)} dot>
                              {a.status}
                            </Badge>
                            {a.modelNo && <Badge tone="stone">{a.modelNo}</Badge>}
                            {mine && <Badge tone="blue">Your request</Badge>}
                          </div>
                          <div className="mt-1.5 break-words text-[14px] font-semibold text-slate-900">
                            {a.material} <span className="font-medium text-slate-500">· {a.qty}</span>
                          </div>
                          <div className="mt-0.5 break-words text-[11.5px] text-slate-500">
                            {a.requestedByName} · {fmtDateTime(a.createdAt)}
                            {a.note ? ` · “${a.note}”` : ''}
                          </div>
                          {a.status !== 'Pending' && (
                            <div className="mt-1 text-[11.5px] font-medium text-slate-600">
                              Decided by {a.decidedByName} · {fmtDateTime(a.decidedAt)}
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          className={btnSmall}
                          aria-expanded={!!open}
                          onClick={() => setExpanded({ ...expanded, [a.id]: !open })}
                        >
                          <History size={12} /> History
                        </button>
                        {a.status === 'Pending' &&
                          (mine ? (
                            <span className="px-1.5 text-[11.5px] font-medium text-slate-500">Cannot decide own request</span>
                          ) : isOwner ? (
                            deciding === a.id ? (
                              <span className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  className="inline-flex h-8 items-center gap-1 rounded-lg bg-emerald-600 px-3 text-[11.5px] font-semibold text-white transition hover:bg-emerald-700"
                                  onClick={() => decide(a.id, 'approve')}
                                >
                                  <Check size={13} /> Approve
                                </button>
                                <button
                                  type="button"
                                  className="inline-flex h-8 items-center gap-1 rounded-lg bg-rose-600 px-3 text-[11.5px] font-semibold text-white transition hover:bg-rose-700"
                                  onClick={() => decide(a.id, 'reject')}
                                >
                                  <X size={13} /> Reject
                                </button>
                                <button type="button" className={btnSmall} onClick={() => setDeciding(null)}>
                                  Cancel
                                </button>
                              </span>
                            ) : (
                              <button type="button" className={btnPrimary} style={{ height: 32 }} onClick={() => setDeciding(a.id)}>
                                Review request
                              </button>
                            )
                          ) : (
                            <span className="px-1.5 text-[11.5px] font-medium text-slate-500">Owner to decide</span>
                          ))}
                      </div>
                    </div>

                    {deciding === a.id && isOwner && !mine && (
                      <div className="mt-3.5 rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                        <label className="lbl">Decision note (optional — stored in request history)</label>
                        <textarea
                          autoFocus
                          className={inputCls}
                          rows={2}
                          value={decisionNote}
                          onChange={(e) => setDecisionNote(e.target.value)}
                          placeholder="e.g. Approved — please collect from Jaipur godown tomorrow."
                        />
                      </div>
                    )}

                    {open && (
                      <ol className="mt-3.5 space-y-2.5 border-l-2 border-slate-200 pl-4">
                        {a.history.map((h, i) => (
                          <li key={i} className="relative text-[12px]">
                            <span className="absolute -left-[21px] top-1.5 h-2 w-2 rounded-full bg-orange-500" />
                            <span className="font-semibold text-slate-900">{h.event}</span>{' '}
                            <span className="text-slate-500">
                              by {h.byName} · {fmtDateTime(h.at)}
                            </span>
                            {h.note && <span className="mt-0.5 block text-slate-600">“{h.note}”</span>}
                          </li>
                        ))}
                      </ol>
                    )}
                  </article>
                )
              })}
            </div>
          ) : (
            <EmptyState
              icon={PackageCheck}
              title="No requests here"
              sub={filter === 'Pending' ? 'Nothing is waiting for a decision in this view.' : 'Try another status filter, or submit a new request.'}
            />
          )}
          <div className="border-t border-slate-200 bg-slate-50 px-6 py-3 text-[11px] text-slate-500">
            Every submission and decision stays in the request’s history with timestamps — also mirrored in Reports → Activity log.
          </div>
        </section>
      </div>
    </>
  )
}
