import { useState } from 'react'
import { FileSpreadsheet, Grid2X2, KeyRound, PackageCheck, QrCode, ShieldCheck, Sparkles, Truck } from 'lucide-react'
import { useStore } from '../lib/store.jsx'
import { avatarCls } from '../components/ui.jsx'

const FEATURES = [
  { icon: Grid2X2, label: 'Model Photo Catalogue', sub: 'Up to 100,000 photographs, searchable by model number' },
  { icon: Sparkles, label: 'AI Visual Similarity', sub: 'Inbuilt CLIP engine — find designs from a photo' },
  { icon: FileSpreadsheet, label: 'Excel Import & Date Search', sub: 'Multi-sheet workbooks, exact & range date search' },
  { icon: Truck, label: 'Orders & Dispatch Tracking', sub: 'Required vs dispatched vs pending, live' },
  { icon: PackageCheck, label: 'Allocation Approvals', sub: 'Owner-approved material requests with history' },
  { icon: QrCode, label: 'Unique QR per Model', sub: 'Scan a label to open its record instantly' },
]

export default function Login() {
  const { db, login } = useStore()
  const [selected, setSelected] = useState(db.users.find((u) => u.role === 'owner')?.id || '')
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const user = db.users.find((u) => u.id === selected)
  const emailOf = (u) => `${u.name.toLowerCase().replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, '')}@yinduarts.internal`

  const submit = (e) => { e.preventDefault(); setBusy(true); setError(login(selected, pin)); setBusy(false) }

  return (
    <div className="grid min-h-screen lg:grid-cols-[1.25fr_1fr]">
      <aside className="dark-card relative hidden flex-col justify-between overflow-hidden p-10 text-white lg:flex xl:p-14">
        <div className="absolute -right-24 -top-24 h-80 w-80 rounded-full border-white/[0.06]" />
        <div className="absolute -bottom-32 -left-16 h-96 w-96 rounded-full bg-[#d96b27]/15 blur-3xl" />
        <div className="relative flex items-center gap-3">
          <img src="/yindu-arts-logo.png" alt="Yindu Arts" className="h-12 w-12 rounded-2xl bg-white object-contain p-1" />
          <div>
            <div className="font-display text-[19px] tracking-wide">YINDU ARTS</div>
            <div className="text-[9px] font-semibold uppercase tracking-[.24em] text-white/50">YGR Company · Internal ERP</div>
          </div>
        </div>
        <div className="relative max-w-[560px]">
          <h1 className="font-display text-[38px] leading-[1.15] xl:text-[44px]">Centralized Model Catalogue &amp; <span className="italic text-[#e4a17e]">Inventory Control</span></h1>
          <p className="mt-4 max-w-[480px] text-[13px] leading-relaxed text-white/60">One secure workspace for the owner and employees — models, photographs, orders, dispatches and approvals. No customer accounts, ever.</p>
          <ul className="mt-8 grid gap-3.5 sm:grid-cols-2">
            {FEATURES.map((f) => (
              <li key={f.label} className="flex items-start gap-3">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white/10 text-[#e4a17e]"><f.icon size={15} /></span>
                <span><span className="block text-[12px] font-semibold">{f.label}</span><span className="block text-[10px] leading-relaxed text-white/50">{f.sub}</span></span>
              </li>
            ))}
          </ul>
        </div>
        <div className="relative flex items-center gap-6 border-t border-white/10 pt-5 font-mono text-[10px] text-white/45">
          <span>{db.models.length} models</span><span>{db.models.reduce((s, m) => s + m.photos.length, 0)} photographs</span><span>{db.orders.length} orders</span><span className="ml-auto flex items-center gap-1.5"><span className="h-1.5 w-1.5 rounded-full bg-sage" /> Local · ₹0 running cost</span>
        </div>
      </aside>

      <main className="flex items-center justify-center bg-paper px-5 py-10">
        <div className="w-full max-w-[460px] animate-in">
          <div className="mb-7 text-center lg:hidden">
            <img src="/yindu-arts-logo.png" alt="Yindu Arts" className="mx-auto h-14 w-14 rounded-2xl object-contain" />
            <div className="mt-3 font-display text-[24px]">YINDU ARTS <span className="text-clay">YGR</span></div>
            <p className="mt-1 text-[10px] font-semibold uppercase tracking-[.2em] text-[#a49b92]">Inventory, Catalogue &amp; Orders</p>
          </div>

          <form onSubmit={submit} className="panel p-6 sm:p-7">
            <h2 className="font-display text-[22px]">Sign in to your account</h2>
            <p className="mt-1 text-[11px] leading-relaxed text-muted">Internal system for the owner &amp; employees. Demo build: pick a profile and use PIN <span className="font-mono font-semibold text-ink">1234</span> (production: FastAPI auth — see docs/BACKEND.md).</p>

            <div className="mt-5 grid max-h-[300px] gap-2 overflow-y-auto pr-0.5">
              {db.users.map((u) => (
                <button key={u.id} type="button" disabled={!u.active} onClick={() => { setSelected(u.id); setError('') }}
                  className={`flex items-center gap-3 rounded-xl border p-3 text-left transition ${selected === u.id ? 'border-clay bg-[#fdf3ec] shadow-sm' : 'border-line bg-white/70 hover:bg-white'} ${!u.active ? 'cursor-not-allowed opacity-45' : ''}`}>
                  <span className={`${avatarCls(u.tint)} !h-10 !w-10 !text-[11px]`}>{u.initials}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[12px] font-semibold">{u.name}</span>
                    <span className="block truncate text-[10px] text-muted">{emailOf(u)}{!u.active ? ' · inactive' : ''}</span>
                  </span>
                  <span className={`rounded-full px-2 py-0.5 text-[9px] font-semibold uppercase tracking-wide ${u.role === 'owner' ? 'bg-[#fbefe5] text-clay' : u.role === 'admin' ? 'bg-[#eaf0f2] text-[#52707c]' : 'bg-[#edf2e9] text-sage'}`}>{u.role}</span>
                </button>
              ))}
            </div>

            <label className="mt-5 block">
              <span className="lbl">PIN</span>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-[#91877e]"><KeyRound size={14} /></span>
                <input className="inp !pl-9" type="password" inputMode="numeric" maxLength={8} value={pin} onChange={(e) => setPin(e.target.value)} placeholder={user ? `PIN for ${emailOf(user)}` : '••••'} autoFocus />
              </div>
            </label>
            {error && <p className="mt-3 rounded-lg bg-[#f9e9e4] px-3 py-2 text-[11px] font-medium text-[#ba6245]">{error}</p>}
            <button disabled={busy || !user} className="mt-5 flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-ink text-[12px] font-semibold text-white transition hover:bg-clay disabled:opacity-50">
              <ShieldCheck size={15} /> {busy ? 'Signing in…' : 'Sign In to Workspace'}
            </button>
            <p className="mt-4 text-center text-[9px] leading-relaxed text-muted">Owner approves allocations &amp; manages users · Admin runs operations · Employees register models &amp; submit requests. Nobody can approve their own request.</p>
          </form>
        </div>
      </main>
    </div>
  )
}
