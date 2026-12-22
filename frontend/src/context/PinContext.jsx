import { createContext, useContext, useState, useEffect, useCallback } from 'react'
import { useAuth } from './AuthContext'
import { getPinStatus } from '../utils/pinApi'

const PinContext = createContext(null)

export function PinProvider({ children }) {
  const { isAuthenticated, user } = useAuth()

  const [hasPin, setHasPin] = useState(null) // null = unknown/loading, boolean
  const [isLocked, setIsLocked] = useState(false)
  const [lockedUntil, setLockedUntil] = useState(null)
  const [failedAttempts, setFailedAttempts] = useState(0)
  const [loading, setLoading] = useState(false)

  // Modals state
  const [isPinSetupOpen, setIsPinSetupOpen] = useState(false)
  const [isPinChangeOpen, setIsPinChangeOpen] = useState(false)
  const [isPinResetOpen, setIsPinResetOpen] = useState(false)

  // Refresh status function
  const refreshPinStatus = useCallback(async () => {
    if (!isAuthenticated) {
      setHasPin(null)
      setIsLocked(false)
      setLockedUntil(null)
      setFailedAttempts(0)
      return
    }

    try {
      setLoading(true)
      const data = await getPinStatus()
      setHasPin(data.hasPin)
      setIsLocked(Boolean(data.isLocked))
      setLockedUntil(data.lockedUntil || null)
      setFailedAttempts(data.failedAttempts || 0)

      // If user is authenticated and has no PIN, prompt initial setup
      if (data.hasPin === false) {
        setIsPinSetupOpen(true)
      }
      return data
    } catch (err) {
      console.warn('Failed to load transaction PIN status:', err.message)
    } finally {
      setLoading(false)
    }
  }, [isAuthenticated])

  // Load PIN status whenever user or authentication state changes
  useEffect(() => {
    if (isAuthenticated) {
      refreshPinStatus()
    } else {
      setHasPin(null)
      setIsLocked(false)
      setLockedUntil(null)
      setFailedAttempts(0)
      setIsPinSetupOpen(false)
      setIsPinChangeOpen(false)
      setIsPinResetOpen(false)
    }
  }, [isAuthenticated, user?.id, refreshPinStatus])

  const openPinSetup = () => setIsPinSetupOpen(true)
  const closePinSetup = () => setIsPinSetupOpen(false)

  const openPinChange = () => setIsPinChangeOpen(true)
  const closePinChange = () => setIsPinChangeOpen(false)

  const openPinReset = () => setIsPinResetOpen(true)
  const closePinReset = () => setIsPinResetOpen(false)

  const onPinSetupSuccess = () => {
    setHasPin(true)
    setIsLocked(false)
    setLockedUntil(null)
    setFailedAttempts(0)
    setIsPinSetupOpen(false)
  }

  const value = {
    hasPin,
    isLocked,
    lockedUntil,
    failedAttempts,
    loading,
    refreshPinStatus,
    isPinSetupOpen,
    openPinSetup,
    closePinSetup,
    onPinSetupSuccess,
    isPinChangeOpen,
    openPinChange,
    closePinChange,
    isPinResetOpen,
    openPinReset,
    closePinReset,
  }

  return <PinContext.Provider value={value}>{children}</PinContext.Provider>
}

export function usePin() {
  const context = useContext(PinContext)
  if (!context) {
    throw new Error('usePin must be used within a PinProvider')
  }
  return context
}
