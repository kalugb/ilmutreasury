import { useEffect, useMemo, useRef, useState } from 'react'
import Icon from '../components/Icon.jsx'
import { button } from '../components/button.js'
import { useCurrentUser } from '../context/AuthContext.jsx'
import * as authApi from '../api/auth.js'

// One component, five modes (doc 01 §15): signin, signup, verify,
// forgot, reset. Forward transitions slide in from the right, back
// from the left; the first render does not animate.

const MODES = ['signin', 'signup', 'verify', 'forgot', 'reset']

const MODE_COPY = {
	signin: { title: 'Welcome back', subtitle: 'Sign in to your treasurer workspace.' },
	signup: { title: 'Create your account', subtitle: 'Start tracking receipts and budgets in minutes.' },
	verify: { title: 'Check your email', subtitle: 'It expires in 10 minutes.' },
	forgot: { title: 'Forgot password?', subtitle: 'Enter your email and we will send a reset code.' },
	reset: { title: 'Set a new password', subtitle: 'Use the code we emailed you.' },
}

const GOOGLE_MESSAGES = {
	error: 'Google sign-in did not finish. Please try again.',
	disabled: 'This account is disabled.',
}

function errorText(error, fallback = 'Something went wrong. Please try again.') {
	if (!error) return ''
	if (!error.response) return "Can't reach the server. Check your connection and try again."
	const detail = error.response.data?.detail
	if (typeof detail === 'string') return detail
	if (detail?.message) return detail.message
	if (Array.isArray(detail) && detail[0]?.msg) {
		return String(detail[0].msg).replace('Value error, ', '')
	}
	return fallback
}

// Google sign-in lands back on /?auth=error|disabled: read it once at
// mount (URLSearchParams is cheap) and clean the address bar.
function initialAuthError() {
	const params = new URLSearchParams(window.location.search)
	const flag = params.get('auth')
	if (flag && GOOGLE_MESSAGES[flag]) {
		window.history.replaceState({}, '', '/')
		return GOOGLE_MESSAGES[flag]
	}
	return ''
}

