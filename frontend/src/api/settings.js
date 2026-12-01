import client from './client.js'

export async function getProfile() {
	const { data } = await client.get('/me')
	return data
}

export async function updateProfile({ displayName }) {
	const { data } = await client.patch('/me', { displayName })
	return data
}

export async function getGoogleIntegration() {
	const { data } = await client.get('/me/google')
	return data
}

export async function connectGoogle() {
	const { data } = await client.post('/me/google/connect')
	return data
}

export async function disconnectGoogle() {
	const { data } = await client.post('/me/google/disconnect')
	return data
}
