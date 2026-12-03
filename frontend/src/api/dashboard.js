import client from './client.js'

// Dashboard API (doc 05). The server always takes the owner from the
// session; an extra ownerId argument is accepted but ignored.

export const dashboardAPI = {
	getOverview: (orgId) =>
		client
			.get('/dashboard', { params: { orgId } })
			.then(({ data }) => data),
}

export default dashboardAPI
