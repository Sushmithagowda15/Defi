import { useState, useEffect, useRef } from 'react'
import PinInput from './PinInput'
import { setupPin } from '../utils/pinApi'
import { usePin } from '../context/PinContext'
import './PinModals.css'

export default function PinSetupModal({ isOpen, onClose }) {
  const { onPinSetupSuccess } = usePin()

  const [step, setStep] = useState(1) // 1 = enter pin, 2 = confirm pin
  const [pin, setPin] = useState('')
  const [confirmPin, setConfirmPin] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [success, setSuccess] = useState(false)
  const closeTimerRef = useRef(null)

  useEffect(() => {
    if (isOpen) {
      setStep(1)
      setPin('')
      setConfirmPin('')
      setError('')
      setLoading(false)
      setSuccess(false)
    } else if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [isOpen])

  useEffect(() => {
    return () => {
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current)
      }
    }
  }, [])

  if (!isOpen) return null

  const handleNext = () => {
    setError('')
    if (pin.length !== 6) {
      setError('Please enter all 6 digits of your transaction PIN.')
      return
    }
    setStep(2)
  }

  const handleBack = () => {
    setError('')
    setConfirmPin('')
    setStep(1)
  }

  const handleSubmit = async () => {
    setError('')

    if (confirmPin.length !== 6) {
      setError('Please enter all 6 digits to confirm your PIN.')
      return
    }

    if (pin !== confirmPin) {
      setError('PINs do not match. Please re-enter your confirmation.')
      return
    }

    try {
      setLoading(true)
      await setupPin({ pin, confirmPin })
      setSuccess(true)
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current)
      }
      closeTimerRef.current = setTimeout(() => {
        onPinSetupSuccess()
        if (onClose) onClose()
      }, 1400)
    } catch (err) {
      setError(err.data?.message || err.message || 'Failed to configure transaction PIN.')
    } finally {
      setLoading(false)
    }
  }

  const handleClose = () => {
    // Reset internal state
    setPin('')
    setConfirmPin('')
    setError('')
    setStep(1)
    setSuccess(false)
    if (onClose) onClose()
  }

  return (
    <div className="pin-modal-overlay">
      <div className="pin-modal-card">
        {onClose && (
          <button
            type="button"
            className="pin-modal-close-btn"
            onClick={handleClose}
            aria-label="Close"
          >
            ✕
          </button>
        )}

        <div className="pin-modal-header">
          <div className="pin-modal-icon-badge">🔒</div>
          <h2 className="pin-modal-title">
            {success
              ? 'Security PIN Configured!'
              : step === 1
              ? 'Create Transaction PIN'
              : 'Confirm Transaction PIN'}
          </h2>
          <p className="pin-modal-subtitle">
            {success
              ? 'Your transaction PIN is now active and protects all protocol actions.'
              : step === 1
              ? 'Set a 6-digit security PIN to authorize deposits, borrowing, repayments, and withdrawals.'
              : 'Re-enter your 6-digit PIN to confirm.'}
          </p>
        </div>

        {error && <div className="pin-alert-error">⚠️ {error}</div>}
        {success && (
          <div className="pin-alert-success">
            ✓ Transaction PIN set up successfully! Updating session...
          </div>
        )}

        {!success && (
          <>
            {step === 1 ? (
              <div>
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
                    className="pin-primary-btn"
                    onClick={handleNext}
                    disabled={pin.length !== 6 || loading}
                  >
                    Continue
                  </button>
                </div>
              </div>
            ) : (
              <div>
                <PinInput
                  value={confirmPin}
                  onChange={(val) => {
                    setConfirmPin(val)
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
                    onClick={handleBack}
                    disabled={loading}
                  >
                    Back
                  </button>

                  <button
                    type="button"
                    className="pin-primary-btn"
                    onClick={handleSubmit}
                    disabled={confirmPin.length !== 6 || loading}
                  >
                    {loading ? (
                      <>
                        <span className="pin-spinner" /> Configuring...
                      </>
                    ) : (
                      'Save & Activate PIN'
                    )}
                  </button>
                </div>
              </div>
            )}
          </>
        )}

        <div className="pin-helper-footer">
          DeFiLend Security • Protected by Bcrypt Encryption
        </div>
      </div>
    </div>
  )
}
