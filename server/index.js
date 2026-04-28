import express from 'express'
import cors from 'cors'
import dotenv from 'dotenv'
import { initDb, hashPassword, generateToken, getUserByUsername, getUserByToken, createUser, getUserData, upsertUserData } from './db.js'

dotenv.config()

const app = express()
const port = process.env.PORT || 4000
const googleClientId = process.env.GOOGLE_CLIENT_ID || ''

const defaultLocalOrigins = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5174',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
]

// ALLOWED_ORIGINS can be a comma-separated list (e.g. https://app.vercel.app,https://staging.example)
// or a single '*' to allow all origins (not recommended for production).
const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean)
  : defaultLocalOrigins

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin) return callback(null, true)
      if (allowedOrigins.includes('*')) return callback(null, true)
      if (allowedOrigins.includes(origin)) return callback(null, true)
      return callback(new Error(`CORS origin not allowed: ${origin}`))
    },
    credentials: true,
  }),
)
app.use(express.json())

function getBearerToken(req) {
  const header = req.headers.authorization || ''
  const match = header.match(/^Bearer (.+)$/)
  return match ? match[1] : ''
}

async function requireAuth(req, res, next) {
  const token = getBearerToken(req)
  if (!token) {
    return res.status(401).json({ error: 'Missing authorization token' })
  }
  const user = await getUserByToken(token)
  if (!user) {
    return res.status(401).json({ error: 'Invalid authorization token' })
  }
  req.user = user
  next()
}

app.post('/api/auth/register', async (req, res) => {
  const { username, password, fullName } = req.body || {}
  if (!username || !password || !fullName) {
    return res.status(400).json({ error: 'username, password, and fullName are required' })
  }
  const normalized = username.trim().toLowerCase()
  const existing = await getUserByUsername(normalized)
  if (existing) {
    return res.status(400).json({ error: 'Username already exists' })
  }
  const user = await createUser({
    id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    username: normalized,
    passwordHash: hashPassword(password),
    fullName: fullName.trim(),
    provider: 'local',
    token: generateToken(),
    createdAt: new Date().toISOString(),
  })
  await upsertUserData(user.id, {})
  return res.json({ user: { id: user.id, username: user.username, fullName: user.fullName, provider: user.provider }, token: user.token, data: {} })
})

app.post('/api/auth/login', async (req, res) => {
  const { username, password } = req.body || {}
  if (!username || !password) {
    return res.status(400).json({ error: 'username and password are required' })
  }
  const normalized = username.trim().toLowerCase()
  const user = await getUserByUsername(normalized)
  if (!user || user.provider !== 'local' || user.passwordHash !== hashPassword(password)) {
    return res.status(401).json({ error: 'Invalid username or password' })
  }
  return res.json({ user: { id: user.id, username: user.username, fullName: user.fullName, provider: user.provider }, token: user.token, data: (await getUserData(user.id)) || {} })
})

app.post('/api/auth/google', async (req, res) => {
  const { id_token } = req.body || {}
  if (!id_token) {
    return res.status(400).json({ error: 'Missing id_token' })
  }
  if (!googleClientId) {
    return res.status(500).json({ error: 'Google client ID not configured on the server.' })
  }

  const googleResponse = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(id_token)}`)
  if (!googleResponse.ok) {
    return res.status(401).json({ error: 'Invalid Google token' })
  }
  const profile = await googleResponse.json()
  if (profile.aud !== googleClientId) {
    return res.status(401).json({ error: 'Google token audience does not match' })
  }
  const normalized = (profile.email || '').trim().toLowerCase()
  if (!normalized) {
    return res.status(400).json({ error: 'Google profile is missing an email' })
  }

  let user = await getUserByUsername(normalized)
  if (!user) {
    user = await createUser({
      id: `user-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      username: normalized,
      passwordHash: hashPassword('google'),
      fullName: profile.name || profile.email,
      provider: 'google',
      token: generateToken(),
      createdAt: new Date().toISOString(),
    })
    await upsertUserData(user.id, {})
  } else if (user.provider !== 'google') {
    return res.status(400).json({ error: 'Email is already registered with a local account' })
  }

  return res.json({ user: { id: user.id, username: user.username, fullName: user.fullName, provider: user.provider }, token: user.token, data: (await getUserData(user.id)) || {} })
})

app.get('/api/userdata', requireAuth, async (req, res) => {
  const data = (await getUserData(req.user.id)) || {}
  res.json({ user: { id: req.user.id, username: req.user.username, fullName: req.user.fullName, provider: req.user.provider }, data })
})

app.post('/api/userdata', requireAuth, async (req, res) => {
  const data = req.body || {}
  await upsertUserData(req.user.id, data)
  res.json({ success: true })
})

async function startServer() {
  await initDb()
  app.listen(port, () => {
    console.log(`Backend server running on http://localhost:${port}`)
  })
}

startServer().catch((error) => {
  console.error('Failed to start backend server', error)
  process.exit(1)
})
