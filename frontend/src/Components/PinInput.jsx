import { useRef, useState } from 'react'
import VisibilityToggleButton from './VisibilityToggleButton'
import './PinModals.css'

export default function PinInput({
  value = '',
  onChange,
  disabled = false,
  autoFocus = false,
  hasError = false,
}) {
  const [showPin, setShowPin] = useState(false)
  const inputRefs = useRef([])

  // Ensure an array of 6 characters
  const digits = Array.from({ length: 6 }, (_, i) => value[i] || '')

  const handleChange = (index, e) => {
    const char = e.target.value.slice(-1)

    // Allow only numeric digits
    if (!/^\d*$/.test(char)) return

    const newDigits = [...digits]
    newDigits[index] = char
    const newPin = newDigits.join('').slice(0, 6)

    onChange(newPin)

    // Move to next input if digit entered
    if (char && index < 5) {
      inputRefs.current[index + 1]?.focus()
    }
  }

  const handleKeyDown = (index, e) => {
    if (e.key === 'Backspace') {
      if (!digits[index] && index > 0) {
        // Move to previous input on backspace if current is empty
        inputRefs.current[index - 1]?.focus()
        const newDigits = [...digits]
        newDigits[index - 1] = ''
        onChange(newDigits.join(''))
      } else {
        const newDigits = [...digits]
        newDigits[index] = ''
        onChange(newDigits.join(''))
      }
    } else if (e.key === 'ArrowLeft' && index > 0) {
      inputRefs.current[index - 1]?.focus()
    } else if (e.key === 'ArrowRight' && index < 5) {
      inputRefs.current[index + 1]?.focus()
    }
  }

  const handlePaste = (e) => {
    e.preventDefault()
    const pasted = e.clipboardData.getData('text').trim()
    if (/^\d{1,6}$/.test(pasted)) {
      onChange(pasted.slice(0, 6))
      const targetIndex = Math.min(pasted.length, 5)
      inputRefs.current[targetIndex]?.focus()
    }
  }

  return (
    <div className={`pin-input-wrapper pin-input-container ${hasError ? 'error' : ''}`}>
      <div className="pin-digits-group">
        {digits.map((digit, index) => (
          <input
            key={index}
            ref={(el) => {
              inputRefs.current[index] = el
            }}
            type={showPin ? 'text' : 'password'}
            inputMode="numeric"
            pattern="\d*"
            maxLength={1}
            value={digit}
            disabled={disabled}
            autoFocus={autoFocus && index === 0}
            onChange={(e) => handleChange(index, e)}
            onKeyDown={(e) => handleKeyDown(index, e)}
            onPaste={handlePaste}
            className={`pin-digit-box ${digit ? 'filled' : ''} ${
              hasError ? 'error' : ''
            }`}
            autoComplete="off"
            aria-label={`PIN digit ${index + 1}`}
          />
        ))}
      </div>

      <VisibilityToggleButton
        visible={showPin}
        onToggle={() => setShowPin((prev) => !prev)}
        disabled={disabled}
        className="pin-toggle-visibility-btn"
        showLabel="Show PIN digits"
        hideLabel="Hide PIN digits"
      />
    </div>
  )
}
