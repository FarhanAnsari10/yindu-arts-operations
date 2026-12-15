import { useCallback, useEffect, useRef, useState } from 'react'
import jsQR from 'jsqr'
import { Camera, Flashlight, FlashlightOff, ImagePlus, Keyboard, QrCode, ScanLine, Square, Trash2, TriangleAlert, X } from 'lucide-react'
import { fmtDateTime, fmtINR, useStore } from '../lib/store.jsx'
import { Badge, EmptyState, Field, PageHeader, btnGhost, btnPrimary, btnSmall, inputCls } from '../components/ui.jsx'

const SCAN_KEY = 'yindu-erp-scans-v1'
const loadScans = () => {
  try {
    return JSON.parse(localStorage.getItem(SCAN_KEY) || '[]')
  } catch {
    return []
  }
}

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
  const [result, setResult] = useState(null)
  const [scans, setScans] = useState(loadScans)

  const findModel = useCallback(
    (code) => {
      const c = String(code || '').trim()
      const modelNoMatch = c.match(/YN-\d+/i)?.[0]
      const qrMatch = c.match(/YGR-[A-Z0-9-]+/i)?.[0]
      return (
        db.models.find(
          (m) =>
            m.qrId.toLowerCase() === c.toLowerCase() ||
            (qrMatch && m.qrId.toLowerCase() === qrMatch.toLowerCase()) ||
            m.modelNo.toLowerCase() === c.toLowerCase() ||
            (modelNoMatch && m.modelNo.toLowerCase() === modelNoMatch.toLowerCase()),
        ) || null
      )
    },
    [db.models],
  )

  const handleCode = useCallback(
    (code, via) => {
      const model = findModel(code)
      const scan = { id: `scan-${Date.now()}`, code: String(code).slice(0, 160), modelNo: model?.modelNo || '', via, at: new Date().toISOString() }
      setScans((prev) => {
        const next = [scan, ...prev].slice(0, 30)
        try {
          localStorage.setItem(SCAN_KEY, JSON.stringify(next))
        } catch {
          /* ignore */
        }
        return next
      })
      setResult({ model, code: scan.code, via })
      addActivity('QR scanned', model ? `${model.modelNo} · ${model.name} (via ${via})` : `Unknown code ${scan.code} (via ${via})`)
      if (db.settings.scanFeedback) {
        try {
          const ctx = new (window.AudioContext || window.webkitAudioContext)()
          const o = ctx.createOscillator()
          o.frequency.value = 880
          o.connect(ctx.destination)
          o.start()
          o.stop(ctx.currentTime + 0.08)
        } catch {
          /* ignore */
        }
      }
      if (model) showToast(`Found ${model.modelNo} — ${model.name}`)
      else showToast('Code not in catalogue — no matching model.')
    },
    [findModel, addActivity, db.settings.scanFeedback, showToast],
  )

  const stopCamera = useCallback(() => {
    clearInterval(timerRef.current)
    timerRef.current = null
    streamRef.current?.getTracks().forEach((t) => t.stop())
    streamRef.current = null
    if (videoRef.current) videoRef.current.srcObject = null
    setCameraOn(false)
    setTorchOn(false)
  }, [])

  const startCamera = async () => {
    setCameraError('')
    setResult(null)
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false })
      streamRef.current = stream
      if (videoRef.current) {
        videoRef.current.srcObject = stream
        await videoRef.current.play().catch(() => {})
      }
      setCameraOn(true)
      const canvas = document.createElement('canvas')
      timerRef.current = setInterval(() => {
        const v = videoRef.current
        if (!v || v.readyState < 2) return
        canvas.width = v.videoWidth || 640
        canvas.height = v.videoHeight || 480
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        ctx.drawImage(v, 0, 0, canvas.width, canvas.height)
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height)
        const code = jsQR(img.data, img.width, img.height)
        if (code?.data) {
          handleCode(code.data, 'camera')
          stopCamera()
        }
      }, 280)
    } catch {
      setCameraError('Camera unavailable or permission denied. Use “Upload QR photo” or type the model/QR code below.')
    }
  }

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks?.()[0]
    if (!track) return showToast('Start the camera first.')
    try {
      await track.applyConstraints({ advanced: [{ torch: !torchOn }] })
      setTorchOn(!torchOn)
    } catch {
      showToast('Torch is not supported on this camera/device.')
    }
  }

  const decodeFile = (file) =>
    new Promise((resolve) => {
      const img = new Image()
      img.onload = () => {
        const canvas = document.createElement('canvas')
        canvas.width = img.width
        canvas.height = img.height
        const ctx = canvas.getContext('2d', { willReadFrequently: true })
        ctx.drawImage(img, 0, 0)
        const code = jsQR(ctx.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)
        resolve(code?.data || null)
      }
      img.onerror = () => resolve(null)
      img.src = URL.createObjectURL(file)
    })

  const onUpload = async (e) => {
    const f = e.target.files?.[0]
    e.target.value = ''
    if (!f) return
    const code = await decodeFile(f)
    if (code) handleCode(code, 'photo upload')
    else showToast('No QR found in that photo — try a straighter, well-lit shot.')
  }

  const clearScans = () => {
    setScans([])
    try {
      localStorage.removeItem(SCAN_KEY)
    } catch {
      /* ignore */
    }
    showToast('Scan history cleared')
  }

  useEffect(() => () => stopCamera(), [stopCamera])

  return (
    <>
      <PageHeader
        eyebrow="Workshop floor"
        title={
          <>
            Scan <span className="font-serif font-semibold italic text-orange-600">Rack QR</span>
          </>
        }
        sub="Point your camera at any model label QR, upload a photo of a label, or type a model/QR code directly to open it."
      />

      <div className="grid items-start gap-5 xl:grid-cols-[1.4fr_1fr]">
        <section className="panel p-5 sm:p-6">
          <div className="relative overflow-hidden rounded-2xl bg-slate-900">
            {cameraOn ? (
              <video ref={videoRef} playsInline muted className="aspect-[4/3] w-full object-cover" aria-label="Camera preview" />
            ) : (
              <div ref={videoRef} className="flex aspect-[4/3] w-full flex-col items-center justify-center gap-3 text-slate-300">
                <span className="flex h-14 w-14 items-center justify-center rounded-2xl border border-white/10 bg-white/10 text-orange-300">
                  <ScanLine size={28} />
                </span>
                <p className="max-w-[320px] px-4 text-center text-[12.5px] leading-relaxed">
                  Camera is off. Start the camera to scan a label live, or upload a photo / enter the code manually.
                </p>
              </div>
            )}

            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <div className="h-44 w-44 rounded-2xl border-2 border-white/80 shadow-[0_0_0_9999px_rgba(15,23,42,0.4)]" />
            </div>

            {cameraOn && (
              <div className="absolute left-3.5 top-3.5">
                <Badge tone="sage" dot>
                  Scanning…
                </Badge>
              </div>
            )}
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            {!cameraOn ? (
              <button type="button" className={btnPrimary} onClick={startCamera}>
                <Camera size={14} /> Start camera
              </button>
            ) : (
              <>
                <button type="button" className={btnGhost} onClick={stopCamera}>
                  <Square size={13} /> Stop camera
                </button>
                <button type="button" className={btnGhost} onClick={toggleTorch}>
                  {torchOn ? <FlashlightOff size={14} /> : <Flashlight size={14} />} Torch
                </button>
              </>
            )}
            <button type="button" className={btnGhost} onClick={() => fileRef.current?.click()}>
              <ImagePlus size={14} /> Upload QR photo
            </button>
            <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={onUpload} />
          </div>

          {cameraError && (
            <p className="mt-3.5 flex items-start gap-2 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-[12px] font-medium text-amber-800">
              <TriangleAlert size={15} className="mt-0.5 shrink-0" />
              {cameraError}
            </p>
          )}

          <form
            className="mt-5 border-t border-slate-200 pt-5"
            onSubmit={(e) => {
              e.preventDefault()
              if (manual.trim()) handleCode(manual.trim(), 'manual entry')
            }}
          >
            <Field label="Manual code entry (QR ID or model number)">
              <div className="flex gap-2">
                <div className="relative flex-1">
                  <span className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" aria-hidden="true">
                    <Keyboard size={15} />
                  </span>
                  <input
                    className={`${inputCls} !pl-10 font-mono`}
                    value={manual}
                    onChange={(e) => setManual(e.target.value)}
                    placeholder="e.g. YN-4821 or YGR-YN-4821-8123"
                  />
                </div>
                <button type="submit" className={btnPrimary}>Open code</button>
              </div>
            </Field>
          </form>

          {result && (
            <div
              className={`mt-5 rounded-2xl border p-4 ${
                result.model ? 'border-emerald-200 bg-emerald-50' : 'border-rose-200 bg-rose-50'
              }`}
            >
              {result.model ? (
                <div className="flex flex-wrap items-center gap-4">
                  <img src={result.model.photos[0]} alt={result.model.name} className="h-16 w-20 rounded-xl bg-white object-contain p-1 ring-1 ring-slate-200" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone="sage" dot>
                        Matched · via {result.via}
                      </Badge>
                      <span className="font-mono text-[11px] font-medium text-slate-600">{result.model.qrId}</span>
                    </div>
                    <div className="mt-1.5 truncate text-[15px] font-semibold text-slate-900">{result.model.name}</div>
                    <div className="text-[11.5px] text-slate-600">
                      {result.model.modelNo} · {result.model.category} · {fmtINR(result.model.cost)}
                    </div>
                  </div>
                  <button type="button" className={btnPrimary} onClick={() => go('model-detail', { modelNo: result.model.modelNo })}>
                    <QrCode size={14} /> Open model
                  </button>
                </div>
              ) : (
                <div>
                  <Badge tone="rose" dot>
                    Not in catalogue · via {result.via}
                  </Badge>
                  <p className="mt-2 break-all font-mono text-[12px] font-semibold text-slate-900">{result.code}</p>
                  <p className="mt-1 text-[12px] text-slate-600">
                    No model carries this QR. Check the typed code or register the design in Add New Model.
                  </p>
                </div>
              )}
            </div>
          )}
        </section>

        <section className="panel overflow-hidden">
          <div className="flex items-start justify-between gap-2 px-5 pb-3.5 pt-5 sm:px-6">
            <div>
              <h2 className="font-display text-[19px] text-slate-900">Recent Floor Scans</h2>
              <p className="mt-0.5 text-[11.5px] text-slate-500">Latest scans from this device.</p>
            </div>
            {scans.length > 0 && (
              <button type="button" className={btnSmall} onClick={clearScans}>
                <Trash2 size={12} /> Clear
              </button>
            )}
          </div>
          {scans.length ? (
            <ul className="divide-y divide-slate-200 border-t border-slate-200">
              {scans.map((s) => {
                const m = db.models.find((x) => x.modelNo === s.modelNo)
                return (
                  <li key={s.id} className="flex items-center gap-3 px-5 py-3.5 transition hover:bg-slate-50 sm:px-6">
                    {m ? (
                      <img src={m.photos[0]} alt="" className="h-11 w-14 rounded-xl bg-slate-50 object-contain p-0.5 ring-1 ring-slate-200" />
                    ) : (
                      <span className="flex h-11 w-14 shrink-0 items-center justify-center rounded-xl bg-rose-50 text-rose-600">
                        <X size={16} />
                      </span>
                    )}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12.5px] font-semibold text-slate-900">{m ? `${m.modelNo} — ${m.name}` : s.code}</span>
                      <span className="block text-[11px] text-slate-500">
                        {fmtDateTime(s.at)} · {s.via}
                      </span>
                    </span>
                    {m && (
                      <button type="button" className={btnSmall} onClick={() => go('model-detail', { modelNo: m.modelNo })}>
                        Open
                      </button>
                    )}
                  </li>
                )
              })}
            </ul>
          ) : (
            <EmptyState
              icon={Camera}
              title="No scans yet"
              sub="Scan a label QR above — matched scans appear here and open the model in one tap."
            />
          )}
        </section>
      </div>
    </>
  )
}
