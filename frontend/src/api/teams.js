import client from './client.js'

export async function getTeams(orgId) {
	const { data } = await client.get('/teams', { params: { orgId } })
	return data
}

export async function createTeam(team) {
	const { data } = await client.post('/teams', team)
	return data
}

export async function updateTeam(teamId, team, orgId) {
	const { data } = await client.put(`/teams/${teamId}`, team, { params: { orgId } })
	return data
}

export async function deleteTeam(teamId, orgId, confirmRecords = false) {
	const params = { orgId }
	if (confirmRecords) params.confirmRecords = true
	await client.delete(`/teams/${teamId}`, { params })
}

export async function deleteImpact(teamId, orgId) {
	const { data } = await client.get(`/teams/${teamId}/delete-impact`, { params: { orgId } })
	return data
}

export async function listUsers() {
	const { data } = await client.get('/users')
	return data
}
