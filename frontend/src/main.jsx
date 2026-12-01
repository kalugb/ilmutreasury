import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { AuthProvider } from './context/AuthContext.jsx'
import { ToastProvider } from './context/ToastContext.jsx'
import { OrganizationProvider } from './context/OrganizationContext.jsx'
import { SnapshotModeProvider } from './context/SnapshotModeContext.jsx'

createRoot(document.getElementById('root')).render(
	<StrictMode>
		<AuthProvider>
			<ToastProvider>
			<OrganizationProvider>
				<SnapshotModeProvider>
					<App />
				</SnapshotModeProvider>
			</OrganizationProvider>
			</ToastProvider>
		</AuthProvider>
	</StrictMode>,
)
