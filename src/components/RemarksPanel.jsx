import { useCallback, useEffect, useState } from 'react'
import { Check, History, Loader2, MessageSquareText, Pencil, Plus, Send, Trash2, X } from 'lucide-react'
import { apiCreateRemark, apiDeleteRemark, apiFetchRemarks, apiUpdateRemark } from '../lib/api.js'
import { fmtDateTime, useStore } from '../lib/store.jsx'
import { Badge, Modal, btnGhost, btnPrimary, btnSmall, inputCls } from './ui.jsx'

const TYPE_OPTIONS = [
  { value: 'general', label: 'General Note', tone: 'stone' },
  { value: 'update', label: 'Update', tone: 'blue' },
  { value: 'sample_sending', label: 'Sample Sending', tone: 'gold' },
  { value: 'sample_returning', label: 'Sample Returning', tone: 'sage' },
  { value: 'follow_up', label: 'Follow-Up', tone: 'clay' },
  { value: 'dispatch', label: 'Dispatch / Sent PCS', tone: 'clay' },
  { value: 'approval', label: 'Approval', tone: 'sage' },
  { value: 'rejection', label: 'Rejection', tone: 'rose' },
]

function toneForType(t) {
  return TYPE_OPTIONS.find((x) => x.value === t)?.tone || 'stone'
}

function labelForType(t) {
  return TYPE_OPTIONS.find((x) => x.value === t)?.label || String(t || 'General').replace(/_/g, ' ')
}