export default function Login() {
  const { login, rememberPreferred, rememberedUsername } = useCurrentUser()
  const [mode, setMode] = useState('signin')
  const [direction, setDirection] = useState(0)
  const [values, setValues] = useState({ identifier: rememberedUsername })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(initialAuthError)
  const [notice, setNotice] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [resendCountdown, setResendCountdown] = useState(0)
  const [hasNavigated, setHasNavigated] = useState(false)
  const signupPassword = useRef('')

	const set = (key) => (event) =>
		setValues((prev) => ({ ...prev, [key]: event.target.value }))

	const changeMode = (next, forward = true) => {
		setDirection(forward ? 1 : -1)
		setMode(next)
		setHasNavigated(true)
		setError('')
		setNotice('')
	}

	useEffect(() => {
		if (resendCountdown <= 0) return undefined
		const timer = setInterval(() => setResendCountdown((n) => n - 1), 1000)
		return () => clearInterval(timer)
	}, [resendCountdown])

	const copy = MODE_COPY[mode]
	const enterX = direction >= 0 ? '12px' : '-12px'

	const remember = values.remember ?? rememberPreferred

	const goToVerify = () => {
		setResendCountdown(60)
		changeMode('verify')
	}

	const submit = async (event) => {
		event.preventDefault()
		setError('')
		if (mode === 'signin' && !(values.identifier?.trim() && values.password)) {
			setError('Enter your username/email and password.')
			return
		}
		if (mode === 'signup') {
			if (!(values.username?.trim() && values.email?.trim() && values.password)) {
				setError('Fill in username, email and password.')
				return
			}
			if (values.password !== values.confirm) {
				setError('Passwords do not match.')
				return
			}
		}
		if ((mode === 'verify' || mode === 'reset') && !/^\d{6}$/.test(values.code ?? '')) {
			setError('Enter the 6-digit code from the email.')
			return
		}
		if (mode === 'forgot' && !values.email?.trim()) {
			setError('Enter your email address.')
			return
		}
		if (mode === 'reset') {
			if ((values.password ?? '').length < 8) {
				setError('Password must be at least 8 characters.')
				return
			}
			if (values.password !== values.confirm) {
				setError('Passwords do not match.')
				return
			}
		}
		setBusy(true)
		try {
			if (mode === 'signin') {
				const email = values.identifier.trim()
				await login(email, values.password, remember)
			} else if (mode === 'signup') {
				// The password stays in memory only, so verify can sign in.
				signupPassword.current = values.password
				await authApi.register(values.username.trim(), values.email.trim(), values.password)
				goToVerify()
			} else if (mode === 'verify') {
				await authApi.verifyEmail(values.email, values.code)
				await login(values.email, signupPassword.current || values.password, remember)
			} else if (mode === 'forgot') {
				const result = await authApi.forgotPassword(values.email.trim())
				setValues((prev) => ({ ...prev, password: '', confirm: '' }))
				setResendCountdown(60)
				setNotice(result.message ?? 'If that email has an account, we sent a code to it.')
				changeMode('reset')
			} else if (mode === 'reset') {
				await authApi.resetPassword(values.email, values.code, values.password)
				setValues((prev) => ({ ...prev, identifier: values.email, password: '', confirm: '' }))
				setNotice('Password changed. Sign in with your new password.')
				changeMode('signin', false)
			}
		} catch (err) {
			const detail = err?.response?.data?.detail
			if (
				mode === 'signin' &&
				err?.response?.status === 403 &&
				detail?.code === 'email_not_verified'
			) {
				// The server already mailed a new code.
				setValues((prev) => ({
					...prev,
					identifier: detail.email ?? values.identifier,
				}))
				goToVerify()
				return
			}
			setError(errorText(err))
		} finally {
			setBusy(false)
		}
	}

	const resendCode = async () => {
		setBusy(true)
		setError('')
		try {
			if (mode === 'reset') await authApi.forgotPassword(values.email)
			else await authApi.resendCode(values.email)
			setResendCountdown(60)
			setNotice('A new code is on its way.')
		} catch (err) {
			setError(errorText(err))
		} finally {
			setBusy(false)
		}
	}

	const submitLabel = useMemo(() => {
		if (mode === 'signin') return 'Sign in'
		if (mode === 'signup') return 'Create account'
		if (mode === 'verify') return 'Verify and continue'
		if (mode === 'forgot') return 'Send reset code'
		return 'Set new password'
	}, [mode])

	const animated = (content) => (
		<div
			key={mode}
			className={hasNavigated ? 'animate-fade-slide' : ''}
			style={hasNavigated ? { '--enter-x': enterX } : undefined}
		>
			{content}
		</div>
	)

	return (
		<div className="grid min-h-screen bg-paper lg:grid-cols-[1.05fr_1fr]">
			<ShowcasePane />

			<div className="flex items-center justify-center p-6 lg:bg-white">
				<div className="w-full max-w-[400px] rounded-[18px] border border-line bg-white p-8 shadow-[0_20px_50px_rgb(28_35_36/8%)] lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none">
					<div className="mb-6 flex items-center gap-2.5">
						<div className="flex size-7.5 items-center justify-center rounded-[9px] bg-blue text-white">
							<Icon name="spark" size={15} />
						</div>
						<span className="font-display text-base font-extrabold text-ink">AI Treasurer</span>
					</div>

					{animated(
						<div>
						<div className="mb-1 flex items-baseline justify-between gap-4">
							<h1 className="font-display text-[22px] font-extrabold text-ink">{copy.title}</h1>
						</div>
							<p className="mb-6 text-[13px] leading-[1.55] text-muted">
								{mode === 'verify' ? (
									<>
										We sent a 6-digit code to <span className="font-bold text-ink">{values.email}</span>. {copy.subtitle}
									</>
								) : (
									copy.subtitle
								)}
							</p>

							{mode === 'signin' && (
								<div className="mb-5 inline-flex gap-1 rounded-lg bg-paper p-1">
									<ModeTab active onClick={() => changeMode('signin')}>Sign in</ModeTab>
									<ModeTab onClick={() => changeMode('signup')}>Create account</ModeTab>
								</div>
							)}

							<form onSubmit={submit} noValidate className="grid gap-4">
								{mode === 'signin' && (
									<>
										<LoginField label="Username or email" value={values.identifier} onChange={set('identifier')} autoComplete="username" />
										<div className="grid gap-1.5">
											<LoginField label="Password" type={showPassword ? 'text' : 'password'} value={values.password} onChange={set('password')} autoComplete="current-password" toggle={() => setShowPassword((v) => !v)} toggleShown={showPassword} />
											<button
												type="button"
												onClick={() => {
													// Copy the identifier into the email field when it is one.
													if ((values.identifier ?? '').includes('@')) {
														setValues((prev) => ({ ...prev, email: prev.identifier }))
													}
													changeMode('forgot')
												}}
												className="-mt-1 justify-self-start text-xs font-bold text-blue underline underline-offset-2"
											>
												Forgot password?
											</button>
										</div>
										<label className="flex items-start gap-2.5 text-xs text-muted">
											<input
												type="checkbox"
												defaultChecked={rememberPreferred}
												className="mt-0.5 accent-blue"
												onChange={(event) => setValues((prev) => ({ ...prev, remember: event.target.checked }))}
											/>
											<span>
												Stay signed in after closing the browser, up to 60 days.
												<br />
												<span className="text-[11px]">Leave it off on shared computers. Only this choice is kept, never your password.</span>
											</span>
										</label>
									</>
								)}

								{mode === 'signup' && (
									<>
										<LoginField label="Username" value={values.username} onChange={set('username')} hint="Letters, numbers, dots and underscores." autoComplete="username" />
										<LoginField label="Email" type="email" value={values.email} onChange={set('email')} autoComplete="email" />
										<LoginField label="Password" type={showPassword ? 'text' : 'password'} value={values.password} onChange={set('password')} hint="At least 8 characters." toggle={() => setShowPassword((v) => !v)} toggleShown={showPassword} autoComplete="new-password" />
										<LoginField label="Confirm password" type="password" value={values.confirm} onChange={set('confirm')} autoComplete="new-password" />
									</>
								)}

								{(mode === 'verify' || mode === 'reset') && (
									<>
										<input
											type="text"
											inputMode="numeric"
											autoComplete="one-time-code"
											value={values.code ?? ''}
											onChange={(event) => setValues((prev) => ({ ...prev, code: event.target.value.replace(/\D/g, '').slice(0, 6) }))}
											className="h-11 w-full rounded-xl border border-line bg-paper px-3.75 text-center font-display text-lg tracking-[0.5em] text-ink outline-none transition-[border-color,box-shadow,background-color] focus:border-blue focus:bg-white focus:shadow-[0_0_0_3px_var(--color-blue-ring)]"
											maxLength={6}
											placeholder="——————"
											autoFocus
										/>
										<button
											type="button"
											disabled={resendCountdown > 0 || busy}
											onClick={resendCode}
											className="text-xs font-bold text-blue disabled:text-muted"
										>
											{resendCountdown > 0 ? `Resend code in ${resendCountdown}s` : 'Resend code'}
										</button>
									</>
								)}

								{mode === 'forgot' && (
									<LoginField label="Email" type="email" value={values.email} onChange={set('email')} hint="We will send a 6-digit reset code." autoComplete="email" autoFocus />
								)}

								{mode === 'reset' && (
									<>
										<LoginField label="New password" type={showPassword ? 'text' : 'password'} value={values.password} onChange={set('password')} hint="At least 8 characters." toggle={() => setShowPassword((v) => !v)} toggleShown={showPassword} autoComplete="new-password" />
										<LoginField label="Confirm password" type="password" value={values.confirm} onChange={set('confirm')} autoComplete="new-password" />
									</>
								)}

								<div className="min-h-4" role={error ? 'alert' : undefined}>
									{error && <p className="text-xs font-bold text-red-600">{error}</p>}
									{!error && notice && <p className="text-xs text-green">{notice}</p>}
								</div>

								<button type="submit" disabled={busy} className={`${button.primary} w-full disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:translate-y-0`}>
									{busy && <Icon name="spinner" size={16} className="animate-spin" />}
									{busy ? 'Working…' : submitLabel}
								</button>

								{mode === 'signin' && (
									<>
										<div className="flex items-center gap-3 text-[10px] font-bold tracking-widest uppercase text-muted">
											<span className="h-px flex-1 bg-line" />
											or
											<span className="h-px flex-1 bg-line" />
										</div>
										<a
											href={authApi.googleUrl(remember)}
											className="inline-flex min-h-10.5 w-full items-center justify-center gap-2 rounded-lg border border-line bg-white px-3.75 text-[13px] font-bold text-ink transition-[transform,background-color] duration-200 ease-out hover:-translate-y-0.25 hover:bg-paper"
										>
											<GoogleG size={16} />
											Continue with Google
										</a>
									</>
								)}

								{mode !== 'signin' && (
									<button type="button" onClick={() => changeMode('signin', false)} className="text-xs font-bold text-blue underline underline-offset-2">
										Back to sign in
									</button>
								)}
							</form>
						</div>,
					)}
				</div>
			</div>
		</div>
	)
}

