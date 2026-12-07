import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import Icon from '../components/Icon.jsx'
import BlurText from '../components/BlurText.jsx'
import { button, rowButton } from '../components/button.js'
import { ConfirmModal } from '../components/Modal.jsx'
import { useCurrentUser } from '../context/AuthContext.jsx'
import useSelectedOrganization from '../hooks/useSelectedOrganization.js'
import * as agentApi from '../api/agent.js'
import { agentFileUrl } from '../api/agent.js'

// Full-height chat: session rail on the left, messages + composer on
// the right. Assistant replies stream token by token (doc 7.8).

const ATTACHMENT_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,application/pdf'
const ATTACHMENT_MIMES = new Set(ATTACHMENT_ACCEPT.split(','))
const MAX_ATTACHMENTS = 4
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024

export default function Agent() {
	const { user } = useCurrentUser()
	const selected = useSelectedOrganization()
	const [conversations, setConversations] = useState([])
	const [activeId, setActiveId] = useState(null)
	const [messages, setMessages] = useState([])
	const [draft, setDraft] = useState('')
	const [streaming, setStreaming] = useState(false)
	const [streamText, setStreamText] = useState('')
	const [attachments, setAttachments] = useState([])
	const [attachmentError, setAttachmentError] = useState(false)
	const [failed, setFailed] = useState(false)
	const [confirmDelete, setConfirmDelete] = useState(null)
	const stopStreamRef = useRef(null)
	const scrollRef = useRef(null)
	// Conversation created inside send() for the first message: the
	// loading effect must not re-read it before the POST persists the
	// user message, or the locally shown message disappears.
	const pendingLocalRef = useRef(null)

	useEffect(() => {
		agentApi.listConversations().then((list) => {
			setConversations(list)
			if (list.length > 0) setActiveId(list[0].id)
		}).catch(() => setConversations([]))
	}, [])

	useEffect(() => {
		if (!activeId) return
		if (pendingLocalRef.current === activeId) return
		agentApi.getConversation(activeId).then((conversation) => {
			setMessages(conversation.messages ?? [])
			setFailed(false)
		}).catch(() => setMessages([]))
	}, [activeId])

	useEffect(() => {
		scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight })
	}, [messages, streamText])

	const newChat = async () => {
		try {
			const conversation = await agentApi.createConversation(selected?.id)
			setConversations((list) => [conversation, ...list])
			setActiveId(conversation.id)
			setMessages([])
		} catch {
			setFailed(true)
		}
	}

	const send = async () => {
		const text = draft.trim()
		if (!text || streaming) return
		const files = attachments.map((a) => a.file).filter(Boolean)
		if (files.some((file) => file.size > MAX_ATTACHMENT_BYTES || !ATTACHMENT_MIMES.has(file.type))) {
			setAttachmentError(true)
			return
		}
		setDraft('')
		const userMessage = { id: `local_${Date.now()}`, role: 'user', text, attachments: attachments.map((a) => ({ name: a.name, size: a.size })) }
		setAttachments([])
		setAttachmentError(false)
		setMessages((list) => [...list, userMessage])
		setStreaming(true)
		setStreamText('')
		setFailed(false)

		let conversationId = activeId
		if (!conversationId) {
			try {
				const conversation = await agentApi.createConversation(selected?.id)
				setConversations((list) => [conversation, ...list])
				setActiveId(conversation.id)
				pendingLocalRef.current = conversation.id
				conversationId = conversation.id
			} catch {
				setFailed(true)
				setStreaming(false)
				return
			}
		}

		let assembled = ''
		stopStreamRef.current = await agentApi.streamAssistantReply(conversationId, {
			text,
			attachments: files,
			orgId: selected?.id ?? null,
			onToken: (token) => {
				assembled += token
				setStreamText(assembled)
			},
			onDone: (files) => {
				pendingLocalRef.current = null
				setMessages((list) => [
					...list,
					{ id: `assistant_${Date.now()}`, role: 'assistant', text: assembled, files: files || [] },
				])
				setStreamText('')
				setStreaming(false)
				setConversations((list) =>
					list.map((c) => (c.id === conversationId ? { ...c, title: c.messages?.length ? c.title : text.slice(0, 40) } : c)),
				)
			},
			onError: () => {
				pendingLocalRef.current = null
				setFailed(true)
				setStreaming(false)
			},
		})
	}

	const stop = () => {
		stopStreamRef.current?.()
		setStreaming(false)
	}

	const regenerate = () => {
		if (streaming || !activeId) return
		const lastUser = [...messages].reverse().find((m) => m.role === 'user')
		if (!lastUser) return
		setMessages((list) => list.filter((m) => m.role === 'user'))
		setStreaming(true)
		let assembled = ''
		agentApi.streamAssistantReply(activeId, {
			text: lastUser.text,
			onToken: (token) => {
				assembled += token
				setStreamText(assembled)
			},
			onDone: (files) => {
				setMessages((list) => [...list, { id: `assistant_${Date.now()}`, role: 'assistant', text: assembled, files: files || [] }])
				setStreamText('')
				setStreaming(false)
			},
			onError: () => {
				setFailed(true)
				setStreaming(false)
			},
		})
	}

	const onKeyDown = (event) => {
		if (event.key === 'Enter' && !event.shiftKey) {
			event.preventDefault()
			send()
		}
	}

	const onFiles = (event) => {
		const files = [...(event.target.files ?? [])]
		const accepted = files.filter((file) => ATTACHMENT_MIMES.has(file.type))
		const rejected = files.length - accepted.length
		setAttachments((prev) => {
			const room = Math.max(0, MAX_ATTACHMENTS - prev.length)
			const fitting = accepted.slice(0, room)
			const tooMany = accepted.length - fitting.length
			if (rejected || tooMany) setAttachmentError(true)
			return [...prev, ...fitting.map((file) => ({ name: file.name, size: file.size, file }))]
		})
		event.target.value = ''
	}

	const removeAttachment = (index) => {
		setAttachments((prev) => prev.filter((_, i) => i !== index))
	}

	const initials = (user?.displayName ?? '?')
		.split(/\s+/)
		.map((part) => part[0])
		.slice(0, 2)
		.join('')
		.toUpperCase()

	return (
		<div className="flex h-[calc(100vh-104px)] min-h-155 gap-6 max-[560px]:h-[calc(100vh-80px)]">
			{/* Left rail: conversations */}
			<aside className="hidden w-[15%] min-w-44 shrink-0 flex-col border-r border-line pr-2 md:flex">
				<p className="px-1 pb-3 text-[10px] font-bold tracking-[0.12em] uppercase text-muted">Conversations</p>
				<div className="flex-1 overflow-y-auto">
					{conversations.map((conversation) => (
						<div
							key={conversation.id}
							className={`group flex items-center gap-2.5 rounded-lg px-2 py-2.5 transition-colors duration-200 ease-out ${conversation.id === activeId ? 'bg-blue-soft/40' : 'hover:bg-paper'}`}
						>
							<button
								type="button"
								className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
								onClick={() => setActiveId(conversation.id)}
							>
								<span className={`size-2 shrink-0 rounded-full ${conversation.id === activeId ? 'bg-blue' : 'bg-line'}`} />
								<span className="truncate text-xs font-bold text-ink">{conversation.title}</span>
							</button>
							<button
								type="button"
								aria-label={`Delete conversation "${conversation.title}"`}
								className="shrink-0 text-muted opacity-0 transition-opacity group-hover:opacity-100 hover:text-red-600"
								onClick={() => setConfirmDelete(conversation)}
							>
								<Icon name="trash" size={13} />
							</button>
						</div>
					))}
					{conversations.length === 0 && (
						<p className="px-2 py-6 text-xs text-muted">No conversations yet.</p>
					)}
				</div>
				<button type="button" className={`${button.primary} mt-3 w-full`} onClick={newChat}>
					<Icon name="plus" size={15} />
					New chat
				</button>
			</aside>

			{/* Right pane */}
			<section className="flex min-w-0 flex-1 flex-col">
				<header className="flex items-center gap-3.5 border-b border-line pb-4">
					<div className="flex size-10 items-center justify-center rounded-[12px] bg-brown text-white">
						<Icon name="assistant" size={19} />
					</div>
					<div>
						<h1 className="font-display text-[17px] tracking-[-0.03em] text-ink">AI Treasurer</h1>
						<p className={`mt-0.5 text-xs font-bold ${streaming ? 'text-blue' : 'text-green'}`}>
							{streaming ? 'Working on your request…' : 'Online · Your financial co-pilot'}
						</p>
					</div>
				</header>

				<div ref={scrollRef} className="min-h-0 flex-1 overflow-y-auto py-6">
					<div className="mx-auto max-w-205">
						{messages.length === 0 && !streaming && !failed && (
							<div className="flex h-full min-h-64 flex-col items-center justify-center text-center">
								<p className="mb-2.5 text-[11px] font-bold tracking-widest uppercase text-muted">Financial assistant</p>
								<BlurText
									text="How can I help today?"
									className="font-display text-[clamp(26px,4vw,38px)] font-bold tracking-tighter text-ink"
								/>
								<p className="mt-4 max-w-md text-[13px] leading-[1.55] text-muted">
									Ask about spending, budgets or cash records. I can also build spreadsheets from your data.
								</p>
							</div>
						)}

						{messages.map((message) =>
							message.role === 'user' ? (
								<div key={message.id} className="flex justify-end gap-3 py-3">
										<div className="max-w-[78%]">
											{message.attachments?.length > 0 && (
												<div className="mb-2 flex flex-wrap justify-end gap-1.5">
														{message.attachments.map((attachment) => (
															<AttachmentChip key={attachment.name} attachment={attachment} />
														))}
												</div>
											)}
											<div className="break-words whitespace-pre-wrap rounded-[20px] rounded-br-md bg-blue px-4 py-2.5 text-[14px] leading-6 text-white">
												{message.text}
											</div>
										</div>
									<div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brown-soft text-[11px] font-bold text-brown-dark">
										{initials}
									</div>
								</div>
							) : (
								<div key={message.id} className="flex gap-3 py-3">
									<div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brown text-white">
										<Icon name="assistant" size={15} />
									</div>
									<div className="min-w-0 flex-1">
										<div className="rounded-[20px] rounded-bl-md bg-brown-soft px-4 py-2.5">
											<Markdown>{message.text}</Markdown>
										</div>
										{message.files?.length > 0 && (
												<div className="mt-2 flex flex-wrap gap-1.5">
													{message.files.map((file) => (
														<FileChip key={file.id} attachment={file} />
													))}
												</div>
											)}
										</div>
								</div>
							),
						)}

						{streaming && streamText === '' && (
							<div className="flex gap-3 py-3">
								<div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brown text-white">
									<Icon name="assistant" size={15} />
								</div>
								<div className="flex items-center gap-1.5 pt-2">
									<span className="size-1.5 animate-bounce rounded-full bg-brown" />
									<span className="size-1.5 animate-bounce rounded-full bg-brown [animation-delay:150ms]" />
									<span className="size-1.5 animate-bounce rounded-full bg-brown [animation-delay:300ms]" />
									<span className="ml-2 text-xs text-muted">Generating response…</span>
								</div>
							</div>
						)}

						{streaming && streamText !== '' && (
							<div className="flex gap-3 py-3">
								<div className="flex size-8 shrink-0 items-center justify-center rounded-full bg-brown text-white">
									<Icon name="assistant" size={15} />
								</div>
									<div className="min-w-0 max-w-full flex-1">
										<div className="rounded-[20px] rounded-bl-md bg-brown-soft px-4 py-2.5">
											<Markdown>{streamText}</Markdown>
										</div>
									</div>
							</div>
						)}

						{streaming && (
							<div className="flex justify-center pt-2">
								<button type="button" className={`${button.outline} min-h-9 px-3 text-xs`} onClick={stop}>
									<Icon name="close" size={13} />
									Stop response
								</button>
							</div>
						)}

						{failed && !streaming && (
							<div className="flex items-center gap-3 py-3">
								<p className="text-xs font-bold text-red-600">The response failed.</p>
								<button type="button" className={`${button.warning} min-h-9 px-3 text-xs`} onClick={regenerate}>
									<Icon name="sync" size={13} />
									Generate again
								</button>
							</div>
						)}
					</div>
				</div>

				{/* Composer */}
				<div className="border-t border-line pt-4">
					{attachments.length > 0 && (
						<div className="mb-2 flex flex-wrap gap-1.5">
							{attachments.map((attachment, index) => (
								<span key={`${attachment.name}-${index}`} className="inline-flex items-center gap-1.5 rounded-full bg-paper px-2.5 py-1 text-[11px] font-bold text-ink">
									<Icon name="summary" size={12} className="text-blue" />
									{attachment.name}
									<button
										type="button"
										aria-label={`Remove ${attachment.name}`}
										className="text-muted hover:text-ink"
										onClick={() => removeAttachment(index)}
									>
										<Icon name="close" size={11} />
									</button>
								</span>
							))}
						</div>
					)}
					{attachmentError && (
						<p className="mb-2 text-[11px] font-bold text-red-600">
							Only images (PNG, JPEG, WebP, GIF) and PDFs are allowed — up to 4 files of 5 MB each.
						</p>
					)}
					<div className="flex items-end gap-2.5 rounded-2xl border border-line bg-paper p-2 shadow-[0_8px_30px_oklch(30%_0.03_260/0.06)] transition-[border-color] duration-200 ease-out focus-within:border-blue">
							<label className="shrink-0">
								<input
									type="file"
									multiple
									accept={ATTACHMENT_ACCEPT}
									onChange={onFiles}
									className="sr-only"
									aria-label="Add document"
								/>
							<span className="inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-lg border border-line px-2.5 text-[12px] font-bold text-ink transition-colors hover:bg-paper max-[560px]:px-2">
								<Icon name="plus" size={14} />
								<span className="max-[560px]:hidden">Add document</span>
							</span>
						</label>
						<textarea
							value={draft}
							onChange={(event) => setDraft(event.target.value)}
							onKeyDown={onKeyDown}
							placeholder="Ask about spending, budgets or cash…"
							rows={1}
							className="max-h-32 min-h-9 flex-1 resize-none bg-transparent px-1 py-2 text-[14px] text-ink outline-none placeholder:text-muted"
							style={{ height: 'auto' }}
						/>
						<button
							type="button"
							onClick={send}
							disabled={!draft.trim() || streaming}
							aria-label="Send message"
							className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-blue text-white transition-[transform,background-color] duration-200 ease-out hover:-translate-y-0.25 hover:bg-blue-dark disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:translate-y-0"
						>
							<Icon name="arrow" size={16} />
						</button>
					</div>
					<p className="mt-2 text-center text-[11px] text-muted">
						AI Treasurer can make mistakes. Review important financial decisions.
					</p>
				</div>
			</section>

			<ConfirmModal
				open={confirmDelete !== null}
				onClose={() => setConfirmDelete(null)}
				onConfirm={async () => {
					await agentApi.deleteConversation(confirmDelete.id)
					const remaining = conversations.filter((c) => c.id !== confirmDelete.id)
					setConversations(remaining)
					if (activeId === confirmDelete.id) {
						setActiveId(remaining[0]?.id ?? null)
						setMessages([])
					}
					setConfirmDelete(null)
				}}
				title={`Delete conversation "${confirmDelete?.title ?? ''}"`}
				confirmLabel="Delete"
				confirmVariant="danger"
			>
				<p className="text-[13px] leading-[1.55] text-muted">
					The conversation and its messages are removed. This cannot be undone.
				</p>
			</ConfirmModal>
		</div>
	)
}

