// Axios instance with the same shape the real backend will use:
// cookies, JSON, 401 single-flight refresh. Requests are served by the
// mock adapter; flip USE_MOCK to false once FastAPI implements /api.

import axios from 'axios'
import { mockAdapter } from './mock/adapter.js'

export const USE_MOCK = true

const client = axios.create({
	baseURL: '/api',
	withCredentials: true,
	adapter: USE_MOCK ? mockAdapter : undefined,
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

export default client
