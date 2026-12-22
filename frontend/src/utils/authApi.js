const AUTH_BASE_URL = '/api/auth'

async function requestAuthJson(path, options, fallbackMessage) {
  const response = await fetch(`${AUTH_BASE_URL}${path}`, options)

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
 * Register a new user
 * @param {Object} credentials - { name, email, password }
 */
export async function registerUser({ name, email, password }) {
  return requestAuthJson(
    '/register',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ name, email, password }),
    },
    'Registration failed'
  )
}

/**
 * Verify user email address with cryptographic token
 * @param {string} token
 */
export async function verifyEmail(token) {
  return requestAuthJson(
    '/verify-email',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ token }),
    },
    'Email verification failed'
  )
}

/**
 * Resend verification email
 * @param {string} email
 */
export async function resendVerification(email) {
  return requestAuthJson(
    '/resend-verification',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email }),
    },
    'Failed to resend verification email'
  )
}

/**
 * Login user
 * @param {Object} credentials - { email, password }
 */
export async function loginUser({ email, password }) {
  return requestAuthJson(
    '/login',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email, password }),
    },
    'Login failed'
  )
}

/**
 * Request password reset email
 * @param {string} email
 */
export async function forgotPassword(email) {
  return requestAuthJson(
    '/forgot-password',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email }),
    },
    'Password reset request failed'
  )
}

/**
 * Reset password using token
 * @param {Object} payload - { token, newPassword }
 */
export async function resetPassword({ token, newPassword }) {
  return requestAuthJson(
    '/reset-password',
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ token, newPassword }),
    },
    'Password reset failed'
  )
}

/**
 * Get current authenticated user profile
 * @param {string} token - JWT token
 */
export async function getCurrentUser(token) {
  return requestAuthJson(
    '/me',
    {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
    },
    'Failed to fetch user session'
  )
}
