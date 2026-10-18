import { machineStorageKey } from '@/lib/machines'
import { useCallback, useEffect, useRef, useState } from 'react'
import { post, type ChatMessage, type Photo, type ReplyScope, type TotState, type Work } from '@/lib/api'

const ACK_TIMEOUT_MS = 30000
export type OutgoingDraft = { text: string; photos: Photo[]; replyTo: ReplyScope | null }
export type OutgoingMessage = OutgoingDraft & { id: string; scope: string; createdAt: string; status: 'sending' | 'unconfirmed' | 'accepted'; error?: string }

const scopeOf = (state: TotState | null) => state?.connection ? JSON.stringify([state.instanceId, state.connection.endpoint, state.connection.environmentId, state.selection?.providerId, state.selection?.modelId]) : ''
export const outgoingFingerprint = (draft: OutgoingDraft) => JSON.stringify([draft.text.trim(), draft.photos.map(photo => photo.id), draft.replyTo])
const canonicalText = (entry: OutgoingDraft) => entry.text.trim() || (entry.photos.length ? 'Please look at the attached photo(s).' : '')
export function matchesOutgoingMessage(entry: OutgoingMessage, message: ChatMessage) {
  const reply = message.reply_to ? message.reply_to.kind === 'group'
    ? { kind: 'group', messageId: message.reply_to.messageId, workId: message.reply_to.workId }
    : { kind: 'message', messageId: message.reply_to.messageId }
    : message.reply_to_message_id ? { kind: 'message', messageId: message.reply_to_message_id } : null
  return message.id === entry.id && message.role === 'user' && message.text === canonicalText(entry)
    && JSON.stringify(message.photos?.map(photo => photo.id) ?? []) === JSON.stringify(entry.photos.map(photo => photo.id))
    && JSON.stringify(reply) === JSON.stringify(entry.replyTo)
}
function savedOutgoing(key: string): OutgoingMessage[] {
  try {
    const saved: OutgoingMessage[] = JSON.parse(localStorage.getItem(key) ?? '[]')
    return saved.filter(entry => entry.id && entry.scope && typeof entry.text === 'string' && Array.isArray(entry.photos))
      .map(entry => entry.status === 'sending' ? { ...entry, status: 'unconfirmed', error: 'Confirmation was interrupted. Retry uses the same request.' } : entry)
  } catch { return [] }
}

// T3's local echo pattern: stage real content before dispatch and retire only its exact durable ID.
export function useOutgoingMessages(durable: TotState | null) {
  const OUTBOX_KEY = machineStorageKey('tot:outgoingMessages')
  const [entries, setEntries] = useState(() => savedOutgoing(OUTBOX_KEY))
  const entriesRef = useRef(entries)
  const durableRef = useRef(durable)
  useEffect(() => {
    durableRef.current = durable
  }, [durable])
  const requests = useRef(new Map<string, Promise<void>>())
  const replace = useCallback((next: OutgoingMessage[]) => {
    entriesRef.current = next
    localStorage.setItem(OUTBOX_KEY, JSON.stringify(next))
    setEntries(next)
  }, [])
  const acknowledged = (entry: OutgoingMessage) => scopeOf(durableRef.current) === entry.scope
    && Boolean(durableRef.current?.messages.some(message => matchesOutgoingMessage(entry, message)))

  useEffect(() => {
    const next = entriesRef.current.filter(entry => !acknowledged(entry))
    if (next.length !== entriesRef.current.length) replace(next)
  }, [durable, replace])

  const dispatch = useCallback((entry: OutgoingMessage) => {
    const existing = requests.current.get(entry.id)
    if (existing) return existing
    const request = (async () => {
      const controller = new AbortController()
      const timer = setTimeout(() => controller.abort(), ACK_TIMEOUT_MS)
      try {
        if (scopeOf(durableRef.current) !== entry.scope) throw new Error('Return to this message’s connection and model before retrying.')
        const collision = durableRef.current?.messages.find(message => message.id === entry.id)
        if (collision && !matchesOutgoingMessage(entry, collision)) throw new Error('This saved request has different content. Send the kept draft as a new request.')
        const work = await post<Work>('/api/message', { id: entry.id, text: entry.text, photos: entry.photos.map(photo => photo.id), replyTo: entry.replyTo }, controller.signal)
        if (work.id !== entry.id || work.request !== canonicalText(entry)) throw new Error('The acknowledgement did not match this message. Its confirmation is still unknown.')
        replace(entriesRef.current.map(item => item.id === entry.id ? { ...item, status: 'accepted', error: undefined } : item))
      } catch (error) {
        if (acknowledged(entry)) return
        const message = error instanceof Error && error.name !== 'AbortError' ? error.message : 'Confirmation timed out. Retry uses the same request.'
        replace(entriesRef.current.map(item => item.id === entry.id ? { ...item, status: 'unconfirmed', error: message } : item))
        throw new Error(message)
      } finally { clearTimeout(timer) }
    })().finally(() => requests.current.delete(entry.id))
    requests.current.set(entry.id, request)
    return request
  }, [replace])

  const send = useCallback((draft: OutgoingDraft, onStaged: (entry: OutgoingMessage) => void) => {
    const scope = scopeOf(durableRef.current)
    const retry = entriesRef.current.find(entry => entry.scope === scope && entry.status === 'unconfirmed'
      && outgoingFingerprint(entry) === outgoingFingerprint(draft) && !durableRef.current?.messages.some(message => message.id === entry.id && !matchesOutgoingMessage(entry, message)))
    const entry: OutgoingMessage = retry ? { ...retry, status: 'sending', error: undefined }
      : { ...draft, text: draft.text.trim(), id: crypto.randomUUID(), scope, createdAt: new Date().toISOString(), status: 'sending' }
    replace([...entriesRef.current.filter(item => item.id !== entry.id), entry])
    onStaged(entry)
    return dispatch(entry)
  }, [dispatch, replace])

  const retry = useCallback((id: string) => {
    const entry = entriesRef.current.find(item => item.id === id)
    if (!entry) return Promise.resolve()
    replace(entriesRef.current.map(item => item.id === id ? { ...item, status: 'sending', error: undefined } : item))
    return dispatch(entry)
  }, [dispatch, replace])

  const current = entries.filter(entry => entry.scope === scopeOf(durable) && !acknowledged(entry))
  const messages: ChatMessage[] = current.map(entry => ({
    id: durable?.messages.some(message => message.id === entry.id) ? `unconfirmed:${entry.id}` : entry.id,
    role: 'user', text: entry.text, created_at: entry.createdAt, photos: entry.photos,
    reply_to_message_id: entry.replyTo?.messageId, reply_to: entry.replyTo,
    localDelivery: entry.status, localError: entry.error, localRequestId: entry.id,
  }))
  return { messages, send, retry }
}