function ModeTab({ active, children, ...props }) {
	return (
		<button
			type="button"
			className={`min-h-8 rounded-md px-3.5 py-2 text-[13px] font-bold transition-all duration-200 ease-out ${active ? 'bg-white text-ink shadow-sm' : 'text-muted hover:text-blue'}`}
			{...props}
		>
			{children}
		</button>
	)
}

function LoginField({ label, hint, toggle, toggleShown, ...props }) {
	return (
		<label className="grid gap-1.75 text-xs font-bold text-ink">
			{label}
			<div className="relative">
				<input
					{...props}
					className={`h-11 w-full rounded-xl border border-line bg-paper px-3.75 text-[13px] font-normal text-ink outline-none transition-[border-color,box-shadow,background-color] focus:border-blue focus:bg-white focus:shadow-[0_0_0_3px_var(--color-blue-ring)] ${toggle ? 'pr-11' : ''}`}
				/>
				{toggle && (
					<button
						type="button"
						aria-label={toggleShown ? 'Hide password' : 'Show password'}
						onClick={toggle}
						className="absolute top-1/2 right-3 -translate-y-1/2 text-muted transition-colors hover:text-ink"
					>
						<Icon name={toggleShown ? 'eyeOff' : 'eye'} size={16} />
					</button>
				)}
			</div>
			{hint && <span className="text-[11px] font-normal text-muted">{hint}</span>}
		</label>
	)
}

