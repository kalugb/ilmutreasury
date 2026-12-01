import client from './client.js'

export async function getProfile() {
	const { data } = await client.get('/me')
	return data
}

export async function updateProfile({ displayName }) {
	const { data } = await client.patch('/me', { displayName })
	return data
}

// Google Drive connection (doc 09). The token never crosses the API;
// only the status shape does.
export async function driveStatus() {
	const { data } = await client.get('/users/me/google-drive')
	return data
}

export async function connectDrive() {
	const { data } = await client.post('/users/me/google-drive/connect')
	return data
}

export async function disconnectDrive() {
	const { data } = await client.delete('/users/me/google-drive')
	return data
}
