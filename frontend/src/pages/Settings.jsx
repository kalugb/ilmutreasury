import { useEffect, useRef, useState } from 'react'
import { PageHeader, Panel, PanelHead, Pill, IconTile, input } from '../components/ui.jsx'
import { button } from '../components/button.js'
import Modal, { ConfirmModal } from '../components/Modal.jsx'
import Icon from '../components/Icon.jsx'
import { useCurrentUser } from '../context/AuthContext.jsx'
import { useToast } from '../context/ToastContext.jsx'
import { useGoogleIntegration } from '../hooks/useGoogleIntegration.js'
import { startTour } from '../hooks/useOnboardingTour.js'
import * as settingsApi from '../api/settings.js'

export default function Settings() {
	return (
		<>
			<PageHeader
				eyebrow="Workspace preferences"
				title="Settings"
				subtitle="Your profile, how the AI behaves, and the Google Drive connection."
			/>
			<div className="grid grid-cols-2 gap-3.5 max-[820px]:grid-cols-1">
				<ProfileCard />
				<PreferencesCard />
			</div>
			<div className="mt-3.5">
				<IntegrationCard />
			</div>
			<div className="mt-3.5">
				<OnboardingCard />
			</div>
		</>
	)
}

function OnboardingCard() {
	return (
		<Panel>
			<div className="flex flex-wrap items-center gap-5 max-[560px]:flex-col max-[560px]:items-start">
				<div className="flex size-12 shrink-0 items-center justify-center rounded-[14px] bg-blue-soft">
					<Icon name="insight" size={22} className="text-blue" />
				</div>
				<div className="min-w-0 flex-1">
					<h2 className="font-display text-[17px] tracking-[-0.03em] text-ink">Onboarding</h2>
					<p className="mt-1.5 text-[13px] leading-[1.55] text-muted">
						New here, or want a refresher? Replay the guided tour that points out what each section does.
					</p>
				</div>
				<button type="button" className={button.secondary} onClick={startTour}>
					Show tour
				</button>
			</div>
		</Panel>
	)
}

function ProfileCard() {
	const { user } = useCurrentUser()
	const toast = useToast()
	const [displayName, setDisplayName] = useState(user?.displayName ?? '')
	const [error, setError] = useState('')
	const [busy, setBusy] = useState(false)

	const save = async (event) => {
		event.preventDefault()
		if (!displayName.trim()) {
			setError('Display name cannot be empty.')
			return
		}
		setBusy(true)
		try {
			await settingsApi.updateProfile({ displayName: displayName.trim() })
			setError('')
			toast.show('Profile saved.')
		} catch (err) {
			setError(err.response?.data?.detail ?? 'Could not save the profile.')
		} finally {
			setBusy(false)
		}
	}

	return (
		<Panel>
			<PanelHead title="Profile" subtitle="How your name appears across the workspace." />
			<form onSubmit={save} noValidate className="grid gap-4">
				<label className="grid gap-1.75 text-xs font-bold text-ink">
					Display name
					<input value={displayName} onChange={(event) => setDisplayName(event.target.value)} className={input} />
				</label>
				<div className="grid gap-3 rounded-lg bg-paper p-3.5">
					<div>
						<p className="text-[11px] font-bold tracking-widest uppercase text-muted">Username</p>
						<p className="mt-1 text-[13px] text-muted">{user?.username}</p>
					</div>
					<div>
						<p className="text-[11px] font-bold tracking-widest uppercase text-muted">Email</p>
						<p className="mt-1 text-[13px] text-muted">{user?.email}</p>
					</div>
					<p className="text-[11px] text-muted">These identify your account and cannot be changed here.</p>
				</div>
				{error && <p role="alert" className="text-xs font-bold text-red-600">{error}</p>}
				<div className="flex justify-end">
					<button type="submit" className={button.primary} disabled={busy}>
						{busy && <Icon name="spinner" size={16} className="animate-spin" />}
						{busy ? 'Saving…' : 'Save'}
					</button>
				</div>
			</form>
		</Panel>
	)
}

