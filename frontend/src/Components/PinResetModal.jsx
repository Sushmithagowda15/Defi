import { useState, useEffect, useRef } from 'react'
import PinInput from './PinInput'
import VisibilityToggleButton from './VisibilityToggleButton'
import { requestPinReset, confirmPinReset } from '../utils/pinApi'
import { useWallet } from '../context/WalletContext'
import { usePin } from '../context/PinContext'
import './PinModals.css'

export default function PinResetModal({ isOpen, onClose }) {
  const { walletAddress } = useWallet()
  const { refreshPinStatus } = usePin()

  const [step, setStep] = useState(1) // 1 = request token, 2 = confirm reset
  const [resetToken, setResetToken] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [newPin, setNewPin] = useState('')
  const [confirmNewPin, setConfirmNewPin] = useState('')
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [loading, setLoading] = useState(false)
  const closeTimerRef = useRef(null)

  useEffect(() => {
    if (isOpen) {
      setStep(1)
      setResetToken('')
      setPassword('')
      setShowPassword(false)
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
    setStep(1)
    setResetToken('')
    setPassword('')
    setShowPassword(false)
    setNewPin('')
    setConfirmNewPin('')
    setError('')
    setSuccess('')
    if (onClose) onClose()
  }

  const handleSendCode = async () => {
    setError('')
    try {
      setLoading(true)
      await requestPinReset()
      setResetToken('')
      setPassword('')
      setShowPassword(false)
      setNewPin('')
      setConfirmNewPin('')
      setStep(2)
    } catch (err) {
      setError(err.data?.message || err.message || 'Failed to request PIN reset token.')
    } finally {
      setLoading(false)
    }
  }

  const handleConfirmReset = async (e) => {
    e.preventDefault()
    setError('')

    const trimmedToken = resetToken.trim()

    if (!trimmedToken) {
      setError('Please enter the reset token received in your email.')
      return
    }

    if (!/^[a-f0-9]{64}$/i.test(trimmedToken)) {
      setError(
        'Invalid reset token format. Please enter the 64-character hexadecimal token from your email.'
      )
      return
    }

    if (!password) {
      setError('Please enter your account password for security verification.')
      return
    }

    if (newPin.length !== 6) {
      setError('New PIN must contain exactly 6 digits.')
      return
    }

    if (newPin !== confirmNewPin) {
      setError('New PIN and confirmation PIN do not match.')
      return
    }

    try {
      setLoading(true)
      await confirmPinReset({
        resetToken: trimmedToken,
        password,
        newPin,
        confirmNewPin,
        walletAddress: walletAddress || undefined,
      })

      await refreshPinStatus()
      setShowPassword(false)
      setSuccess('Transaction PIN reset successfully! You can now use your new PIN.')
      if (closeTimerRef.current) {
        clearTimeout(closeTimerRef.current)
      }
      closeTimerRef.current = setTimeout(() => {
        handleClose()
      }, 1600)
    } catch (err) {
      setError(err.data?.message || err.message || 'Failed to reset PIN.')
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
          <div className="pin-modal-icon-badge">🛡️</div>
          <h2 className="pin-modal-title">Reset Transaction PIN</h2>
          <p className="pin-modal-subtitle">
            {step === 1
              ? 'Request a multi-factor recovery code sent to your registered email.'
              : 'Provide your recovery token, account password, and set your new PIN.'}
          </p>
        </div>

        {error && <div className="pin-alert-error">⚠️ {error}</div>}
        {success && <div className="pin-alert-success">✓ {success}</div>}

        {!success && (
          <>
            {step === 1 ? (
              <div>
                <p style={{ fontSize: '13px', color: '#94a3b8', lineHeight: '1.6', marginBottom: '20px' }}>
                  For security, PIN reset requires multi-factor authorization including email token verification and account password verification.
                </p>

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
                    type="button"
                    className="pin-primary-btn"
                    onClick={handleSendCode}
                    disabled={loading}
                  >
                    {loading ? (
                      <>
                        <span className="pin-spinner" /> Sending Token...
                      </>
                    ) : (
                      'Send Reset Token to Email'
                    )}
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleConfirmReset} autoComplete="off">
                <div className="pin-field-group">
                  <label htmlFor="pin-reset-verification-token" className="pin-field-label">
                    Email Reset Token (64 hex characters)
                  </label>
                  <input
                    id="pin-reset-verification-token"
                    name="verification_token"
                    type="text"
                    className="pin-text-input"
                    placeholder="Enter 64-character reset token from email"
                    value={resetToken}
                    onChange={(e) => {
                      setResetToken(e.target.value)
                      setError('')
                    }}
                    disabled={loading}
                    autoComplete="one-time-code"
                    autoCapitalize="none"
                    autoCorrect="off"
                    spellCheck={false}
                    data-lpignore="true"
                    data-1p-ignore="true"
                    data-form-type="other"
                    required
                  />
                </div>

                <div className="pin-field-group">
                  <label htmlFor="pin-reset-account-password" className="pin-field-label">
                    Account Password
                  </label>
                  <div className="pin-password-input-wrapper">
                    <input
                      id="pin-reset-account-password"
                      name="account_verification_secret"
                      type={showPassword ? 'text' : 'password'}
                      className="pin-text-input pin-password-input"
                      placeholder="Enter your DeFiLend account password"
                      value={password}
                      onChange={(e) => {
                        setPassword(e.target.value)
                        setError('')
                      }}
                      disabled={loading}
                      autoComplete="new-password"
                      data-lpignore="true"
                      data-1p-ignore="true"
                      data-form-type="other"
                      required
                    />
                    <VisibilityToggleButton
                      visible={showPassword}
                      onToggle={() => setShowPassword((prev) => !prev)}
                      disabled={loading}
                      className="pin-inline-visibility-btn"
                      showLabel="Show password"
                      hideLabel="Hide password"
                    />
                  </div>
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
                    onClick={() => {
                      setError('')
                      setShowPassword(false)
                      setStep(1)
                    }}
                    disabled={loading}
                  >
                    Back
                  </button>

                  <button
                    type="submit"
                    className="pin-primary-btn"
                    disabled={
                      !resetToken.trim() ||
                      !password ||
                      newPin.length !== 6 ||
                      confirmNewPin.length !== 6 ||
                      loading
                    }
                  >
                    {loading ? (
                      <>
                        <span className="pin-spinner" /> Verifying...
                      </>
                    ) : (
                      'Reset & Activate PIN'
                    )}
                  </button>
                </div>
              </form>
            )}
          </>
        )}
      </div>
    </div>
  )
}
