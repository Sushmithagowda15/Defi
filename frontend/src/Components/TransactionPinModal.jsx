import { useState, useEffect } from 'react'
import PinInput from './PinInput'
import { verifyPin, authorizeTransactionTicket } from '../utils/pinApi'
import './PinModals.css'

export default function TransactionPinModal({
  isOpen,
  action = 'transaction',
  actionTitle = 'Authorize Transaction',
  onSuccess,
  onClose,
}) {
  const [pin, setPin] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [isLocked, setIsLocked] = useState(false)
  const [lockoutMsg, setLockoutMsg] = useState('')

  // Clear state when opened or closed
  useEffect(() => {
    if (isOpen) {
      setPin('')
      setError('')
      setIsLocked(false)
      setLockoutMsg('')
      setLoading(false)
    }
  }, [isOpen])

  if (!isOpen) return null

  const handleClose = () => {
    if (loading) return // Prevent closing mid-authorization
    setPin('')
    setError('')
    setIsLocked(false)
    if (onClose) onClose()
  }

  const handleSubmit = async (e) => {
    if (e) e.preventDefault()
    if (loading || isLocked) return

    if (pin.length !== 6) {
      setError('Please enter your complete 6-digit transaction PIN.')
      return
    }

    try {
      setLoading(true)
      setError('')

      // Step 1: Verify PIN on backend for this specific action
      const verifyData = await verifyPin({ pin, action })

      if (!verifyData.authorized || !verifyData.authTicket) {
        throw new Error('PIN verification was not authorized.')
      }

      // Step 2: Immediately authorize and consume the single-use ticket
      const authData = await authorizeTransactionTicket({
        authTicket: verifyData.authTicket,
        action,
      })

      if (!authData.authorized) {
        throw new Error(authData.message || 'Transaction authorization failed.')
      }

      // Step 3: Success! Close modal and execute the MetaMask transaction
      setPin('')
      if (onSuccess) {
        onSuccess(authData)
      }
    } catch (err) {
      const status = err.status || err.data?.status

      if (status === 423 || err.data?.isLocked) {
        setIsLocked(true)
        setLockoutMsg(
          err.data?.message ||
            'Transaction PIN is temporarily locked due to too many failed attempts.'
        )
      } else {
        setError(
          err.data?.message ||
            err.message ||
            'Incorrect transaction PIN. Please try again.'
        )
        // Reset entered pin so user can re-try cleanly
        setPin('')
      }
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="pin-modal-overlay">
      <div className="pin-modal-card">
        <button
          type="button"
          className="pin-modal-close-btn"
          onClick={handleClose}
          disabled={loading}
          aria-label="Close"
        >
          ✕
        </button>

        <div className="pin-modal-header">
          <div className={`pin-modal-icon-badge ${isLocked ? 'lockout' : ''}`}>
            {isLocked ? '⏳' : '🔐'}
          </div>

          <h2 className="pin-modal-title">
            {isLocked ? 'Security Lockout' : 'Verify Transaction PIN'}
          </h2>

          <p className="pin-modal-subtitle">
            {isLocked
              ? 'Too many failed attempts. Temporary lockout in effect.'
              : 'Enter your 6-digit PIN to authorize this blockchain transaction.'}
          </p>

          <span className="pin-action-tag">
            <span>Action:</span> {actionTitle || action}
          </span>
        </div>

        {isLocked ? (
          <div className="pin-alert-lockout">
            ⚠️ {lockoutMsg}
            <div style={{ marginTop: '8px', fontSize: '12px' }}>
              For security, transaction actions are temporarily disabled. Please try again after the lockout period expires.
            </div>
          </div>
        ) : (
          <>
            {error && <div className="pin-alert-error">⚠️ {error}</div>}

            <form onSubmit={handleSubmit}>
              <PinInput
                value={pin}
                onChange={(val) => {
                  setPin(val)
                  setError('')
                }}
                autoFocus
                disabled={loading}
                hasError={Boolean(error)}
              />

              <div className="pin-modal-actions">
                <button
                  type="button"
                  className="pin-secondary-btn"
                  onClick={handleClose}
                  disabled={loading}
                >
                  Cancel
                </button>

                <button
                  type="submit"
                  className="pin-primary-btn"
                  disabled={pin.length !== 6 || loading}
                >
                  {loading ? (
                    <>
                      <span className="pin-spinner" /> Verifying...
                    </>
                  ) : (
                    'Authorize & Proceed'
                  )}
                </button>
              </div>
            </form>
          </>
        )}

        <div className="pin-helper-footer">
          DeFiLend Security • MetaMask transaction will prompt after PIN authorization
        </div>
      </div>
    </div>
  )
}
