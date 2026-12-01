import client from './client.js'

// Organization API (doc 03). ownerId params are sent for contract
// compatibility but the server always takes the owner from the session.

export const organizationAPI = {
	getOrganization: (ownerId) =>
		client
			.get('/organizations', { params: { ownerId } })
			.then(({ data }) => data),

	createOrganization: (payload) =>
		client.post('/organizations', payload).then(({ data }) => data),

	updateOrganization: (orgId, payload) =>
		client.put(`/organizations/${orgId}`, payload).then(({ data }) => data),

	deleteOrganization: (orgId) =>
		client.delete(`/organizations/${orgId}`).then(({ data }) => data),

	deleteImpact: (orgId, ownerId) =>
		client
			.get(`/organizations/${orgId}/delete-impact`, { params: { ownerId } })
			.then(({ data }) => data),
}

export default organizationAPI
