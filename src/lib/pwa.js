import { useCallback, useEffect, useState } from 'react'

let deferredPrompt = null
const listeners = new Set()

const notify = () => {
  listeners.forEach((fn) => fn())
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    deferredPrompt = e
    notify()
  })

  window.addEventListener('appinstalled', () => {
    deferredPrompt = null
    notify()
  })
}

export function isStandaloneApp() {
  if (typeof window === 'undefined') return false
  return (
    window.matchMedia?.('(display-mode: standalone)')?.matches ||
    window.matchMedia?.('(display-mode: window-controls-overlay)')?.matches ||
    window.navigator?.standalone === true
  )
}

export function isIosDevice() {
  if (typeof navigator === 'undefined') return false
  const ua = navigator.userAgent || ''
  return /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
}

export function isAndroidDevice() {
  if (typeof navigator === 'undefined') return false
  return /Android/i.test(navigator.userAgent || '')
}

export function registerServiceWorker() {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return
  if (import.meta.env.DEV) return
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {})
  })
}

export function usePwaInstall() {
  const [installed, setInstalled] = useState(isStandaloneApp)
  const [canPrompt, setCanPrompt] = useState(() => Boolean(deferredPrompt))
  const [ios] = useState(isIosDevice)
  const [android] = useState(isAndroidDevice)

  useEffect(() => {
    const sync = () => {
      setInstalled(isStandaloneApp())
      setCanPrompt(Boolean(deferredPrompt))
    }
    listeners.add(sync)
    const mq = window.matchMedia?.('(display-mode: standalone)')
    const onMq = () => sync()
    mq?.addEventListener?.('change', onMq)
    sync()
    return () => {
      listeners.delete(sync)
      mq?.removeEventListener?.('change', onMq)
    }
  }, [])

  const promptInstall = useCallback(async () => {
    if (!deferredPrompt) return { supported: false, outcome: 'unavailable' }
    const evt = deferredPrompt
    deferredPrompt = null
    notify()
    await evt.prompt()
    const choice = await evt.userChoice.catch(() => ({ outcome: 'dismissed' }))
    if (choice?.outcome === 'accepted') {
      setInstalled(true)
    }
    return { supported: true, outcome: choice?.outcome || 'dismissed' }
  }, [])

  return {
    installed,
    canPrompt,
    ios,
    android,
    promptInstall,
  }
}
