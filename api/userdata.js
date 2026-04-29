import { getUserData, upsertUserData, getUserByToken } from '../server/db.js'

function getBearerToken(req) {
  const header = req.headers.authorization || ''
  const match = header.match(/^Bearer (.+)$/)
  return match ? match[1] : ''
}

export default async function handler(req, res) {
  const token = getBearerToken(req)
  if (!token) return res.status(401).json({ error: 'Missing authorization token' })
  const user = await getUserByToken(token)
  if (!user) return res.status(401).json({ error: 'Invalid authorization token' })

  if (req.method === 'GET') {
    const data = (await getUserData(user.id)) || {}
    return res.json({ user: { id: user.id, username: user.username, fullName: user.fullName, provider: user.provider }, data })
  }

  if (req.method === 'POST') {
    const data = req.body || {}
    await upsertUserData(user.id, data)
    return res.json({ success: true })
  }

  res.setHeader('Allow', 'GET, POST')
  return res.status(405).end('Method Not Allowed')
}
