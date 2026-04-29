import { getUserByUsername, createUser, upsertUserData, hashPassword, generateToken } from '../../../server/db.js'

const googleClientId = process.env.GOOGLE_CLIENT_ID || ''

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('Allow', 'POST')
    return res.status(405).end('Method Not Allowed')
  }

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

  return res.json({ user: { id: user.id, username: user.username, fullName: user.fullName, provider: user.provider }, token: user.token, data: (await getUserByUsername(user.username))?.data || {} })
}
