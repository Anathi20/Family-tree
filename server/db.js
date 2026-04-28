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
  return crypto.createHash('sha256').update(password).digest('hex')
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
  return User.findOne({ token }).lean()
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

export async function upsertUserData(userId, data) {
  await initDb()
  const now = new Date()
  await User.updateOne({ id: userId }, { $set: { data, updatedAt: now } })
  return { userId, updatedAt: now.toISOString() }
}
