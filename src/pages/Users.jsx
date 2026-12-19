import { useCallback, useEffect, useState } from 'react'
import {
  Ban,
  Check,
  Eye,
  EyeOff,
  History,
  KeyRound,
  LockOpen,
  Minus,
  Pencil,
  Plus,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  UserPlus,
  Users,
  Wand2,
} from 'lucide-react'
import { apiFetchAuditLogs } from '../lib/api.js'
import { PERMISSIONS, fmtDateTime, useStore } from '../lib/store.jsx'
import { Badge, Field, Modal, PageHeader, avatarCls, btnDanger, btnGhost, btnPrimary, btnSmall, inputCls } from '../components/ui.jsx'

const ROLE_TONE = {
  owner: 'clay',
  admin: 'blue',
  sample_head: 'gold',
  order_manager: 'rose',
  accounts_head: 'blue',
  client_dispatch: 'sage',
  employee: 'stone',
}
const ROLE_OPTIONS = [
  ['owner', 'Owner & Admin'],
  ['admin', 'Admin'],
  ['sample_head', 'Sample Department Head'],
  ['order_manager', 'Order Management'],
  ['accounts_head', 'Accounts Head'],
  ['client_dispatch', 'Client Dispatch'],
  ['employee', 'Employee'],
]
const PERM_LABELS = {
  'catalogue:write': 'Add & edit models and photos',
  'catalogue:delete': 'Delete models from library',
  'orders:write': 'Place & update orders',
  'orders:followup': 'Add & update order follow-ups',
  'dispatch:write': 'Record client dispatches & update status',
  'samples:write': 'Manage sample dispatches, returns & images',
  'pricing:read': 'View Pricing Management',
  'pricing:write': 'Add, edit & delete pricing entries',
  'costing_papers:read': 'View model costing papers',
  'costing_papers:write': 'Upload, edit & replace costing papers',
  'excel:import': 'Import Excel workbooks',
  'allocations:approve': 'Approve or reject material requests (never own)',
  'users:manage': 'Manage team members, roles & audit logs',
  'settings:manage': 'Change settings, restore backup & reset',
  'reports:export': 'Export reports to Excel',
}
const ALL_PERMS = Object.keys(PERM_LABELS)

function generateTempPassword() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%'
  const arr = new Uint32Array(12)
  crypto.getRandomValues(arr)
  return Array.from(arr, (n) => chars[n % chars.length]).join('')
}

function suggestUsername(fullName) {
  return fullName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '')
    .slice(0, 32)
}

