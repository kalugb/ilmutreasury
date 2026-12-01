import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { listOrganizations } from '../api/organizations.js'

const OrganizationContext = createContext(null)

const SELECTED_KEY = 'selectedOrganization'

export function OrganizationProvider({ children }) {
	const [organizations, setOrganizations] = useState([])
	const [selectedId, setSelectedId] = useState(
		() => sessionStorage.getItem(SELECTED_KEY) ?? null,
	)

	useEffect(() => {
		let cancelled = false
		listOrganizations()
			.then((list) => {
				if (cancelled) return
				setOrganizations(list)
				setSelectedId((current) => {
					if (current && list.some((o) => o.id === current)) return current
					return list[0]?.id ?? null
				})
			})
			.catch(() => {})
		return () => {
			cancelled = true
		}
	}, [])

	useEffect(() => {
		if (selectedId) sessionStorage.setItem(SELECTED_KEY, selectedId)
		else sessionStorage.removeItem(SELECTED_KEY)
	}, [selectedId])

	const select = useCallback((id) => setSelectedId(id), [])

	const value = useMemo(
		() => ({
			organizations,
			selectedId,
			selected: organizations.find((o) => o.id === selectedId) ?? null,
			select,
			setOrganizations,
		}),
		[organizations, selectedId, select],
	)

	return <OrganizationContext.Provider value={value}>{children}</OrganizationContext.Provider>
}

export function useOrganizations() {
	const context = useContext(OrganizationContext)
	if (!context) throw new Error('useOrganizations must be used inside OrganizationProvider')
	return context
}

// Convenience hook for pages that need a selected org to work.
export function useSelectedOrganization() {
	const { selected, organizations, select, setOrganizations } = useOrganizations()
	return { selected, organizations, select, setOrganizations }
}
