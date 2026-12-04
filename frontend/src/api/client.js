// Axios instance for the real FastAPI backend: cookies, JSON, and a
// single-flight 401 refresh. Requests go through the Vite dev-server
// proxy to http://localhost:8000.

import axios from 'axios'

const client = axios.create({
  baseURL: '/api',
  withCredentials: true,
})

// Single-flight token refresh: parallel 401s wait for one refresh call
// (refresh tokens rotate, so two parallel refreshes would invalidate
// each other).
let refreshPromise = null

client.interceptors.response.use(
  (response) => response,
  async (error) => {
    const { config, response } = error
    // Auth calls report their own failures; retrying them with a
    // refreshed session would hide login errors.
    const isAuthCall = config?.url?.startsWith('/auth/')
    if (
      response?.status === 401 &&
      !isAuthCall &&
      config &&
      !config._retried
    ) {
      config._retried = true
      try {
        refreshPromise ??= client.post('/auth/refresh').finally(() => {
          refreshPromise = null
        })
        await refreshPromise
        return client(config)
      } catch {
        window.dispatchEvent(new CustomEvent('auth:signout'))
      }
    }
    return Promise.reject(error)
  },
)

export async function refreshSession() {
  await client.post('/auth/refresh')
}

export default client
