import express from 'express'
import cors from 'cors'
import dotenv from 'dotenv'
import { initDb, hashPassword, generateToken, getUserByUsername, getUserByToken, createUser, upsertUserData, verifyPassword, rotateSession, revokeSession } from './db.js'
import { validateAccountData, migrateAccountData } from '../src/treeData.js'
import { validateRelationshipChanges } from '../src/treeEngine.js'

dotenv.config()

const app = express()
const port = process.env.PORT || 4000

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
app.use(express.json({ limit: '5mb' }))

// Keep rejected async route promises inside Express's error handling.
const route = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next)

function getBearerToken(req) {
  const header = req.headers.authorization || ''
  const match = header.match(/^Bearer (.+)$/)
  return match ? match[1] : ''
}

const requireAuth = route(async (req, res, next) => {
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
})

app.post('/api/auth/register', route(async (req, res) => {
  const { username, password, fullName } = req.body || {}
  if (typeof username !== 'string' || typeof password !== 'string' || typeof fullName !== 'string' || !username.trim() || !fullName.trim() || password.length < 8 || password.length > 256 || username.length > 254 || fullName.length > 200) {
    return res.status(400).json({ error: 'Enter a username, full name and a password of 8–256 characters.' })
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
  return res.json({ user: { id: user.id, username: user.username, fullName: user.fullName, provider: user.provider }, token: user.token, data: {}, revision: 0 })
}))

app.post('/api/auth/login', route(async (req, res) => {
  const { username, password } = req.body || {}
  if (typeof username !== 'string' || typeof password !== 'string' || !username.trim() || !password || password.length > 256 || username.length > 254) {
    return res.status(400).json({ error: 'username and password are required' })
  }
  const normalized = username.trim().toLowerCase()
  const user = await getUserByUsername(normalized)
  if (!user || user.provider !== 'local' || !verifyPassword(password, user.passwordHash)) {
    return res.status(401).json({ error: 'Invalid username or password' })
  }
  const token = await rotateSession(user, password)
  return res.json({ user: { id: user.id, username: user.username, fullName: user.fullName, provider: user.provider }, token, data: user.data || {}, revision: user.revision || 0 })
}))

app.get('/api/userdata', requireAuth, (req, res) => {
  res.json({ user: { id: req.user.id, username: req.user.username, fullName: req.user.fullName, provider: req.user.provider }, data: req.user.data || {}, revision: req.user.revision || 0 })
})

app.post('/api/userdata', requireAuth, route(async (req, res) => {
  const { data, revision } = req.body || {}
  if (!Number.isSafeInteger(revision) || revision < 0) return res.status(400).json({ error: 'Invalid save revision.' })
  const error = validateAccountData(data)
  if (error) return res.status(400).json({ error })
  // Validate new connections without preventing recovery of legacy trees with existing invalid edges.
  const previous = migrateAccountData(req.user.data || {}).treeData
  const signature = r => JSON.stringify([r.id, r.type, r.parentId, r.childId, r.personAId, r.personBId])
  for (const tree of data.familyTrees) {
    const records = data.treeData[tree.id]
    if (records.people.some(p => !p || typeof p.id !== 'string') || records.relationships.some(r => !r || typeof r.id !== 'string')) return res.status(400).json({ error: 'Invalid member or relationship record.' })
    if (new Set(records.people.map(p => p.id)).size !== records.people.length) return res.status(400).json({ error: 'Duplicate member ID.' })
    const known = new Set((previous[tree.id]?.relationships || []).map(signature))
    const existing = records.relationships.filter(r => known.has(signature(r)))
    const additions = records.relationships.filter(r => !known.has(signature(r)))
    const relationshipError = validateRelationshipChanges(records.people, existing, additions)
    if (relationshipError) return res.status(400).json({ error: relationshipError })
  }
  const saved = await upsertUserData(req.user.id, data, revision, getBearerToken(req))
  if (!saved) return res.status(409).json({ error: 'Newer data or session detected. Reload before saving.' })
  res.json({ success: true, revision: saved.revision })
}))

app.post('/api/auth/logout', requireAuth, route(async (req, res) => {
  await revokeSession(req.user.id, getBearerToken(req))
  res.json({ success: true })
}))

app.use((error, req, res, next) => {
  if (res.headersSent) return next(error)
  if (error.code === 11000) return res.status(409).json({ error: 'Username already exists.' })
  if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Family data exceeds the save limit.' })
  if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON.' })
  console.error('Request failed:', error.name)
  res.status(500).json({ error: 'The server could not complete the request.' })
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