function ShowcasePane() {
	return (
		<div
			aria-hidden="true"
			className="relative hidden overflow-hidden lg:block"
			style={{
				background:
					'linear-gradient(160deg, oklch(30% 0.13 258), oklch(45% 0.17 255) 52%, oklch(62% 0.16 32))',
			}}
		>
			<div
				className="absolute inset-0"
				style={{
					background:
						'radial-gradient(600px circle at 20% 15%, rgb(255 255 255 / 14%), transparent 60%), radial-gradient(700px circle at 85% 90%, rgb(255 173 84 / 18%), transparent 55%)',
				}}
			/>
			<div className="relative flex h-full flex-col justify-between p-12">
				<div className="flex items-center gap-2.5">
					<div className="flex size-7.5 items-center justify-center rounded-[9px] bg-white/15 text-white ring-1 ring-white/30">
						<Icon name="spark" size={15} />
					</div>
					<span className="font-display text-base font-extrabold text-white">AI Treasurer</span>
				</div>

				<div className="relative mx-auto w-[380px] max-w-full">
					<MiniCard className="-rotate-6" style={{ top: 0, left: 0 }}>
						<p className="text-[10px] font-bold tracking-widest uppercase text-white/72">Total spent</p>
						<p className="font-display text-[22px] font-bold text-white">RM912.80</p>
						<div className="mt-2.5 flex h-8 items-end gap-1.5">
							{[40, 62, 48, 80, 55, 70, 90].map((h, i) => (
								<div key={i} className={`w-3 rounded-sm ${i === 3 ? 'bg-blue' : i === 6 ? 'bg-green' : 'bg-brown-soft'}`} style={{ height: `${h}%` }} />
							))}
						</div>
					</MiniCard>
					<MiniCard className="rotate-3" style={{ top: 130, right: 0 }}>
						<p className="text-[10px] font-bold tracking-widest uppercase text-white/72">Cash balance</p>
						<p className="font-display text-[22px] font-bold text-white">RM2,337.20</p>
						<span className="mt-2.5 inline-flex rounded-full bg-green-soft px-2 py-0.5 text-[10px] font-bold text-green">+15.6% this month</span>
					</MiniCard>
					<MiniCard className="rotate-2" style={{ bottom: 90, left: 20 }}>
						<p className="text-[10px] font-bold tracking-widest uppercase text-white/72">Receipts</p>
						<p className="font-display text-[22px] font-bold text-white">128 filed</p>
						<p className="mt-1 text-[11px] text-white/72">3 need review</p>
					</MiniCard>
					<MiniCard className="-rotate-4" style={{ bottom: 0, right: 30 }}>
						<p className="text-[10px] font-bold tracking-widest uppercase text-white/72">Reimbursement paid</p>
						<div className="mt-1.5 flex items-center gap-2">
							<span className="flex size-6 items-center justify-center rounded-full bg-green-soft text-green">
								<Icon name="check" size={13} />
							</span>
							<p className="font-display text-[18px] font-bold text-white">RM816.90</p>
						</div>
					</MiniCard>
				</div>

				<div>
					<p className="font-display text-[24px] font-bold text-white">Every receipt, budget and payout in one place.</p>
					<p className="mt-2 max-w-[420px] text-[13px] leading-[1.55] text-white/72">
						Let the AI read your receipts, track team budgets and keep the cash records straight — you stay in control of every save.
					</p>
				</div>
			</div>
		</div>
	)
}