export default function UsersPage({ go }) {
  const { db, currentUser, addUser, updateUser, can, showToast } = useStore()
  const manage = can('users:manage')
  const [showAdd, setShowAdd] = useState(false)
  const [editingId, setEditingId] = useState(null)
  const [usernameEdited, setUsernameEdited] = useState(false)
  const [showAddPw, setShowAddPw] = useState(false)
  const [form, setForm] = useState({ name: '', username: '', role: 'employee', designation: '', password: '', must_change_password: true })
  const [edit, setEdit] = useState({ role: 'employee', designation: '', active: true, new_password: '', unlock: false, reset_2fa: false })
  const [formError, setFormError] = useState('')
  const [editError, setEditError] = useState('')
  const [busy, setBusy] = useState(false)

  const [auditLogs, setAuditLogs] = useState([])
  const [auditBusy, setAuditBusy] = useState(false)

  const loadAudit = useCallback(async () => {
    if (!manage) return
    setAuditBusy(true)
    try {
      const res = await apiFetchAuditLogs(50, 0)
      setAuditLogs(res.items || [])
    } catch { /* ignore */ }
    finally {
      setAuditBusy(false)
    }
  }, [manage])

  useEffect(() => {
    loadAudit()
  }, [loadAudit])

  const openAdd = () => {
    setFormError('')
    setUsernameEdited(false)
    setShowAddPw(true)
    setForm({
      name: '',
      username: '',
      role: 'employee',
      designation: '',
      password: generateTempPassword(),
      must_change_password: true,
    })
    setShowAdd(true)
  }

  const submitAdd = async (e) => {
    e.preventDefault()
    setFormError('')
    setBusy(true)
    try {
      await addUser(form)
      setShowAdd(false)
      loadAudit()
    } catch (err) {
      setFormError(err?.message || 'Could not create user')
    } finally {
      setBusy(false)
    }
  }

  const saveEdit = async (e) => {
    e.preventDefault()
    setEditError('')
    setBusy(true)
    try {
      const payload = {
        role: edit.role,
        designation: edit.designation,
        active: edit.active,
      }
      if (edit.new_password.trim()) payload.new_password = edit.new_password.trim()
      if (edit.unlock) payload.unlock = true
      if (edit.reset_2fa) payload.reset_2fa = true
      await updateUser(editingId, payload)
      setEditingId(null)
      loadAudit()
    } catch (err) {
      setEditError(err?.message || 'Could not update user')
    } finally {
      setBusy(false)
    }
  }

  const toggleActive = async (u) => {
    if (u.id === currentUser?.id) return showToast('You cannot deactivate your own signed-in account.')
    try {
      await updateUser(u.id, { active: !u.active })
      loadAudit()
    } catch (err) {
      showToast(err?.message || 'Could not update user status')
    }
  }

  const editingUser = db.users.find((u) => u.id === editingId)

  return (
    <>
      <PageHeader
        eyebrow="Team & Access"
        title="Users & Role Permissions"
        sub="Manage team accounts, password policies, and 2FA status. Only the owner can approve material requests and manage team members."
        actions={
          <div className="flex flex-wrap gap-2">
            {go && (
              <button type="button" className={btnGhost} onClick={() => go('security')}>
                <Smartphone size={15} /> My 2FA &amp; Password
              </button>
            )}
            {manage && (
              <button type="button" className={btnPrimary} onClick={openAdd}>
                <UserPlus size={15} /> Add Team Member
              </button>
            )}
          </div>
        }
      />

      <section className="panel mb-6 overflow-hidden">
        {db.users.length ? (
          <>
            <div className="divide-y divide-slate-200 md:hidden">
              {db.users.map((u) => (
                <article key={u.id} className="p-4">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                      <span className={`${avatarCls(u.tint)} !h-9 !w-9 !text-[11px]`}>{u.initials}</span>
                      <div className="min-w-0">
                        <div className="truncate text-[13.5px] font-semibold text-slate-900">
                          {u.name}
                          {u.id === currentUser?.id && <span className="ml-1.5 text-[11px] font-bold text-orange-600">(you)</span>}
                        </div>
                        <div className="truncate font-mono text-[11px] text-slate-500">
                          @{u.username}{u.designation ? ` · ${u.designation}` : ''}
                        </div>
                      </div>
                    </div>
                    <Badge tone={ROLE_TONE[u.role]}>{u.role}</Badge>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {u.totp_enabled ? <Badge tone="sage" dot>2FA On</Badge> : <Badge tone="gold" dot>2FA Off</Badge>}
                      {u.active ? <Badge tone="sage" dot>Active</Badge> : <Badge tone="rose" dot>Inactive</Badge>}
                      {u.locked && <Badge tone="rose">Locked</Badge>}
                    </div>
                    {manage && (
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          className={btnSmall}
                          onClick={() => {
                            setEditError('')
                            setEditingId(u.id)
                            setEdit({
                              role: u.role,
                              designation: u.designation || '',
                              active: u.active,
                              new_password: '',
                              unlock: false,
                              reset_2fa: false,
                            })
                          }}
                        >
                          <Pencil size={12} /> Edit
                        </button>
                        <button type="button" className={btnSmall} onClick={() => toggleActive(u)}>
                          {u.active ? <><Ban size={12} /> Deactivate</> : <><Check size={12} /> Activate</>}
                        </button>
                      </div>
                    )}
                  </div>
                </article>
              ))}
            </div>
            <div className="table-wrapper hidden md:block" tabIndex={0} role="region" aria-label="Users directory">
            <table className="tbl min-w-[820px]">
              <thead>
                <tr>
                  <th scope="col">User</th>
                  <th scope="col">Designation</th>
                  <th scope="col">Role</th>
                  <th scope="col">2FA (Authenticator)</th>
                  <th scope="col">Status</th>
                  <th scope="col" className="!text-right">Actions</th>
                </tr>
              </thead>
              <tbody>
                {db.users.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <div className="flex items-center gap-3">
                        <span className={`${avatarCls(u.tint)} !h-9 !w-9 !text-[11px]`}>{u.initials}</span>
                        <span>
                          <span className="block text-[13px] font-semibold text-slate-900">
                            {u.name}
                            {u.id === currentUser?.id && <span className="ml-1.5 text-[11px] font-bold text-orange-600">(you)</span>}
                          </span>
                          <span className="block font-mono text-[10.5px] text-slate-500">@{u.username}</span>
                        </span>
                      </div>
                    </td>
                    <td className="text-slate-600">{u.designation || '—'}</td>
                    <td>
                      <Badge tone={ROLE_TONE[u.role]}>{u.role}</Badge>
                    </td>
                    <td>
                      {u.totp_enabled ? (
                        <Badge tone="sage" dot>
                          2FA On
                        </Badge>
                      ) : (
                        <Badge tone="gold" dot>
                          2FA Off
                        </Badge>
                      )}
                    </td>
                    <td>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {u.active ? <Badge tone="sage" dot>Active</Badge> : <Badge tone="rose" dot>Inactive</Badge>}
                        {u.locked && <Badge tone="rose">Locked</Badge>}
                      </div>
                    </td>
                    <td>
                      {manage ? (
                        <div className="flex justify-end gap-1.5">
                          <button
                            type="button"
                            className={btnSmall}
                            onClick={() => {
                              setEditError('')
                              setEditingId(u.id)
                              setEdit({
                                role: u.role,
                                designation: u.designation || '',
                                active: u.active,
                                new_password: '',
                                unlock: false,
                                reset_2fa: false,
                              })
                            }}
                          >
                            <Pencil size={12} /> Edit
                          </button>
                          <button type="button" className={btnSmall} onClick={() => toggleActive(u)}>
                            {u.active ? (
                              <>
                                <Ban size={12} /> Deactivate
                              </>
                            ) : (
                              <>
                                <Check size={12} /> Activate
                              </>
                            )}
                          </button>
                        </div>
                      ) : (
                        <span className="block text-right text-[11px] text-slate-500">Owner-managed</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          </>
        ) : (
          <p className="px-6 py-10 text-center text-[13px] text-slate-500">No users.</p>
        )}
      </section>

      <section className="panel mb-6 overflow-hidden">
        <div className="flex items-center gap-3 px-5 pb-4 pt-5 sm:px-6">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-600">
            <ShieldCheck size={17} />
          </span>
          <div>
            <h2 className="font-display text-[19px] text-slate-900">Permission matrix</h2>
            <p className="text-[11.5px] text-slate-500">Capabilities enforced on the backend API for each role.</p>
          </div>
        </div>
        <div className="table-wrapper border-t border-slate-200" tabIndex={0} role="region" aria-label="Role permission matrix">
          <table className="tbl min-w-[640px]">
            <thead>
              <tr>
                <th scope="col" className="sticky left-0 z-10 bg-[#f8fafc]">Capability</th>
                <th scope="col">Owner</th>
                <th scope="col">Admin</th>
                <th scope="col">Employee</th>
              </tr>
            </thead>
            <tbody>
              {ALL_PERMS.map((p) => (
                <tr key={p}>
                  <td className="sticky left-0 z-10 bg-white">
                    <span className="font-medium text-slate-900">{PERM_LABELS[p]}</span>
                  </td>
                  {['owner', 'admin', 'sample_head', 'order_manager', 'accounts_head', 'client_dispatch', 'employee'].map((r) => (
                    <td key={r}>
                      {PERMISSIONS[r].includes(p) ? (
                        <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-emerald-50 text-emerald-600" aria-label="Permitted">
                          <Check size={13} strokeWidth={2.5} />
                        </span>
                      ) : (
                        <span className="inline-flex h-6 w-6 items-center justify-center text-slate-300" aria-label="Not permitted">
                          <Minus size={13} />
                        </span>
                      )}
                    </td>
                  ))}
                </tr>
              ))}
              <tr>
                <td className="sticky left-0 z-10 bg-white">
                  <span className="font-medium text-slate-900">
                    Submit material requests, search catalogue &amp; AI similarity, scan QR labels
                  </span>
                </td>
                {[0, 1, 2].map((i) => (
                  <td key={i}>
                    <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-emerald-50 text-emerald-600" aria-label="Permitted">
                      <Check size={13} strokeWidth={2.5} />
                    </span>
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
        <p className="border-t border-slate-200 bg-slate-50 px-6 py-3.5 text-[11.5px] leading-relaxed text-slate-600">
          <Users size={13} className="mr-1.5 inline text-slate-900" aria-hidden="true" /> {db.users.filter((u) => u.active).length} active user(s) ·{' '}
          {db.users.filter((u) => u.totp_enabled).length} with Google Authenticator 2FA enabled.
        </p>
      </section>

      {manage && (
        <section className="panel overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 pb-4 pt-5 sm:px-6">
            <div className="flex items-center gap-3">
              <span className="flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-700">
                <History size={17} />
              </span>
              <div>
                <h2 className="font-display text-[19px] text-slate-900">Security &amp; Audit Log</h2>
                <p className="text-[11.5px] text-slate-500">Server-side authentication, 2FA, user changes, and high-impact operations.</p>
              </div>
            </div>
            <button type="button" className={btnSmall} onClick={loadAudit} disabled={auditBusy}>
              <RefreshCw size={12} className={auditBusy ? 'animate-spin' : ''} /> Refresh
            </button>
          </div>
          <div className="divide-y divide-slate-200 border-t border-slate-200 md:hidden">
            {auditLogs.length ? (
              auditLogs.map((entry) => (
                <article key={entry.id} className="p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Badge tone={entry.action.includes('failed') || entry.action.includes('locked') || entry.action.includes('blocked') ? 'rose' : 'clay'}>
                      {entry.action}
                    </Badge>
                    <time className="font-mono text-[10.5px] text-slate-500">{fmtDateTime(entry.created_at)}</time>
                  </div>
                  <div className="mt-1.5 text-[12.5px] font-medium text-slate-900">
                    {entry.user_name || '—'}
                    {entry.username && <span className="ml-1.5 font-mono text-[10.5px] text-slate-500">@{entry.username}</span>}
                  </div>
                  <div className="mt-0.5 break-words text-[12px] text-slate-600">{entry.detail || '—'}</div>
                  {entry.ip_address && <div className="mt-1 font-mono text-[10.5px] text-slate-400">IP: {entry.ip_address}</div>}
                </article>
              ))
            ) : (
              <p className="px-4 py-8 text-center text-[12.5px] text-slate-500">No audit events recorded yet.</p>
            )}
          </div>
          <div className="table-wrapper hidden border-t border-slate-200 md:block" tabIndex={0} role="region" aria-label="Security audit log">
            <table className="tbl min-w-[720px]">
              <thead>
                <tr>
                  <th scope="col">Time</th>
                  <th scope="col">Actor</th>
                  <th scope="col">Event</th>
                  <th scope="col">Details</th>
                  <th scope="col">IP</th>
                </tr>
              </thead>
              <tbody>
                {auditLogs.length ? (
                  auditLogs.map((entry) => (
                    <tr key={entry.id}>
                      <td className="whitespace-nowrap font-mono text-[11px] text-slate-500">{fmtDateTime(entry.created_at)}</td>
                      <td>
                        <span className="font-medium text-slate-900">{entry.user_name || '—'}</span>
                        {entry.username && <span className="ml-1.5 font-mono text-[10.5px] text-slate-500">@{entry.username}</span>}
                      </td>
                      <td>
                        <Badge tone={entry.action.includes('failed') || entry.action.includes('locked') || entry.action.includes('blocked') ? 'rose' : 'clay'}>
                          {entry.action}
                        </Badge>
                      </td>
                      <td className="text-[12px] text-slate-600">{entry.detail || '—'}</td>
                      <td className="font-mono text-[11px] text-slate-500">{entry.ip_address || '—'}</td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-[12.5px] text-slate-500">
                      No audit events recorded yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {showAdd && (
        <Modal title="Add team member" sub="They can sign in with their username and temporary password, then set up 2FA." onClose={() => setShowAdd(false)}>
          <form onSubmit={submitAdd} method="POST" className="grid gap-4 sm:grid-cols-2">
            <Field label="Full name *">
              <input
                required
                className={inputCls}
                value={form.name}
                onChange={(e) => {
                  const nextName = e.target.value
                  setForm((f) => ({
                    ...f,
                    name: nextName,
                    username: usernameEdited ? f.username : suggestUsername(nextName),
                  }))
                }}
                autoFocus
              />
            </Field>
            <Field label="Username *">
              <input
                required
                className={`${inputCls} font-mono`}
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={form.username}
                onChange={(e) => {
                  setUsernameEdited(true)
                  setForm({ ...form, username: e.target.value.toLowerCase() })
                }}
                placeholder="e.g. anita.verma"
              />
            </Field>
            <Field label="Designation">
              <input
                className={inputCls}
                value={form.designation}
                onChange={(e) => setForm({ ...form, designation: e.target.value })}
                placeholder="e.g. Dispatch clerk"
              />
            </Field>
            <Field label="Role">
              <select className={inputCls} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}>
                {ROLE_OPTIONS.map(([val, lbl]) => (
                  <option key={val} value={val}>{lbl}</option>
                ))}
              </select>
            </Field>
            <Field label="Temporary password *" className="sm:col-span-2">
              <div className="flex flex-col gap-2 sm:flex-row">
                <div className="relative min-w-0 flex-1">
                  <input
                    required
                    minLength={8}
                    type={showAddPw ? 'text' : 'password'}
                    autoComplete="new-password"
                    className={`${inputCls} !pr-10 font-mono`}
                    value={form.password}
                    onChange={(e) => setForm({ ...form, password: e.target.value })}
                  />
                  <button
                    type="button"
                    onClick={() => setShowAddPw((v) => !v)}
                    aria-label={showAddPw ? 'Hide password' : 'Show password'}
                    className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                  >
                    {showAddPw ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>
                <button
                  type="button"
                  className={btnGhost}
                  onClick={() => setForm({ ...form, password: generateTempPassword() })}
                >
                  <Wand2 size={14} /> Generate
                </button>
              </div>
            </Field>
            <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-[12px] font-medium text-slate-900 sm:col-span-2">
              <input
                type="checkbox"
                className="inp-check"
                checked={form.must_change_password}
                onChange={(e) => setForm({ ...form, must_change_password: e.target.checked })}
              />
              Prompt user to change password after first sign-in
            </label>
            {formError && (
              <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12px] font-medium text-rose-700 sm:col-span-2">
                {formError}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2 pt-2 sm:col-span-2">
              <button type="button" className={btnGhost} onClick={() => setShowAdd(false)}>
                Cancel
              </button>
              <button type="submit" className={btnPrimary} disabled={busy}>
                <Plus size={14} /> {busy ? 'Creating…' : 'Create user'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {editingId && (
        <Modal title="Edit team member" sub={`${editingUser?.name || ''} (@${editingUser?.username || ''})`} onClose={() => setEditingId(null)}>
          <form onSubmit={saveEdit} method="POST" className="grid gap-4 sm:grid-cols-2">
            <Field label="Role">
              <select autoFocus className={inputCls} value={edit.role} onChange={(e) => setEdit({ ...edit, role: e.target.value })}>
                {ROLE_OPTIONS.map(([val, lbl]) => (
                  <option key={val} value={val}>{lbl}</option>
                ))}
              </select>
            </Field>
            <Field label="Designation">
              <input className={inputCls} value={edit.designation} onChange={(e) => setEdit({ ...edit, designation: e.target.value })} />
            </Field>
            <Field label="Reset password (optional)" className="sm:col-span-2">
              <div className="flex flex-col gap-2 sm:flex-row">
                <input
                  type="text"
                  minLength={8}
                  autoComplete="new-password"
                  className={`${inputCls} font-mono`}
                  value={edit.new_password}
                  onChange={(e) => setEdit({ ...edit, new_password: e.target.value })}
                  placeholder="Leave blank to keep existing password"
                />
                <button
                  type="button"
                  className={btnGhost}
                  onClick={() => setEdit({ ...edit, new_password: generateTempPassword() })}
                >
                  <KeyRound size={14} /> Generate
                </button>
              </div>
            </Field>
            <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 text-[12px] font-medium text-slate-900 sm:col-span-2">
              <input type="checkbox" className="inp-check" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /> Account active (inactive users cannot sign in)
            </label>
            {editingUser?.locked && (
              <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-[12px] font-medium text-amber-900 sm:col-span-2">
                <input type="checkbox" className="inp-check" checked={edit.unlock} onChange={(e) => setEdit({ ...edit, unlock: e.target.checked })} />
                <LockOpen size={14} /> Unlock account lockout
              </label>
            )}
            {editingUser?.totp_enabled && (
              <label className="flex cursor-pointer items-center gap-2.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12px] font-medium text-rose-900 sm:col-span-2">
                <input type="checkbox" className="inp-check" checked={edit.reset_2fa} onChange={(e) => setEdit({ ...edit, reset_2fa: e.target.checked })} />
                Reset Google Authenticator 2FA (use only if user lost their device)
              </label>
            )}
            {editError && (
              <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12px] font-medium text-rose-700 sm:col-span-2">
                {editError}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2 pt-2 sm:col-span-2">
              <button type="button" className={btnGhost} onClick={() => setEditingId(null)}>
                Cancel
              </button>
              <button type="submit" className={btnPrimary} disabled={busy}>
                {busy ? 'Saving…' : 'Save user'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  )
}
