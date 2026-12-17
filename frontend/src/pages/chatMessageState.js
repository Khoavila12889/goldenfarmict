export function mergeFetchedMessages(rows = [], current = [], roomId) {
  const byId = new Map()
  for (const message of rows || []) {
    if (message?.id) byId.set(message.id, message)
  }
  for (const message of current || []) {
    if (!message?.id || byId.has(message.id)) continue
    const belongsToRoom = !message.room_id || message.room_id === roomId
    const isOptimistic = String(message.id).startsWith('temp-')
    if (belongsToRoom || isOptimistic) byId.set(message.id, message)
  }
  return [...byId.values()].sort((a, b) => {
    const timeA = Date.parse(a.created_at || '') || 0
    const timeB = Date.parse(b.created_at || '') || 0
    if (timeA !== timeB) return timeA - timeB
    return String(a.id).localeCompare(String(b.id))
  })
}

export function chatHistoryViewState({ activeRoomId, loadedRoomId, loading, error, messageCount }) {
  if (!activeRoomId) return 'none'
  if (error && loadedRoomId !== activeRoomId) return messageCount ? 'error-with-messages' : 'error'
  if (loading || loadedRoomId !== activeRoomId) return messageCount ? 'messages' : 'loading'
  return messageCount ? 'messages' : 'empty'
}