function PreferencesCard() {
	const toast = useToast()
	const [autoScan, setAutoScan] = useState(true)
	const [askBeforeBulk, setAskBeforeBulk] = useState(true)
	const [currency, setCurrency] = useState('RM')

	// Preferences save on change with rollback on failure (doc 8.5).
	const persist = async (next, key, revert) => {
		if (key === 'autoScan') setAutoScan(next)
		else if (key === 'askBeforeBulk') setAskBeforeBulk(next)
		else setCurrency(next)
		try {
			await settingsApi.updateProfile({ [key]: next })
		} catch {
			revert()
			toast.showError('Could not save the preference.')
		}
	}

	return (
		<Panel>
			<PanelHead title="AI preferences" subtitle="Saved as you change them." />
			<div className="grid gap-4">
				<ToggleRow
					title="Auto-scan new Drive receipts"
					description="Let the AI read amounts as receipts sync. You still approve every save."
					checked={autoScan}
					onChange={(value) => persist(value, 'autoScan', () => setAutoScan(!value))}
				/>
				<ToggleRow
					title="Confirm before bulk AI runs"
					description="Show the “AI can be wrong” dialog before filling many receipts at once."
					checked={askBeforeBulk}
					onChange={(value) => persist(value, 'askBeforeBulk', () => setAskBeforeBulk(!value))}
				/>
				<label className="grid gap-1.75 text-xs font-bold text-ink">
					Default currency
					<select value={currency} onChange={(event) => persist(event.target.value, 'currency', () => setCurrency(currency))} className={input}>
						<option value="RM">RM — Malaysian Ringgit</option>
						<option value="SGD">SGD — Singapore Dollar</option>
						<option value="USD">USD — US Dollar</option>
					</select>
				</label>
			</div>
		</Panel>
	)
}

function ToggleRow({ title, description, checked, onChange }) {
	return (
		<label className="flex items-start justify-between gap-4">
			<span>
				<span className="grid gap-0.5 text-[13px] font-bold text-ink">
					{title}
					<span className="text-[11px] font-normal text-muted">{description}</span>
				</span>
			</span>
			<input
				type="checkbox"
				checked={checked}
				onChange={(event) => onChange(event.target.checked)}
				className="mt-1 size-5 shrink-0 accent-blue"
				role="switch"
				aria-checked={checked}
			/>
		</label>
	)
}

function IntegrationCard() {
	const { connected, accountEmail, loading, refresh } = useGoogleIntegration()
	const toast = useToast()
	const [confirmDisconnect, setConfirmDisconnect] = useState(false)
	const [busy, setBusy]
		= useState(false)
	const handledReturn = useRef(false)

	// Returning from Google consent (<FRONTEND_URL>/?googleDrive=…):
	// strip the param and toast once per mount (doc 09 §4.2).
	useEffect(() => {
		if (handledReturn.current) return
		handledReturn.current = true
		const params = new URLSearchParams(window.location.search)
		const status = params.get('googleDrive')
		if (!status) return
		window.history.replaceState({}, '', window.location.pathname)
		if (status === 'connected') toast.show('Google Drive connected')
		else toast.showError('Could not connect Google Drive. Please try again.')
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [])

	const connect = async () => {
		setBusy(true)
		try {
			const { authUrl } = await settingsApi.connectDrive()
			window.location.assign(authUrl)
		} catch (err) {
			toast.showError(err.response?.data?.detail ?? 'Failed to connect Google')
			setBusy(false)
		}
	}

	const disconnect = async () => {
		setBusy(true)
		try {
			await settingsApi.disconnectDrive()
			await refresh()
			setConfirmDisconnect(false)
			toast.show('Google disconnected successfully')
		} catch {
			toast.showError('Failed to disconnect Google')
		} finally {
			setBusy(false)
		}
	}

	return (
		<Panel>
			<div className="flex flex-wrap items-center gap-5 max-[560px]:flex-col max-[560px]:items-start">
				<div className="flex size-12 items-center justify-center rounded-[14px] bg-blue-soft">
					<span className="text-[22px] font-extrabold text-blue">G</span>
				</div>
				<div className="min-w-0 flex-1">
					<div className="flex items-center gap-2.5">
						<h2 className="font-display text-[17px] tracking-[-0.03em] text-ink">Google</h2>
						{loading ? (
							<Icon name="spinner" size={14} className="animate-spin text-blue" />
						) : (
							<Pill tone={connected ? 'green' : 'neutral'}>{connected ? 'Connected' : 'Available'}</Pill>
						)}
					</div>
					<p className="mt-1.5 text-[13px] leading-[1.55] text-muted">
						{connected
							? `Connected as ${accountEmail}. Your organizations' teams sync receipts from this Drive.`
							: 'Connect Google Drive to import receipt files and keep your records organized.'}
					</p>
				</div>
				{!loading && (connected ? (
					<button type="button" className={button.secondary} onClick={() => setConfirmDisconnect(true)}>Disconnect</button>
				) : (
					<button type="button" className={button.primary} disabled={busy} onClick={connect}>
						{busy && <Icon name="spinner" size={16} className="animate-spin" />}
						{busy ? 'Connecting…' : 'Connect Google'}
					</button>
				))}
			</div>

			<ConfirmModal
				open={confirmDisconnect}
				onClose={() => setConfirmDisconnect(false)}
				onConfirm={disconnect}
				title="Disconnect Google Drive?"
				confirmLabel="Disconnect"
				confirmVariant="danger"
				busy={busy}
			>
				<p className="text-[13px] leading-[1.55] text-muted">
					Receipts that were synced from Drive are removed from this workspace. Your Drive files stay untouched.
				</p>
			</ConfirmModal>
		</Panel>
	)
}
