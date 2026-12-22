/**
 * Transaction PIN API Client
 * Interfaces with authenticated backend endpoints under /api/pin
 */

const PIN_BASE_URL = '/api/pin'

function getAuthHeaders() {
  const token = localStorage.getItem('defilend_auth_token')
  return {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
  }
}

async function requestPinJson(path, options, fallbackMessage) {
  const response = await fetch(`${PIN_BASE_URL}${path}`, {
    ...options,
    headers: getAuthHeaders(),
  })

  let data = null
  try {
    data = await response.json()
  } catch {
    data = null
  }

  if (!response.ok) {
    const error = new Error(data?.message || fallbackMessage)
    error.status = response.status
    error.data = data || {}
    throw error
  }

  return data || {}
}

/**
 * Fetch PIN configuration and lockout status for the authenticated user
 */
export async function getPinStatus() {
  return requestPinJson(
    '/status',
    { method: 'GET' },
    'Failed to fetch PIN status'
  )
}

/**
 * Perform initial one-time 6-digit transaction PIN configuration
 */
export async function setupPin({ pin, confirmPin }) {
  return requestPinJson(
    '/setup',
    {
      method: 'POST',
      body: JSON.stringify({ pin, confirmPin }),
    },
    'Failed to setup transaction PIN'
  )
}

/**
 * Verify transaction PIN before executing blockchain transaction.
 * Returns an action-bound single-use authorization ticket on success.
 */
export async function verifyPin({ pin, action }) {
  return requestPinJson(
    '/verify',
    {
      method: 'POST',
      body: JSON.stringify({ pin, action }),
    },
    'PIN verification failed'
  )
}

/**
 * Authorize and consume the single-use action-bound authorization ticket.
 * Must match the exact transaction action before MetaMask invocation.
 */
export async function authorizeTransactionTicket({ authTicket, action }) {
  return requestPinJson(
    '/authorize-transaction',
    {
      method: 'POST',
      body: JSON.stringify({ authTicket, action }),
    },
    'Transaction authorization failed'
  )
}

/**
 * Change transaction PIN after verifying the current PIN
 */
export async function changePin({ currentPin, newPin, confirmNewPin }) {
  return requestPinJson(
    '/change',
    {
      method: 'POST',
      body: JSON.stringify({ currentPin, newPin, confirmNewPin }),
    },
    'Failed to change transaction PIN'
  )
}

/**
 * Request a multi-factor PIN reset token dispatched to the user's verified email
 */
export async function requestPinReset() {
  return requestPinJson(
    '/reset-request',
    { method: 'POST' },
    'Failed to request PIN reset'
  )
}

/**
 * Confirm multi-factor PIN reset with email token + account password + wallet verification
 */
export async function confirmPinReset({
  resetToken,
  password,
  newPin,
  confirmNewPin,
  walletAddress,
}) {
  return requestPinJson(
    '/reset-confirm',
    {
      method: 'POST',
      body: JSON.stringify({
        resetToken,
        password,
        newPin,
        confirmNewPin,
        walletAddress,
      }),
    },
    'Failed to reset transaction PIN'
  )
}
