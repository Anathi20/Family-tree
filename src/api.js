const API_BASE = import.meta.env.DEV
  ? '/api'
  : import.meta.env.VITE_API_URL || '/api'

async function request(path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) }
  const authToken = options.token ?? window.localStorage.getItem('familyTree.authToken')
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`
  }

  try {
    const response = await fetch(`${API_BASE}${path}`, {
      method: options.method || 'GET',
      headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
    })

    const text = await response.text()
    let data = null
    if (text) {
      try {
        data = JSON.parse(text)
      } catch (error) {
        data = { error: text }
      }
    }
    if (!response.ok) {
      return { error: data?.error || `Request failed (${response.status})`, status: response.status }
    }
    return data
  } catch (error) {
    return { error: error?.message || 'Network request failed' }
  }
}

export async function login(username, password) {
  return request('/auth/login', { method: 'POST', body: { username, password } })
}

export async function register(username, password, fullName) {
  return request('/auth/register', { method: 'POST', body: { username, password, fullName } })
}

export async function getUserData() {
  return request('/userdata')
}

export async function saveUserData(data, revision, token) {
  return request('/userdata', { method: 'POST', token, body: { data, revision } })
}

export async function logout(token) {
  return request('/auth/logout', { method: 'POST', token })
}

export function setAuthToken(token) {
  if (token) {
    window.localStorage.setItem('familyTree.authToken', token)
  }
}

export function clearAuthToken() {
  window.localStorage.removeItem('familyTree.authToken')
}

export function getAuthToken() {
  return window.localStorage.getItem('familyTree.authToken') || ''
}
