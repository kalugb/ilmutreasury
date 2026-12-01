import { useEffect, useState } from 'react'

// Selected organization state (doc 03 §6): the choice lives in
// sessionStorage per browser tab and is broadcast to other tabs via
// the storage event and to the current tab via the custom event.

const STORAGE_KEY = 'selectedOrganization'
const ORG_CHANGED_EVENT = 'ai-treasurer:org-changed'

export function readStoredOrganization() {
	try {
		const raw = sessionStorage.getItem(STORAGE_KEY)
		return raw ? JSON.parse(raw) : null
	} catch {
		return null
	}
}

export function dispatchOrgChange(organization) {
	window.dispatchEvent(
		new CustomEvent(ORG_CHANGED_EVENT, { detail: organization ?? null }),
	)
}

export default function useSelectedOrganization() {
	const [organization, setOrganization] = useState(readStoredOrganization)

	useEffect(() => {
		const sync = (organization) => setOrganization(organization ?? null)

		// Other tabs write sessionStorage, which fires `storage` here.
		const onStorage = (event) => {
			if (event.key !== STORAGE_KEY) return
			sync(readStoredOrganization())
		}
		const onOrgChanged = (event) => sync(event.detail)

		window.addEventListener('storage', onStorage)
		window.addEventListener(ORG_CHANGED_EVENT, onOrgChanged)
		return () => {
			window.removeEventListener('storage', onStorage)
			window.removeEventListener(ORG_CHANGED_EVENT, onOrgChanged)
		}
	}, [])

	return organization
}
