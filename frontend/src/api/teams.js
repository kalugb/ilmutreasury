import client from './client.js'

export async function listTeams(orgId) {
	const { data } = await client.get(`/organizations/${orgId}/teams`)
	return data
}

export async function createTeam(orgId, payload) {
	const { data } = await client.post(`/organizations/${orgId}/teams`, payload)
	return data
}

export async function updateTeam(teamId, payload) {
	const { data } = await client.patch(`/teams/${teamId}`, payload)
	return data
}

export async function deleteTeam(teamId) {
	const { data } = await client.delete(`/teams/${teamId}`)
	return data
}

export async function listUsers() {
	const { data } = await client.get('/users')
	return data
}
