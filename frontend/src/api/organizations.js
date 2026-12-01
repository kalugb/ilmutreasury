import client from './client.js'

export async function listOrganizations() {
	const { data } = await client.get('/organizations')
	return data
}

export async function createOrganization({ name }) {
	const { data } = await client.post('/organizations', { name })
	return data
}

export async function renameOrganization(id, { name }) {
	const { data } = await client.patch(`/organizations/${id}`, { name })
	return data
}

export async function getDeleteImpact(id) {
	const { data } = await client.get(`/organizations/${id}/impact`)
	return data
}

export async function deleteOrganization(id) {
	const { data } = await client.delete(`/organizations/${id}`)
	return data
}
