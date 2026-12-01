// Mock axios adapter: maps /api method+url pairs onto the in-memory
// db and returns axios-shaped responses after a short delay.

import { db, delay, session } from './db.js'
import resolve from './routes.js'

export function mockAdapter(config) {
	return new Promise((resolveAdapter, reject) => {
		const url = (config.url ?? '').replace(/^\/+/, '')
		const key = `${(config.method ?? 'get').toUpperCase()} /${url}`
		const handler = resolve(key)
		const body = parseBody(config.data)
		const params = config.params ?? {}

		delay().then(async () => {
			if (!handler) {
				reject(error(config, 404, { detail: `No mock route for ${key}` }))
				return
			}
			if (session.token === null && !key.startsWith('POST /auth') && !key.startsWith('GET /auth/session') && key !== 'GET /health') {
				reject(error(config, 401, { detail: 'Not signed in' }))
				return
			}
			try {
				const data = await handler({ body, params, config })
				resolveAdapter({
					data,
					status: 200,
					statusText: 'OK',
					headers: {},
					config,
				})
			} catch (err) {
				if (err && err._mock) reject(error(config, err.status ?? 400, err.data))
				else reject(error(config, 500, { detail: String(err) }))
			}
		})
	})
}

function parseBody(data) {
	if (!data) return null
	if (typeof data === 'string') {
		try {
			return JSON.parse(data)
		} catch {
			return data
		}
	}
	return data
}

function error(config, status, data) {
	return Object.assign(new Error(`Request failed with status ${status}`), {
		config,
		response: { data, status, headers: {} },
		isAxiosError: true,
	})
}

export { db }
