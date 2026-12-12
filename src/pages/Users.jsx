import { useState } from 'react'
import { Ban, Check, Pencil, Plus, ShieldCheck, UserPlus, Users } from 'lucide-react'
import { PERMISSIONS, useStore } from '../lib/store.jsx'
import { Badge, Field, Modal, PageHeader, btnGhost, btnPrimary, btnSmall, inputCls, avatarCls } from '../components/ui.jsx'

const ROLE_TONE = { owner: 'clay', admin: 'blue', employee: 'sage' }
const PERM_LABELS = {
  'catalogue:write': 'Add/edit models & photos',
  'catalogue:delete': 'Delete models',
  'orders:write': 'Create orders & dispatches',
  'excel:import': 'Import Excel workbooks',
  'allocations:approve': 'Approve/reject allocations (never own)',
  'users:manage': 'Manage users & roles',
  'settings:manage': 'Settings, backup & reset',
  'reports:export': 'Export reports to Excel',
}
const ALL_PERMS = Object.keys(PERM_LABELS)

export default function UsersPage() {
  const { db, currentUser, addUser, updateUser, can, showToast } = useStore()
  const manage = can('users:manage')
  const [showAdd, setShowAdd] = useState(false)
  const [editingId, setEditingId] = useState(null)
  const [form, setForm] = useState({ name: '', role: 'employee', designation: '', pin: '1234' })
  const [edit, setEdit] = useState({ role: 'employee', designation: '', active: true })

  const submitAdd = (e) => { e.preventDefault(); addUser(form); setShowAdd(false); setForm({ name: '', role: 'employee', designation: '', pin: '1234' }) }
  const saveEdit = (e) => { e.preventDefault(); updateUser(editingId, edit); setEditingId(null) }
  const toggleActive = (u) => {
    if (u.id === currentUser?.id) return showToast('You cannot deactivate your own signed-in account.')
    updateUser(u.id, { active: !u.active })
  }

  return (
    <>
      <PageHeader
        eyebrow="Owner / Admin / Employee"
        title="Users & Role Permissions"
        sub="Role-based permissions are checked in the app now and must be re-enforced by the FastAPI backend in production (see docs/BACKEND.md). The owner alone approves allocations; employees can never approve their own requests."
        actions={manage && <button className={btnPrimary} onClick={() => setShowAdd(true)}><UserPlus size={15} /> Add Employee</button>}
      />

      <section className="panel mb-6 overflow-hidden">
        {db.users.length ? (
          <div className="overflow-x-auto">
            <table className="tbl min-w-[720px]">
              <thead><tr><th>User</th><th>Designation</th><th>Role</th><th>Status</th><th className="!text-right">Actions</th></tr></thead>
              <tbody>
                {db.users.map((u) => (
                  <tr key={u.id}>
                    <td><div className="flex items-center gap-3"><span className={avatarCls(u.tint)}>{u.initials}</span><span><span className="block text-[11px] font-semibold">{u.name}{u.id === currentUser?.id && <span className="ml-1.5 text-[9px] font-medium text-clay">(you)</span>}</span><span className="block font-mono text-[9px] text-muted">demo PIN {u.pin || '—'}</span></span></div></td>
                    <td>{u.designation || '—'}</td>
                    <td><Badge tone={ROLE_TONE[u.role]}>{u.role}</Badge></td>
                    <td>{u.active ? <Badge tone="sage">Active</Badge> : <Badge tone="rose">Inactive</Badge>}</td>
                    <td>
                      {manage ? (
                        <div className="flex justify-end gap-1.5">
                          <button className={btnSmall} onClick={() => { setEditingId(u.id); setEdit({ role: u.role, designation: u.designation || '', active: u.active }) }}><Pencil size={12} /> Edit</button>
                          <button className={btnSmall} onClick={() => toggleActive(u)}>{u.active ? <><Ban size={12} /> Deactivate</> : <><Check size={12} /> Activate</>}</button>
                        </div>
                      ) : <span className="block text-right text-[9px] text-muted">Owner-managed</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="px-6 py-10 text-center text-xs text-muted">No users.</p>}
      </section>

      <section className="panel overflow-hidden">
        <div className="flex items-center gap-2.5 px-5 pb-4 pt-5 sm:px-6">
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[#edf2e9] text-sage"><ShieldCheck size={16} /></span>
          <div><h2 className="font-display text-[18px]">Permission matrix</h2><p className="text-[10px] text-muted">What each role can do today (client-side; backend must mirror this).</p></div>
        </div>
        <div className="overflow-x-auto border-t border-line/70">
          <table className="tbl min-w-[640px]">
            <thead><tr><th>Capability</th><th>Owner</th><th>Admin</th><th>Employee</th></tr></thead>
            <tbody>
              {ALL_PERMS.map((p) => (
                <tr key={p}>
                  <td>{PERM_LABELS[p]}<span className="block font-mono text-[9px] text-[#a49b92]">{p}</span></td>
                  {['owner', 'admin', 'employee'].map((r) => (
                    <td key={r}>{PERMISSIONS[r].includes(p) ? <span className="font-semibold text-sage">✓</span> : <span className="text-[#d8cfc4]">—</span>}</td>
                  ))}
                </tr>
              ))}
              <tr><td>Submit allocation requests, search catalogue &amp; AI similarity, record dispatches when permitted<span className="block font-mono text-[9px] text-[#a49b92]">all signed-in roles</span></td><td className="font-semibold text-sage">✓</td><td className="font-semibold text-sage">✓</td><td className="font-semibold text-sage">✓</td></tr>
            </tbody>
          </table>
        </div>
        <p className="border-t border-line/70 px-6 py-3 text-[10px] leading-relaxed text-muted">
          <Users size={12} className="mr-1 inline" /> {db.users.filter((u) => u.active).length} active user(s). New accounts are created by the owner with a PIN; production replaces PINs with hashed passwords + JWT sessions in FastAPI.
        </p>
      </section>

      {showAdd && (
        <Modal title="Add user" sub="They can then sign in from the login screen." onClose={() => setShowAdd(false)}>
          <form onSubmit={submitAdd} className="grid gap-4 sm:grid-cols-2">
            <Field label="Full name *"><input required className={inputCls} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} autoFocus /></Field>
            <Field label="Designation"><input className={inputCls} value={form.designation} onChange={(e) => setForm({ ...form, designation: e.target.value })} placeholder="e.g. Dispatch clerk" /></Field>
            <Field label="Role"><select className={inputCls} value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })}><option value="employee">Employee</option><option value="admin">Admin</option><option value="owner">Owner</option></select></Field>
            <Field label="PIN (demo)"><input className={inputCls} value={form.pin} onChange={(e) => setForm({ ...form, pin: e.target.value })} maxLength={8} /></Field>
            <div className="flex justify-end gap-2 sm:col-span-2"><button type="button" className={btnGhost} onClick={() => setShowAdd(false)}>Cancel</button><button className={btnPrimary}><Plus size={14} /> Create user</button></div>
          </form>
        </Modal>
      )}
      {editingId && (
        <Modal title="Edit user" sub={db.users.find((u) => u.id === editingId)?.name || ''} onClose={() => setEditingId(null)}>
          <form onSubmit={saveEdit} className="grid gap-4 sm:grid-cols-2">
            <Field label="Role"><select className={inputCls} value={edit.role} onChange={(e) => setEdit({ ...edit, role: e.target.value })}><option value="employee">Employee</option><option value="admin">Admin</option><option value="owner">Owner</option></select></Field>
            <Field label="Designation"><input className={inputCls} value={edit.designation} onChange={(e) => setEdit({ ...edit, designation: e.target.value })} /></Field>
            <label className="flex items-center gap-2 text-[11px] sm:col-span-2"><input type="checkbox" className="inp-check" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /> Account active (inactive users cannot sign in)</label>
            <div className="flex justify-end gap-2 sm:col-span-2"><button type="button" className={btnGhost} onClick={() => setEditingId(null)}>Cancel</button><button className={btnPrimary}>Save user</button></div>
          </form>
        </Modal>
      )}
    </>
  )
}
