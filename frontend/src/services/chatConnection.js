export function nativePlatform(windowObject) {
  const capacitor = windowObject?.Capacitor
  if (typeof capacitor?.isNativePlatform === 'function') return capacitor.isNativePlatform()
  return Boolean(windowObject?.cordova || capacitor?.getPlatform?.() === 'android' || capacitor?.getPlatform?.() === 'ios')
}

// Token KHÔNG nằm trong URL (tránh lộ qua log proxy/history): gửi qua
// Sec-WebSocket-Protocol. Server dual-accept query token cho client cũ.
export function buildChatWebSocketConnection(origin, pageOrigin, token, code, clientId = '') {
  const url = new URL(`${origin || pageOrigin}/api/chat/ws`)
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Máy chủ phải dùng HTTP hoặc HTTPS')
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  const params = { employee_code: code }
  if (clientId) params.client_id = clientId
  url.search = new URLSearchParams(params).toString()
  return { url: url.toString(), protocols: token ? ['gf-auth.v1', token] : [] }
}

export function buildChatWebSocketUrl(origin, pageOrigin, token, code, clientId = '') {
  return buildChatWebSocketConnection(origin, pageOrigin, token, code, clientId).url
}

// Resolve only for display; the signed relative URL must stay intact in send payloads.
export function chatAttachmentUrl(path, origin) {
  if (!path) return ''
  return path.startsWith('/api/chat/uploads/') ? `${origin}${path}` : path
}