// Markdown map giving agent replies the app's tokens (doc 5.11).
// Body text uses softened ink (not full black) and the wrapper breaks
// long words/URLs so replies wrap instead of forcing a horizontal
// scrollbar on the message list.
function Markdown({ children }) {
	return (
		<div className="break-words">
			<ReactMarkdown
				remarkPlugins={[remarkGfm]}
				components={{
					h1: (props) => <h1 className="font-display mb-3 mt-4 text-[18px] font-bold text-ink/90" {...props} />,
					h2: (props) => <h2 className="font-display mb-2.5 mt-3.5 text-[16px] font-bold text-ink/90" {...props} />,
					h3: (props) => <h3 className="mb-2 mt-3 text-[14px] font-bold text-ink/90" {...props} />,
					p: (props) => <p className="mb-3 text-[14px] leading-7 text-ink/80 last:mb-0" {...props} />,
					ul: (props) => <ul className="mb-3 list-disc space-y-1 pl-5" {...props} />,
					ol: (props) => <ol className="mb-3 list-decimal space-y-1 pl-5" {...props} />,
					li: (props) => <li className="text-[14px] leading-7 text-ink/80" {...props} />,
					a: (props) => <a className="font-bold text-blue underline underline-offset-2" {...props} />,
					blockquote: (props) => (
						<blockquote className="mb-3 border-l-2 border-line pl-3 text-muted" {...props} />
					),
					code: ({ className, ...props }) =>
						className?.includes('language-') ? (
							<code className="block overflow-x-auto rounded-lg border border-line bg-paper p-3 font-mono text-[12.5px] text-ink/80" {...props} />
						) : (
							<code className="rounded bg-paper px-1.5 font-mono text-[12.5px] text-ink/80" {...props} />
						),
				table: (props) => (
					<div className="mb-3 overflow-x-auto">
						<table className="w-full border-collapse text-[13px]" {...props} />
					</div>
				),
				th: (props) => <th className="border border-line bg-paper px-2.5 py-1.5 text-left text-xs font-bold text-ink" {...props} />,
				td: (props) => <td className="border border-line px-2.5 py-1.5 text-[13px] text-muted" {...props} />,
			}}
			>
				{children}
			</ReactMarkdown>
		</div>
	)
}

