import { useState, useEffect, useRef } from 'react'
import PinInput from './PinInput'
import { changePin } from '../utils/pinApi'
import './PinModals.css'

export default function PinChangeModal({ isOpen, onClose }) {
  const [currentPin, setCurrentPin] = useState('')
  const [newPin, setNewPin] = useState('')
  const [confirmNewPin, setConfirmNewPin] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [loading, setLoading] = useState(false)
  const closeTimerRef = useRef(null)

  useEffect(() => {
    if (isOpen) {
      setCurrentPin('')
      setNewPin('')
      setConfirmNewPin('')
      setError('')
      setSuccess('')
      setLoading(false)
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

  const handleClose = () => {
    setCurrentPin('')
    setNewPin('')
    setConfirmNewPin('')
    setError('')
    setSuccess('')
    if (onClose) onClose()
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')

    if (currentPin.length !== 6) {
      setError('Please enter your current 6-digit transaction PIN.')
      return
    }

    if (newPin.length !== 6) {
      setError('Please enter your new 6-digit transaction PIN.')
      return
    }

    if (newPin !== confirmNewPin) {
      setError('New PIN and confirmation PIN do not match.')
      return
    }

    if (currentPin === newPin) {
      setError('New PIN must be different from your current PIN.')
      return
    }

    try {
      setLoading(true)
      await changePin({ currentPin, newPin, confirmNewPin })
      setSuccess('Transaction PIN updated successfully!')
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current)
      }
      closeTimerRef.current = setTimeout(() => {
        handleClose()
      }, 1500)
    } catch (err) {
      setError(err.data?.message || err.message || 'Failed to change PIN.')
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
          <div className="pin-modal-icon-badge">🔄</div>
          <h2 className="pin-modal-title">Change Transaction PIN</h2>
          <p className="pin-modal-subtitle">
            Enter your current PIN and choose a new 6-digit security PIN.
          </p>
        </div>

        {error && <div className="pin-alert-error">⚠️ {error}</div>}
        {success && <div className="pin-alert-success">✓ {success}</div>}

        {!success && (
          <form onSubmit={handleSubmit}>
            <div className="pin-field-group">
              <label className="pin-field-label">Current PIN</label>
              <PinInput
                value={currentPin}
                onChange={(val) => {
                  setCurrentPin(val)
                  setError('')
                }}
                disabled={loading}
              />
            </div>

            <div className="pin-field-group">
              <label className="pin-field-label">New 6-Digit PIN</label>
              <PinInput
                value={newPin}
                onChange={(val) => {
                  setNewPin(val)
                  setError('')
                }}
                disabled={loading}
              />
            </div>

            <div className="pin-field-group">
              <label className="pin-field-label">Confirm New PIN</label>
              <PinInput
                value={confirmNewPin}
                onChange={(val) => {
                  setConfirmNewPin(val)
                  setError('')
                }}
                disabled={loading}
              />
            </div>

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
                disabled={
                  currentPin.length !== 6 ||
                  newPin.length !== 6 ||
                  confirmNewPin.length !== 6 ||
                  loading
                }
              >
                {loading ? (
                  <>
                    <span className="pin-spinner" /> Updating...
                  </>
                ) : (
                  'Update PIN'
                )}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  )
}
