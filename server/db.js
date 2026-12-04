import crypto from 'crypto'
import mongoose from 'mongoose'

const userSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    username: { type: String, required: true, unique: true, index: true, trim: true, lowercase: true },
    passwordHash: { type: String, default: '' },
    fullName: { type: String, required: true, trim: true },
    provider: { type: String, required: true, enum: ['local', 'google'] },
    token: { type: String, required: true, unique: true, index: true },
    tokenExpiresAt: { type: Date, default: null },
    revision: { type: Number, default: 0 },
    data: { type: mongoose.Schema.Types.Mixed, default: {} },
    createdAt: { type: Date, default: () => new Date() },
    updatedAt: { type: Date, default: () => new Date() },
  },
  { versionKey: false },
)

const User = mongoose.models.User || mongoose.model('User', userSchema)

let dbConnectionPromise = null

export async function initDb() {
  if (mongoose.connection.readyState === 1) {
    return mongoose.connection
  }

  if (!dbConnectionPromise) {
    const mongoUri = process.env.MONGODB_URI || ''
    if (!mongoUri) {
      throw new Error('MONGODB_URI is required to connect to MongoDB')
    }

    const databaseName = process.env.MONGODB_DB_NAME || 'family_tree'
    dbConnectionPromise = mongoose.connect(mongoUri, { dbName: databaseName })
  }

  await dbConnectionPromise
  return mongoose.connection
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex')
  return 'scrypt:' + salt + ':' + crypto.scryptSync(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }).toString('hex')
}

export function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false
  if (/^[a-f0-9]{64}$/.test(stored)) {
    const legacy = crypto.createHash('sha256').update(password).digest()
    return crypto.timingSafeEqual(legacy, Buffer.from(stored, 'hex'))
  }
  const [scheme, salt, digest] = stored.split(':')
  if (scheme !== 'scrypt' || !/^[a-f0-9]{32}$/.test(salt || '') || !/^[a-f0-9]{128}$/.test(digest || '')) return false
  const computed = crypto.scryptSync(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 })
  return crypto.timingSafeEqual(computed, Buffer.from(digest, 'hex'))
}

function sessionExpiry() {
  return new Date(Date.now() + 7 * 24 * 60 * 60 * 1000)
}

export async function rotateSession(user, password) {
  const token = generateToken()
  const patch = { token, tokenExpiresAt: sessionExpiry() }
  if (!user.passwordHash.startsWith('scrypt:')) patch.passwordHash = hashPassword(password)
  await User.updateOne({ id: user.id }, { $set: patch })
  return token
}

export async function revokeSession(userId, token) {
  await User.updateOne({ id: userId, token }, { $set: { token: generateToken(), tokenExpiresAt: new Date(0) } })
}

export function generateToken() {
  return crypto.randomUUID()
}

export async function getUserByUsername(username) {
  await initDb()
  return User.findOne({ username: username.trim().toLowerCase() }).lean()
}

export async function getUserByToken(token) {
  await initDb()
  return User.findOne({ token, provider: 'local', tokenExpiresAt: { $gt: new Date() } }).lean()
}

export async function createUser({ id, username, passwordHash, fullName, provider, token, createdAt }) {
  await initDb()
  const user = await User.create({
    id,
    username: username.trim().toLowerCase(),
    passwordHash,
    fullName: fullName.trim(),
    provider,
    token,
    tokenExpiresAt: sessionExpiry(),
    revision: 0,
    createdAt: createdAt ? new Date(createdAt) : new Date(),
    updatedAt: createdAt ? new Date(createdAt) : new Date(),
    data: {},
  })
  return user.toObject()
}

export async function getUserData(userId) {
  await initDb()
  const user = await User.findOne({ id: userId }).lean()
  return user ? user.data || {} : null
}

export async function upsertUserData(userId, data, revision, token) {
  await initDb()
  const now = new Date()
  const filter = { id: userId, token, tokenExpiresAt: { $gt: now }, ...(revision === 0 ? { $or: [{ revision: 0 }, { revision: { $exists: false } }] } : { revision }) }
  const result = await User.updateOne(filter, { $set: { data, updatedAt: now }, $inc: { revision: 1 } })
  return result.matchedCount ? { revision: revision + 1 } : null
}
