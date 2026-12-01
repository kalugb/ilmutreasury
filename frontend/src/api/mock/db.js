// In-memory mock database behind the API layer. Latency and realistic
// club-finance data so the UI can be developed without the backend.
// When the FastAPI backend exists, delete this module and the mock
// adapter in client.js — resource modules keep the same shape.

let latency = 350
export function setMockLatency(ms) {
	latency = ms
}

export function delay(ms = latency) {
	return new Promise((resolve) => setTimeout(resolve, ms))
}

let idCounter = 100
export function nextId(prefix = 'id') {
	idCounter += 1
	return `${prefix}_${idCounter}`
}

const now = new Date()
const daysAgo = (n) => {
	const d = new Date(now)
	d.setDate(d.getDate() - n)
	return d.toISOString().slice(0, 10)
}

export const db = {
	users: [
		{
			id: 'user_1',
			userKey: 'user_1',
			username: 'danieltan',
			displayName: 'Daniel Tan',
			email: 'daniel.tan@club.edu.my',
		},
		{
			id: 'user_2',
			userKey: 'user_2',
			username: 'amirah',
			displayName: 'Amirah Yusof',
			email: 'amirah.y@club.edu.my',
		},
		{
			id: 'user_3',
			userKey: 'user_3',
			username: 'kevinw',
			displayName: 'Kevin Wong',
			email: 'kevin.wong@club.edu.my',
		},
		{
			id: 'user_4',
			userKey: 'user_4',
			username: 'priya',
			displayName: 'Priya Nair',
			email: 'priya.nair@club.edu.my',
		},
	],
	organizations: [
		{
			id: 'org_1',
			name: 'Robotics Club',
			createdAt: daysAgo(220),
			syncedAt: daysAgo(1),
		},
		{
			id: 'org_2',
			name: 'Debate Society',
			createdAt: daysAgo(90),
			syncedAt: daysAgo(3),
		},
	],
	snapshots: [
		{ id: 'snap_1', orgId: 'org_1', label: 'October close', date: daysAgo(30) },
	],
	teams: [
		{
			id: 'team_1',
			orgId: 'org_1',
			name: 'Logistics',
			budget: 1200,
			folderId: '1a2B3c Drive folder',
			members: [
				{ userId: 'user_2', role: 'Lead' },
				{ userId: 'user_3', role: 'Member' },
			],
		},
		{
			id: 'team_2',
			orgId: 'org_1',
			name: 'Events',
			budget: 1800,
			folderId: 'drive-events-folder',
			members: [{ userId: 'user_4', role: 'Lead' }],
		},
		{
			id: 'team_3',
			orgId: 'org_1',
			name: 'Marketing',
			budget: 600,
			folderId: null,
			members: [],
		},
		{
			id: 'team_4',
			orgId: 'org_2',
			name: 'Competitions',
			budget: 900,
			folderId: null,
			members: [{ userId: 'user_2', role: 'Lead' }],
		},
	],
	receipts: [
		{
			id: 'rec_1', orgId: 'org_1', teamId: 'team_1', date: daysAgo(2),
			filename: 'mamak-dinner.jpg', amount: 84.5, label: 'Team dinner',
			notes: 'Weekly build-night supper', source: 'drive', reimbursed: false,
			groupId: null, duplicateStatus: null,
		},
		{
			id: 'rec_2', orgId: 'org_1', teamId: 'team_1', date: daysAgo(4),
			filename: 'hardware-invoice.pdf', amount: 320, label: 'Motor controllers',
			notes: 'Two ESCs for the new chassis', source: 'drive', reimbursed: true,
			groupId: null, duplicateStatus: null,
		},
		{
			id: 'rec_3', orgId: 'org_1', teamId: 'team_2', date: daysAgo(5),
			filename: 'venue-booking.jpg', amount: 450, label: 'Competition hall',
			notes: 'Half-day booking for friendly', source: 'drive', reimbursed: true,
			groupId: null, duplicateStatus: null,
		},
		{
			id: 'rec_4', orgId: 'org_1', teamId: 'team_2', date: daysAgo(7),
			filename: 'poster-print.pdf', amount: null, label: 'Poster printing',
			notes: 'Awaiting shop invoice', source: 'drive', reimbursed: false,
			groupId: null, duplicateStatus: null,
		},
		{
			id: 'rec_5', orgId: 'org_1', teamId: 'team_2', date: daysAgo(7),
			filename: 'poster-print-copy.pdf', amount: null, label: 'Poster printing',
			notes: 'Possible double upload', source: 'drive', reimbursed: false,
			groupId: null, duplicateStatus: 'pending',
		},
		{
			id: 'rec_6', orgId: 'org_1', teamId: 'team_3', date: daysAgo(10),
			filename: 'insta-boost.jpg', amount: 120, label: 'Social ads',
			notes: 'Two-week Instagram campaign', source: 'drive', reimbursed: false,
			groupId: 'grp_1', duplicateStatus: null,
		},
		{
			id: 'rec_7', orgId: 'org_1', teamId: 'team_3', date: daysAgo(10),
			filename: 'tiktok-boost.jpg', amount: 95.4, label: 'Social ads',
			notes: '', source: 'upload', reimbursed: false,
			groupId: 'grp_1', duplicateStatus: null,
		},
		{
			id: 'rec_8', orgId: 'org_1', teamId: 'team_1', date: daysAgo(12),
			filename: 'solder-wire.jpg', amount: 46.9, label: 'Consumables',
			notes: 'Solder + heat shrink', source: 'drive', reimbursed: true,
			groupId: null, duplicateStatus: null,
		},
		{
			id: 'rec_9', orgId: 'org_1', teamId: 'team_1', date: daysAgo(13),
			filename: 'solder-wire-copy.jpg', amount: 46.9, label: 'Consumables',
			notes: 'Excluded duplicate of rec_8', source: 'drive', reimbursed: false,
			groupId: null, duplicateStatus: 'confirmed',
		},
		{
			id: 'rec_10', orgId: 'org_2', teamId: 'team_4', date: daysAgo(3),
			filename: 'training-room.jpg', amount: 200, label: 'Room rental',
			notes: 'Saturday training', source: 'upload', reimbursed: false,
			groupId: null, duplicateStatus: null,
		},
	],
	groups: [
		{ id: 'grp_1', orgId: 'org_1', teamId: 'team_3', name: 'Ad campaign — Oct' },
	],
	reimbursements: [
		{
			id: 'rb_1', orgId: 'org_1', name: 'Kevin — hardware run', teamId: 'team_1',
			receiptIds: ['rec_2'], date: daysAgo(3), amount: 320, status: 'reimbursed',
		},
		{
			id: 'rb_2', orgId: 'org_1', name: 'Priya — venue deposit', teamId: 'team_2',
			receiptIds: ['rec_3'], date: daysAgo(6), amount: 450, status: 'reimbursed',
		},
		{
			id: 'rb_3', orgId: 'org_1', name: 'Amirah — consumables', teamId: 'team_1',
			receiptIds: ['rec_8'], date: daysAgo(11), amount: 46.9, status: 'pending',
		},
		{
			id: 'rb_4', orgId: 'org_1', name: 'Missing proof claim', teamId: 'team_2',
			receiptIds: ['rec_4', 'rec_999'], date: daysAgo(8), amount: 75, status: 'pending',
		},
	],
	cashIn: [
		{
			id: 'ci_1', orgId: 'org_1', name: 'Club fund top-up', source: 'Bursary',
			amount: 2500, date: daysAgo(20), proof: 'proof-topup.jpg',
		},
		{
			id: 'ci_2', orgId: 'org_1', name: 'Sponsorship — TechCorp', source: 'Sponsor',
			amount: 1500, date: daysAgo(45), proof: 'proof-sponsor.jpg',
		},
		{
			id: 'ci_3', orgId: 'org_2', name: 'Membership dues', source: 'Members',
			amount: 640, date: daysAgo(30), proof: null,
		},
	],
	aiHistory: [
		{
			id: 'ai_1', orgId: 'org_1', kind: 'scan', title: 'poster-print.pdf',
			date: daysAgo(7), trigger: 'manual', teamId: 'team_2', receiptId: 'rec_4',
			result: 'No amount found — shop invoice expected next week.', status: 'failed',
		},
		{
			id: 'ai_2', orgId: 'org_1', kind: 'scan', title: 'mamak-dinner.jpg',
			date: daysAgo(2), trigger: 'manual', teamId: 'team_1', receiptId: 'rec_1',
			result: 'Read RM84.50, 2026-11-29, Kedai Makan Ali.' , status: 'succeeded',
		},
		{
			id: 'ai_3', orgId: 'org_1', kind: 'bulk', title: 'Bulk scan — 4 files',
			date: daysAgo(5), trigger: 'bulk', teamId: 'team_2', receiptIds: ['rec_3', 'rec_4', 'rec_5', 'rec_6'],
			result: '3 of 4 filled. 1 needed a manual amount.', status: 'finished',
		},
	],
	conversations: [
		{
			id: 'conv_1', orgId: 'org_1', title: 'October spending summary',
			createdAt: daysAgo(3), status: 'finished',
			messages: [
				{ id: 'm_1', role: 'user', text: 'Summarise what we spent in October.', at: daysAgo(3) },
				{
					id: 'm_2', role: 'assistant',
					text: '**October at a glance**\n\n- Total spent: **RM912.80** across 8 receipts\n- Largest: venue booking for the friendly (RM450.00)\n- Logistics is RM9.40 under its RM300 remaining budget\n\nOne receipt (*poster-print.pdf*) still has no amount set.',
					at: daysAgo(3),
				},
			],
		},
	],
	googleConnected: true,
	googleEmail: 'daniel.tan@club.edu.my',
}

