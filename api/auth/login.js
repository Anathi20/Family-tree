import { getUserByUsername, hashPassword, getUserData } from '../../../server/db.js'

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).end('Method Not Allowed')
  }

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
}