export function RemarksPanel({
  entityType,
  entityId,
  entityLabel = '',
  defaultType = 'general',
  allowedTypes = null,
  title = 'Remarks History',
  compact = false,
  onCountChange,
}) {
  const { backend, showToast } = useStore()
  const isOnline = backend?.status === 'online'
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(false)
  const [text, setText] = useState('')
  const [remarkType, setRemarkType] = useState(defaultType)
  const [submitting, setSubmitting] = useState(false)
  const [editingId, setEditingId] = useState(null)
  const [editText, setEditText] = useState('')
  const [expandedHistId, setExpandedHistId] = useState(null)

  const load = useCallback(async () => {
    if (!isOnline || !entityType || entityId == null || entityId === '') return
    setLoading(true)
    try {
      const res = await apiFetchRemarks({ entityType, entityId: String(entityId), limit: 200 })
      const list = res.items || []
      setItems(list)
      onCountChange?.(list.length)
    } catch {
      /* ignore transient */
    } finally {
      setLoading(false)
    }
  }, [isOnline, entityType, entityId, onCountChange])

  useEffect(() => {
    load()
  }, [load])

  const submitNew = async (e) => {
    e.preventDefault()
    if (!text.trim() || !isOnline || submitting) return
    setSubmitting(true)
    try {
      const res = await apiCreateRemark({
        entity_type: entityType,
        entity_id: String(entityId),
        entity_label: entityLabel,
        remark_type: remarkType,
        text: text.trim(),
      })
      if (res?.remark) {
        setItems((prev) => {
          const next = [res.remark, ...prev]
          onCountChange?.(next.length)
          return next
        })
      }
      setText('')
      showToast('Remark saved to history')
    } catch (err) {
      showToast(err?.message || 'Could not save remark.')
    } finally {
      setSubmitting(false)
    }
  }

  const saveEdit = async (id) => {
    if (!editText.trim()) return
    try {
      const res = await apiUpdateRemark(id, { text: editText.trim() })
      if (res?.remark) {
        setItems((prev) => prev.map((it) => (it.id === id ? res.remark : it)))
      }
      setEditingId(null)
      setEditText('')
      showToast('Remark updated (previous version preserved)')
    } catch (err) {
      showToast(err?.message || 'Could not update remark.')
    }
  }

  const remove = async (id) => {
    try {
      await apiDeleteRemark(id)
      setItems((prev) => {
        const next = prev.filter((it) => it.id !== id)
        onCountChange?.(next.length)
        return next
      })
      showToast('Remark moved to Recycle Bin')
    } catch (err) {
      showToast(err?.message || 'Could not remove remark.')
    }
  }

  const typeOpts = allowedTypes ? TYPE_OPTIONS.filter((o) => allowedTypes.includes(o.value)) : TYPE_OPTIONS

  if (!isOnline || entityId == null || entityId === '') {
    return (
      <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-3 py-2.5 text-[12px] text-slate-500">
        Save the record first to view and add historical remarks.
      </div>
    )
  }

  return (
    <div className={compact ? 'space-y-3' : 'rounded-2xl border border-slate-200 bg-slate-50/70 p-4 space-y-3'}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[12px] font-bold uppercase tracking-wider text-slate-700">
          <MessageSquareText size={13} className="text-orange-600" />
          {title} ({items.length})
        </span>
        {loading && <Loader2 size={13} className="animate-spin text-orange-600" />}
      </div>

      <form onSubmit={submitNew} className="space-y-2">
        <textarea
          rows={2}
          className={`${inputCls} !bg-white !text-[12.5px]`}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Add a new remark note (previous remarks are always preserved)…"
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          <select
            className="inp !h-8 !w-auto !bg-white !text-[11.5px]"
            value={remarkType}
            onChange={(e) => setRemarkType(e.target.value)}
            aria-label="Remark category"
          >
            {typeOpts.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
          <button type="submit" disabled={submitting || !text.trim()} className={btnPrimary} style={{ height: 32 }}>
            {submitting ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}
            Add Remark
          </button>
        </div>
      </form>

      {items.length ? (
        <ol className="max-h-72 space-y-2 overflow-y-auto pr-1">
          {items.map((r) => {
            const isEditing = editingId === r.id
            const showHist = expandedHistId === r.id
            return (
              <li key={r.id} className="rounded-xl border border-slate-200 bg-white p-3 text-[12px] shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Badge tone={toneForType(r.remark_type)}>{labelForType(r.remark_type)}</Badge>
                    <span className="font-semibold text-slate-900">{r.created_by_name || 'Employee'}</span>
                    <span className="font-mono text-[10.5px] text-slate-500">{fmtDateTime(r.created_at)}</span>
                    {r.edited && <Badge tone="stone">edited</Badge>}
                  </div>
                  {!isEditing && (
                    <div className="flex items-center gap-1">
                      {r.edited && (
                        <button
                          type="button"
                          onClick={() => setExpandedHistId(showHist ? null : r.id)}
                          className="inline-flex h-7 items-center gap-1 rounded-lg px-2 text-[10.5px] font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-800"
                          title="View previous versions"
                        >
                          <History size={11} /> Versions ({r.edit_history.length})
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(r.id)
                          setEditText(r.text)
                        }}
                        className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                        title="Edit remark (previous version preserved)"
                      >
                        <Pencil size={12} />
                      </button>
                      <button
                        type="button"
                        onClick={() => remove(r.id)}
                        className="flex h-7 w-7 items-center justify-center rounded-lg text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                        title="Move remark to Recycle Bin"
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  )}
                </div>

                {isEditing ? (
                  <div className="mt-2 space-y-2">
                    <textarea
                      rows={2}
                      autoFocus
                      className={`${inputCls} !text-[12px]`}
                      value={editText}
                      onChange={(e) => setEditText(e.target.value)}
                    />
                    <div className="flex justify-end gap-1.5">
                      <button type="button" className={btnSmall} onClick={() => setEditingId(null)}>
                        <X size={12} /> Cancel
                      </button>
                      <button type="button" className={btnPrimary} style={{ height: 30 }} onClick={() => saveEdit(r.id)}>
                        <Check size={12} /> Save Edit
                      </button>
                    </div>
                  </div>
                ) : (
                  <p className="mt-1.5 whitespace-pre-wrap text-[12.5px] leading-relaxed text-slate-800">{r.text}</p>
                )}

                {showHist && r.edit_history?.length > 0 && (
                  <div className="mt-2 space-y-1.5 rounded-lg border border-slate-100 bg-slate-50 p-2.5">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Previous Versions</div>
                    {r.edit_history.map((h, idx) => (
                      <div key={idx} className="text-[11px] text-slate-600">
                        <div className="whitespace-pre-wrap line-through opacity-80">{h.previous_text}</div>
                        <div className="font-mono text-[10px] text-slate-400">
                          Replaced by {h.edited_by_name} · {fmtDateTime(h.edited_at)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </li>
            )
          })}
        </ol>
      ) : (
        <p className="text-[12px] text-slate-500">No historical remarks recorded yet.</p>
      )}
    </div>
  )
}

export function RemarksModal({ open, onClose, entityType, entityId, entityLabel = '', defaultType = 'general', allowedTypes = null, title = '' }) {
  if (!open) return null
  return (
    <Modal
      wide
      title={title || `Remarks · ${entityLabel || `${entityType} #${entityId}`}`}
      sub="Every remark stores employee name, date, and time. Adding or editing never overwrites previous historical notes."
      onClose={onClose}
    >
      <RemarksPanel
        entityType={entityType}
        entityId={entityId}
        entityLabel={entityLabel}
        defaultType={defaultType}
        allowedTypes={allowedTypes}
        compact
      />
      <div className="mt-4 flex justify-end border-t border-slate-100 pt-3">
        <button type="button" className={btnGhost} onClick={onClose}>Close</button>
      </div>
    </Modal>
  )
}

export function RemarksButton({ count = 0, onClick, label = '', title = 'View / add historical remarks' }) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 text-[11px] font-medium text-slate-600 transition hover:border-orange-300 hover:bg-orange-50 hover:text-orange-700"
    >
      <MessageSquareText size={11} />
      {label ? <span>{label}</span> : null}
      <span className="font-mono text-[10px] font-bold">{count}</span>
    </button>
  )
}