// session store (auth). The token is persisted so reloads keep the
// user signed in: sessionStorage by default, localStorage when
// "Remember me" was checked (survives browser restarts).
const TOKEN_KEY = 'mock:session-token'
const SIGNED_OUT_KEY = 'mock:signed-out'

function readStoredToken() {
	try {
		return sessionStorage.getItem(TOKEN_KEY) ?? localStorage.getItem(TOKEN_KEY)
	} catch {
		return null
	}
}

function readSignedOut() {
	try {
		return sessionStorage.getItem(SIGNED_OUT_KEY) === '1'
	} catch {
		return false
	}
}

export function setSession(userId, remember = false) {
	session.token = userId
	session.remember = remember
	session.signedOut = false
	try {
		sessionStorage.removeItem(TOKEN_KEY)
		localStorage.removeItem(TOKEN_KEY)
		sessionStorage.removeItem(SIGNED_OUT_KEY)
		if (userId !== null) {
			const store = remember ? localStorage : sessionStorage
			store.setItem(TOKEN_KEY, userId)
		}
	} catch {
		// Storage unavailable: session stays in memory for this page only.
	}
}

export function clearSession() {
	setSession(null)
	// Explicit sign-out must survive reloads, unlike the dev auto-login.
	session.signedOut = true
	try {
		sessionStorage.setItem(SIGNED_OUT_KEY, '1')
	} catch {
		/* ignore */
	}
}

// Default dev user (first seeded user) is signed in whenever no stored
// token exists and the user has not explicitly signed out, so the app
// never blocks on the login screen.
export const session = {
	token: readSignedOut() ? null : (readStoredToken() ?? db.users[0].id),
	remember: false,
	signedOut: readSignedOut(),
	ownerId: 'user_1',
}

export function findTeamSpent(orgId) {
	const byTeam = {}
	for (const receipt of db.receipts) {
		if (receipt.orgId !== orgId) continue
		if (receipt.duplicateStatus === 'confirmed') continue
		if (receipt.amount == null) continue
		byTeam[receipt.teamId] = (byTeam[receipt.teamId] ?? 0) + receipt.amount
	}
	return byTeam
}
