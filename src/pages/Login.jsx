import { useRef, useState } from 'react'
import {
  ArrowLeft,
  Eye,
  EyeOff,
  FileSpreadsheet,
  Grid2X2,
  KeyRound,
  Lock,
  PackageCheck,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Truck,
  User as UserIcon,
} from 'lucide-react'
import { useStore } from '../lib/store.jsx'

const FEATURES = [
  { icon: Grid2X2, label: 'Model Photo Catalogue', sub: 'Searchable library by model number, maker, or craft' },
  { icon: Sparkles, label: 'AI Visual Similarity', sub: 'Find matching designs instantly from a sample photo' },
  { icon: FileSpreadsheet, label: 'Excel Import & Date Search', sub: 'Multi-sheet workbooks with exact & range date search' },
  { icon: Truck, label: 'Orders & Dispatch Tracking', sub: 'Required vs dispatched vs pending pieces, live' },
  { icon: PackageCheck, label: 'Material Approvals', sub: 'Owner-reviewed allocation requests with full audit trail' },
  { icon: QrCode, label: 'Unique QR per Model', sub: 'Scan any rack label to open its record immediately' },
]

export default function Login() {
  const { backend, refreshBackend, login, verify2fa } = useStore()
  const [step, setStep] = useState('credentials') // 'credentials' | '2fa'
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [challengeToken, setChallengeToken] = useState('')
  const [userHint, setUserHint] = useState(null)
  const [totpCode, setTotpCode] = useState('')
  const [useBackupCode, setUseBackupCode] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const codeInputRef = useRef(null)

  const isOffline = backend.status === 'offline'

  const submitCredentials = async (e) => {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      const res = await login(username.trim(), password)
      if (res.requires2fa) {
        setChallengeToken(res.challengeToken)
        setUserHint(res.userHint)
        setTotpCode('')
        setUseBackupCode(false)
        setStep('2fa')
        setTimeout(() => codeInputRef.current?.focus(), 40)
      }
    } catch (err) {
      setError(err?.message || 'Unable to sign in. Please check your username and password.')
    } finally {
      setBusy(false)
    }
  }

  const submit2fa = async (e) => {
    e.preventDefault()
    setError('')
    setBusy(true)
    try {
      await verify2fa(challengeToken, totpCode.trim())
    } catch (err) {
      setError(err?.message || 'Invalid verification code.')
    } finally {
      setBusy(false)
    }
  }

  const resetToCredentials = () => {
    setStep('credentials')
    setChallengeToken('')
    setUserHint(null)
    setTotpCode('')
    setUseBackupCode(false)
    setError('')
  }

  return (
    <div className="grid min-h-dvh overflow-x-clip bg-[var(--bg-canvas)] lg:grid-cols-[1.15fr_1fr]">
      <aside className="dark-card relative hidden flex-col justify-between overflow-hidden p-10 text-white lg:flex xl:p-14">
        <div
          className="pointer-events-none absolute inset-0 opacity-20"
          style={{
            backgroundImage: 'radial-gradient(rgba(255,255,255,0.22) 1px, transparent 1px)',
            backgroundSize: '24px 24px',
          }}
        />
        <div className="pointer-events-none absolute -right-24 -top-24 h-80 w-80 rounded-full border border-white/10" />
        <div className="pointer-events-none absolute -bottom-32 -left-16 h-96 w-96 rounded-full bg-orange-600/20 blur-3xl" />

        <div className="relative flex items-center gap-3.5">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-white p-1 shadow-lg">
            <img src="/yindu-arts-logo.png" alt="Yindu Arts Ygr" className="h-full w-full object-contain" />
          </div>
          <div>
            <div className="font-display text-[20px] tracking-tight text-white">Yindu Arts Ygr</div>
            <div className="text-[10px] font-bold uppercase tracking-[0.22em] text-orange-400">Operations Workspace</div>
          </div>
        </div>

        <div className="relative max-w-[590px]">
          <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-orange-400/25 bg-orange-500/10 px-3.5 py-1 text-[11px] font-semibold text-orange-300">
            <span className="h-1.5 w-1.5 rounded-full bg-orange-400" />
            Atelier &amp; Dispatch Control
          </div>
          <h1 className="font-display text-[36px] leading-[1.12] tracking-[-0.03em] xl:text-[42px]">
            Centralized Model Catalogue &amp; <span className="font-serif font-semibold italic text-orange-300">Inventory Control</span>
          </h1>
          <p className="mt-4 max-w-[500px] text-[14px] leading-relaxed text-slate-300">
            One unified workspace for the owner, managers, and floor staff — models, photographs, orders, dispatches, and approvals.
          </p>

          <ul className="mt-8 grid gap-3 sm:grid-cols-2">
            {FEATURES.map((f) => (
              <li key={f.label} className="flex items-start gap-3 rounded-2xl border border-white/10 bg-white/[0.04] p-3.5 backdrop-blur-sm">
                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-orange-500/20 text-orange-300">
                  <f.icon size={16} />
                </span>
                <span>
                  <span className="block text-[12.5px] font-semibold text-white">{f.label}</span>
                  <span className="mt-0.5 block text-[11px] leading-relaxed text-slate-400">{f.sub}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>

        <div className="relative flex flex-wrap items-center gap-4 border-t border-white/10 pt-5 text-[11px] text-slate-400">
          <span className="flex items-center gap-2">
            <Lock size={13} className="text-orange-300" aria-hidden="true" />
            Role-based access &amp; TOTP two-factor authentication
          </span>
          <span className={`ml-auto flex items-center gap-2 ${isOffline ? 'text-amber-300' : 'text-emerald-300'}`}>
            <span className={`h-2 w-2 rounded-full ${isOffline ? 'bg-amber-400' : 'bg-emerald-400'}`} />
            {isOffline ? 'Auth server offline' : 'Security server connected'}
          </span>
        </div>
      </aside>

      <main className="flex items-center justify-center px-4 py-6 sm:px-8 sm:py-10">
        <div className="w-full max-w-[440px] animate-in">
          <div className="mb-7 text-center lg:hidden">
            <img src="/yindu-arts-logo.png" alt="Yindu Arts Ygr" className="mx-auto h-14 w-14 rounded-2xl bg-white object-contain p-1 shadow-sm" />
            <div className="mt-3 font-display text-[26px] text-slate-900">
              Yindu Arts <span className="text-orange-600">Ygr</span>
            </div>
            <p className="mt-1 text-[10.5px] font-bold uppercase tracking-[0.2em] text-slate-500">Inventory, Catalogue &amp; Orders</p>
          </div>

          {isOffline && (
            <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-[12px] text-amber-900">
              <span>Waking up operations backend (cold start takes 20–45s). Reconnecting automatically…</span>
              <button
                type="button"
                onClick={refreshBackend}
                className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-amber-900 transition hover:bg-amber-100"
              >
                <RefreshCw size={12} className="animate-spin" /> Retry now
              </button>
            </div>
          )}

          {step === 'credentials' ? (
            <form onSubmit={submitCredentials} method="POST" className="panel p-6 sm:p-8" aria-labelledby="signin-heading">
              <div className="flex items-center gap-2.5">
                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-orange-50 text-orange-600 ring-1 ring-orange-200">
                  <ShieldCheck size={18} />
                </span>
                <div>
                  <h2 id="signin-heading" className="font-display text-[24px] leading-none tracking-tight text-slate-900">
                    Sign in
                  </h2>
                </div>
              </div>
              <p className="mt-2 text-[13px] leading-relaxed text-slate-600">
                Enter your team username and password to open the workspace.
              </p>

              <div className="mt-5">
                <label htmlFor="login-username" className="lbl">
                  Username
                </label>
                <div className="relative">
                  <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true">
                    <UserIcon size={15} />
                  </span>
                  <input
                    id="login-username"
                    name="username"
                    type="text"
                    className="inp !pl-10"
                    autoComplete="username"
                    autoCorrect="off"
                    autoCapitalize="none"
                    spellCheck={false}
                    enterKeyHint="next"
                    required
                    value={username}
                    onChange={(e) => {
                      setUsername(e.target.value)
                      if (error) setError('')
                    }}
                    placeholder="e.g. afzal"
                    autoFocus
                  />
                </div>
              </div>

              <div className="mt-4">
                <label htmlFor="login-password" className="lbl">
                  Password
                </label>
                <div className="relative">
                  <span className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true">
                    <KeyRound size={15} />
                  </span>
                  <input
                    id="login-password"
                    name="password"
                    type={showPassword ? 'text' : 'password'}
                    className="inp !pl-10 !pr-11"
                    autoComplete="current-password"
                    enterKeyHint="done"
                    required
                    value={password}
                    onChange={(e) => {
                      setPassword(e.target.value)
                      if (error) setError('')
                    }}
                    placeholder="Enter your password"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-pressed={showPassword}
                    aria-label={showPassword ? 'Hide password' : 'Show password'}
                    className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
                  >
                    {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>
              </div>

              {error && (
                <p role="alert" className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12px] font-medium text-rose-700">
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={busy || isOffline}
                className="mt-5 flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-slate-900 text-[13px] font-semibold text-white shadow-sm transition hover:bg-orange-600 active:scale-[0.99] disabled:opacity-50"
              >
                <ShieldCheck size={16} /> {busy ? 'Verifying…' : 'Sign in'}
              </button>

              <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3.5 text-[11px] text-slate-500">
                <span>Role-protected approvals &amp; audit trail</span>
                <span className="inline-flex items-center gap-1 font-medium text-slate-600">
                  <Smartphone size={12} aria-hidden="true" /> Google Authenticator 2FA ready
                </span>
              </div>
            </form>
          ) : (
            <form onSubmit={submit2fa} method="POST" className="panel p-6 sm:p-8" aria-labelledby="twofa-heading">
              <button
                type="button"
                onClick={resetToCredentials}
                className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-slate-600 transition hover:text-slate-900"
              >
                <ArrowLeft size={14} /> Back to sign in
              </button>

              <div className="mt-4 flex items-center gap-3">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200">
                  <Smartphone size={18} />
                </span>
                <div>
                  <h2 id="twofa-heading" className="font-display text-[22px] leading-tight tracking-tight text-slate-900">
                    Two-Factor Verification
                  </h2>
                  {userHint?.name && (
                    <p className="text-[12px] text-slate-500">
                      Signing in as <span className="font-semibold text-slate-700">{userHint.name}</span> (@{userHint.username})
                    </p>
                  )}
                </div>
              </div>

              <div className="mt-5">
                <label htmlFor="totp-code" className="lbl">
                  {useBackupCode ? 'Recovery backup code' : 'Google Authenticator code'}
                </label>
                <p id="totp-hint" className="mb-2 text-[12px] text-slate-600">
                  {useBackupCode
                    ? 'Enter one of your unused 8-character recovery codes (e.g. ABCD-EFGH).'
                    : 'Open Google Authenticator and enter the 6-digit verification code for Yindu Arts Ygr.'}
                </p>

                {useBackupCode ? (
                  <input
                    ref={codeInputRef}
                    id="totp-code"
                    name="backupCode"
                    type="text"
                    className="inp font-mono text-[16px] uppercase tracking-[0.2em]"
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="characters"
                    spellCheck={false}
                    maxLength={12}
                    aria-describedby="totp-hint"
                    enterKeyHint="done"
                    required
                    value={totpCode}
                    onChange={(e) => {
                      setTotpCode(e.target.value)
                      if (error) setError('')
                    }}
                    placeholder="XXXX-XXXX"
                    autoFocus
                  />
                ) : (
                  <input
                    ref={codeInputRef}
                    id="totp-code"
                    name="otp"
                    type="text"
                    className="inp text-center font-mono text-[20px] tracking-[0.38em]"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="\d{6}"
                    maxLength={6}
                    aria-describedby="totp-hint"
                    enterKeyHint="done"
                    required
                    value={totpCode}
                    onChange={(e) => {
                      const digits = e.target.value.replace(/\D/g, '').slice(0, 6)
                      setTotpCode(digits)
                      if (error) setError('')
                    }}
                    placeholder="000000"
                    autoFocus
                  />
                )}
              </div>

              {error && (
                <p role="alert" className="mt-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12px] font-medium text-rose-700">
                  {error}
                </p>
              )}

              <button
                type="submit"
                disabled={busy}
                className="mt-5 flex h-11 w-full items-center justify-center gap-2 rounded-xl bg-slate-900 text-[13px] font-semibold text-white shadow-sm transition hover:bg-orange-600 active:scale-[0.99] disabled:opacity-50"
              >
                <ShieldCheck size={16} /> {busy ? 'Checking code…' : 'Verify & Open Workspace'}
              </button>

              <div className="mt-4 border-t border-slate-100 pt-3.5 text-center">
                <button
                  type="button"
                  onClick={() => {
                    setUseBackupCode((v) => !v)
                    setTotpCode('')
                    setError('')
                    setTimeout(() => codeInputRef.current?.focus(), 40)
                  }}
                  className="text-[12px] font-semibold text-orange-600 transition hover:text-orange-700"
                >
                  {useBackupCode ? 'Use 6-digit Google Authenticator code instead' : 'Lost your phone? Use a recovery backup code'}
                </button>
              </div>
            </form>
          )}
        </div>
      </main>
    </div>
  )
}