function MiniCard({ className = '', style, children }) {
	return (
		<div
			className={`absolute w-[210px] rounded-[14px] bg-white/25 p-4 backdrop-blur-sm ${className}`}
			style={style}
		>
			{children}
		</div>
	)
}

function GoogleG({ size = 16 }) {
	return (
		<svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
			<path fill="rgb(66 133 244)" d="M23.5 12.27c0-.85-.08-1.66-.22-2.45H12v4.64h6.45a5.5 5.5 0 0 1-2.39 3.62v3h3.86c2.26-2.09 3.58-5.17 3.58-8.81z" transform="scale(0.92) translate(1 1)" />
			<path fill="rgb(52 168 83)" d="M12 24c3.24 0 5.96-1.08 7.94-2.91l-3.86-3c-1.08.72-2.45 1.16-4.08 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09A12 12 0 0 0 12 24z" transform="scale(0.92) translate(1 1)" />
			<path fill="rgb(251 188 5)" d="M5.27 14.29a7.2 7.2 0 0 1 0-4.58V6.62H1.29a12 12 0 0 0 0 10.76l3.98-3.09z" transform="scale(0.92) translate(1 1)" />
			<path fill="rgb(234 67 53)" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.62l3.98 3.09C6.22 6.86 8.87 4.75 12 4.75z" transform="scale(0.92) translate(1 1)" />
		</svg>
	)
}
