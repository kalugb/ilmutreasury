import client from './client.js'

export async function getSession() {
	try {
		const { data } = await client.get('/auth/session')
		return data
	} catch {
		return null
	}
}

export async function signin({ username, password, code, remember }) {
	const { data } = await client.post('/auth/signin', { username, password, code, remember })
	return data
}

export async function signup({ username, displayName, email, password }) {
	const { data } = await client.post('/auth/signup', { username, displayName, email, password })
	return data
}

export async function verify({ email, code }) {
	const { data } = await client.post('/auth/verify', { email, code })
	return data
}

export async function forgotPassword({ email }) {
	const { data } = await client.post('/auth/forgot', { email })
	return data
}

export async function resetPassword({ email, code, password }) {
	const { data } = await client.post('/auth/reset', { email, code, password })
	return data
}

export async function signout() {
	await client.post('/auth/signout')
}
