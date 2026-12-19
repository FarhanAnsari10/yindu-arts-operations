import { createContext, useCallback, useContext, useEffect, useRef } from 'react'

const NavigationContext = createContext({
  goBack: () => {},
  canGoBack: false,
  previousLabel: '',
  registerDirty: () => () => {},
  confirmLeave: () => true,
})

export function useNavigation() {
  return useContext(NavigationContext)
}

/**
 * Registers a form/page as having unsaved changes so navigating back or
 * switching sections prompts for confirmation before discarding work.
 */
export function useUnsavedChanges(isDirty, label = 'this page') {
  const { registerDirty } = useNavigation()
  const keyRef = useRef(`dirty-${Math.random().toString(36).slice(2, 9)}`)

  useEffect(() => {
    const unregister = registerDirty(keyRef.current, Boolean(isDirty), label)
    return unregister
  }, [isDirty, label, registerDirty])

  useEffect(() => {
    if (!isDirty) return
    const onBeforeUnload = (e) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [isDirty])
}

export function NavigationProvider({ value, children }) {
  return <NavigationContext.Provider value={value}>{children}</NavigationContext.Provider>
}

export function useDirtyRegistry() {
  const mapRef = useRef(new Map())

  const registerDirty = useCallback((id, isDirty, label) => {
    if (isDirty) {
      mapRef.current.set(id, label || 'this page')
    } else {
      mapRef.current.delete(id)
    }
    return () => {
      mapRef.current.delete(id)
    }
  }, [])

  const getDirtyLabel = useCallback(() => {
    if (mapRef.current.size === 0) return ''
    return [...mapRef.current.values()][0] || 'this page'
  }, [])

  const clearDirty = useCallback(() => {
    mapRef.current.clear()
  }, [])

  return { registerDirty, getDirtyLabel, clearDirty }
}
