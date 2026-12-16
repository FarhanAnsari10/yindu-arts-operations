import { useState } from 'react'
import {
  AlertTriangle,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  LogOut,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
} from 'lucide-react'
import { fmtDateTime, useStore } from '../lib/store.jsx'
import { Badge, Field, Modal, PageHeader, btnDanger, btnGhost, btnPrimary, btnSmall, inputCls } from '../components/ui.jsx'

export default function SecurityPage() {
  const { currentUser, changePassword, setup2fa, enable2fa, disable2fa, regenerateBackupCodes, logoutAll, showToast } = useStore()

  // Google Authenticator 2FA setup state
  const [setupData, setSetupData] = useState(null)
  const [setupBusy, setSetupBusy] = useState(false)
  const [enablePassword, setEnablePassword] = useState('')
  const [enableCode, setEnableCode] = useState('')
  const [enableError, setEnableError] = useState('')
  const [backupCodes, setBackupCodes] = useState([])
  const [copiedSecret, setCopiedSecret] = useState(false)

  // Manage enabled 2FA modals
  const [showDisableModal, setShowDisableModal] = useState(false)
  const [disablePassword, setDisablePassword] = useState('')
  const [disableCode, setDisableCode] = useState('')
  const [disableError, setDisableError] = useState('')

  const [showRegenModal, setShowRegenModal] = useState(false)
  const [regenPassword, setRegenPassword] = useState('')
  const [regenCode, setRegenCode] = useState('')
  const [regenError, setRegenError] = useState('')

  // Change password state
  const [currPw, setCurrPw] = useState('')
  const [newPw, setNewPw] = useState('')
  const [confirmPw, setConfirmPw] = useState('')
  const [showPw, setShowPw] = useState(false)
  const [pwError, setPwError] = useState('')
  const [pwBusy, setPwBusy] = useState(false)

  const startSetup = async () => {
    setSetupBusy(true)
    setEnableError('')
    try {
      const data = await setup2fa()
      setSetupData(data)
      setEnablePassword('')
      setEnableCode('')
    } catch (err) {
      showToast(err?.message || 'Could not start 2FA setup')
    } finally {
      setSetupBusy(false)
    }
  }

  const copyText = async (text, label) => {
    try {
      await navigator.clipboard.writeText(text)
      showToast(`${label} copied`)
      return true
    } catch {
      showToast('Copy failed — please copy manually')
      return false
    }
  }

  const downloadBackupCodes = (codes) => {
    const body = [
      'Yindu Arts Ygr — Two-Factor Recovery Backup Codes',
      `Account: ${currentUser?.name} (@${currentUser?.username})`,
      `Generated: ${new Date().toISOString()}`,
      '',
      'Each code can be used ONCE if you lose access to Google Authenticator:',
      ...codes.map((c, i) => `${i + 1}. ${c}`),
      '',
    ].join('\n')
    const blob = new Blob([body], { type: 'text/plain;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `yindu-2fa-backup-codes-${currentUser?.username || 'user'}.txt`
    a.click()
    URL.revokeObjectURL(url)
  }

  const submitEnable = async (e) => {
    e.preventDefault()
    setEnableError('')
    setSetupBusy(true)
    try {
      const res = await enable2fa(enablePassword, enableCode.trim())
      setSetupData(null)
      setEnablePassword('')
      setEnableCode('')
      setBackupCodes(res.backup_codes || [])
    } catch (err) {
      setEnableError(err?.message || 'Could not verify code')
    } finally {
      setSetupBusy(false)
    }
  }

  const submitDisable = async (e) => {
    e.preventDefault()
    setDisableError('')
    setSetupBusy(true)
    try {
      await disable2fa(disablePassword, disableCode.trim())
      setShowDisableModal(false)
      setDisablePassword('')
      setDisableCode('')
      setBackupCodes([])
    } catch (err) {
      setDisableError(err?.message || 'Could not disable 2FA')
    } finally {
      setSetupBusy(false)
    }
  }

  const submitRegen = async (e) => {
    e.preventDefault()
    setRegenError('')
    setSetupBusy(true)
    try {
      const res = await regenerateBackupCodes(regenPassword, regenCode.trim())
      setShowRegenModal(false)
      setRegenPassword('')
      setRegenCode('')
      setBackupCodes(res.backup_codes || [])
    } catch (err) {
      setRegenError(err?.message || 'Could not regenerate backup codes')
    } finally {
      setSetupBusy(false)
    }
  }

  const submitPassword = async (e) => {
    e.preventDefault()
    setPwError('')
    if (newPw !== confirmPw) {
      setPwError('New password and confirmation do not match.')
      return
    }
    setPwBusy(true)
    try {
      await changePassword(currPw, newPw)
      setCurrPw('')
      setNewPw('')
      setConfirmPw('')
    } catch (err) {
      setPwError(err?.message || 'Could not update password')
    } finally {
      setPwBusy(false)
    }
  }

  return (
    <>
      <PageHeader
        eyebrow="Account Protection · Google Authenticator"
        title="Security & Two-Factor Auth"
        sub="Protect your account with Google Authenticator (TOTP), update your password, and manage active sessions."
      />

      {currentUser?.must_change_password && (
        <div className="mb-5 flex items-start gap-3 rounded-2xl border border-amber-300 bg-amber-50 px-5 py-4 text-[13px] text-amber-950">
          <AlertTriangle size={18} className="mt-0.5 shrink-0 text-amber-600" aria-hidden="true" />
          <div>
            <p className="font-semibold">Update your temporary password</p>
            <p className="mt-0.5 text-[12px] text-amber-900">
              Your account is still using an initial or admin-reset password. Set a private password below and enable Google Authenticator 2FA.
            </p>
          </div>
        </div>
      )}

      {backupCodes.length > 0 && (
        <section className="panel mb-6 border-emerald-300 bg-emerald-50/70 p-5 sm:p-6" aria-live="polite">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-white">
                <ShieldCheck size={18} />
              </span>
              <div>
                <h2 className="font-display text-[19px] text-slate-900">Save your recovery backup codes</h2>
                <p className="mt-1 text-[12.5px] text-slate-700">
                  These 8 single-use codes are shown only once. Store them safely in case you lose your phone.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" className={btnSmall} onClick={() => copyText(backupCodes.join('\n'), 'Backup codes')}>
                <Copy size={13} /> Copy all
              </button>
              <button type="button" className={btnSmall} onClick={() => downloadBackupCodes(backupCodes)}>
                <Download size={13} /> Download .txt
              </button>
              <button type="button" className={btnSmall} onClick={() => setBackupCodes([])}>
                Done
              </button>
            </div>
          </div>
          <div className="mt-4 grid grid-cols-1 gap-2.5 min-[360px]:grid-cols-2 sm:grid-cols-4">
            {backupCodes.map((code) => (
              <div
                key={code}
                className="rounded-xl border border-emerald-200 bg-white px-3 py-2 text-center font-mono text-[13px] font-semibold tracking-wider text-slate-900"
              >
                {code}
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="grid items-start gap-5 xl:grid-cols-2">
        {/* Google Authenticator 2FA Section */}
        <section className="panel p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-3">
              <span
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${
                  currentUser?.totp_enabled
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                    : 'border-amber-200 bg-amber-50 text-amber-700'
                }`}
              >
                <Smartphone size={18} />
              </span>
              <div>
                <h2 className="font-display text-[19px] text-slate-900">Google Authenticator (2FA)</h2>
                <p className="text-[12px] text-slate-500">Time-based 6-digit verification code on every sign-in.</p>
              </div>
            </div>
            {currentUser?.totp_enabled ? (
              <Badge tone="sage" dot>
                Enabled
              </Badge>
            ) : (
              <Badge tone="gold" dot>
                Not enabled
              </Badge>
            )}
          </div>

          {currentUser?.totp_enabled ? (
            <div className="mt-5 space-y-4">
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 text-[12.5px] text-slate-700">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-slate-900">Authenticator app linked</span>
                  <span className="font-mono text-[11px] text-slate-500">
                    {currentUser.totp_enrolled_at ? `Since ${fmtDateTime(currentUser.totp_enrolled_at)}` : 'Active'}
                  </span>
                </div>
                <p className="mt-1.5 text-[12px] text-slate-600">
                  Recovery backup codes remaining:{' '}
                  <span className="font-mono font-semibold text-slate-900">{currentUser.backup_codes_remaining ?? 0}</span>
                </p>
              </div>

              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  className={btnGhost}
                  onClick={() => {
                    setRegenError('')
                    setRegenPassword('')
                    setRegenCode('')
                    setShowRegenModal(true)
                  }}
                >
                  <RefreshCw size={14} /> Regenerate backup codes
                </button>
                <button
                  type="button"
                  className={btnDanger}
                  onClick={() => {
                    setDisableError('')
                    setDisablePassword('')
                    setDisableCode('')
                    setShowDisableModal(true)
                  }}
                >
                  <ShieldAlert size={14} /> Disable 2FA
                </button>
              </div>
            </div>
          ) : !setupData ? (
            <div className="mt-5 space-y-4">
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4 text-[12.5px] leading-relaxed text-slate-600">
                Add Google Authenticator (or any compatible TOTP app) so signing in requires both your password and a rotating 6-digit code from your phone.
              </div>
              <button type="button" className={btnPrimary} disabled={setupBusy} onClick={startSetup}>
                <Smartphone size={15} /> {setupBusy ? 'Generating QR code…' : 'Set up Google Authenticator'}
              </button>
            </div>
          ) : (
            <div className="mt-5 space-y-5">
              <div className="rounded-2xl border border-slate-200 bg-slate-50 p-4">
                <p className="text-[12.5px] font-semibold text-slate-900">1 · Scan this QR code in Google Authenticator</p>
                <p className="mt-1 text-[12px] text-slate-600">
                  Open Google Authenticator on your phone, tap <strong>+</strong>, and choose <strong>Scan a QR code</strong>.
                </p>
                <div className="mt-4 flex flex-col items-center gap-4 sm:flex-row sm:items-start">
                  {setupData.qr_data_url && (
                    <div className="shrink-0 rounded-2xl border border-slate-200 bg-white p-3 shadow-sm">
                      <img src={setupData.qr_data_url} alt="Google Authenticator QR code" className="h-44 w-44" />
                    </div>
                  )}
                    <div className="min-w-0 w-full flex-1 space-y-2.5 text-[12px]">
                      <div>
                        <span className="text-[10.5px] font-bold uppercase tracking-wider text-slate-500">Or enter setup key manually</span>
                        <div className="mt-1 flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2">
                        <code className="min-w-0 flex-1 break-all font-mono text-[12px] font-semibold text-slate-900">
                          {setupData.secret}
                        </code>
                        <button
                          type="button"
                          className={btnSmall}
                          onClick={async () => {
                            if (await copyText(setupData.secret, 'Setup key')) {
                              setCopiedSecret(true)
                              setTimeout(() => setCopiedSecret(false), 2000)
                            }
                          }}
                        >
                          {copiedSecret ? <Check size={12} /> : <Copy size={12} />} {copiedSecret ? 'Copied' : 'Copy'}
                        </button>
                      </div>
                    </div>
                    <p className="text-[11.5px] text-slate-500">
                      Account: <span className="font-mono text-slate-700">{setupData.account}</span> · Issuer:{' '}
                      <span className="font-medium text-slate-700">{setupData.issuer}</span> · Type: Time-based (30s)
                    </p>
                  </div>
                </div>
              </div>

              <form onSubmit={submitEnable} method="POST" className="space-y-4">
                <p className="text-[12.5px] font-semibold text-slate-900">2 · Confirm with your password and 6-digit code</p>
                <div className="grid gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="enable-2fa-password" className="lbl">
                      Current password
                    </label>
                    <input
                      id="enable-2fa-password"
                      name="currentPassword"
                      type="password"
                      className={inputCls}
                      autoComplete="current-password"
                      required
                      value={enablePassword}
                      onChange={(e) => setEnablePassword(e.target.value)}
                    />
                  </div>
                  <div>
                    <label htmlFor="enable-2fa-code" className="lbl">
                      6-digit code from app
                    </label>
                    <input
                      id="enable-2fa-code"
                      name="otp"
                      type="text"
                      className={`${inputCls} font-mono text-[16px] tracking-[0.28em]`}
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      pattern="\d{6}"
                      maxLength={6}
                      required
                      value={enableCode}
                      onChange={(e) => setEnableCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                      placeholder="000000"
                    />
                  </div>
                </div>

                {enableError && (
                  <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12px] font-medium text-rose-700">
                    {enableError}
                  </p>
                )}

                <div className="flex flex-wrap gap-2">
                  <button type="submit" className={btnPrimary} disabled={setupBusy}>
                    <ShieldCheck size={14} /> {setupBusy ? 'Verifying…' : 'Verify & Enable 2FA'}
                  </button>
                  <button
                    type="button"
                    className={btnGhost}
                    onClick={() => {
                      setSetupData(null)
                      setEnableError('')
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            </div>
          )}
        </section>

        {/* Change Password & Sessions */}
        <div className="space-y-5">
          <form onSubmit={submitPassword} method="POST" className="panel p-5 sm:p-6">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-slate-200 bg-slate-50 text-slate-700">
                <KeyRound size={18} />
              </span>
              <div>
                <h2 className="font-display text-[19px] text-slate-900">Change password</h2>
                <p className="text-[12px] text-slate-500">Use at least 8 characters with letters and numbers (or 12+ characters).</p>
              </div>
            </div>

            <div className="mt-5 space-y-4">
              <div>
                <label htmlFor="curr-pw" className="lbl">
                  Current password
                </label>
                <input
                  id="curr-pw"
                  name="currentPassword"
                  type={showPw ? 'text' : 'password'}
                  className={inputCls}
                  autoComplete="current-password"
                  required
                  value={currPw}
                  onChange={(e) => setCurrPw(e.target.value)}
                />
              </div>

              <div className="grid gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="new-pw" className="lbl">
                    New password
                  </label>
                  <div className="relative">
                    <input
                      id="new-pw"
                      name="newPassword"
                      type={showPw ? 'text' : 'password'}
                      className={`${inputCls} !pr-10`}
                      autoComplete="new-password"
                      minLength={8}
                      required
                      value={newPw}
                      onChange={(e) => setNewPw(e.target.value)}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPw((v) => !v)}
                      aria-pressed={showPw}
                      aria-label={showPw ? 'Hide passwords' : 'Show passwords'}
                      className="absolute right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                    >
                      {showPw ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                </div>
                <div>
                  <label htmlFor="confirm-pw" className="lbl">
                    Confirm new password
                  </label>
                  <input
                    id="confirm-pw"
                    name="confirmPassword"
                    type={showPw ? 'text' : 'password'}
                    className={inputCls}
                    autoComplete="new-password"
                    minLength={8}
                    required
                    value={confirmPw}
                    onChange={(e) => setConfirmPw(e.target.value)}
                  />
                </div>
              </div>

              {pwError && (
                <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12px] font-medium text-rose-700">
                  {pwError}
                </p>
              )}

              <button type="submit" className={btnPrimary} disabled={pwBusy}>
                <KeyRound size={14} /> {pwBusy ? 'Updating…' : 'Update password'}
              </button>
            </div>
          </form>

          <section className="panel p-5 sm:p-6">
            <h2 className="font-display text-[19px] text-slate-900">Active sessions</h2>
            <p className="mt-1 text-[12px] leading-relaxed text-slate-500">
              If you signed in on a shared workshop tablet or lost a device, sign out all active sessions immediately.
            </p>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 bg-slate-50 px-4 py-3 text-[12px]">
              <div className="min-w-0 break-words">
                <span className="font-semibold text-slate-900">@{currentUser?.username}</span>
                <span className="ml-2 text-slate-500">
                  Last sign-in: {currentUser?.last_login_at ? fmtDateTime(currentUser.last_login_at) : 'Current session'}
                </span>
              </div>
              <button type="button" className={btnDanger} onClick={logoutAll}>
                <LogOut size={14} /> Sign out all devices
              </button>
            </div>
          </section>
        </div>
      </div>

      {showDisableModal && (
        <Modal
          title="Disable Google Authenticator 2FA"
          sub="Enter your current password and a valid authenticator or recovery code."
          onClose={() => setShowDisableModal(false)}
        >
          <form onSubmit={submitDisable} method="POST" className="space-y-4">
            <Field label="Current password *">
              <input
                type="password"
                className={inputCls}
                autoComplete="current-password"
                required
                autoFocus
                value={disablePassword}
                onChange={(e) => setDisablePassword(e.target.value)}
              />
            </Field>
            <Field label="6-digit authenticator code (or recovery code) *">
              <input
                type="text"
                className={`${inputCls} font-mono`}
                autoComplete="one-time-code"
                required
                value={disableCode}
                onChange={(e) => setDisableCode(e.target.value)}
                placeholder="123456 or XXXX-XXXX"
              />
            </Field>
            {disableError && (
              <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12px] font-medium text-rose-700">
                {disableError}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button type="button" className={btnGhost} onClick={() => setShowDisableModal(false)}>
                Cancel
              </button>
              <button type="submit" className={btnDanger} disabled={setupBusy}>
                {setupBusy ? 'Disabling…' : 'Disable 2FA'}
              </button>
            </div>
          </form>
        </Modal>
      )}

      {showRegenModal && (
        <Modal
          title="Regenerate backup codes"
          sub="This invalidates any previous unused backup codes."
          onClose={() => setShowRegenModal(false)}
        >
          <form onSubmit={submitRegen} method="POST" className="space-y-4">
            <Field label="Current password *">
              <input
                type="password"
                className={inputCls}
                autoComplete="current-password"
                required
                autoFocus
                value={regenPassword}
                onChange={(e) => setRegenPassword(e.target.value)}
              />
            </Field>
            <Field label="6-digit Google Authenticator code *">
              <input
                type="text"
                className={`${inputCls} font-mono tracking-[0.25em]`}
                inputMode="numeric"
                autoComplete="one-time-code"
                pattern="\d{6}"
                maxLength={6}
                required
                value={regenCode}
                onChange={(e) => setRegenCode(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
              />
            </Field>
            {regenError && (
              <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12px] font-medium text-rose-700">
                {regenError}
              </p>
            )}
            <div className="flex flex-wrap justify-end gap-2 pt-2">
              <button type="button" className={btnGhost} onClick={() => setShowRegenModal(false)}>
                Cancel
              </button>
              <button type="submit" className={btnPrimary} disabled={setupBusy}>
                {setupBusy ? 'Generating…' : 'Generate new codes'}
              </button>
            </div>
          </form>
        </Modal>
      )}
    </>
  )
}
