import { getUserByToken } from './db.js'

export async function requireAuthFromReq(req, res) {
  const header = req.headers.authorization || ''
  const match = header.match(/^Bearer (.+)$/)
  const token = match ? match[1] : ''
  if (!token) {
    res.status(401).json({ error: 'Missing authorization token' })
    return null
  }
  const user = await getUserByToken(token)
  if (!user) {
    res.status(401).json({ error: 'Invalid authorization token' })
    return null
  }
  return user
}
