// Axios instance for the real FastAPI backend: cookies, JSON, and a
// single-flight 401 refresh. Requests go through the Vite dev-server
// proxy to http://localhost:8000.

import axios from 'axios'

const client = axios.create({
	baseURL: '/api',
	withCredentials: true,
})

// Single-flight token refresh: parallel 401s wait for one refresh call.
let refreshPromise = null

client.interceptors.response.use(
	(response) => response,
	async (error) => {
		const { config, response } = error
		// The refresh call itself must not re-enter the refresh flow:
		// awaiting refreshPromise from inside refreshPromise deadlocks.
		const isRefreshCall = config?.url?.includes('/auth/refresh')
		if (
			response?.status === 401 &&
			!isRefreshCall &&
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
