import { useCallback, useEffect, useRef, useState } from 'react'
import jsQR from 'jsqr'
import { Camera, Flashlight, FlashlightOff, ImagePlus, Keyboard, QrCode, ScanLine, Square, TriangleAlert, X } from 'lucide-react'
import { fmtDateTime, useStore } from '../lib/store.jsx'
import { Badge, EmptyState, Field, PageHeader, btnGhost, btnPrimary, btnSmall, inputCls } from '../components/ui.jsx'
import { fmtINR } from '../lib/store.jsx'

const SCAN_KEY = 'yindu-erp-scans-v1'
const loadScans = () => { try { return JSON.parse(localStorage.getItem(SCAN_KEY) || '[]') } catch { return [] } }

export default function QrScanner({ go }) {
  const { db, showToast, addActivity } = useStore()
  const videoRef = useRef(null)
  const streamRef = useRef(null)
  const timerRef = useRef(null)
  const fileRef = useRef(null)
  const [cameraOn, setCameraOn] = useState(false)
  const [torchOn, setTorchOn] = useState(false)
  const [cameraError, setCameraError] = useState('')
  const [manual, setManual] = useState('')
  const [result, setResult] = useState(null) // {model|null, code, via}
  const [scans, setScans] = useState(loadScans)

  const findModel = useCallback((code) => {
    const c = String(code || '').trim()
    const modelNoMatch = c.match(/YN-\d+/i)?.[0]
    const qrMatch = c.match(/YGR-[A-Z0-9-]+/i)?.[0]
    return db.models.find((m) =>
      m.qrId.toLowerCase() === c.toLowerCase()
      || (qrMatch && m.qrId.toLowerCase() === qrMatch.toLowerCase())
      || m.modelNo.toLowerCase() === c.toLowerCase()
      || (modelNoMatch && m.modelNo.toLowerCase() === modelNoMatch.toLowerCase()),
    ) || null
  }, [db.models])

  const handleCode = useCallback((code, via) => {
    const model = findModel(code)
    const scan = { id: `scan-${Date.now()}`, code: String(code).slice(0, 160), modelNo: model?.modelNo || '', via, at: new Date().toISOString() }
    setScans((prev) => {
      const next = [scan, ...prev].slice(0, 30)
      try { localStorage.setItem(SCAN_KEY, JSON.stringify(next)) } catch { /* ignore */ }
      return next
    })
    setResult({ model, code: scan.code, via })
    addActivity('QR scanned', model ? `${model.modelNo} · ${model.name} (via ${via})` : `Unknown code ${scan.code} (via ${via})`)
    if (db.settings.scanFeedback) { try { const ctx = new (window.AudioContext || window.webkitAudioContext)(); const o = ctx.createOscillator(); o.frequency.value = 880; o.connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 0.08) } catch { /* ignore */ } }
    if (model) showToast(`Found ${model.modelNo} — ${model.name}`)
    else showToast('Code not in catalogue — no matching model.')
  }, [findModel, addActivity, db.settings.scanFeedback, showToast])

  const stopCamera = useCallback(() => {
    clearInterval(timerRef.current); timerRef.current = null
    streamRef.current?.getTracks().forEach((t) => t.stop()); streamRef.current = null
    if (videoRef.current) videoRef.current.srcObject = null
    setCameraOn(false); setTorchOn(false)
  }, [])

  const startCamera = async () => {
    setCameraError(''); setResult(null)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
      streamRef.current = stream
      if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play().catch(() => {}) }
      setCameraOn(true)
      const canvas = document.createElement('canvas')
      timerRef.current = setInterval(() => {
        const v = videoRef.current
        if (!v || v.readyState < 2) return
        canvas.width = v.videoWidth || 640; canvas.height = v.videoHeight || 480
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        ctx.drawImage(v, 0, 0, canvas.width, canvas.height)
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height)
        const code = jsQR(img.data, img.width, img.height)
        if (code?.data) { handleCode(code.data, 'camera'); stopCamera() }
      }, 280)
    } catch (e) {
      setCameraError('Camera unavailable or permission denied. Use “Upload QR photo” or type the code below — both work without a camera.')
    }
  }

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks?.()[0]
    if (!track) return showToast('Start the camera first.')
    try { await track.applyConstraints({ advanced: [{ torch: !torchOn }] }); setTorchOn(!torchOn) }
    catch { showToast('Torch is not supported on this camera/device.') }
  }

  const decodeFile = (file) => new Promise((resolve) => {
    const img = new Image()
    img.onload = () => {
      const canvas = document.createElement('canvas'); canvas.width = img.width; canvas.height = img.height
      const ctx = canvas.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0)
      const code = jsQR(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)
      resolve(code?.data || null)
    }
    img.onerror = () => resolve(null)
    img.src = URL.createObjectURL(file)
  })

  const onUpload = async (e) => {
    const f = e.target.files?.[0]; e.target.value = ''
    if (!f) return
    const code = await decodeFile(f)
    if (code) handleCode(code, 'photo upload')
    else showToast('No QR found in that photo — try a straighter, well-lit shot.')
  }

  useEffect(() => () => stopCamera(), [stopCamera])

  return (
    <>
      <PageHeader
        eyebrow="Workshop floor"
        title={<>Scan <span className="italic text-clay">Rack QR</span></>}
        sub="Point the camera at any model label QR — after sign-in it opens that exact model. No camera? Upload a photo of the QR or type its code (e.g. YGR-2041… / YN-4821)."
      />

      <div className="grid items-start gap-4 xl:grid-cols-[1.4fr_1fr]">
        <section className="panel p-5 sm:p-6">
          <div className="relative overflow-hidden rounded-2xl bg-[#211e1b]">
            {cameraOn ? (
              <video ref={videoRef} playsInline muted className="aspect-[4/3] w-full object-cover" aria-label="Camera preview" />
            ) : (
              <div ref={videoRef} className="flex aspect-[4/3] w-full flex-col items-center justify-center gap-2 text-white/60">
                <ScanLine size={36} className="text-[#e4a17e]" />
                <p className="max-w-[300px] px-4 text-center text-[11px]">Camera is off. Start it to scan a rack label live, or use photo upload / manual code.</p>
              </div>
            )}
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="h-44 w-44 rounded-2xl border-2 border-white/80 shadow-[0_0_0_9999px_rgba(0,0,0,0.25)]" />
            </div>
            {cameraOn && <Badge tone="sage"><span className="absolute left-3 top-3 hidden" />Scanning…</Badge>}
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            {!cameraOn
              ? <button className={btnPrimary} onClick={startCamera}><Camera size={14} /> Start camera</button>
              : <><button className={btnGhost} onClick={stopCamera}><Square size={13} /> Stop camera</button>
                  <button className={btnGhost} onClick={toggleTorch}>{torchOn ? <FlashlightOff size={14} /> : <Flashlight size={14} />} Torch</button></>}
            <button className={btnGhost} onClick={() => fileRef.current?.click()}><ImagePlus size={14} /> Upload QR photo</button>
            <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={onUpload} />
          </div>
          {cameraError && <p className="mt-3 flex items-start gap-1.5 rounded-lg bg-[#fbf1df] px-3 py-2 text-[11px] font-medium text-[#ab7a2d]"><TriangleAlert size={13} className="mt-px shrink-0" />{cameraError}</p>}

          <form className="mt-5 border-t border-line/80 pt-5" onSubmit={(e) => { e.preventDefault(); if (manual.trim()) handleCode(manual.trim(), 'manual entry') }}>
            <Field label="Manual code entry (QR id or model number)">
              <div className="flex gap-2">
                <div className="relative flex-1"><span className="absolute left-3 top-1/2 -translate-y-1/2 text-[#91877e]"><Keyboard size={14} /></span>
                  <input className={`${inputCls} !pl-9 font-mono`} value={manual} onChange={(e) => setManual(e.target.value)} placeholder="e.g. YGR-YN-4821-8123" /></div>
                <button className={btnPrimary}>Open code</button>
              </div>
            </Field>
          </form>

          {result && (
            <div className={`mt-5 rounded-2xl border p-4 ${result.model ? 'border-sage/40 bg-[#f4f7f0]' : 'border-[#f3d9d0] bg-[#fdf3f0]'}`}>
              {result.model ? (
                <div className="flex flex-wrap items-center gap-4">
                  <img src={result.model.photos[0]} alt={result.model.name} className="h-16 w-24 rounded-xl object-cover" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2"><Badge tone="sage">Matched · via {result.via}</Badge><span className="font-mono text-[10px] text-muted">{result.model.qrId}</span></div>
                    <div className="mt-1 truncate text-[14px] font-semibold">{result.model.name}</div>
                    <div className="text-[10px] text-muted">{result.model.modelNo} · {result.model.category} · {fmtINR(result.model.cost)}</div>
                  </div>
                  <button className={btnPrimary} onClick={() => go('model-detail', { modelNo: result.model.modelNo })}><QrCode size={14} /> Open model</button>
                </div>
              ) : (
                <div>
                  <Badge tone="rose">Not in catalogue · via {result.via}</Badge>
                  <p className="mt-1.5 break-all font-mono text-[11px]">{result.code}</p>
                  <p className="mt-1 text-[11px] text-muted">No model carries this QR. Register the design in Add New Model (its QR is generated there), or check the typed code.</p>
                </div>
              )}
            </div>
          )}
        </section>

        <section className="panel overflow-hidden">
          <div className="px-5 pb-3 pt-5 sm:px-6">
            <h2 className="font-display text-[17px]">Recent Floor Scans</h2>
            <p className="mt-0.5 text-[10px] text-muted">This device’s scans, newest first. Every scan is also written to the activity log.</p>
          </div>
          {scans.length ? (
            <ul className="divide-y divide-line/70 border-t border-line/70">
              {scans.map((s) => {
                const m = db.models.find((x) => x.modelNo === s.modelNo)
                return (
                  <li key={s.id} className="flex items-center gap-3 px-5 py-3 sm:px-6">
                    {m ? <img src={m.photos[0]} alt="" className="h-10 w-14 rounded-lg object-cover" /> : <span className="flex h-10 w-14 items-center justify-center rounded-lg bg-[#f9e9e4] text-[#ba6245]"><X size={15} /></span>}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[11px] font-semibold">{m ? `${m.modelNo} — ${m.name}` : s.code}</span>
                      <span className="block text-[9px] text-muted">{fmtDateTime(s.at)} · {s.via}</span>
                    </span>
                    {m && <button className={btnSmall} onClick={() => go('model-detail', { modelNo: m.modelNo })}>Open</button>}
                  </li>
                )
              })}
            </ul>
          ) : <EmptyState icon={Camera} title="No scans yet" sub="Scan a label QR above — matched scans appear here and open the model in one tap." />}
        </section>
      </div>

      <p className="mt-4 text-[10px] leading-relaxed text-muted">Tip for printed labels: use QR Labels → Print. The payload carries the QR id + model number + deep link, so even a photocopied label resolves to the same record.</p>
    </>
  )
}
