// Shared tour state. The "seen" flag lives in localStorage (sign-out
// clears sessionStorage, so the tour must survive it) and is written
// on first Skip/Done — later sessions never auto-open the tour.
// Replays are triggered from Settings via a window event so the
// overlay can live inside App without props. The sidebar listens to
// the start/end events to expand all nav groups while touring.

const ONBOARDING_KEY = 'onboarding:done'
export const TOUR_EVENT = 'ai-treasurer:onboarding-tour'

export const TOUR_START_EVENT = 'ai-treasurer:onboarding-tour-started'
export const TOUR_END_EVENT = 'ai-treasurer:onboarding-tour-ended'

export function isOnboardingDone() {
	try {
		return localStorage.getItem(ONBOARDING_KEY) === '1'
	} catch {
		return true
	}
}

export function markOnboardingDone() {
	try {
		localStorage.setItem(ONBOARDING_KEY, '1')
	} catch {
		// Storage unavailable (private mode) — tour would show every
		// visit; nothing better to do than skip silently.
	}
}

export function startTour() {
	window.dispatchEvent(new Event(TOUR_EVENT))
}
