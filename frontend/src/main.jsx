import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { AuthProvider } from './context/AuthContext.jsx'
import { SyncStatusProvider } from './context/SyncStatusContext.jsx'
import { BulkScanProvider } from './context/BulkScanContext.jsx'
import { ToastProvider } from './context/ToastContext.jsx'

createRoot(document.getElementById('root')).render(
	<StrictMode>
		<AuthProvider>
			<SyncStatusProvider>
				<BulkScanProvider>
					<ToastProvider>
						<App />
					</ToastProvider>
				</BulkScanProvider>
			</SyncStatusProvider>
		</AuthProvider>
	</StrictMode>,
)