// Attachment preview chip on user messages (local files, doc 15 §6
// keeps these display-only).
function AttachmentChip({ attachment }) {
	return (
		<div className="inline-flex items-center gap-2.5 rounded-lg border border-line bg-paper px-3 py-2">
			<div className="min-w-0">
				<p className="truncate text-[12px] font-bold text-ink">{attachment.name}</p>
				{attachment.size > 0 && (
					<p className="text-[11px] text-muted">{formatFileSize(attachment.size)}</p>
				)}
			</div>
		</div>
	)
}

// Export-file chip under an assistant reply (doc 15 §1.3): green XLSX
// badge, name, size, AI-made note for model-written tables, blue
// Download link. Same-origin link so the session cookie authorizes
// the download.
function FileChip({ attachment }) {
	return (
		<a
			href={agentFileUrl(attachment.id)}
			download={attachment.name}
			className="inline-flex items-center gap-2.5 rounded-lg border border-line bg-paper px-3 py-2 transition-colors hover:bg-blue-soft/50"
		>
			<span className="rounded-md bg-green-soft px-1.75 py-1 text-[10px] font-bold text-green">XLSX</span>
			<div className="min-w-0">
				<p className="max-w-50 truncate text-[12px] font-bold text-ink">{attachment.name}</p>
				<p className="text-[11px] text-muted">
					{formatFileSize(attachment.size)}
					{attachment.kind === 'ai' ? ' · AI-made, check before use' : ''}
				</p>
			</div>
			<span className={`${rowButton} border-blue-soft bg-blue-soft text-blue`}>Download</span>
		</a>
	)
}

function formatFileSize(bytes) {
	if (!bytes && bytes !== 0) return ''
	if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
	return `${Math.max(1, Math.round(bytes / 1024))} KB`
}
