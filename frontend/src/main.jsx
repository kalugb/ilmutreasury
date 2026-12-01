import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { AuthProvider } from './context/AuthContext.jsx'
import { ToastProvider } from './context/ToastContext.jsx'
import { OrganizationProvider } from './context/OrganizationContext.jsx'

createRoot(document.getElementById('root')).render(
	<StrictMode>
		<AuthProvider>
			<ToastProvider>
			<OrganizationProvider>
				<App />
			</OrganizationProvider>
			</ToastProvider>
		</AuthProvider>
	</StrictMode>,
)
