import client from './client.js'

export async function session() {
  const { data } = await client.get('/auth/session')
  return data
}

export async function login(identifier, password, remember) {
  const { data } = await client.post('/auth/login', { identifier, password, remember })
  return data
}

export async function register(username, email, password) {
  const { data } = await client.post('/auth/register', { username, email, password })
  return data
}

export async function verifyEmail(email, code) {
  const { data } = await client.post('/auth/verify-email', { email, code })
  return data
}

export async function resendCode(email) {
  const { data } = await client.post('/auth/resend-code', { email })
  return data
}

export async function forgotPassword(email) {
  const { data } = await client.post('/auth/forgot-password', { email })
  return data
}

export async function resetPassword(email, code, newPassword) {
  const { data } = await client.post('/auth/reset-password', { email, code, newPassword })
  return data
}

export async function logout() {
  await client.post('/auth/logout')
}

export function googleUrl(remember) {
  return '/api/auth/google/start' + (remember ? '?remember=true' : '')
}

export async function getSession() {
  // Back-compat alias for callers written against the old name.
  try {
    return await session()
  } catch {
    return null
  }
}
