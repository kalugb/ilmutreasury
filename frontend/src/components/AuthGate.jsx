import Icon from './Icon.jsx'
import Login from '../pages/Login.jsx'

// Full-screen gate while the session loads; Login when signed out.
export default function AuthGate({ loading, signedIn }) {
	if (loading) {
		return (
			<div className="flex min-h-screen items-center justify-center bg-paper">
				<Icon name="spinner" size={28} className="animate-spin text-blue" />
			</div>
		)
	}
	if (!signedIn) return <Login />
	return null
}
