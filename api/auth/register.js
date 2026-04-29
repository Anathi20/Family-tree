import { createUser, getUserByUsername, upsertUserData, hashPassword, generateToken } from '../../../server/db.js'

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).end('Method Not Allowed')
  }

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
}
