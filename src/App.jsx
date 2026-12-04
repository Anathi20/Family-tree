import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import './App.css'
import { buildGenerations, groupGenerationPeople, validateRelationshipChanges, possibleDuplicates } from './treeEngine.js'
import { emptyTreeData, migrateAccountData, withActiveTree } from './treeData.js'
import { login as apiLogin, register as apiRegister, getUserData as apiGetUserData, saveUserData as apiSaveUserData, logout as apiLogout, setAuthToken as apiSetAuthToken, clearAuthToken as apiClearAuthToken } from './api.js'

const INVITE_EXPIRY_DAYS = 14
const DEFAULT_TIMEZONE = 'Africa/Johannesburg'
const APP_NAME = 'Ubani Ka Bani'
const CURRENT_USER = {
  id: 'u-owner',
  fullName: 'Tree Owner',
}

function id(prefix) {
  return `${prefix}-${Math.random().toString(36).slice(2, 8)}-${Date.now()}`
}

function toDate(value) {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function calculateAge(dateOfBirth, dateOfDeath, dateOfBirthYearEstimate) {
  const birth = toDate(dateOfBirth)
  const end = toDate(dateOfDeath) || new Date()

  if (!birth) {
    if (dateOfBirthYearEstimate == null || String(dateOfBirthYearEstimate).trim() === '') return null
    const estimatedYear = Number(dateOfBirthYearEstimate)
    if (!Number.isInteger(estimatedYear) || estimatedYear < 1 || estimatedYear > end.getFullYear()) return null
    const ageFromYear = end.getFullYear() - estimatedYear
    return ageFromYear >= 0 ? ageFromYear : null
  }

  let age = end.getFullYear() - birth.getFullYear()
  const hadBirthday =
    end.getMonth() > birth.getMonth() ||
    (end.getMonth() === birth.getMonth() && end.getDate() >= birth.getDate())
  if (!hadBirthday) age -= 1
  return age >= 0 ? age : null
}

function fullName(person) {
  return `${person.firstName} ${person.surname}`.trim()
}

function initials(person) {
  const first = person.firstName?.[0] || ''
  const second = person.surname?.[0] || ''
  return `${first}${second}`.toUpperCase()
}

function iso(daysFromNow) {
  const date = new Date()
  date.setDate(date.getDate() + daysFromNow)
  return date.toISOString().slice(0, 10)
}

function isPendingStatus(status) {
  return status === 'pending'
}

const seedPeople = []

const seedRelationships = []

const seedInvitations = []

const seedClanNames = []

const seedLifeEvents = []

const seedPhotos = []

const authStorageKey = 'familyTree.authToken'

function getInitialAuthToken() {
  if (typeof window === 'undefined') return ''
  return window.localStorage.getItem(authStorageKey) || ''
}

function resetAppState() {
  return {
    familyTrees: [],
    activeTreeId: '',
    people: seedPeople,
    relationships: seedRelationships,
    invitations: seedInvitations,
    photos: seedPhotos,
    clanNames: seedClanNames,
    lifeEvents: seedLifeEvents,
    treeLinkRequests: [],
    auditLog: [],
    notificationPreferences: {
      remindersWindowDays: 7,
      sendTime: '08:00',
      showAgeOnBirthday: true,
      channels: ['email', 'in_app'],
    },
    notificationLog: [],
    hiddenCards: {},
    selectedPersonId: '',
  }
}

function loadInitialAppState() {
  return { authToken: getInitialAuthToken() }
}

function isExpired(expiresAt) {
  if (!expiresAt) return false
  return new Date(expiresAt).getTime() < Date.now()
}

function nextBirthday(person) {
  if (!person.dateOfBirth || person.deceased) return null
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const birth = toDate(person.dateOfBirth)
  if (!birth) return null
  const next = new Date(today.getFullYear(), birth.getMonth(), birth.getDate())
  if (next < today) next.setFullYear(today.getFullYear() + 1)
  const diff = Math.ceil((next.getTime() - today.getTime()) / (24 * 60 * 60 * 1000))
  return { date: next.toISOString().slice(0, 10), inDays: diff }
}

function relationshipSummary(personId, relationships, peopleById) {
  const parents = relationships.filter((r) => r.type === 'parent' && r.childId === personId)
  const children = relationships.filter((r) => r.type === 'parent' && r.parentId === personId)
  const spouses = relationships.filter(
    (r) => r.type === 'spouse' && (r.personAId === personId || r.personBId === personId),
  )
  const parentIds = new Set(parents.map((r) => r.parentId))
  const siblingIds = Array.from(
    new Set(
      relationships
        .filter((r) => r.type === 'parent' && parentIds.has(r.parentId) && r.childId !== personId)
        .map((r) => r.childId),
    ),
  )
  return {
    parents: parents.map((r) => peopleById[r.parentId]).filter(Boolean),
    children: children.map((r) => peopleById[r.childId]).filter(Boolean),
    spouses: spouses
      .map((r) => (r.personAId === personId ? peopleById[r.personBId] : peopleById[r.personAId]))
      .filter(Boolean),
    siblings: siblingIds.map((siblingId) => peopleById[siblingId]).filter(Boolean),
  }
}

function isChildOfSpousePair(personId, relationships) {
  const parentIds = relationships
    .filter((relationship) => relationship.type === 'parent' && relationship.childId === personId)
    .map((relationship) => relationship.parentId)

  if (parentIds.length < 2) return false

  const spousePairs = new Set(
    relationships
      .filter((relationship) => relationship.type === 'spouse')
      .map((relationship) =>
        relationship.personAId < relationship.personBId
          ? `${relationship.personAId}|${relationship.personBId}`
          : `${relationship.personBId}|${relationship.personAId}`,
      ),
  )

  for (let i = 0; i < parentIds.length; i += 1) {
    for (let j = i + 1; j < parentIds.length; j += 1) {
      const key =
        parentIds[i] < parentIds[j]
          ? `${parentIds[i]}|${parentIds[j]}`
          : `${parentIds[j]}|${parentIds[i]}`
      if (spousePairs.has(key)) return true
    }
  }

  return false
}

function getRelatedPersonIds(personId, relationships) {
  const relatedIds = new Set()
  relationships.forEach((relationship) => {
    if (relationship.type === 'parent') {
      if (relationship.parentId === personId) relatedIds.add(relationship.childId)
      if (relationship.childId === personId) relatedIds.add(relationship.parentId)
    }
    if (relationship.type === 'spouse') {
      if (relationship.personAId === personId) relatedIds.add(relationship.personBId)
      if (relationship.personBId === personId) relatedIds.add(relationship.personAId)
    }
  })
  return Array.from(relatedIds)
}

function HeritageMark({ className = '' }) {
  return <svg className={className} width="40" height="40" viewBox="0 0 40 40" fill="none" aria-hidden="true">
    <circle cx="20" cy="20" r="18.5" stroke="currentColor" strokeWidth="1"/>
    <path d="M20 32V10M20 24C13 24 9 20 9 14C15 14 20 18 20 24ZM20 19C27 19 31 15 31 9C25 9 20 13 20 19ZM20 29C27 29 30 26 31 22C25 22 22 25 20 29Z" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/>
  </svg>
}

// Decorative botanical engraving; no sample relatives or invented family records.
function HeritageIllustration({ className = '' }) {
  const branches = [], leaves = []
  function grow(x,y,length,angle,depth,seed) {
    const rad = angle*Math.PI/180, ex=x+Math.cos(rad)*length, ey=y+Math.sin(rad)*length
    const bend = Math.sin(seed*3.7)*length*.13
    branches.push({d:'M '+x+' '+y+' Q '+(x+(ex-x)*.54+bend)+' '+(y+(ey-y)*.48)+' '+ex+' '+ey,w:Math.max(.42,depth*.44)})
    if(depth===0) {
      leaves.push({x:ex,y:ey,a:angle+Math.sin(seed)*28,s:2.7+Math.abs(Math.sin(seed*8))*2.3})
      return
    }
    const shift=25+Math.abs(Math.sin(seed*2.3))*15
    grow(ex,ey,length*.75,angle-shift,depth-1,seed*2+1)
    grow(ex,ey,length*.72,angle+shift,depth-1,seed*2+2)
    if(depth>2) grow(ex,ey,length*.65,angle+Math.sin(seed)*12,depth-2,seed+19)
  }
  grow(250,340,81,-90,5,1)
  return <svg className={className} viewBox="0 0 500 420" fill="none" aria-hidden="true">
    <g stroke="currentColor" opacity=".25" strokeWidth=".65"><circle cx="250" cy="200" r="172"/><circle cx="250" cy="200" r="181" strokeDasharray="1 7"/><path d="M250 14V36M250 365v22M64 200h22M414 200h22"/><path d="M88 340h324M130 352h240M190 364h120"/></g>
    <g stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">{branches.map((b,i)=><path key={i} d={b.d} strokeWidth={b.w} opacity={.8}/>)}
      <path d="M250 330q-12 13-41 19q-25 4-43 3M250 330q14 16 46 20q27 1 40 7M250 337q-9 15-34 23M250 337q8 18 25 25M247 332q-3 19-9 32" strokeWidth="1.4"/>
    </g>
    <g fill="currentColor" opacity=".62">{leaves.map((l,i)=><ellipse key={i} cx={l.x} cy={l.y} rx={l.s} ry="1.75" transform={'rotate('+l.a+' '+l.x+' '+l.y+')'}/>)}</g>
    <g fill="currentColor" fontSize="7" letterSpacing="2" opacity=".7" textAnchor="middle"><text x="250" y="401">ROOTS · MEMORY · BELONGING</text></g>
  </svg>
}

// A living, original botanical illustration for the login panel.
function createLivingTree() {
  const branches = [], leaves = []
  const jitter = (n) => { const v = Math.sin(n * 78.233 + 19.19) * 43758.5453; return v - Math.floor(v) }
  function leaf(x, y, angle, size, seed) {
    leaves.push({ x, y, angle, size, seed, shade: Math.floor(jitter(seed + 7) * 4) })
  }
  function grow(x, y, length, angle, depth, seed, level) {
    const rad = angle * Math.PI / 180
    const ex = x + Math.cos(rad) * length, ey = y + Math.sin(rad) * length
    const curl = (jitter(seed) - .5) * length * .32
    const cx = (x + ex) / 2 + curl, cy = (y + ey) / 2
    branches.push({ d: 'M' + x + ' ' + y + ' Q' + cx + ' ' + cy + ' ' + ex + ' ' + ey, width: Math.max(.65, depth * .82), level, seed })
    if (depth <= 2) {
      for (const t of [.48, .85]) {
        const px = (1-t)*(1-t)*x + 2*(1-t)*t*cx + t*t*ex
        const py = (1-t)*(1-t)*y + 2*(1-t)*t*cy + t*t*ey
        leaf(px, py, angle + (jitter(seed+t) > .5 ? 52 : -52), 6 + jitter(seed+t*10)*6, seed+t)
      }
    }
    if (!depth) { leaf(ex, ey, angle, 7+jitter(seed)*5, seed); return }
    const spread = 24 + jitter(seed+3)*20
    grow(ex, ey, length*(.67+jitter(seed+4)*.12), Math.max(-165, angle-spread), depth-1, seed*2+1, level+1)
    grow(ex, ey, length*(.67+jitter(seed+5)*.12), Math.min(-15, angle+spread), depth-1, seed*2+2, level+1)
  }
  // Uneven crown, with branches rising from several points on the trunk.
  ;[[300,255,69,-145,4,13],[302,237,83,-42,4,31],[298,210,74,-111,4,57],[302,186,66,-62,3,93],[300,162,49,-94,3,121]].forEach(args => grow(...args, 0))
  const particles = Array.from({length:16}, (_,i)=>({ x:70+jitter(i+600)*460, y:40+jitter(i+900)*295, r: .8+jitter(i+22)*1.8, delay:-jitter(i+30)*15, duration:9+jitter(i+60)*9 }))
  return {branches, leaves, particles}
}

const livingTree = createLivingTree()

function LivingHeritageTree() {
  const [paused, setPaused] = useState(false)
  const [reduced, setReduced] = useState(() => typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)')
    const update = () => setReduced(media.matches)
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  return <div className={'living-tree-scene' + (paused || reduced ? ' is-paused' : '')}>
    <svg className="living-tree-art" viewBox="0 0 600 410" fill="none" aria-hidden="true">
      <defs>
        <linearGradient id="living-trunk" x1="0" y1="1" x2="1" y2="0"><stop stopColor="#779b7c"/><stop offset=".52" stopColor="#d5e4c4"/><stop offset="1" stopColor="#b0caa4"/></linearGradient>
        <radialGradient id="living-halo"><stop stopColor="#92b594" stopOpacity=".24"/><stop offset="1" stopColor="#92b594" stopOpacity="0"/></radialGradient>
        <linearGradient id="living-ground"><stop stopColor="#a0bf99" stopOpacity="0"/><stop offset=".5" stopColor="#a0bf99" stopOpacity=".45"/><stop offset="1" stopColor="#a0bf99" stopOpacity="0"/></linearGradient>
      </defs>
      <ellipse className="living-halo" cx="300" cy="195" rx="277" ry="196" fill="url(#living-halo)"/>
      <g stroke="#b2caa6" opacity=".15" strokeWidth=".8"><circle cx="300" cy="192" r="160"/><circle cx="300" cy="192" r="191" strokeDasharray="1 8"/></g>
      <g stroke="url(#living-ground)" strokeWidth="1"><path d="M48 349H552"/><path d="M118 367H482" opacity=".5"/></g>
      <g className="living-roots" stroke="#a6c39d" strokeLinecap="round">
        {Array.from({length:9},(_,i)=>{const side=i%2===0?-1:1;const reach=45+i*13;return <path key={i} className="living-grow" pathLength="1" style={{'--grow-delay':(i*.07)+'s'}} d={'M300 323 Q'+(300+side*reach*.45)+' '+(341+i%3*6)+' '+(300+side*reach)+' '+(352+i%3*9)} strokeWidth={i<4?1.6:1} opacity={.78-i*.045}/>})}
      </g>
      <path className="living-trunk" d="M286 337 C301 301 287 277 295 251 C300 226 289 205 295 181 Q299 167 300 147 Q305 180 304 204 C305 231 313 253 307 282 Q304 312 319 338 Q302 330 286 337Z" fill="url(#living-trunk)" opacity=".84"/>
      <path d="M299 331 Q301 298 300 265 Q306 228 300 174" stroke="#e0ecd4" strokeWidth=".9" opacity=".68"/>
      <g stroke="#c0d8b1" strokeLinecap="round" strokeLinejoin="round">
        {livingTree.branches.map((b,i)=><path key={i} className="living-grow" pathLength="1" style={{'--grow-delay':(.25+b.level*.19+(b.seed%7)*.04)+'s'}} d={b.d} strokeWidth={b.width} opacity={.9-b.level*.105}/>)}
      </g>
      <g className="living-foliage">
        {livingTree.leaves.map((l,i)=><g key={i} transform={'translate('+l.x+' '+l.y+') rotate('+l.angle+')'}><g className="living-leaf" style={{'--leaf-delay':(-l.seed%13)+'s','--leaf-grow':(1.25+(i%11)*.065)+'s','--leaf-duration':(6+i%6)+'s'}}><path d={'M0 0 Q'+l.size*.55+' '+(-l.size*.48)+' '+l.size+' 0 Q'+l.size*.55+' '+(l.size*.48)+' 0 0Z'} fill={['#c1d6ad','#8cb396','#d9e7cb','#719e7d'][l.shade]} opacity=".86"/><path d={'M1 0H'+(l.size*.88)} stroke="#eff6df" strokeWidth=".4" opacity=".42"/></g></g>)}
      </g>
      <g>{livingTree.particles.map((p,i)=><circle key={i} className="living-mote" cx={p.x} cy={p.y} r={p.r} fill="#e1edd2" style={{'--mote-delay':p.delay+'s','--mote-duration':p.duration+'s'}}/>)}</g>
    </svg>
    {!reduced && <button className="living-motion-control" type="button" aria-label={paused?'Play botanical animation':'Pause botanical animation'} aria-pressed={paused} onClick={()=>setPaused(v=>!v)}>{paused?<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path fill="currentColor" d="M5 3l8 5-8 5z"/></svg>:<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path stroke="currentColor" strokeWidth="1.6" d="M6 3v10M10 3v10"/></svg>}</button>}
  </div>
}

function NavGlyph({ name }) {
  const paths = {
    overview: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z',
    tree: 'M12 5v6M5 16v-4h14v4M12 11v5M9 2h6v4H9zM2 16h6v6H2zM9 16h6v6H9zM16 16h6v6h-6z',
    members: 'M15 21v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8ZM21 21v-2a4 4 0 0 0-3-3.9M16 3.2a4 4 0 0 1 0 7.6',
    events: 'M3 6h18v15H3zM3 10h18M7 3v6M17 3v6M7 14h4M7 17h8',
    clan: 'M12 21c-3-2-6-3-10-3V4c4 0 7 1 10 3 3-2 6-3 10-3v14c-4 0-7 1-10 3zM12 7v14',
    invitations: 'M3 5h18v14H3zM3 6l9 7 9-7',
    settings: 'M4 7h16M4 17h16M8 4v6M16 14v6',
  }
  return <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name] || paths.overview}/></svg>
}

// Keep an exiting dialog visible briefly, but never interactive. Retained
// content is discarded on unmount (including tree/account switches).
function MotionPresence({ children }) {
  const [retained, setRetained] = useState(children || null)
  useLayoutEffect(() => {
    if (children) {
      setRetained(children)
      return
    }
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setRetained(null)
      return
    }
    const timer = window.setTimeout(() => setRetained(null), 170)
    return () => window.clearTimeout(timer)
  }, [children])
  if (!children && !retained) return null
  const exiting = !children
  return <div className={'motion-presence' + (exiting ? ' is-exiting' : '')} inert={exiting} aria-hidden={exiting || undefined}>{children || retained}</div>
}

function App() {
  const initialAppState = loadInitialAppState()
  const [currentUser, setCurrentUser] = useState(null)
  const [authToken, setAuthToken] = useState(initialAppState.authToken)
  const [authLoading, setAuthLoading] = useState(Boolean(initialAppState.authToken))
  const [authMode, setAuthMode] = useState('login')
  const [authForm, setAuthForm] = useState({ username: '', password: '', fullName: '' })
  const [showTreeChooser, setShowTreeChooser] = useState(false)
  const [familyTrees, setFamilyTrees] = useState([])
  const [activeTreeId, setActiveTreeId] = useState('')
  const [showCreateTreeForm, setShowCreateTreeForm] = useState(false)
  const [treeForm, setTreeForm] = useState({
    name: 'My Family Tree',
    surnameRoot: '',
    timezone: DEFAULT_TIMEZONE,
  })

  const familyTree = useMemo(
    () => familyTrees.find((tree) => tree.id === activeTreeId) || null,
    [familyTrees, activeTreeId],
  )

  const [people, setPeople] = useState(seedPeople)
  const [relationships, setRelationships] = useState(seedRelationships)
  const [invitations, setInvitations] = useState(seedInvitations)
  const [photos, setPhotos] = useState(seedPhotos)
  const [clanNames, setClanNames] = useState(seedClanNames)
  const [lifeEvents, setLifeEvents] = useState(seedLifeEvents)
  const [treeLinkRequests, setTreeLinkRequests] = useState([])
  const [auditLog, setAuditLog] = useState([])
  const [notificationPreferences, setNotificationPreferences] = useState({
    remindersWindowDays: 7,
    sendTime: '08:00',
    showAgeOnBirthday: true,
    channels: ['email', 'in_app'],
  })
  const [notificationLog, setNotificationLog] = useState([])

  const [activeTab, setActiveTab] = useState('overview')
  const [accountMenuOpen, setAccountMenuOpen] = useState(false)
  const accountMenuRef = useRef(null)
  const navigationTransitionRef = useRef(null)
  const navigationSequenceRef = useRef(0)
  const [memberQuery, setMemberQuery] = useState('')
  const [selectedPersonId, setSelectedPersonId] = useState('')
  const [treeZoom, setTreeZoom] = useState(1)
  const [collapsed, setCollapsed] = useState({})
  const [hiddenCards, setHiddenCards] = useState({})
  const [historyStack, setHistoryStack] = useState([])
  const [search, setSearch] = useState('')
  const [feedback, setFeedback] = useState('')
  const [showAddPersonModal, setShowAddPersonModal] = useState(false)
  const [showPartnerModal, setShowPartnerModal] = useState(false)
  const [showEditPersonModal, setShowEditPersonModal] = useState(false)
  const [showQuickAddModal, setShowQuickAddModal] = useState(false)
  const [deleteCandidateId, setDeleteCandidateId] = useState('')
  const treeCanvasRef = useRef(null)
  const treeScrollRef = useRef(null)
  const zoomAnchorRef = useRef(null)
  const panRef = useRef(null)
  const [isPanning, setIsPanning] = useState(false)
  const [focusRequest, setFocusRequest] = useState(null)
  const [relationForm, setRelationForm] = useState({ otherId: '', kind: 'parent', mode: 'biological' })
  const [connectorLines, setConnectorLines] = useState([])
  const [connectorSize, setConnectorSize] = useState({ width: 0, height: 0 })

  const [personForm, setPersonForm] = useState({
    firstName: '',
    surname: '',
    middleNames: '',
    maidenSurname: '',
    gender: '',
    dateOfBirth: '',
    dateOfBirthYearEstimate: '',
    deceased: false,
    dateOfDeath: '',
    email: '',
    phone: '',
    address: '',
    notes: '',
    oralHistoryNotes: '',
    parentOneId: '',
    parentTwoId: '',
    partnerStatus: 'none',
    spouseId: '',
    relationType: 'biological',
  })
  const [partnerForm, setPartnerForm] = useState({
    partnerOneId: '',
    partnerTwoId: '',
    relationshipMode: 'married',
  })
  const [editPersonForm, setEditPersonForm] = useState(null)
  const [quickAddForm, setQuickAddForm] = useState({
    targetPersonId: '',
    relationType: 'child',
    siblingRelationType: 'biological',
    childParentRelationType: 'biological',
    childIncludeSecondParent: false,
    spouseStatus: 'partner',
    spouseLinkSharedChildren: false,
    spouseSharedChildIds: [],
    spouseChildRelationType: 'biological',
    childMotherId: '',
    childFatherId: '',
    firstName: '',
    surname: '',
    maidenSurname: '',
    gender: '',
    dateOfBirth: '',
    dateOfBirthYearEstimate: '',
    deceased: false,
    dateOfDeath: '',
    phone: '',
    email: '',
    notes: '',
  })

  const [inviteForm, setInviteForm] = useState({ personId: '', email: '' })
  const [eventForm, setEventForm] = useState({
    personId: '',
    eventType: 'new_business',
    title: '',
    description: '',
    eventDate: '',
    visibilityLevel: 'whole_tree',
    attachmentUrl: '',
  })
  const [clanForm, setClanForm] = useState({
    surname: familyTree?.surnameRoot || '',
    clanName: '',
    language: 'isiXhosa',
    description: '',
    originStory: '',
    notes: '',
  })
  const [photoForm, setPhotoForm] = useState({ personId: '', sourceUrl: '' })
  const [treeLinkForm, setTreeLinkForm] = useState({ personId: '', linkedTreeName: '', requestType: 'marriage' })

  const saveQueueRef = useRef(Promise.resolve())
  const treeDataRef = useRef({})
  const revisionRef = useRef(0)
  const saveBlockedRef = useRef(false)
  const saveResultRef = useRef('saved')
  const saveSequenceRef = useRef(0)
  const [saveState, setSaveState] = useState('saved')
  const [retrySave, setRetrySave] = useState(0)
  const [migrationNotice, setMigrationNotice] = useState(false)
  const activeUser = currentUser || CURRENT_USER

  useEffect(() => {
    if (!authToken || currentUser) {
      setAuthLoading(false)
      return
    }

    let active = true
    async function restoreSession() {
      const result = await apiGetUserData()
      if (!active) return
      if (result.error) {
        apiClearAuthToken()
        setAuthToken('')
        setCurrentUser(null)
        setAuthLoading(false)
        setFeedback('Session expired. Please sign in again.')
        return
      }
      setCurrentUser(result.user)
      setShowTreeChooser(true)
      restoreUserState(result.data || {}, result.revision)
      setAuthLoading(false)
    }

    restoreSession()
    return () => {
      active = false
    }
  }, [authToken])

  function currentTreeRecords() {
    return { people, relationships, invitations, photos, clanNames, lifeEvents, treeLinkRequests, auditLog, notificationPreferences, notificationLog, hiddenCards, selectedPersonId }
  }

  useEffect(() => {
    if (!currentUser || !authToken || saveBlockedRef.current) return
    treeDataRef.current = withActiveTree(treeDataRef.current, activeTreeId, currentTreeRecords())
    const payload = { schemaVersion: 2, familyTrees, activeTreeId, treeData: treeDataRef.current }
    const token = authToken
    const sequence = ++saveSequenceRef.current
    saveResultRef.current = 'saving'
    setSaveState('saving')
    saveQueueRef.current = saveQueueRef.current.catch(() => {}).then(async () => {
      if (saveBlockedRef.current) return
      if (window.localStorage.getItem(authStorageKey) !== token) {
        saveResultRef.current = 'conflict'
        setSaveState('conflict')
        return
      }
      const result = await apiSaveUserData(payload, revisionRef.current, token)
      if (window.localStorage.getItem(authStorageKey) !== token) return
      if (result?.success) {
        revisionRef.current = result.revision
        if (sequence === saveSequenceRef.current) { saveResultRef.current = 'saved'; setSaveState('saved') }
      } else if (result?.status === 409 || result?.status === 401) {
        saveBlockedRef.current = true
        saveResultRef.current = 'conflict'
        setSaveState('conflict')
        setFeedback('Another session saved newer data. Your changes have not been saved. Keep this tab open to copy any unsaved details before reloading.')
      } else {
        if (sequence === saveSequenceRef.current) { saveResultRef.current = 'error'; setSaveState('error') }
        setFeedback(result?.error ? 'Changes could not be saved: ' + result.error : 'Changes could not be saved. Retry before leaving this page.')
      }
    })
  }, [currentUser, authToken, familyTrees, activeTreeId, people, relationships, invitations, photos, clanNames, lifeEvents, treeLinkRequests, auditLog, notificationPreferences, notificationLog, hiddenCards, selectedPersonId, retrySave])

  function loadTreeRecords(records = emptyTreeData()) {
    setPeople(records.people)
    setRelationships(records.relationships)
    setInvitations(records.invitations)
    setPhotos(records.photos)
    setClanNames(records.clanNames)
    setLifeEvents(records.lifeEvents)
    setTreeLinkRequests(records.treeLinkRequests)
    setAuditLog(records.auditLog)
    setNotificationPreferences(records.notificationPreferences)
    setNotificationLog(records.notificationLog)
    setHiddenCards(records.hiddenCards)
    setSelectedPersonId(records.selectedPersonId)
  }

  function clearTreeWorkspace(surname = '') {
    navigationSequenceRef.current += 1
    navigationTransitionRef.current?.skipTransition()
    setAccountMenuOpen(false)
    zoomAnchorRef.current = null
    setHistoryStack([])
    setCollapsed({})
    setSearch('')
    setMemberQuery('')
    setTreeZoom(1)
    setFocusRequest(null)
    setRelationForm({ otherId: '', kind: 'parent', mode: 'biological' })
    setActiveTab('overview')
    setShowAddPersonModal(false)
    setShowQuickAddModal(false)
    setShowEditPersonModal(false)
    setShowPartnerModal(false)
    setEditPersonForm(null)
    setDeleteCandidateId('')
    resetPersonForm()
    setPartnerForm({ partnerOneId: '', partnerTwoId: '', relationshipMode: 'married' })
    setInviteForm({ personId: '', email: '' })
    setEventForm({ personId: '', eventType: 'new_business', title: '', description: '', eventDate: '', visibilityLevel: 'whole_tree', attachmentUrl: '' })
    setClanForm({ surname, clanName: '', language: 'isiXhosa', description: '', originStory: '', notes: '' })
    setPhotoForm({ personId: '', sourceUrl: '' })
    setTreeLinkForm({ personId: '', linkedTreeName: '', requestType: 'marriage' })
  }

  function restoreUserState(data, revision = 0) {
    const restored = migrateAccountData(data)
    revisionRef.current = revision
    saveBlockedRef.current = false
    saveResultRef.current = 'saved'
    setSaveState('saved')
    treeDataRef.current = restored.treeData
    setFamilyTrees(restored.familyTrees)
    setActiveTreeId(restored.activeTreeId)
    loadTreeRecords(restored.treeData[restored.activeTreeId] || emptyTreeData())
    clearTreeWorkspace(restored.familyTrees.find(tree => tree.id === restored.activeTreeId)?.surnameRoot || '')
    setMigrationNotice(restored.migrated)
    setShowCreateTreeForm(false)
  }

  function switchTree(tree) {
    treeDataRef.current = withActiveTree(treeDataRef.current, activeTreeId, currentTreeRecords())
    if (!Object.hasOwn(treeDataRef.current, tree.id)) treeDataRef.current = { ...treeDataRef.current, [tree.id]: emptyTreeData() }
    loadTreeRecords(treeDataRef.current[tree.id])
    clearTreeWorkspace(tree.surnameRoot)
    setActiveTreeId(tree.id)
    setShowTreeChooser(false)
  }

  async function signIn(username, password) {
    const result = await apiLogin(username, password)
    if (result.error) {
      setFeedback(result.error)
      return false
    }
    apiSetAuthToken(result.token)
    setAuthToken(result.token)
    setCurrentUser(result.user)
    setShowTreeChooser(true)
    restoreUserState(result.data || {}, result.revision)
    setFeedback(`Welcome back, ${result.user.fullName}.`)
    return true
  }

  async function registerAccount(username, password, fullName) {
    const result = await apiRegister(username, password, fullName)
    if (result.error) {
      setFeedback(result.error)
      return false
    }
    apiSetAuthToken(result.token)
    setAuthToken(result.token)
    setCurrentUser(result.user)
    setShowTreeChooser(true)
    restoreUserState(result.data || {}, result.revision)
    setFeedback(`Account created. Logged in as ${result.user.fullName}.`)
    return true
  }

  async function signOut() {
    await saveQueueRef.current.catch(() => {})
    if (saveBlockedRef.current || saveResultRef.current !== 'saved') {
      if (!window.confirm('Some changes may be unsaved. Sign out anyway?')) return
    }
    const result = await apiLogout(authToken)
    if (!result?.success && result?.status !== 401) {
      setFeedback('Could not revoke your session on the server. Check your connection and retry logout.')
      return
    }
    navigationSequenceRef.current += 1
    navigationTransitionRef.current?.skipTransition()
    setCurrentUser(null)
    setShowTreeChooser(false)
    treeDataRef.current = {}
    revisionRef.current = 0
    saveBlockedRef.current = false
    saveResultRef.current = 'saved'
    setSaveState('saved')
    setMigrationNotice(false)
    if (window.localStorage.getItem(authStorageKey) === authToken) apiClearAuthToken()
    setAuthToken('')
    setAuthForm({ username: '', password: '', fullName: '' })
    const cleared = resetAppState()
    setFamilyTrees(cleared.familyTrees)
    setActiveTreeId(cleared.activeTreeId)
    setPeople(cleared.people)
    setRelationships(cleared.relationships)
    setInvitations(cleared.invitations)
    setPhotos(cleared.photos)
    setClanNames(cleared.clanNames)
    setLifeEvents(cleared.lifeEvents)
    setTreeLinkRequests(cleared.treeLinkRequests)
    setAuditLog(cleared.auditLog)
    setNotificationPreferences(cleared.notificationPreferences)
    setNotificationLog(cleared.notificationLog)
    setHiddenCards(cleared.hiddenCards)
    setSelectedPersonId(cleared.selectedPersonId)
    setShowCreateTreeForm(false)
    setHistoryStack([])
    setCollapsed({})
    setSearch('')
    setActiveTab('overview')
    setAccountMenuOpen(false)
    setShowAddPersonModal(false)
    setShowQuickAddModal(false)
    setShowEditPersonModal(false)
    setShowPartnerModal(false)
    setEditPersonForm(null)
    setDeleteCandidateId('')
    setFeedback('Logged out successfully.')
  }

  function createFamilyTree(event) {
    event.preventDefault()
    if (!treeForm.name.trim()) {
      setFeedback('Family tree name is required.')
      return
    }
    const newTree = {
      id: id('tree'),
      name: treeForm.name.trim(),
      surnameRoot: treeForm.surnameRoot.trim(),
      createdBy: activeUser.id,
      timezone: treeForm.timezone || DEFAULT_TIMEZONE,
    }
    setFamilyTrees((current) => [...current, newTree])
    switchTree(newTree)
    setShowCreateTreeForm(false)
    setTreeForm({ name: 'My Family Tree', surnameRoot: '', timezone: DEFAULT_TIMEZONE })
    setFeedback(`Created family tree "${newTree.name}".`)
  }

  function selectFamilyTree(treeId) {
    const selected = familyTrees.find((tree) => tree.id === treeId)
    if (!selected) return
    switchTree(selected)
    setFeedback(`Selected family tree "${selected.name}".`)
  }

  const peopleById = useMemo(() => Object.fromEntries(people.map((p) => [p.id, p])), [people])

  const filteredPeople = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return people
    return people.filter((person) => {
      const clan = clanNames.find((c) => c.id === person.clanNameRef)
      return (
        fullName(person).toLowerCase().includes(q) ||
        person.surname.toLowerCase().includes(q) ||
        (person.email || '').toLowerCase().includes(q) ||
        (clan?.clanName || '').toLowerCase().includes(q)
      )
    })
  }, [search, people, clanNames])

  const searchMatches = useMemo(() => new Set(search.trim() ? filteredPeople.map(p => p.id) : []), [search, filteredPeople])
  const searchActive = Boolean(search.trim())

  const allGenerations = useMemo(() => buildGenerations(people, relationships), [people, relationships])
  const layoutIssues = useMemo(() => {
    const ranks = new Map(allGenerations.flatMap(row => row.peopleIds.map(personId => [personId, row.generation])))
    return relationships.filter(r => r.type === 'parent' ? !ranks.has(r.parentId) || !ranks.has(r.childId) || ranks.get(r.parentId) >= ranks.get(r.childId) : r.type === 'spouse' && (!ranks.has(r.personAId) || !ranks.has(r.personBId) || ranks.get(r.personAId) !== ranks.get(r.personBId)))
  }, [allGenerations, relationships])
  const lineageLevels = useMemo(
    () => {
      const childrenByParent = new Map()
      relationships
        .filter((relationship) => relationship.type === 'parent')
        .forEach((relationship) => {
          if (!childrenByParent.has(relationship.parentId)) childrenByParent.set(relationship.parentId, [])
          childrenByParent.get(relationship.parentId).push(relationship.childId)
        })

      const collapsedDescendants = new Set()
      const queue = Object.entries(collapsed)
        .filter(([, isCollapsed]) => Boolean(isCollapsed))
        .map(([personId]) => personId)

      while (queue.length > 0) {
        const parentId = queue.shift()
        const childIds = childrenByParent.get(parentId) || []
        childIds.forEach((childId) => {
          if (collapsedDescendants.has(childId)) return
          collapsedDescendants.add(childId)
          queue.push(childId)
        })
      }

      return allGenerations
        .map((level) => ({
          ...level,
          peopleIds: level.peopleIds.filter(
            (idValue) =>
              !hiddenCards[idValue] && !collapsedDescendants.has(idValue),
          ),
        }))
        .filter((level) => level.peopleIds.length > 0)
    },
    [allGenerations, relationships, collapsed, hiddenCards],
  )

  const selectedPerson = peopleById[selectedPersonId]
  const deleteCandidate = peopleById[deleteCandidateId] || null
  const quickAddLinkedChildren = useMemo(() => {
    const linkedPersonId = quickAddForm.targetPersonId
    if (!linkedPersonId) return []

    const childIds = Array.from(
      new Set(
        relationships
          .filter((relationship) => relationship.type === 'parent' && relationship.parentId === linkedPersonId)
          .map((relationship) => relationship.childId),
      ),
    )

    return childIds
      .map((childId) => peopleById[childId])
      .filter(Boolean)
      .sort((a, b) => fullName(a).localeCompare(fullName(b)))
  }, [quickAddForm.targetPersonId, relationships, peopleById])
  const selectedSummary = useMemo(
    () => relationshipSummary(selectedPersonId, relationships, peopleById),
    [selectedPersonId, relationships, peopleById],
  )

  const clanBySurname = useMemo(() => {
    const grouped = {}
    clanNames
      .filter((item) => item.approvalStatus === 'approved')
      .forEach((entry) => {
        if (!grouped[entry.surname]) grouped[entry.surname] = []
        grouped[entry.surname].push(entry)
      })
    return grouped
  }, [clanNames])

  const birthdayReminders = useMemo(() => {
    const windowDays = notificationPreferences.remindersWindowDays ?? 7
    return people
      .map((person) => ({ person, birthday: nextBirthday(person) }))
      .filter((row) => row.birthday && row.birthday.inDays >= 0 && row.birthday.inDays <= windowDays)
      .sort((a, b) => a.birthday.inDays - b.birthday.inDays)
  }, [people, notificationPreferences])

  const dashboardStats = {
    totalPeople: people.length,
    living: people.filter((p) => !p.deceased).length,
    deceased: people.filter((p) => p.deceased).length,
    invites: invitations.filter((item) => item.status === 'pending').length,
  }

  const hiddenCount = useMemo(
    () => Object.values(hiddenCards).filter(Boolean).length,
    [hiddenCards],
  )

  function cloneState(value) {
    return JSON.parse(JSON.stringify(value))
  }

  function captureSnapshot() {
    const snapshot = {
      people: cloneState(people),
      relationships: cloneState(relationships),
      invitations: cloneState(invitations),
      photos: cloneState(photos),
      clanNames: cloneState(clanNames),
      lifeEvents: cloneState(lifeEvents),
      treeLinkRequests: cloneState(treeLinkRequests),
      auditLog: cloneState(auditLog),
      notificationLog: cloneState(notificationLog),
      hiddenCards: cloneState(hiddenCards),
      selectedPersonId,
    }
    setHistoryStack((current) => [...current.slice(-19), snapshot])
  }

  function restoreSnapshot(snapshot) {
    setPeople(snapshot.people)
    setRelationships(snapshot.relationships)
    setInvitations(snapshot.invitations)
    setPhotos(snapshot.photos)
    setClanNames(snapshot.clanNames)
    setLifeEvents(snapshot.lifeEvents)
    setTreeLinkRequests(snapshot.treeLinkRequests)
    setAuditLog(snapshot.auditLog)
    setNotificationLog(snapshot.notificationLog)
    setHiddenCards(snapshot.hiddenCards)
    setSelectedPersonId(snapshot.selectedPersonId)
  }

  function undoLastChange() {
    setHistoryStack((current) => {
      if (current.length === 0) return current
      const snapshot = current[current.length - 1]
      restoreSnapshot(snapshot)
      setFeedback('Undid the last change.')
      return current.slice(0, -1)
    })
  }

  useEffect(() => {
    function getRelativeRect(element, ancestor) {
      const rect = element.getBoundingClientRect()
      const origin = ancestor.getBoundingClientRect()
      const scale = treeZoom || 1
      return { left: (rect.left - origin.left) / scale, top: (rect.top - origin.top) / scale, width: rect.width / scale, height: rect.height / scale }
    }

    function updateConnectorLines() {
      const canvas = treeCanvasRef.current
      if (!canvas) return

      const nodeElements = Array.from(canvas.querySelectorAll('[data-person-id]'))
      const nodeById = Object.fromEntries(
        nodeElements.map((element) => [element.getAttribute('data-person-id'), element]),
      )

      const renderedIds = new Set(lineageLevels.flatMap((level) => level.peopleIds))
      const parentRelationships = relationships.filter((relationship) => relationship.type === 'parent')
      const spouseRelationships = relationships.filter((relationship) => relationship.type === 'spouse')

      const renderedParentRelationships = parentRelationships
        .filter((relationship) => renderedIds.has(relationship.parentId) && renderedIds.has(relationship.childId))
        .map((relationship) => {
          const parentNode = nodeById[relationship.parentId]
          const childNode = nodeById[relationship.childId]
          if (!parentNode || !childNode) return null

          const parentRect = getRelativeRect(parentNode, canvas)
          const childRect = getRelativeRect(childNode, canvas)
          // Legacy contradictory edges stay editable but must not draw through upstream cards.
          if (childRect.top <= parentRect.top) return null
          return {
            relationship,
            parentCenterX: parentRect.left + parentRect.width / 2,
            parentBottomY: parentRect.top + parentRect.height,
            childX: childRect.left + childRect.width / 2,
            childY: childRect.top,
          }
        })
        .filter(Boolean)

      const renderedSpouseRelationships = spouseRelationships
        .filter((relationship) => renderedIds.has(relationship.personAId) && renderedIds.has(relationship.personBId))
        .map((relationship) => {
          const personANode = nodeById[relationship.personAId]
          const personBNode = nodeById[relationship.personBId]
          if (!personANode || !personBNode) return null

          const personARect = getRelativeRect(personANode, canvas)
          const personBRect = getRelativeRect(personBNode, canvas)
          const personACenterX = personARect.left + personARect.width / 2
          const personBCenterX = personBRect.left + personBRect.width / 2
          const personABottomY = personARect.top + personARect.height
          const personBBottomY = personBRect.top + personBRect.height
          if (Math.abs(personARect.top - personBRect.top) > 25) return null
          const coupleLineY = Math.max(personABottomY, personBBottomY) + 10

          return {
            relationship,
            startX: personACenterX,
            startY: personABottomY,
            endX: personBCenterX,
            endY: personBBottomY,
            lineY: coupleLineY,
            midX: (personACenterX + personBCenterX) / 2,
          }
        })
        .filter(Boolean)

      const spouseKey = (personAId, personBId) =>
        personAId < personBId ? `${personAId}|${personBId}` : `${personBId}|${personAId}`

      const spousePairs = new Set(
        renderedSpouseRelationships.map((entry) => spouseKey(entry.relationship.personAId, entry.relationship.personBId)),
      )
      const spouseEntryByPair = new Map(
        renderedSpouseRelationships.map((entry) => [spouseKey(entry.relationship.personAId, entry.relationship.personBId), entry]),
      )

      const parentByChild = new Map()
      renderedParentRelationships.forEach((entry) => {
        const childId = entry.relationship.childId
        if (!parentByChild.has(childId)) parentByChild.set(childId, [])
        parentByChild.get(childId).push(entry)
      })

      const consumedParentRelationshipIds = new Set()
      const coupleChildrenByPair = new Map()

      parentByChild.forEach((entries, childId) => {
        let couplePair = null
        for (let i = 0; i < entries.length; i += 1) {
          for (let j = i + 1; j < entries.length; j += 1) {
            const first = entries[i]
            const second = entries[j]
            if (first.relationship.mode === second.relationship.mode && (first.relationship.mode || 'biological') === 'biological' && spousePairs.has(spouseKey(first.relationship.parentId, second.relationship.parentId))) {
              couplePair = [first, second]
              break
            }
          }
          if (couplePair) break
        }

        if (!couplePair) return

        const [firstParent, secondParent] = couplePair
        const childX = firstParent.childX
        const childY = firstParent.childY
        const pairKey = spouseKey(firstParent.relationship.parentId, secondParent.relationship.parentId)
        const spouseEntry = spouseEntryByPair.get(pairKey)
        if (!spouseEntry) return

        if (!coupleChildrenByPair.has(pairKey)) {
          coupleChildrenByPair.set(pairKey, {
            spouseEntry,
            children: [],
          })
        }

        coupleChildrenByPair.get(pairKey).children.push({
          childId,
          childX,
          childY,
        })

        consumedParentRelationshipIds.add(firstParent.relationship.id)
        consumedParentRelationshipIds.add(secondParent.relationship.id)
      })

      const coupleGroups = Array.from(coupleChildrenByPair.values())
      const coupleLaneOffset = new Map()
      const groupedByBand = new Map()
      coupleGroups.forEach((group) => {
        const minChildY = Math.min(...group.children.map((child) => child.childY))
        const band = Math.round(minChildY / 80)
        if (!groupedByBand.has(band)) groupedByBand.set(band, [])
        groupedByBand.get(band).push(group)
      })

      groupedByBand.forEach((groups) => {
        groups
          .sort((a, b) => a.spouseEntry.midX - b.spouseEntry.midX)
          .forEach((group, index) => {
            coupleLaneOffset.set(group, ((index % 3) - 1) * 6)
          })
      })

      const coupledParentLines = coupleGroups.flatMap((group, groupIndex) => {
        const uniqueChildren = [...new Map(group.children.map((child) => [child.childId, child])).values()].sort(
          (a, b) => a.childX - b.childX,
        )
        if (uniqueChildren.length === 0) return []

        const minChildY = Math.min(...uniqueChildren.map((child) => child.childY))
        const laneOffset = coupleLaneOffset.get(group) || 0
        const siblingBarY = Math.max(group.spouseEntry.lineY + 6, Math.min(minChildY - 8, (group.spouseEntry.lineY + minChildY) / 2 + laneOffset))
        const firstChildX = uniqueChildren[0].childX
        const lastChildX = uniqueChildren[uniqueChildren.length - 1].childX
        const barStartX = Math.min(firstChildX, group.spouseEntry.midX)
        const barEndX = Math.max(lastChildX, group.spouseEntry.midX)

        const lines = [
          {
            id: `rel-parent-couple-trunk-${groupIndex}`,
            kind: 'parent',
            d: `M ${group.spouseEntry.midX} ${group.spouseEntry.lineY} L ${group.spouseEntry.midX} ${siblingBarY}`,
          },
        ]

        if (uniqueChildren.length > 1) {
          lines.push({
            id: `rel-parent-couple-bar-${groupIndex}`,
            kind: 'parent',
            d: `M ${barStartX} ${siblingBarY} L ${barEndX} ${siblingBarY}`,
          })
        } else {
          const singleChildX = uniqueChildren[0].childX
          if (Math.abs(singleChildX - group.spouseEntry.midX) > 0.5) {
            lines.push({
              id: `rel-parent-couple-single-bar-${groupIndex}`,
              kind: 'parent',
              d: `M ${group.spouseEntry.midX} ${siblingBarY} L ${singleChildX} ${siblingBarY}`,
            })
          }
        }

        uniqueChildren.forEach((child) => {
          lines.push({
            id: `rel-parent-couple-child-${groupIndex}-${child.childId}`,
            kind: 'parent',
            d: `M ${child.childX} ${siblingBarY} L ${child.childX} ${child.childY}`,
          })
        })

        return lines
      })

      const singleParentLines = renderedParentRelationships
        .filter((entry) => !consumedParentRelationshipIds.has(entry.relationship.id))
        .map((entry) => {
          const midY = entry.parentBottomY + (entry.childY - entry.parentBottomY) * 0.5
          return {
            id: entry.relationship.id,
            kind: entry.relationship.mode === 'adoptive' || entry.relationship.mode === 'step' ? 'non-biological' : 'parent',
            d: `M ${entry.parentCenterX} ${entry.parentBottomY} L ${entry.parentCenterX} ${midY} L ${entry.childX} ${midY} L ${entry.childX} ${entry.childY}`,
          }
        })

      const parentLines = [...coupledParentLines, ...singleParentLines]
      const validParentLines = parentLines.filter((line) => {
        const values = line?.d?.match(/-?\d+(?:\.\d+)?/g) || []
        return values.length > 0 && values.every((value) => Number.isFinite(Number(value)))
      })

      const fallbackParentLines = renderedParentRelationships.map((entry) => {
        const midY = entry.parentBottomY + (entry.childY - entry.parentBottomY) / 2
        return {
          id: `fallback-${entry.relationship.id}`,
          kind: 'parent',
          d: `M ${entry.parentCenterX} ${entry.parentBottomY} L ${entry.parentCenterX} ${midY} L ${entry.childX} ${midY} L ${entry.childX} ${entry.childY}`,
        }
      })

      const spouseLines = renderedSpouseRelationships.map((entry) => ({
        id: `${entry.relationship.id}-spouse`,
        kind: 'spouse',
        d: `M ${entry.startX} ${entry.startY} L ${entry.startX} ${entry.lineY} L ${entry.endX} ${entry.lineY} L ${entry.endX} ${entry.endY}`,
      }))

      const lines = [...(validParentLines.length > 0 ? validParentLines : fallbackParentLines), ...spouseLines]

      setConnectorLines(lines)
      setConnectorSize({
        width: Math.max(canvas.scrollWidth, canvas.clientWidth),
        height: Math.max(canvas.scrollHeight, canvas.clientHeight),
      })
    }

    let animationFrameId = 0
    const scheduleConnectorUpdate = () => {
      if (animationFrameId) cancelAnimationFrame(animationFrameId)
      animationFrameId = requestAnimationFrame(() => { animationFrameId = 0; updateConnectorLines() })
    }

    scheduleConnectorUpdate()
    const canvas = treeCanvasRef.current
    const resizeObserver = canvas && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleConnectorUpdate) : null
    if (canvas) {
      resizeObserver?.observe(canvas)
      canvas.querySelectorAll('[data-person-id]').forEach(node => resizeObserver?.observe(node))
    }
    window.addEventListener('resize', scheduleConnectorUpdate)
    return () => {
      if (animationFrameId) cancelAnimationFrame(animationFrameId)
      resizeObserver?.disconnect()
      window.removeEventListener('resize', scheduleConnectorUpdate)
    }
  }, [lineageLevels, relationships, treeZoom, activeTab, showTreeChooser, selectedPersonId])

  function logAction(action, details) {
    setAuditLog((current) => [
      ...current,
      {
        id: id('audit'),
        action,
        details,
        actorUserId: activeUser.id,
        actorName: activeUser.fullName,
        occurredAt: new Date().toISOString(),
      },
    ])
  }

  function selectPerson(personId) {
    setSelectedPersonId(personId)
    setRelationForm({ otherId: '', kind: 'parent', mode: 'biological' })
    const relatedIds = getRelatedPersonIds(personId, relationships)
    setHiddenCards((current) => {
      const next = { ...current }
      let changed = false
      relatedIds.forEach((idValue) => {
        if (next[idValue]) {
          next[idValue] = false
          changed = true
        }
      })
      return changed ? next : current
    })
  }

  function prefersReducedMotion() {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  }

  // Use the browser's native snapshot crossfade when available. The fallback
  // commits immediately; CSS supplies a lightweight entrance instead.
  function navigateTo(nextTab, personId = '') {
    const sequence = ++navigationSequenceRef.current
    navigationTransitionRef.current?.skipTransition()
    const changedPage = activeTab !== nextTab
    const update = () => {
      if (sequence !== navigationSequenceRef.current) return
      setActiveTab(nextTab)
      setAccountMenuOpen(false)
      if (changedPage) setFeedback('')
      if (personId) focusPerson(personId)
    }
    if (!changedPage) { update(); return }
    const commit = () => {
      if (sequence !== navigationSequenceRef.current) return
      flushSync(update)
      window.scrollTo({ top: 0, left: 0, behavior: 'instant' })
    }
    if (typeof document.startViewTransition !== 'function' || prefersReducedMotion()) {
      commit()
      return
    }
    let transition
    try {
      transition = document.startViewTransition(commit)
    } catch {
      commit()
      return
    }
    navigationTransitionRef.current = transition
    transition.ready.catch(() => {})
    transition.finished.catch(() => {}).finally(() => {
      if (navigationTransitionRef.current === transition) navigationTransitionRef.current = null
    })
  }

  useEffect(() => {
    if (!accountMenuOpen) return
    function dismissOutside(event) {
      if (!accountMenuRef.current?.contains(event.target)) setAccountMenuOpen(false)
    }
    function dismissWithEscape(event) {
      if (event.key !== 'Escape') return
      setAccountMenuOpen(false)
      accountMenuRef.current?.querySelector('button')?.focus()
    }
    document.addEventListener('pointerdown', dismissOutside)
    document.addEventListener('keydown', dismissWithEscape)
    return () => {
      document.removeEventListener('pointerdown', dismissOutside)
      document.removeEventListener('keydown', dismissWithEscape)
    }
  }, [accountMenuOpen])

  const modalOpen = Boolean(currentUser && !showTreeChooser && activeTreeId && (showAddPersonModal || showQuickAddModal || (showEditPersonModal && editPersonForm) || showPartnerModal || deleteCandidateId))
  useEffect(() => {
    if (!modalOpen) return
    const previousFocus = document.activeElement
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const dialog = () => Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).filter(el => !el.closest('[inert]')).at(-1)
    const frame = requestAnimationFrame(() => {
      const el = dialog()
      const target = el?.querySelector('input:not([type="hidden"]):not([disabled]), select:not([disabled]), textarea:not([disabled])') || el?.querySelector('button:not([disabled])')
      target?.focus({ preventScroll: true })
    })
    function handleKeys(event) {
      if (event.key === 'Escape') {
        event.preventDefault()
        setShowAddPersonModal(false)
        setShowQuickAddModal(false)
        setShowEditPersonModal(false)
        setEditPersonForm(null)
        setShowPartnerModal(false)
        setDeleteCandidateId('')
        return
      }
      if (event.key !== 'Tab') return
      const items = Array.from(dialog()?.querySelectorAll('button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex="0"]') || []).filter(el => el.getClientRects().length && el.tabIndex >= 0)
      if (!items.length) { event.preventDefault(); return }
      const first = items[0], last = items.at(-1)
      if (event.shiftKey && (document.activeElement === first || !dialog()?.contains(document.activeElement))) { event.preventDefault(); last.focus() }
      else if (!event.shiftKey && (document.activeElement === last || !dialog()?.contains(document.activeElement))) { event.preventDefault(); first.focus() }
    }
    document.addEventListener('keydown', handleKeys)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('keydown', handleKeys)
      document.body.style.overflow = previousOverflow
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true })
    }
  }, [modalOpen])

  function focusPerson(personId) {
    if (!peopleById[personId]) return
    setHiddenCards(current => ({ ...current, [personId]: false }))
    setCollapsed({})
    selectPerson(personId)
    setFocusRequest({ personId })
  }

  useEffect(() => {
    if (!focusRequest) return
    const frame = requestAnimationFrame(() => {
      const node = Array.from(treeCanvasRef.current?.querySelectorAll('[data-person-id]') || []).find(el => el.dataset.personId === focusRequest.personId)
      const viewport = treeScrollRef.current
      if (!node || !viewport) return
      const n = node.getBoundingClientRect(), v = viewport.getBoundingClientRect()
      viewport.scrollTo({ left: viewport.scrollLeft + n.left - v.left - (v.width - n.width) / 2, top: viewport.scrollTop + n.top - v.top - (v.height - n.height) / 2, behavior: prefersReducedMotion() ? 'instant' : 'smooth' })
    })
    return () => cancelAnimationFrame(frame)
  }, [focusRequest, activeTab])

  function adjustZoom(value, resetPosition = false) {
    const next = Math.max(0.25, Math.min(2, Math.round(value * 100) / 100))
    const viewport = treeScrollRef.current, canvas = treeCanvasRef.current
    if (next === treeZoom) {
      if (resetPosition && viewport) viewport.scrollTo({ left: 0, top: 0, behavior: 'instant' })
      return
    }
    if (viewport && canvas) {
      const v = viewport.getBoundingClientRect(), c = canvas.getBoundingClientRect()
      zoomAnchorRef.current = resetPosition ? { reset: true } : {
        x: (v.left + v.width / 2 - c.left) / treeZoom,
        y: (v.top + v.height / 2 - c.top) / treeZoom,
      }
    }
    setTreeZoom(next)
  }

  // Keep the centre of the canvas anchored before the browser paints the zoom.
  // Avoid CSS zoom tweens that would put the connector geometry out of sync.
  useLayoutEffect(() => {
    const anchor = zoomAnchorRef.current
    zoomAnchorRef.current = null
    const viewport = treeScrollRef.current, canvas = treeCanvasRef.current
    if (!anchor || !viewport || !canvas) return
    if (anchor.reset) { viewport.scrollTo({ left: 0, top: 0, behavior: 'instant' }); return }
    const v = viewport.getBoundingClientRect(), c = canvas.getBoundingClientRect()
    viewport.scrollTo({
      left: viewport.scrollLeft + c.left + anchor.x * treeZoom - v.left - v.width / 2,
      top: viewport.scrollTop + c.top + anchor.y * treeZoom - v.top - v.height / 2,
      behavior: 'instant',
    })
  }, [treeZoom])

  function fitTree() {
    const viewport = treeScrollRef.current, canvas = treeCanvasRef.current
    if (!viewport || !canvas) return
    adjustZoom(Math.min((viewport.clientWidth - 24) / Math.max(canvas.offsetWidth, 1), (viewport.clientHeight - 24) / Math.max(canvas.offsetHeight, 1), 1), true)
  }

  function beginPan(event) {
    if (event.pointerType !== 'mouse' || event.button !== 0 || event.target.closest('[data-person-id], button, input, select, a')) return
    const el = event.currentTarget
    panRef.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left: el.scrollLeft, top: el.scrollTop }
    el.setPointerCapture(event.pointerId)
    setIsPanning(true)
  }

  function movePan(event) {
    const p = panRef.current
    if (!p || p.id !== event.pointerId) return
    event.currentTarget.scrollLeft = p.left - (event.clientX - p.x)
    event.currentTarget.scrollTop = p.top - (event.clientY - p.y)
  }

  function endPan() {
    panRef.current = null
    setIsPanning(false)
  }

  function addExistingRelationship(event) {
    event.preventDefault()
    if (!selectedPersonId || !relationForm.otherId) return
    const r = relationForm.kind === 'spouse'
      ? { id: id('rel-spouse'), type: 'spouse', personAId: selectedPersonId, personBId: relationForm.otherId, mode: relationForm.mode }
      : { id: id('rel-parent'), type: 'parent', parentId: relationForm.kind === 'parent' ? relationForm.otherId : selectedPersonId, childId: relationForm.kind === 'parent' ? selectedPersonId : relationForm.otherId, mode: relationForm.mode }
    const error = validateRelationshipChanges(people, relationships, [r])
    if (error) { setFeedback(error); return }
    captureSnapshot()
    setRelationships(current => [...current, r])
    logAction('relationship_added', r.id)
    setRelationForm({ otherId: '', kind: 'parent', mode: 'biological' })
    setFeedback('Relationship added.')
  }

  function removeRelationship(relationshipId) {
    if (!window.confirm('Remove this connection? Both family members will remain in the tree.')) return
    captureSnapshot()
    setRelationships(current => current.filter(r => r.id !== relationshipId))
    logAction('relationship_removed', relationshipId)
    setFeedback('Relationship removed.')
  }

  function updateRelationshipMode(relationshipId, mode) {
    captureSnapshot()
    setRelationships(current => current.map(r => r.id === relationshipId ? { ...r, mode } : r))
    logAction('relationship_updated', relationshipId)
    setFeedback('Relationship updated.')
  }

  function hideCard(personId) {
    captureSnapshot()
    setHiddenCards((current) => ({ ...current, [personId]: true }))
    setFeedback('Card hidden. Click a related user to show it again.')
  }

  function requestDeletePerson(personId) {
    if (!peopleById[personId]) return
    setDeleteCandidateId(personId)
  }

  function deletePerson(personId) {
    const person = peopleById[personId]
    if (!person) return

    captureSnapshot()
    setPeople((current) =>
      current
        .filter((item) => item.id !== personId)
        .map((item) => ({
          ...item,
          parentOneId: item.parentOneId === personId ? '' : item.parentOneId,
          parentTwoId: item.parentTwoId === personId ? '' : item.parentTwoId,
          spouseId: item.spouseId === personId ? '' : item.spouseId,
        })),
    )
    setRelationships((current) =>
      current.filter(
        (relationship) =>
          relationship.parentId !== personId &&
          relationship.childId !== personId &&
          relationship.personAId !== personId &&
          relationship.personBId !== personId && relationship.personId !== personId,
      ),
    )
    setPhotos((current) => current.filter((item) => item.personId !== personId))
    setInvitations((current) => current.filter((item) => item.personId !== personId))
    setLifeEvents((current) => current.filter((item) => item.personId !== personId))
    setTreeLinkRequests((current) => current.filter((item) => item.personId !== personId))
    setNotificationLog((current) => current.filter((item) => !lifeEvents.some((event) => event.personId === personId && event.id === item.eventId)))
    setHiddenCards((current) => {
      if (!current[personId]) return current
      const next = { ...current }
      delete next[personId]
      return next
    })
    setSelectedPersonId((current) => (current === personId ? '' : current))
    setEditPersonForm((current) => (current?.id === personId ? null : current))
    setShowEditPersonModal((current) => (editPersonForm?.id === personId ? false : current))
    setDeleteCandidateId('')
    logAction('person_removed', personId)
    setFeedback(`Deleted ${fullName(person)}.`)
  }

  function revealPerson(personId) {
    focusPerson(personId)
  }

  function showAllHiddenCards() {
    if (hiddenCount === 0) return
    captureSnapshot()
    setHiddenCards({})
    setFeedback('All hidden cards are visible again.')
  }

  function resetPersonForm() {
    setPersonForm({
      firstName: '',
      surname: '',
      middleNames: '',
      maidenSurname: '',
      gender: '',
      dateOfBirth: '',
      dateOfBirthYearEstimate: '',
      deceased: false,
      dateOfDeath: '',
      email: '',
      phone: '',
      address: '',
      notes: '',
      oralHistoryNotes: '',
      parentOneId: '',
      parentTwoId: '',
      partnerStatus: 'none',
      spouseId: '',
      relationType: 'biological',
    })
  }

  function openQuickAddModal(targetPersonId, relationType = 'child') {
    const targetPerson = peopleById[targetPersonId]
    const targetGender = (targetPerson?.gender || '').toLowerCase()
    setQuickAddForm({
      targetPersonId,
      relationType,
      siblingRelationType: 'biological',
      childParentRelationType: 'biological',
      childIncludeSecondParent: false,
      spouseStatus: 'partner',
      spouseLinkSharedChildren: false,
      spouseSharedChildIds: [],
      spouseChildRelationType: 'biological',
      childMotherId: relationType === 'child' && targetGender === 'female' ? targetPersonId : '',
      childFatherId: relationType === 'child' && targetGender === 'male' ? targetPersonId : '',
      firstName: '',
      surname: '',
      maidenSurname: '',
      gender: '',
      dateOfBirth: '',
      dateOfBirthYearEstimate: '',
      deceased: false,
      dateOfDeath: '',
      phone: '',
      email: '',
      notes: '',
    })
    setShowQuickAddModal(true)
  }

  function submitQuickAdd(event) {
    event.preventDefault()
    if (!quickAddForm.targetPersonId || !peopleById[quickAddForm.targetPersonId]) {
      setFeedback('Select a valid target person for quick add.')
      return
    }
    if (!quickAddForm.firstName.trim() || !quickAddForm.surname.trim()) {
      setFeedback('First name and surname are required.')
      return
    }
    if (!quickAddForm.gender) {
      setFeedback('Gender is required.')
      return
    }

    const personId = id('person')
    const newPerson = {
      id: personId,
      firstName: quickAddForm.firstName.trim(),
      middleNames: '',
      surname: quickAddForm.surname.trim(),
      maidenSurname: quickAddForm.maidenSurname.trim(),
      gender: quickAddForm.gender,
      dateOfBirth: quickAddForm.dateOfBirth,
      dateOfBirthYearEstimate: quickAddForm.dateOfBirthYearEstimate,
      deceased: quickAddForm.deceased,
      dateOfDeath: quickAddForm.deceased ? quickAddForm.dateOfDeath : '',
      burialNotes: '',
      email: quickAddForm.email.trim(),
      phone: quickAddForm.phone.trim(),
      address: '',
      notes: quickAddForm.notes.trim(),
      oralHistoryNotes: '',
      clanNameRef: '',
      motherRef: '',
      fatherRef: '',
      spouseRefs: [],
      childrenRefs: [],
      profilePhotoId: '',
      visibility: 'whole_tree',
      createdBy: activeUser.id,
    }

    const relationshipsToAdd = []

    if (quickAddForm.relationType === 'parent') {
      relationshipsToAdd.push({
        id: id('rel-parent'),
        type: 'parent',
        parentId: personId,
        childId: quickAddForm.targetPersonId,
        mode: quickAddForm.parentRelationshipType,
      })
      if (quickAddForm.parentIncludeSecondParent && quickAddForm.parentSecondParentId) {
        relationshipsToAdd.push({
          id: id('rel-parent'),
          type: 'parent',
          parentId: quickAddForm.parentSecondParentId,
          childId: quickAddForm.targetPersonId,
          mode: quickAddForm.parentRelationshipType,
        })
      }
    }

    if (quickAddForm.relationType === 'child') {
      const targetGender = (peopleById[quickAddForm.targetPersonId]?.gender || '').toLowerCase()
      const parentIds = [quickAddForm.targetPersonId]

      // Only include a second parent when the user explicitly enabled and selected one.
      if (targetGender === 'female' && quickAddForm.childIncludeSecondParent && quickAddForm.childFatherId) {
        parentIds.push(quickAddForm.childFatherId)
      }
      if (targetGender === 'male' && quickAddForm.childIncludeSecondParent && quickAddForm.childMotherId) {
        parentIds.push(quickAddForm.childMotherId)
      }

      if (!['female', 'male'].includes(targetGender)) {
        if (quickAddForm.childMotherId) parentIds.push(quickAddForm.childMotherId)
        if (quickAddForm.childFatherId) parentIds.push(quickAddForm.childFatherId)
      }

      const resolvedParentIds = Array.from(new Set(parentIds.filter((idValue) => Boolean(idValue))))
      resolvedParentIds.forEach((parentId) => {
        relationshipsToAdd.push({
          id: id('rel-parent'),
          type: 'parent',
          parentId,
          childId: personId,
          mode: quickAddForm.childParentRelationType,
        })
      })
    }

    if (quickAddForm.relationType === 'sibling') {
      const parentIds = Array.from(
        new Set(
          relationships
            .filter((relationship) => relationship.type === 'parent' && relationship.childId === quickAddForm.targetPersonId)
            .map((relationship) => relationship.parentId),
        ),
      )

      if (parentIds.length === 0) {
        setFeedback('Cannot add sibling shortcut because the selected person has no recorded parent yet.')
        return
      }

      parentIds.forEach((parentId) => {
        relationshipsToAdd.push({
          id: id('rel-parent'),
          type: 'parent',
          parentId,
          childId: personId,
          mode: quickAddForm.siblingRelationType,
        })
      })
    }

    if (quickAddForm.relationType === 'spouse') {
      relationshipsToAdd.push({
        id: id('rel-spouse'),
        type: 'spouse',
        personAId: quickAddForm.targetPersonId,
        personBId: personId,
        mode: quickAddForm.spouseStatus,
      })

      if (quickAddForm.spouseLinkSharedChildren) {
        const selectedChildIds = Array.from(
          new Set(
            quickAddForm.spouseSharedChildIds.filter(
              (childId) => childId && peopleById[childId] && childId !== quickAddForm.targetPersonId,
            ),
          ),
        )

        selectedChildIds.forEach((childId) => {
          relationshipsToAdd.push({
            id: id('rel-parent'),
            type: 'parent',
            parentId: personId,
            childId,
            mode: quickAddForm.spouseChildRelationType,
          })
        })
      }
    }

    if (!approveNewPerson(newPerson, relationshipsToAdd)) return
    applyAction({
      type: 'new_person',
      title: `Quick add: ${fullName(newPerson)}`,
      person: newPerson,
      relationshipsToAdd,
    })

    setFeedback(`Added ${fullName(newPerson)} as ${quickAddForm.relationType} of ${fullName(peopleById[quickAddForm.targetPersonId])}.`)
    setShowQuickAddModal(false)
  }

  function approveNewPerson(person, additions) {
    const error = validateRelationshipChanges([...people, person], relationships, additions)
    if (error) { setFeedback(error); return false }
    const matches = possibleDuplicates(person, people)
    if (matches.length && !window.confirm('Possible duplicate: ' + matches.map(fullName).join(', ') + '. Add this person anyway?')) {
      setFeedback('Person not added. Review the existing member first.')
      return false
    }
    return true
  }

  function applyAction(item) {
    captureSnapshot()
    if (item.type === 'new_person') {
      setPeople((current) => [...current, item.person])
      if (item.relationshipsToAdd?.length) {
        setRelationships((current) => [...current, ...item.relationshipsToAdd])
      }

      if (item.person.email) {
        const invite = {
          id: id('invite'),
          personId: item.person.id,
          email: item.person.email,
          token: id('token'),
          invitedBy: activeUser.id,
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + INVITE_EXPIRY_DAYS * 24 * 60 * 60 * 1000).toISOString(),
          status: 'pending',
        }
        setInvitations((current) => [...current, invite])
      }
      logAction('person_added', fullName(item.person))
    }

    if (item.type === 'life_event') {
      const publishedEvent = {
        ...item.event,
        approvalStatus: 'approved',
        approvedBy: activeUser.id,
        approvedDate: new Date().toISOString(),
      }
      setLifeEvents((current) => [...current, publishedEvent])
      logAction('life_event_published', publishedEvent.title)
      setNotificationLog((current) => [
        ...current,
        {
          id: id('note'),
          eventType: publishedEvent.eventType,
          eventId: publishedEvent.id,
          deliveredChannels: ['in_app'],
          status: 'sent',
          sentAt: new Date().toISOString(),
          summary: publishedEvent.title,
        },
      ])
    }

    if (item.type === 'clan_name') {
      setClanNames((current) => [...current, { ...item.clanName, approvalStatus: 'approved' }])
      logAction('clan_name_published', item.clanName.clanName)
    }

    if (item.type === 'photo_upload') {
      const approvedPhoto = { ...item.photo, status: 'approved' }
      setPhotos((current) => [...current, approvedPhoto])
      setPeople((current) =>
        current.map((person) =>
          person.id === approvedPhoto.personId ? { ...person, profilePhotoId: approvedPhoto.id } : person,
        ),
      )
      logAction('photo_published', approvedPhoto.id)
    }

    if (item.type === 'tree_link_request') {
      setTreeLinkRequests((current) =>
        current.map((request) =>
          request.id === item.request.id ? { ...request, status: 'approved', approvedBy: activeUser.id } : request,
        ),
      )
      setRelationships((current) => [
        ...current,
        {
          id: id('rel-link'),
          type: 'tree_link',
          personId: item.request.personId,
          linkedTreeName: item.request.linkedTreeName,
          label: item.request.requestType,
          status: 'approved',
        },
      ])
      logAction('tree_link_added', item.request.linkedTreeName)
    }
  }

  function submitNewPerson(event) {
    event.preventDefault()
    if (!personForm.firstName.trim() || !personForm.surname.trim()) {
      setFeedback('First name and surname are required.')
      return
    }
    if (personForm.partnerStatus !== 'none' && people.length > 0 && !personForm.spouseId) {
      setFeedback('Select a spouse if partner status is set.')
      return
    }

    const personId = id('person')
    const newPerson = {
      id: personId,
      firstName: personForm.firstName.trim(),
      middleNames: personForm.middleNames.trim(),
      surname: personForm.surname.trim(),
      maidenSurname: personForm.maidenSurname.trim(),
      gender: personForm.gender,
      dateOfBirth: personForm.dateOfBirth,
      dateOfBirthYearEstimate: personForm.dateOfBirthYearEstimate,
      deceased: personForm.deceased,
      dateOfDeath: personForm.deceased ? personForm.dateOfDeath : '',
      burialNotes: '',
      email: personForm.email.trim(),
      phone: personForm.phone.trim(),
      address: personForm.address.trim(),
      notes: personForm.notes.trim(),
      oralHistoryNotes: personForm.oralHistoryNotes.trim(),
      clanNameRef: '',
      motherRef: '',
      fatherRef: '',
      spouseRefs: personForm.partnerStatus !== 'none' && personForm.spouseId ? [personForm.spouseId] : [],
      childrenRefs: [],
      profilePhotoId: '',
      visibility: 'whole_tree',
      createdBy: activeUser.id,
    }

    const relationshipsToAdd = []
    if (personForm.parentOneId) {
      relationshipsToAdd.push({
        id: id('rel-parent'),
        type: 'parent',
        parentId: personForm.parentOneId,
        childId: personId,
        mode: personForm.relationType,
      })
    }
    if (personForm.parentTwoId && personForm.parentTwoId !== personForm.parentOneId) {
      relationshipsToAdd.push({
        id: id('rel-parent'),
        type: 'parent',
        parentId: personForm.parentTwoId,
        childId: personId,
        mode: personForm.relationType,
      })
    }
    if (personForm.partnerStatus !== 'none' && personForm.spouseId) {
      relationshipsToAdd.push({
        id: id('rel-spouse'),
        type: 'spouse',
        personAId: personId,
        personBId: personForm.spouseId,
        mode: personForm.partnerStatus,
      })
    }

    if (!approveNewPerson(newPerson, relationshipsToAdd)) return
    applyAction({
      type: 'new_person',
      title: `New person: ${fullName(newPerson)}`,
      person: newPerson,
      relationshipsToAdd,
    })

    setFeedback(`Added ${fullName(newPerson)}.`)
    resetPersonForm()
    setShowAddPersonModal(false)
  }

  function openEditPersonModal(person) {
    setEditPersonForm({
      id: person.id,
      firstName: person.firstName || '',
      surname: person.surname || '',
      gender: person.gender || '',
      maidenSurname: person.maidenSurname || '',
      dateOfBirth: person.dateOfBirth || '',
      dateOfBirthYearEstimate: person.dateOfBirthYearEstimate || '',
      deceased: Boolean(person.deceased),
      dateOfDeath: person.dateOfDeath || '',
      email: person.email || '',
      phone: person.phone || '',
      address: person.address || '',
      notes: person.notes || '',
    })
    setShowEditPersonModal(true)
  }

  function submitEditPerson(event) {
    event.preventDefault()
    if (!editPersonForm) return
    if (!editPersonForm.firstName.trim() || !editPersonForm.surname.trim()) {
      setFeedback('First name and surname are required.')
      return
    }
    const old = peopleById[editPersonForm.id]
    if (old && (old.firstName !== editPersonForm.firstName || old.surname !== editPersonForm.surname || old.email !== editPersonForm.email)) {
      const matches = possibleDuplicates(editPersonForm, people)
      if (matches.length && !window.confirm('Possible duplicate: ' + matches.map(fullName).join(', ') + '. Save these details anyway?')) return
    }

    captureSnapshot()

    setPeople((current) =>
      current.map((person) =>
        person.id === editPersonForm.id
          ? {
              ...person,
              firstName: editPersonForm.firstName.trim(),
              surname: editPersonForm.surname.trim(),
              gender: editPersonForm.gender,
              maidenSurname: editPersonForm.maidenSurname.trim(),
              dateOfBirth: editPersonForm.dateOfBirth,
              dateOfBirthYearEstimate: editPersonForm.dateOfBirthYearEstimate,
              deceased: editPersonForm.deceased,
              dateOfDeath: editPersonForm.deceased ? editPersonForm.dateOfDeath : '',
              email: editPersonForm.email.trim(),
              phone: editPersonForm.phone.trim(),
              address: editPersonForm.address.trim(),
              notes: editPersonForm.notes.trim(),
            }
          : person,
      ),
    )

    logAction('person_updated', `${editPersonForm.firstName.trim()} ${editPersonForm.surname.trim()}`)
    setFeedback('Person details updated.')
    setShowEditPersonModal(false)
    setEditPersonForm(null)
  }

  function submitPartnerConnection(event) {
    event.preventDefault()
    if (!partnerForm.partnerOneId || !partnerForm.partnerTwoId) {
      setFeedback('Select both partners to connect them.')
      return
    }
    if (partnerForm.partnerOneId === partnerForm.partnerTwoId) {
      setFeedback('Choose two different people to create a partner connection.')
      return
    }

    const alreadyLinked = relationships.some(
      (relationship) =>
        relationship.type === 'spouse' &&
        ((relationship.personAId === partnerForm.partnerOneId && relationship.personBId === partnerForm.partnerTwoId) ||
          (relationship.personAId === partnerForm.partnerTwoId && relationship.personBId === partnerForm.partnerOneId)),
    )

    if (alreadyLinked) {
      setFeedback('These partners are already connected.')
      return
    }

    const relationship = {
      id: id('rel-spouse'),
      type: 'spouse',
      personAId: partnerForm.partnerOneId,
      personBId: partnerForm.partnerTwoId,
      mode: partnerForm.relationshipMode,
    }

    const error = validateRelationshipChanges(people, relationships, [relationship])
    if (error) { setFeedback(error); return }
    captureSnapshot()
    setRelationships((current) => [...current, relationship])
    logAction(
      'partner_connected',
      `${fullName(peopleById[partnerForm.partnerOneId])} and ${fullName(peopleById[partnerForm.partnerTwoId])}`,
    )
    setFeedback('Partner connection added.')
    setPartnerForm({ partnerOneId: '', partnerTwoId: '', relationshipMode: 'married' })
    setShowPartnerModal(false)
  }

  function submitInvitation(event) {
    event.preventDefault()
    if (!inviteForm.personId || !inviteForm.email.trim()) {
      setFeedback('Choose a person and provide an email for invitation.')
      return
    }

    const invite = {
      id: id('invite'),
      personId: inviteForm.personId,
      email: inviteForm.email.trim(),
      token: id('token'),
      invitedBy: activeUser.id,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + INVITE_EXPIRY_DAYS * 24 * 60 * 60 * 1000).toISOString(),
      status: 'pending',
    }
    setInvitations((current) => [...current, invite])
    logAction('invite_sent', `Invitation sent to ${invite.email}`)
    setFeedback(`Invitation queued for ${invite.email}. Expires in ${INVITE_EXPIRY_DAYS} days.`)
    setInviteForm({ personId: '', email: '' })
  }

  function acceptInvitation(invitationId) {
    const invitation = invitations.find((item) => item.id === invitationId)
    if (!invitation) return

    const expired = isExpired(invitation.expiresAt)
    if (expired) {
      setInvitations((current) =>
        current.map((item) => (item.id === invitationId ? { ...item, status: 'expired' } : item)),
      )
      setFeedback('Invitation has expired. Please resend a new invitation.')
      return
    }

    setInvitations((current) =>
      current.map((item) =>
        item.id === invitationId ? { ...item, status: 'accepted', acceptedAt: new Date().toISOString() } : item,
      ),
    )
    logAction('invite_accepted', `${invitation.email} accepted invitation`)
    setFeedback(`${invitation.email} accepted.`)
  }

  function submitEvent(event) {
    event.preventDefault()
    if (!eventForm.personId || !eventForm.title.trim() || !eventForm.eventDate) {
      setFeedback('Person, title, and event date are required.')
      return
    }

    applyAction({
      type: 'life_event',
      title: `Life event: ${eventForm.title.trim()}`,
      event: {
        id: id('event'),
        personId: eventForm.personId,
        eventType: eventForm.eventType,
        title: eventForm.title.trim(),
        description: eventForm.description.trim(),
        eventDate: eventForm.eventDate,
        createdBy: activeUser.id,
        approvalStatus: 'approved',
        approvedBy: activeUser.id,
        approvedDate: new Date().toISOString(),
        visibilityLevel: eventForm.visibilityLevel,
        attachmentUrl: eventForm.attachmentUrl.trim(),
      },
    })

    setFeedback('Life event published.')
    setEventForm({
      personId: '',
      eventType: 'new_business',
      title: '',
      description: '',
      eventDate: '',
      visibilityLevel: 'whole_tree',
      attachmentUrl: '',
    })
  }

  function submitClanName(event) {
    event.preventDefault()
    if (!clanForm.surname.trim() || !clanForm.clanName.trim()) {
      setFeedback('Surname and clan name are required.')
      return
    }

    applyAction({
      type: 'clan_name',
      title: `Clan name: ${clanForm.clanName.trim()} (${clanForm.surname.trim()})`,
      clanName: {
        id: id('clan'),
        surname: clanForm.surname.trim(),
        clanName: clanForm.clanName.trim(),
        language: clanForm.language,
        description: clanForm.description.trim(),
        originStory: clanForm.originStory.trim(),
        notes: clanForm.notes.trim(),
        addedBy: activeUser.id,
        approvalStatus: 'approved',
      },
    })

    setFeedback('Clan name published.')
    setClanForm({
      surname: familyTree?.surnameRoot || '',
      clanName: '',
      language: 'isiXhosa',
      description: '',
      originStory: '',
      notes: '',
    })
  }

  function submitPhoto(event) {
    event.preventDefault()
    if (!photoForm.personId || !photoForm.sourceUrl.trim()) {
      setFeedback('Select a person and enter a photo URL.')
      return
    }

    applyAction({
      type: 'photo_upload',
      title: `Photo upload for ${fullName(peopleById[photoForm.personId])}`,
      photo: {
        id: id('photo'),
        personId: photoForm.personId,
        uploadedBy: activeUser.id,
        sourceUrl: photoForm.sourceUrl.trim(),
        status: 'approved',
        reason: '',
      },
    })

    setFeedback('Photo added and visible on profile.')
    setPhotoForm({ personId: '', sourceUrl: '' })
  }

  function submitTreeLinkRequest(event) {
    event.preventDefault()
    if (!treeLinkForm.personId || !treeLinkForm.linkedTreeName.trim()) {
      setFeedback('Choose a person and add the linked tree name.')
      return
    }

    const request = {
      id: id('treelink'),
      personId: treeLinkForm.personId,
      linkedTreeName: treeLinkForm.linkedTreeName.trim(),
      requestType: treeLinkForm.requestType,
      requestedBy: activeUser.id,
      status: 'pending',
    }

    setTreeLinkRequests((current) => [...current, request])
    applyAction({
      type: 'tree_link_request',
      title: `Tree link request: ${fullName(peopleById[treeLinkForm.personId])}`,
      request,
    })

    setFeedback('Cross-tree link added.')
    setTreeLinkForm({ personId: '', linkedTreeName: '', requestType: 'marriage' })
  }

  function removeApprovedPhoto(photoId) {
    setPhotos((current) => current.filter((photo) => photo.id !== photoId))
    setPeople((current) =>
      current.map((person) =>
        person.profilePhotoId === photoId ? { ...person, profilePhotoId: '' } : person,
      ),
    )
    logAction('photo_removed', photoId)
    setFeedback('Photo removed.')
  }

  const tabs = [
    { id: 'overview', label: 'Overview' },
    { id: 'tree', label: 'Family Tree' },
    { id: 'members', label: 'Family Members' },
    { id: 'events', label: 'Life & Memories' },
    { id: 'clan', label: 'Heritage & Clans' },
    { id: 'invitations', label: 'Invitations' },
    { id: 'settings', label: 'Settings' },
  ]

  if (authLoading) {
    return (
      <main className="app-shell">
        <section className="auth-shell">
          <div className="auth-card">
            <h2>Restoring your session…</h2>
            <p>Checking your saved family tree data securely.</p>
          </div>
        </section>
      </main>
    )
  }

  if (!currentUser) {
    return (
      <main className="app-shell">
        <section className="auth-shell auth-shell--login">
          <div className="auth-card auth-card--login">
            <aside className="auth-hero editorial-auth-art">
              <div className="auth-brand"><HeritageMark /><span>Ubani Ka Bani</span></div>
              <div className="auth-art-inner">
                <p className="eyebrow">A PRIVATE FAMILY ARCHIVE</p>
                <h2>Know your roots.<br/><em>Keep your story.</em></h2>
                <LivingHeritageTree/>
                <p className="auth-note">A place for the people who came before us, and the generations still to come.</p>
              </div>
              <div className="auth-art-footer"><span>EST. FOR GENERATIONS</span><span>01 — THE FAMILY ARCHIVE</span></div>
            </aside>
            <div className="auth-panel">
              <div className="auth-panel-inner">
                <div className="auth-panel-kicker"><HeritageMark/> Your family, your legacy.</div>
                <div className="auth-head">
                  <div className="auth-copy-stack">
                    <div className={'auth-copy' + (authMode === 'login' ? ' is-visible' : '')} aria-hidden={authMode !== 'login'}>
                      <p className="eyebrow">SIGN IN</p>
                      <h2>Welcome back.</h2>
                      <p className="auth-note">Enter your account details to continue to your family archive.</p>
                    </div>
                    <div className={'auth-copy' + (authMode === 'register' ? ' is-visible' : '')} aria-hidden={authMode !== 'register'}>
                      <p className="eyebrow">REGISTER</p>
                      <h2>Begin your archive.</h2>
                      <p className="auth-note">Create an account to preserve your family history.</p>
                    </div>
                  </div>
                  <div className={'auth-toggle ' + (authMode === 'register' ? 'is-register' : 'is-login')} role="group" aria-label="Account mode">
                    <button type="button" aria-pressed={authMode === 'login'} className={authMode === 'login' ? 'auth-mode is-active' : 'auth-mode'} onClick={() => { setAuthMode('login'); setFeedback('') }}>Sign in</button>
                    <button type="button" aria-pressed={authMode === 'register'} className={authMode === 'register' ? 'auth-mode is-active' : 'auth-mode'} onClick={() => { setAuthMode('register'); setFeedback('') }}>Register</button>
                  </div>
                </div>
                <form className="auth-form" onSubmit={async event => {
                  event.preventDefault()
                  if (authMode === 'login') await signIn(authForm.username, authForm.password)
                  else await registerAccount(authForm.username, authForm.password, authForm.fullName)
                }}>
                  <label>Username
                    <input autoComplete="username" value={authForm.username} onChange={event => setAuthForm(current => ({ ...current, username: event.target.value }))} required />
                  </label>
                  <label>Password
                    <input type="password" autoComplete={authMode === 'register' ? 'new-password' : 'current-password'} value={authForm.password} onChange={event => setAuthForm(current => ({ ...current, password: event.target.value }))} required />
                  </label>
                  <div className="auth-extra-slot">
                    <label className={'auth-extra-field' + (authMode === 'register' ? ' is-visible' : '')} inert={authMode !== 'register'} aria-hidden={authMode !== 'register'}>Full name
                      <input autoComplete="name" value={authForm.fullName} onChange={event => setAuthForm(current => ({ ...current, fullName: event.target.value }))} required={authMode === 'register'} disabled={authMode !== 'register'} />
                    </label>
                    <div className={'auth-private-note' + (authMode === 'login' ? ' is-visible' : '')} aria-hidden={authMode !== 'login'}>
                      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/></svg>
                      <span>Private family archive.<small>Your family history stays within your account.</small></span>
                    </div>
                  </div>
                  <div className="actions auth-actions"><button type="submit" className="btn-primary full-width">{authMode === 'login' ? 'Sign In' : 'Create Account'}</button></div>
                </form>
                <div className="auth-feedback-slot" aria-live="polite" aria-atomic="true">{feedback && <p className="feedback auth-feedback">{feedback}</p>}</div>
              </div>
            </div>
          </div>
        </section>
      </main>
    )
  }

  if (currentUser && (showTreeChooser || !familyTree)) {
    return (
      <main className="app-shell">
        <section className="auth-shell">
          <div className="auth-card">
            <div className="auth-head">
              <div>
                <div className="chooser-brand"><HeritageMark /><span>Ubani Ka Bani</span></div>
                <p className="eyebrow">YOUR FAMILY ARCHIVE</p>
                <h2>Choose or create a family tree</h2>
                <p className="auth-note">
                  Select an existing family tree or create a new one before you manage your tree.
                </p>
              </div>
            </div>

            {migrationNotice && <p className="feedback">Your previous records have been preserved in the last active tree. Older versions did not distinguish trees, so please review the records before reorganising them.</p>}
            {familyTrees.length > 0 ? (
              <div className="tree-selection-list">
                {familyTrees.map((tree) => (
                  <div key={tree.id} className="queue-card">
                    <h3>{tree.name}</h3>
                    <p>Root surname: {tree.surnameRoot || 'Not set'}</p>
                    <p>Timezone: {tree.timezone}</p>
                    <div className="actions">
                      <button type="button" className="btn-primary" onClick={() => selectFamilyTree(tree.id)}>
                        Open tree
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p>No family trees exist yet. Create one to get started.</p>
            )}

            {!showCreateTreeForm ? (
              <div className="actions auth-actions">
                <button type="button" className="btn-primary full-width" onClick={() => setShowCreateTreeForm(true)}>
                  Create a new family tree
                </button>
              </div>
            ) : (
              <form className="auth-form" onSubmit={createFamilyTree}>
                <label>
                  Tree name
                  <input
                    value={treeForm.name}
                    onChange={(event) => setTreeForm((current) => ({ ...current, name: event.target.value }))}
                    required
                  />
                </label>
                <label>
                  Root surname
                  <input
                    value={treeForm.surnameRoot}
                    onChange={(event) => setTreeForm((current) => ({ ...current, surnameRoot: event.target.value }))}
                  />
                </label>
                <label>
                  Timezone
                  <input
                    value={treeForm.timezone}
                    onChange={(event) => setTreeForm((current) => ({ ...current, timezone: event.target.value }))}
                  />
                </label>
                <div className="actions auth-actions">
                  <button type="submit" className="btn-primary full-width">
                    Create family tree
                  </button>
                  <button
                    type="button"
                    className="btn-ghost full-width"
                    onClick={() => {
                      setShowCreateTreeForm(false)
                      setTreeForm({ name: 'My Family Tree', surnameRoot: '', timezone: DEFAULT_TIMEZONE })
                    }}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            )}

            {feedback && <p className="feedback auth-feedback">{feedback}</p>}
            <p role="status" className="muted">{saveState === 'saved' ? 'All changes saved' : saveState === 'saving' ? 'Saving…' : 'Unsaved changes'}</p>
            {saveState === 'error' && <button type="button" className="btn-ghost" onClick={() => setRetrySave(n => n + 1)}>Retry save</button>}
            <button type="button" className="btn-ghost" onClick={signOut}>Logout</button>
          </div>
        </section>
      </main>
    )
  }

  const pageInfo = {
    overview: ['Your family legacy', 'A living record of the people and stories that connect you.'],
    tree: ['Family tree', 'Explore your roots, trace relationships and connect generations.'],
    members: ['Family members', 'Find the people who make up your family story.'],
    events: ['Life & memories', 'Preserve the milestones and memories that matter.'],
    clan: ['Heritage & clans', 'Honour your origins, clan names and ancestral stories.'],
    invitations: ['Family access', 'Manage invitation records, linked trees and profile photographs.'],
    settings: ['Settings', 'Manage reminders, preferences and activity history.'],
  }[activeTab] || ['Family tree', 'Explore your family history.']
  const directoryPeople = people.filter(p => [fullName(p), p.maidenSurname, p.email].some(value => String(value || '').toLowerCase().includes(memberQuery.trim().toLowerCase())))
  const statusText = ({ saved: 'All changes saved', saving: 'Saving…', error: 'Unsaved changes', conflict: 'Save conflict — preserve edits before reload' })[saveState]

  return (
    <div className={'workspace-shell editorial-shell page-' + activeTab + (typeof document.startViewTransition === 'function' ? ' native-transitions' : '')}>
      <header className="editorial-header">
        <button className="editorial-wordmark" type="button" onClick={() => navigateTo('overview')} aria-label="Ubani Ka Bani home"><HeritageMark/><span>Ubani Ka Bani<small>THE FAMILY ARCHIVE</small></span></button>
        <nav className="editorial-nav" aria-label="Main sections">
          {tabs.filter(tab => !['settings','invitations'].includes(tab.id)).map(tab => <button key={tab.id} type="button" aria-current={activeTab === tab.id ? 'page' : undefined} className={activeTab === tab.id ? 'nav-link active' : 'nav-link'} onClick={() => navigateTo(tab.id)}>{({overview:'Home',tree:'Family tree',members:'People',events:'Memories',clan:'Heritage'})[tab.id]}</button>)}
        </nav>
        <div className="editorial-account" ref={accountMenuRef}>
          <button className="account-menu-trigger" type="button" aria-expanded={accountMenuOpen} aria-controls="family-account-menu" onClick={()=>setAccountMenuOpen(v=>!v)}><span className="account-avatar">{(currentUser?.fullName || 'U').split(/\s+/).slice(0,2).map(word=>word[0]).join('')}</span><span className="account-menu-name">{currentUser?.fullName || activeUser.fullName}</span><span aria-hidden="true">⌄</span></button>
          <div className={'editorial-account-menu' + (accountMenuOpen ? ' is-open' : '')} id="family-account-menu" inert={!accountMenuOpen} aria-hidden={!accountMenuOpen}><span className="eyebrow">CURRENT FAMILY</span><strong>{familyTree.name}</strong><button type="button" onClick={()=>{setAccountMenuOpen(false);setShowTreeChooser(true)}}>Switch family tree <span>↗</span></button><button type="button" onClick={()=>navigateTo('invitations')}>Family access <span>↗</span></button><button type="button" onClick={()=>navigateTo('settings')}>Settings <span>↗</span></button><button type="button" onClick={()=>{setAccountMenuOpen(false);signOut()}}>Sign out <span>↗</span></button></div>
        </div>
      </header>
      <main className="app-shell workspace-main editorial-main">
        <div className="editorial-context"><button type="button" className="family-switch-link" onClick={()=>setShowTreeChooser(true)}>{familyTree.name}<span aria-hidden="true">⌄</span></button><div className="workspace-save"><span role="status" className={'save-pill save-' + saveState}><i/>{statusText}</span>{saveState==='error'&&<button type="button" className="btn-ghost" onClick={()=>setRetrySave(n=>n+1)}>Retry</button>}</div></div>
        {activeTab !== 'overview' && <section key={activeTab} className={'hero editorial-page-title' + (activeTab === 'tree' ? ' tree-title' : '')}>
          <div><p className="eyebrow">{activeTab === 'tree' ? '01 / LINEAGE' : 'YOUR FAMILY ARCHIVE'}</p><h1>{pageInfo[0]}</h1><p className="subcopy">{pageInfo[1]}</p></div>
          {(activeTab === 'tree' || activeTab === 'members') && <button className="btn-primary" type="button" onClick={() => setShowAddPersonModal(true)}>+ Add family member</button>}
        </section>}

        {feedback && <p className="feedback" role="status">{feedback}</p>}

        {activeTab === 'overview' && <div className="editorial-home">
          <section className="heritage-cover">
            <div className="cover-copy">
              <p className="eyebrow"><span className="editorial-rule"/> THE LIVING ARCHIVE / 01</p>
              <h1>From our roots,<br/><em>we grow.</em></h1>
              <p>Every name carries a story. Every generation leaves something behind. A home for the history of the {familyTree.surnameRoot || familyTree.name} family.</p>
              <div className="cover-actions"><button type="button" className="btn-primary" onClick={()=>navigateTo('tree')}>Explore our family tree <span aria-hidden="true">↗</span></button><button type="button" className="text-link" onClick={()=>navigateTo('members')}>Meet the family <span aria-hidden="true">→</span></button></div>
              <div className="cover-caption">A PRIVATE COLLECTION · {familyTree.name}</div>
            </div>
            <div className="cover-art"><span className="cover-art-index">FIG. 01 / FAMILY LINEAGE</span><HeritageIllustration className="cover-engraving"/><div className="cover-art-footer"><span>THE ART OF BELONGING</span><span>UBANI KA BANI</span></div></div>
          </section>
          <section className="archive-numbers" aria-label="Family statistics">
            {[[dashboardStats.totalPeople,'Recorded people'],[allGenerations.length,'Generations'],[lifeEvents.length,'Family milestones'],[clanNames.length,'Clan records']].map(([number,label])=><div key={label}><strong>{String(number).padStart(2,'0')}</strong><span>{label}</span></div>)}
          </section>
          <section className="archive-people"><div className="editorial-section-head"><div><p className="eyebrow">THE PEOPLE / 02</p><h2>Faces of our family.</h2></div><button className="text-link" type="button" onClick={()=>navigateTo('members')}>All family members →</button></div>
            {people.length ? <div className="portrait-strip">{people.slice(0,5).map(person=>{const photo=photos.find(p=>p.id===person.profilePhotoId&&p.status==='approved');return <button type="button" className="portrait-tile" key={person.id} onClick={()=>navigateTo('tree', person.id)}><div className="portrait-frame">{photo?<img src={photo.sourceUrl} alt=""/>:<span>{initials(person)}</span>}<span className="portrait-arrow" aria-hidden="true">↗</span></div><strong>{fullName(person)}</strong><small>{person.deceased?'In remembrance':'Family member'}</small></button>})}</div> : <div className="archive-empty"><HeritageMark/><div><h3>Begin with a name.</h3><p>Add your first family member and start tracing your roots.</p></div><button type="button" className="btn-primary" onClick={()=>setShowAddPersonModal(true)}>+ Add a person</button></div>}
          </section>
          <section className="archive-chapters"><div className="editorial-section-head"><div><p className="eyebrow">THE COLLECTION / 03</p><h2>More than a family tree.</h2></div></div><div className="chapter-grid">{[['clan','01','Our heritage','Keep our clan names and origins alive.'],['events','02','Life & memories','Remember the moments that shaped us.'],['invitations','03','Family connections','Manage invitations and linked family records.']].map(([key,index,title,description])=><button type="button" key={key} className="chapter-tile" onClick={()=>navigateTo(key)}><div className="chapter-index"><span>CHAPTER {index}</span><NavGlyph name={key}/></div><h3>{title}</h3><p>{description}</p><span className="chapter-arrow">Explore chapter ↗</span></button>)}</div></section>
          <footer className="archive-footer"><HeritageMark/><span>Preserve what matters. Pass it on.</span><span>Ubani Ka Bani</span></footer>
        </div>}

        {activeTab === 'members' && <section className="panel member-directory">
          <div className="directory-head"><div><h2>All relatives</h2><p className="muted">{directoryPeople.length} of {people.length} family members</p></div><label>Find a relative<input type="search" value={memberQuery} onChange={event => setMemberQuery(event.target.value)} placeholder="Search by name…"/></label></div>
          {!directoryPeople.length && <div className="empty-state">No family members match. Add a relative or change your search.</div>}
          <div className="directory-grid">{directoryPeople.map(person => {
            const photo = photos.find(item => item.id === person.profilePhotoId && item.status === 'approved')
            return <article className="directory-person" key={person.id}><div className="avatar-wrap">{photo ? <img src={photo.sourceUrl} alt=""/> : <span>{initials(person)}</span>}</div><h3>{fullName(person)}</h3><p>{person.deceased ? 'In remembrance' : 'Living'}{person.dateOfBirthYearEstimate ? ' · Born c. ' + person.dateOfBirthYearEstimate : ''}</p><div className="actions"><button type="button" className="btn-ghost" onClick={() => navigateTo('tree', person.id)}>View in tree</button><button type="button" className="btn-ghost" onClick={() => openEditPersonModal(person)}>Edit profile</button></div></article>
          })}</div>
        </section>}

      {activeTab === 'tree' && (
        <section className="panel tree-panel">
          <div className="panel-head">
            <div className="tree-heading"><span className="tree-mode-dot"/> <strong>All generations</strong><span className="tree-count">{people.length} people · {allGenerations.length} generations</span></div>
            <div className="toolbar">
              <label className="tree-search-field"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></svg><input aria-label="Find a family member" value={search} onChange={event=>setSearch(event.target.value)} placeholder="Find a family member…"/></label>

              <div className="toolbar-actions">
                <button type="button" className="btn-ghost" aria-label="Zoom out" onClick={() => adjustZoom(treeZoom - 0.1)}>−</button>
                <span className="zoom-value">{Math.round(treeZoom * 100)}%</span>
                <button type="button" className="btn-ghost" aria-label="Zoom in" onClick={() => adjustZoom(treeZoom + 0.1)}>+</button>
                <button type="button" className="btn-ghost" onClick={fitTree}>Fit tree</button>
                <button type="button" className="btn-ghost" onClick={() => adjustZoom(1)}>Reset zoom</button>
                 <button type="button" className="btn-ghost" onClick={undoLastChange} disabled={historyStack.length === 0}>
                  Undo
                </button>
                {hiddenCount > 0 && (
                  <button type="button" className="btn-ghost" onClick={showAllHiddenCards}>
                    Show Hidden ({hiddenCount})
                  </button>
                )}
              </div>
            </div>
          </div>

          {layoutIssues.length > 0 && <p className="feedback" role="alert">{layoutIssues.length} older connection(s) cannot be drawn consistently. Select the affected person and use Manage relationships to review them. No records have been deleted.</p>}
          {searchActive && <div className="tree-search-results" aria-live="polite">
            <span>{filteredPeople.length} matching {filteredPeople.length === 1 ? 'person' : 'people'}</span>
            {filteredPeople.slice(0, 30).map(person => <button key={person.id} type="button" className="btn-ghost" onClick={() => focusPerson(person.id)}>{fullName(person)}</button>)}
            {filteredPeople.length > 30 && <span>Refine your search to see more.</span>}
            <button type="button" className="btn-ghost" onClick={() => setSearch('')}>Clear</button>
          </div>}
          <div className={'tree-and-profile' + (!selectedPerson ? ' no-profile' : '')}>
            <div ref={treeScrollRef} className={'tree-scroll' + (isPanning ? ' is-panning' : '')} aria-label="Tree panning area" tabIndex={0} onPointerDown={beginPan} onPointerMove={movePan} onPointerUp={endPan} onPointerCancel={endPan} onLostPointerCapture={endPan}>
              <div className="tree-canvas" style={{ zoom: treeZoom }} ref={treeCanvasRef}>
                <svg
                  className="connector-layer"
                  width={connectorSize.width}
                  height={connectorSize.height}
                  viewBox={`0 0 ${connectorSize.width} ${connectorSize.height}`}
                  preserveAspectRatio="none"
                  aria-hidden="true"
                >
                  {connectorLines.map((line) => (
                    <path
                      key={line.id}
                      d={line.d}
                      className={['connector-path', line.kind === 'spouse' ? 'connector-path-spouse' : '', line.kind === 'non-biological' ? 'connector-path-non-biological' : ''].filter(Boolean).join(' ')}
                    />
                  ))}
                </svg>
                {lineageLevels.length === 0 ? (
                  <div className="tree-empty-art"><HeritageIllustration/><h3>{people.length ? 'Your branches are hidden.' : 'Every tree begins with a name.'}</h3><p>{people.length ? 'Reveal hidden cards or expand your branches to see your family.' : 'Add your first family member to begin building your family tree.'}</p><button className="btn-primary" type="button" onClick={()=>people.length?(setCollapsed({}),setHiddenCards({})):setShowAddPersonModal(true)}>{people.length?'Reveal family tree':'+ Add first person'}</button></div>
                ) : (
                  lineageLevels.map((level, levelIndex) => (
                    <div key={`generation-${level.generation || levelIndex + 1}`}>
                      <div className="level-row">
                        <div className="level-label">Generation {level.generation || levelIndex + 1}</div>
                        <div className="node-row">
                          {groupGenerationPeople(level.peopleIds, relationships).map((group, groupIndex) => (
                            <div
                              key={`group-${level.generation || levelIndex + 1}-${groupIndex}`}
                              className={[
                                group.length > 1 ? 'partner-group' : 'single-group',
                                group.some((personId) => isChildOfSpousePair(personId, relationships))
                                  ? 'family-branch-lower'
                                  : '',
                              ]
                                .filter(Boolean)
                                .join(' ')}
                            >
                              {group.map((personId) => {
                                const person = peopleById[personId]
                                if (!person) return null
                                const photo = photos.find((item) => item.id === person.profilePhotoId && item.status === 'approved')
                                const age = calculateAge(
                                  person.dateOfBirth,
                                  person.deceased ? person.dateOfDeath : '',
                                  person.dateOfBirthYearEstimate,
                                )
                                const isCenter = person.id === selectedPersonId
                                return (
                                  <article
                                    key={person.id}
                                    className={['person-node', isCenter ? 'is-center' : '', searchMatches.has(person.id) ? 'is-search-match' : ''].filter(Boolean).join(' ')}
                                    data-person-id={person.id}
                                    onClick={() => selectPerson(person.id)}
                                    role="button"
                                    tabIndex={0}
                                    onKeyDown={(event) => {
                                      if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); selectPerson(person.id) }
                                    }}
                                  >
                                    <div className="node-top"><div className="avatar-wrap">{photo?<img src={photo.sourceUrl} alt=""/>:<span>{initials(person)}</span>}</div><span className="node-status">{person.deceased?'In memory':'Living'}</span></div>
                                    <div className="node-copy"><h3>{fullName(person)}</h3><p>{person.dateOfBirth ? 'Born '+person.dateOfBirth.slice(0,4) : person.dateOfBirthYearEstimate ? 'Born c. '+person.dateOfBirthYearEstimate : person.gender || 'Birth date unknown'}{age!==null?' · '+age+' yrs':''}</p></div>
                                    <div className="node-actions">
                                      {relationships.some(r=>r.type==='parent'&&r.parentId===person.id)&&<button type="button" className="node-icon" aria-label={collapsed[person.id]?'Expand branch':'Collapse branch'} title={collapsed[person.id]?'Expand branch':'Collapse branch'} onClick={event=>{event.stopPropagation();setCollapsed(current=>({...current,[person.id]:!current[person.id]}))}}>{collapsed[person.id]?'+':'−'}</button>}
                                      <button type="button" className="node-icon" aria-label={'Add relative to '+fullName(person)} title="Add relative" onClick={event=>{event.stopPropagation();openQuickAddModal(person.id,'child')}}>+</button>
                                      <span className="node-open" aria-hidden="true">↗</span>
                                    </div>
                                  </article>
                                )
                              })}
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {selectedPerson && (
              <aside className="profile-panel">
                <div className="profile-title"><p className="eyebrow">MEMBER PROFILE</p><button className="node-icon" type="button" aria-label="Close profile" onClick={()=>setSelectedPersonId('')}>×</button></div>
                <div className="profile-identity" key={selectedPerson.id}><div className="avatar-wrap">{photos.find(p => p.id === selectedPerson.profilePhotoId && p.status === 'approved') ? <img src={photos.find(p => p.id === selectedPerson.profilePhotoId && p.status === 'approved').sourceUrl} alt=""/> : <span>{initials(selectedPerson)}</span>}</div><h3>{fullName(selectedPerson)}</h3></div>
                <div className="profile-primary-actions"><button type="button" className="btn-primary" onClick={()=>openEditPersonModal(selectedPerson)}>Edit profile</button><button type="button" className="btn-ghost" onClick={()=>openQuickAddModal(selectedPerson.id,'child')}>+ Relative</button></div>
                <p>{selectedPerson.email || 'No email attached'}</p>
                <p>{selectedPerson.phone || 'No phone attached'}</p>
                <p>
                  {selectedPerson.dateOfBirth
                    ? `Born ${selectedPerson.dateOfBirth}`
                    : selectedPerson.dateOfBirthYearEstimate
                      ? `Estimated birth year ${selectedPerson.dateOfBirthYearEstimate}`
                      : 'Birth date unknown'}
                </p>
                {selectedPerson.deceased && selectedPerson.dateOfDeath && <p>Died {selectedPerson.dateOfDeath}</p>}
                <div className="chip-row">
                  <span className="chip">Parents: {selectedSummary.parents.length}</span>
                  <span className="chip">Spouses: {selectedSummary.spouses.length}</span>
                  <span className="chip">Siblings: {selectedSummary.siblings.length}</span>
                  <span className="chip">Children: {selectedSummary.children.length}</span>
                </div>
                <div className="stack">
                  {selectedSummary.siblings.length > 0 && <p className="muted">Siblings (click to reveal/select):</p>}
                  {selectedSummary.siblings.map((person) => (
                    <button key={person.id} type="button" className="btn-ghost" onClick={() => revealPerson(person.id)}>
                      {fullName(person)} {hiddenCards[person.id] ? '(hidden)' : ''}
                    </button>
                  ))}

                  {[...selectedSummary.parents, ...selectedSummary.spouses, ...selectedSummary.children].length > 0 && (
                    <p className="muted">Other related people (click to reveal/select):</p>
                  )}
                  {[...selectedSummary.parents, ...selectedSummary.spouses, ...selectedSummary.children].map((person) => (
                    <button key={person.id} type="button" className="btn-ghost" onClick={() => revealPerson(person.id)}>
                      {fullName(person)} {hiddenCards[person.id] ? '(hidden)' : ''}
                    </button>
                  ))}
                </div>
                <details className="relationship-editor">
                  <summary>Manage relationships</summary>
                  {relationships.filter(r => r.type === 'parent' ? r.parentId === selectedPersonId || r.childId === selectedPersonId : r.type === 'spouse' && (r.personAId === selectedPersonId || r.personBId === selectedPersonId)).map(r => {
                    const otherId = r.type === 'parent' ? (r.parentId === selectedPersonId ? r.childId : r.parentId) : (r.personAId === selectedPersonId ? r.personBId : r.personAId)
                    const label = r.type === 'spouse' ? 'Partner' : r.parentId === selectedPersonId ? 'Child' : 'Parent'
                    return <div className="relationship-row" key={r.id}>
                      <strong>{label}: {peopleById[otherId] ? fullName(peopleById[otherId]) : 'Missing person'}</strong>
                      <select aria-label={label + ' relationship type'} value={r.mode || (r.type === 'parent' ? 'biological' : 'partner')} onChange={event => updateRelationshipMode(r.id, event.target.value)}>
                        {(r.type === 'parent' ? ['biological', 'adoptive', 'step'] : ['married', 'partner', 'divorced', 'separated', 'widowed']).map(mode => <option key={mode} value={mode}>{mode}</option>)}
                      </select>
                      <button type="button" className="btn-ghost" onClick={() => removeRelationship(r.id)}>Remove connection</button>
                    </div>
                  })}
                  <form className="stack" onSubmit={addExistingRelationship}>
                    <label>Connect existing person
                      <select required value={relationForm.otherId} onChange={e => setRelationForm(current => ({ ...current, otherId: e.target.value }))}>
                        <option value="">Choose person</option>
                        {people.filter(p => p.id !== selectedPersonId).map(p => <option key={p.id} value={p.id}>{fullName(p)}</option>)}
                      </select>
                    </label>
                    <label>Relationship to selected person
                      <select value={relationForm.kind} onChange={e => setRelationForm(current => ({ ...current, kind: e.target.value, mode: e.target.value === 'spouse' ? 'partner' : 'biological' }))}>
                        <option value="parent">Parent</option><option value="child">Child</option><option value="spouse">Partner</option>
                      </select>
                    </label>
                    <label>Type
                      <select value={relationForm.mode} onChange={e => setRelationForm(current => ({ ...current, mode: e.target.value }))}>
                        {(relationForm.kind === 'spouse' ? ['partner','married','divorced','separated','widowed'] : ['biological','adoptive','step']).map(mode => <option key={mode} value={mode}>{mode}</option>)}
                      </select>
                    </label>
                    <button className="btn-primary" type="submit">Add connection</button>
                  </form>
                </details>
                <p>{selectedPerson.notes || 'No profile notes yet.'}</p>
                <button type="button" className="profile-delete" onClick={()=>requestDeletePerson(selectedPerson.id)}>Remove family member</button>
              </aside>
            )}
          </div>
          <div className="tree-legend"><span><i/> Biological lineage</span><span><i className="legend-partner"/> Partner</span><span><i className="legend-dashed"/> Adoptive / step</span><span className="tree-hint">Drag empty space to explore · Select a person for details</span></div>
        </section>
      )}

      <MotionPresence>
      {showAddPersonModal && (
        <div className="modal-backdrop" onClick={() => setShowAddPersonModal(false)} role="presentation">
          <div className="modal-card" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true">
            <div className="modal-head">
              <h3>Add Person</h3>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  setShowAddPersonModal(false)
                  resetPersonForm()
                }}
              >
                Close
              </button>
            </div>
            <form className="grid-form modal-form" onSubmit={submitNewPerson}>
              <label>
                First name *
                <input
                  value={personForm.firstName}
                  onChange={(event) => setPersonForm((current) => ({ ...current, firstName: event.target.value }))}
                  required
                />
              </label>
              <label>
                Surname *
                <input
                  value={personForm.surname}
                  onChange={(event) => setPersonForm((current) => ({ ...current, surname: event.target.value }))}
                  required
                />
              </label>
              <label>
                Gender
                <select
                  value={personForm.gender}
                  onChange={(event) => setPersonForm((current) => ({ ...current, gender: event.target.value }))}
                >
                  <option value="">Select gender</option>
                  <option value="female">Female</option>
                  <option value="male">Male</option>
                </select>
              </label>
              <label>
                Maiden surname
                <input
                  value={personForm.maidenSurname}
                  onChange={(event) => setPersonForm((current) => ({ ...current, maidenSurname: event.target.value }))}
                />
              </label>
              <label>
                Date of birth
                <input
                  type="date"
                  value={personForm.dateOfBirth}
                  onChange={(event) => setPersonForm((current) => ({ ...current, dateOfBirth: event.target.value }))}
                />
              </label>
              <label>
                Status
                <select
                  value={personForm.deceased ? 'deceased' : 'alive'}
                  onChange={(event) =>
                    setPersonForm((current) => ({
                      ...current,
                      deceased: event.target.value === 'deceased',
                      dateOfDeath: event.target.value === 'deceased' ? current.dateOfDeath : '',
                    }))
                  }
                >
                  <option value="alive">Alive</option>
                  <option value="deceased">Deceased</option>
                </select>
              </label>
              <label>
                Date of death
                <input
                  type="date"
                  value={personForm.dateOfDeath}
                  disabled={!personForm.deceased}
                  onChange={(event) => setPersonForm((current) => ({ ...current, dateOfDeath: event.target.value }))}
                />
              </label>
              <label>
                Estimated birth year
                <input
                  type="number"
                  min="1700"
                  max="2100"
                  value={personForm.dateOfBirthYearEstimate}
                  onChange={(event) =>
                    setPersonForm((current) => ({ ...current, dateOfBirthYearEstimate: event.target.value }))
                  }
                />
              </label>
              <label>
                Email (optional)
                <input
                  type="email"
                  value={personForm.email}
                  onChange={(event) => setPersonForm((current) => ({ ...current, email: event.target.value }))}
                />
              </label>
              <label>
                Phone number (optional)
                <input
                  type="tel"
                  value={personForm.phone}
                  onChange={(event) => setPersonForm((current) => ({ ...current, phone: event.target.value }))}
                />
              </label>
              <label>
                Mother
                <select
                  value={personForm.parentOneId}
                  onChange={(event) => setPersonForm((current) => ({ ...current, parentOneId: event.target.value }))}
                >
                  <option value="">None</option>
                  {people
                    .filter((person) => person.gender === 'female')
                    .map((person) => (
                      <option key={person.id} value={person.id}>
                        {fullName(person)}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Father
                <select
                  value={personForm.parentTwoId}
                  onChange={(event) => setPersonForm((current) => ({ ...current, parentTwoId: event.target.value }))}
                >
                  <option value="">None</option>
                  {people
                    .filter((person) => person.gender === 'male')
                    .map((person) => (
                      <option key={person.id} value={person.id}>
                        {fullName(person)}
                      </option>
                    ))}
                </select>
              </label>
              <p className="muted full-width">
                To add children with different fathers: keep the same Mother for each child and select the relevant Father for
                that child.
              </p>
              <label>
                Partner status
                <select
                  value={personForm.partnerStatus}
                  onChange={(event) =>
                    setPersonForm((current) => ({
                      ...current,
                      partnerStatus: event.target.value,
                      spouseId: event.target.value === 'none' ? '' : current.spouseId,
                    }))
                  }
                >
                  <option value="none">No partner set</option>
                  <option value="partner">Partnered</option>
                  <option value="married">Married</option>
                </select>
              </label>
              <label>
                Spouse
                <select
                  value={personForm.spouseId}
                  disabled={personForm.partnerStatus === 'none'}
                  onChange={(event) => setPersonForm((current) => ({ ...current, spouseId: event.target.value }))}
                >
                  <option value="">
                    {personForm.partnerStatus === 'none' ? 'Set partner status first' : 'Select spouse'}
                  </option>
                  {people.map((person) => (
                    <option key={person.id} value={person.id}>
                      {fullName(person)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Relationship type
                <select
                  value={personForm.relationType}
                  onChange={(event) => setPersonForm((current) => ({ ...current, relationType: event.target.value }))}
                >
                  <option value="biological">Biological</option>
                  <option value="adoptive">Adoptive</option>
                  <option value="step">Step</option>
                </select>
              </label>
              <label className="full-width">
                Notes
                <textarea
                  value={personForm.notes}
                  onChange={(event) => setPersonForm((current) => ({ ...current, notes: event.target.value }))}
                  rows={3}
                />
              </label>
              <button type="submit" className="btn-primary full-width">
                Add person
              </button>
            </form>
          </div>
        </div>
      )}
      </MotionPresence>

      <MotionPresence>
      {showQuickAddModal && (
        <div className="modal-backdrop" onClick={() => setShowQuickAddModal(false)} role="presentation">
          <div className="modal-card" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true">
            <div className="modal-head">
              <h3>Quick Add Person</h3>
              <button type="button" className="btn-ghost" onClick={() => setShowQuickAddModal(false)}>
                Close
              </button>
            </div>
            <form className="grid-form modal-form" onSubmit={submitQuickAdd}>
              <label className="full-width">
                Link to
                <input value={peopleById[quickAddForm.targetPersonId] ? fullName(peopleById[quickAddForm.targetPersonId]) : ''} disabled />
              </label>
              <label>
                Relationship
                <select
                  value={quickAddForm.relationType}
                  onChange={(event) => {
                    const nextRelationType = event.target.value
                    setQuickAddForm((current) => {
                      const linkedGender = (peopleById[current.targetPersonId]?.gender || '').toLowerCase()
                      return {
                        ...current,
                        relationType: nextRelationType,
                        siblingRelationType:
                          nextRelationType === 'sibling' ? current.siblingRelationType : 'biological',
                        parentRelationshipType:
                          nextRelationType === 'parent' ? current.parentRelationshipType : 'biological',
                        parentIncludeSecondParent: nextRelationType === 'parent' ? current.parentIncludeSecondParent : false,
                        parentSecondParentId: nextRelationType === 'parent' ? current.parentSecondParentId : '',
                        spouseStatus: nextRelationType === 'spouse' ? current.spouseStatus : 'partner',
                        spouseLinkSharedChildren:
                          nextRelationType === 'spouse' ? current.spouseLinkSharedChildren : false,
                        spouseSharedChildIds: nextRelationType === 'spouse' ? current.spouseSharedChildIds : [],
                        spouseChildRelationType:
                          nextRelationType === 'spouse' ? current.spouseChildRelationType : 'biological',
                        childMotherId:
                          nextRelationType === 'child' && linkedGender === 'female' ? current.targetPersonId : '',
                        childFatherId:
                          nextRelationType === 'child' && linkedGender === 'male' ? current.targetPersonId : '',
                      }
                    })
                  }}
                >
                  <option value="parent">Parent</option>
                  <option value="sibling">Sibling</option>
                  <option value="child">Child</option>
                  <option value="spouse">Spouse</option>
                </select>
              </label>
              {quickAddForm.relationType === 'child' && (
                <>
                  {(peopleById[quickAddForm.targetPersonId]?.gender || '').toLowerCase() === 'female' && (
                    <p className="muted full-width">
                      Biological mother is set to the linked person. Select the biological father below.
                    </p>
                  )}
                  {(peopleById[quickAddForm.targetPersonId]?.gender || '').toLowerCase() === 'male' && (
                    <p className="muted full-width">
                      Biological father is set to the linked person. Select the biological mother below.
                    </p>
                  )}
                  {!['female', 'male'].includes((peopleById[quickAddForm.targetPersonId]?.gender || '').toLowerCase()) && (
                    <p className="muted full-width">
                      Linked person has no gender set. Select one or both biological parents below.
                    </p>
                  )}
                  {['female', 'male'].includes((peopleById[quickAddForm.targetPersonId]?.gender || '').toLowerCase()) && (
                    <label className="full-width">
                      <input
                        type="checkbox"
                        checked={quickAddForm.childIncludeSecondParent}
                        onChange={(event) =>
                          setQuickAddForm((current) => ({
                            ...current,
                            childIncludeSecondParent: event.target.checked,
                            childMotherId:
                              (peopleById[current.targetPersonId]?.gender || '').toLowerCase() === 'male' &&
                              !event.target.checked
                                ? ''
                                : current.childMotherId,
                            childFatherId:
                              (peopleById[current.targetPersonId]?.gender || '').toLowerCase() === 'female' &&
                              !event.target.checked
                                ? ''
                                : current.childFatherId,
                          }))
                        }
                      />
                      Add 2nd parent
                    </label>
                  )}
                  {(peopleById[quickAddForm.targetPersonId]?.gender || '').toLowerCase() === 'male' &&
                    quickAddForm.childIncludeSecondParent && (
                    <label>
                      Biological mother
                      <select
                        value={quickAddForm.childMotherId}
                        onChange={(event) =>
                          setQuickAddForm((current) => ({ ...current, childMotherId: event.target.value }))
                        }
                      >
                        <option value="">None</option>
                        {people
                          .filter((person) => person.gender === 'female' && person.id !== quickAddForm.targetPersonId)
                          .map((person) => (
                            <option key={person.id} value={person.id}>
                              {fullName(person)}
                            </option>
                          ))}
                      </select>
                    </label>
                  )}
                  {(peopleById[quickAddForm.targetPersonId]?.gender || '').toLowerCase() === 'female' &&
                    quickAddForm.childIncludeSecondParent && (
                    <label>
                      Biological father
                      <select
                        value={quickAddForm.childFatherId}
                        onChange={(event) =>
                          setQuickAddForm((current) => ({ ...current, childFatherId: event.target.value }))
                        }
                      >
                        <option value="">None</option>
                        {people
                          .filter((person) => person.gender === 'male' && person.id !== quickAddForm.targetPersonId)
                          .map((person) => (
                            <option key={person.id} value={person.id}>
                              {fullName(person)}
                            </option>
                          ))}
                      </select>
                    </label>
                  )}
                  {!['female', 'male'].includes((peopleById[quickAddForm.targetPersonId]?.gender || '').toLowerCase()) && (
                    <>
                      <label>
                        Biological mother
                        <select
                          value={quickAddForm.childMotherId}
                          onChange={(event) =>
                            setQuickAddForm((current) => ({ ...current, childMotherId: event.target.value }))
                          }
                        >
                          <option value="">None</option>
                          {people
                            .filter((person) => person.gender === 'female' && person.id !== quickAddForm.targetPersonId)
                            .map((person) => (
                              <option key={person.id} value={person.id}>
                                {fullName(person)}
                              </option>
                            ))}
                        </select>
                      </label>
                      <label>
                        Biological father
                        <select
                          value={quickAddForm.childFatherId}
                          onChange={(event) =>
                            setQuickAddForm((current) => ({ ...current, childFatherId: event.target.value }))
                          }
                        >
                          <option value="">None</option>
                          {people
                            .filter((person) => person.gender === 'male' && person.id !== quickAddForm.targetPersonId)
                            .map((person) => (
                              <option key={person.id} value={person.id}>
                                {fullName(person)}
                              </option>
                            ))}
                        </select>
                      </label>
                    </>
                  )}
                </>
              )}
              {quickAddForm.relationType === 'spouse' && (
                <>
                  <label>
                    Partner status
                    <select
                      value={quickAddForm.spouseStatus}
                      onChange={(event) =>
                        setQuickAddForm((current) => ({ ...current, spouseStatus: event.target.value }))
                      }
                    >
                      <option value="partner">Partnered</option>
                      <option value="married">Married</option>
                    </select>
                  </label>

                  {quickAddLinkedChildren.length > 0 ? (
                    <>
                      <label className="full-width">
                        <input
                          type="checkbox"
                          checked={quickAddForm.spouseLinkSharedChildren}
                          onChange={(event) =>
                            setQuickAddForm((current) => ({
                              ...current,
                              spouseLinkSharedChildren: event.target.checked,
                              spouseSharedChildIds: event.target.checked ? current.spouseSharedChildIds : [],
                            }))
                          }
                        />
                        Link selected existing children with this spouse
                      </label>

                      {quickAddForm.spouseLinkSharedChildren && (
                        <>
                          <label>
                            Child relationship type
                            <select
                              value={quickAddForm.spouseChildRelationType}
                              onChange={(event) =>
                                setQuickAddForm((current) => ({ ...current, spouseChildRelationType: event.target.value }))
                              }
                            >
                              <option value="biological">Biological</option>
                              <option value="adoptive">Adoptive</option>
                              <option value="step">Step</option>
                            </select>
                          </label>
                          <div className="stack full-width">
                            <p className="muted">Select children to share with this spouse:</p>
                            {quickAddLinkedChildren.map((child) => (
                              <label key={child.id}>
                                <input
                                  type="checkbox"
                                  checked={quickAddForm.spouseSharedChildIds.includes(child.id)}
                                  onChange={(event) =>
                                    setQuickAddForm((current) => ({
                                      ...current,
                                      spouseSharedChildIds: event.target.checked
                                        ? Array.from(new Set([...current.spouseSharedChildIds, child.id]))
                                        : current.spouseSharedChildIds.filter((idValue) => idValue !== child.id),
                                    }))
                                  }
                                />
                                {fullName(child)}
                              </label>
                            ))}
                          </div>
                        </>
                      )}
                    </>
                  ) : (
                    <p className="muted full-width">No existing linked children found for this person yet.</p>
                  )}
                </>
              )}
              {quickAddForm.relationType === 'sibling' && (
                <label>
                  Relationship type
                  <select
                    value={quickAddForm.siblingRelationType}
                    onChange={(event) =>
                      setQuickAddForm((current) => ({ ...current, siblingRelationType: event.target.value }))
                    }
                  >
                    <option value="biological">Biological</option>
                    <option value="adoptive">Adoptive</option>
                    <option value="step">Step</option>
                  </select>
                </label>
              )}
              <label>
                First name *
                <input
                  value={quickAddForm.firstName}
                  onChange={(event) => setQuickAddForm((current) => ({ ...current, firstName: event.target.value }))}
                  required
                />
              </label>
              <label>
                Surname *
                <input
                  value={quickAddForm.surname}
                  onChange={(event) => setQuickAddForm((current) => ({ ...current, surname: event.target.value }))}
                  required
                />
              </label>
              <label>
                Gender *
                <select
                  value={quickAddForm.gender}
                  onChange={(event) => setQuickAddForm((current) => ({ ...current, gender: event.target.value }))}
                  required
                >
                  <option value="">Select gender</option>
                  <option value="female">Female</option>
                  <option value="male">Male</option>
                </select>
              </label>
              {quickAddForm.relationType === 'spouse' &&
                (((peopleById[quickAddForm.targetPersonId]?.gender || '').toLowerCase() === 'female') ||
                  quickAddForm.gender === 'female') && (
                <label>
                  Maiden surname
                  <input
                    value={quickAddForm.maidenSurname}
                    onChange={(event) =>
                      setQuickAddForm((current) => ({ ...current, maidenSurname: event.target.value }))
                    }
                  />
                </label>
              )}
              <label>
                Date of birth
                <input
                  type="date"
                  value={quickAddForm.dateOfBirth}
                  onChange={(event) => setQuickAddForm((current) => ({ ...current, dateOfBirth: event.target.value }))}
                />
              </label>
              <label>
                Estimated birth year
                <input
                  type="number"
                  min="1700"
                  max="2100"
                  value={quickAddForm.dateOfBirthYearEstimate}
                  onChange={(event) =>
                    setQuickAddForm((current) => ({ ...current, dateOfBirthYearEstimate: event.target.value }))
                  }
                />
              </label>
              <label>
                Status
                <select
                  value={quickAddForm.deceased ? 'deceased' : 'alive'}
                  onChange={(event) =>
                    setQuickAddForm((current) => ({
                      ...current,
                      deceased: event.target.value === 'deceased',
                      dateOfDeath: event.target.value === 'deceased' ? current.dateOfDeath : '',
                    }))
                  }
                >
                  <option value="alive">Alive</option>
                  <option value="deceased">Deceased</option>
                </select>
              </label>
              <label>
                Date of death
                <input
                  type="date"
                  value={quickAddForm.dateOfDeath}
                  disabled={!quickAddForm.deceased}
                  onChange={(event) => setQuickAddForm((current) => ({ ...current, dateOfDeath: event.target.value }))}
                />
              </label>
              <label>
                Phone number (optional)
                <input
                  type="tel"
                  value={quickAddForm.phone}
                  onChange={(event) => setQuickAddForm((current) => ({ ...current, phone: event.target.value }))}
                />
              </label>
              <label>
                Email (optional)
                <input
                  type="email"
                  value={quickAddForm.email}
                  onChange={(event) => setQuickAddForm((current) => ({ ...current, email: event.target.value }))}
                />
              </label>
              <label className="full-width">
                Notes
                <textarea
                  value={quickAddForm.notes}
                  onChange={(event) => setQuickAddForm((current) => ({ ...current, notes: event.target.value }))}
                  rows={3}
                />
              </label>
              <button type="submit" className="btn-primary full-width">
                Add and link person
              </button>
            </form>
          </div>
        </div>
      )}
      </MotionPresence>

      <MotionPresence>
      {showEditPersonModal && editPersonForm && (
        <div
          className="modal-backdrop"
          onClick={() => {
            setShowEditPersonModal(false)
            setEditPersonForm(null)
          }}
          role="presentation"
        >
          <div className="modal-card" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true">
            <div className="modal-head">
              <h3>Edit Person</h3>
              <button
                type="button"
                className="btn-ghost"
                onClick={() => {
                  setShowEditPersonModal(false)
                  setEditPersonForm(null)
                }}
              >
                Close
              </button>
            </div>
            <form className="grid-form modal-form" onSubmit={submitEditPerson}>
              <label>
                First name *
                <input
                  value={editPersonForm.firstName}
                  onChange={(event) => setEditPersonForm((current) => ({ ...current, firstName: event.target.value }))}
                  required
                />
              </label>
              <label>
                Surname *
                <input
                  value={editPersonForm.surname}
                  onChange={(event) => setEditPersonForm((current) => ({ ...current, surname: event.target.value }))}
                  required
                />
              </label>
              <label>
                Gender
                <select
                  value={editPersonForm.gender}
                  onChange={(event) => setEditPersonForm((current) => ({ ...current, gender: event.target.value }))}
                >
                  <option value="">Select gender</option>
                  <option value="female">Female</option>
                  <option value="male">Male</option>
                </select>
              </label>
              <label>
                Maiden surname
                <input
                  value={editPersonForm.maidenSurname}
                  onChange={(event) =>
                    setEditPersonForm((current) => ({ ...current, maidenSurname: event.target.value }))
                  }
                />
              </label>
              <label>
                Date of birth
                <input
                  type="date"
                  value={editPersonForm.dateOfBirth}
                  onChange={(event) => setEditPersonForm((current) => ({ ...current, dateOfBirth: event.target.value }))}
                />
              </label>
              <label>
                Status
                <select
                  value={editPersonForm.deceased ? 'deceased' : 'alive'}
                  onChange={(event) =>
                    setEditPersonForm((current) => ({
                      ...current,
                      deceased: event.target.value === 'deceased',
                      dateOfDeath: event.target.value === 'deceased' ? current.dateOfDeath : '',
                    }))
                  }
                >
                  <option value="alive">Alive</option>
                  <option value="deceased">Deceased</option>
                </select>
              </label>
              <label>
                Date of death
                <input
                  type="date"
                  value={editPersonForm.dateOfDeath}
                  disabled={!editPersonForm.deceased}
                  onChange={(event) => setEditPersonForm((current) => ({ ...current, dateOfDeath: event.target.value }))}
                />
              </label>
              <label>
                Estimated birth year
                <input
                  type="number"
                  min="1700"
                  max="2100"
                  value={editPersonForm.dateOfBirthYearEstimate}
                  onChange={(event) =>
                    setEditPersonForm((current) => ({ ...current, dateOfBirthYearEstimate: event.target.value }))
                  }
                />
              </label>
              <label>
                Email (optional)
                <input
                  type="email"
                  value={editPersonForm.email}
                  onChange={(event) => setEditPersonForm((current) => ({ ...current, email: event.target.value }))}
                />
              </label>
              <label>
                Phone
                <input
                  value={editPersonForm.phone}
                  onChange={(event) => setEditPersonForm((current) => ({ ...current, phone: event.target.value }))}
                />
              </label>
              <label className="full-width">
                Address
                <input
                  value={editPersonForm.address}
                  onChange={(event) => setEditPersonForm((current) => ({ ...current, address: event.target.value }))}
                />
              </label>
              <label className="full-width">
                Notes
                <textarea
                  value={editPersonForm.notes}
                  onChange={(event) => setEditPersonForm((current) => ({ ...current, notes: event.target.value }))}
                  rows={3}
                />
              </label>
              <button type="submit" className="btn-primary full-width">
                Save changes
              </button>
            </form>
          </div>
        </div>
      )}
      </MotionPresence>

      <MotionPresence>
      {deleteCandidate && (
        <div className="modal-backdrop" onClick={() => setDeleteCandidateId('')} role="presentation">
          <div className="modal-card confirm-modal" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true">
            <div className="modal-head">
              <h3>Delete card?</h3>
            </div>
            <p>
              Are you sure you want to delete {fullName(deleteCandidate)}? This will remove the card and
              its relationships.
            </p>
            <div className="actions">
              <button type="button" className="btn-ghost" onClick={() => setDeleteCandidateId('')}>
                Cancel
              </button>
              <button type="button" className="btn-primary btn-danger" onClick={() => deletePerson(deleteCandidate.id)}>
                Delete card
              </button>
            </div>
          </div>
        </div>
      )}
      </MotionPresence>

      <MotionPresence>
      {showPartnerModal && (
        <div className="modal-backdrop" onClick={() => setShowPartnerModal(false)} role="presentation">
          <div className="modal-card" onClick={(event) => event.stopPropagation()} role="dialog" aria-modal="true">
            <div className="modal-head">
              <h3>Connect Partners</h3>
              <button type="button" className="btn-ghost" onClick={() => setShowPartnerModal(false)}>
                Close
              </button>
            </div>
            <form className="grid-form modal-form" onSubmit={submitPartnerConnection}>
              <label>
                Partner 1
                <select
                  value={partnerForm.partnerOneId}
                  onChange={(event) => setPartnerForm((current) => ({ ...current, partnerOneId: event.target.value }))}
                >
                  <option value="">Select person</option>
                  {people.map((person) => (
                    <option key={person.id} value={person.id}>
                      {fullName(person)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Partner 2
                <select
                  value={partnerForm.partnerTwoId}
                  onChange={(event) => setPartnerForm((current) => ({ ...current, partnerTwoId: event.target.value }))}
                >
                  <option value="">Select person</option>
                  {people.map((person) => (
                    <option key={person.id} value={person.id}>
                      {fullName(person)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Relationship
                <select
                  value={partnerForm.relationshipMode}
                  onChange={(event) =>
                    setPartnerForm((current) => ({ ...current, relationshipMode: event.target.value }))
                  }
                >
                  <option value="married">Married</option>
                  <option value="partner">Partnered</option>
                </select>
              </label>
              <button type="submit" className="btn-primary full-width">
                Connect partners
              </button>
            </form>
          </div>
        </div>
      )}
      </MotionPresence>

      {activeTab === 'events' && (
        <section className="panel split">
          <article>
            <h2>Add Life Event</h2>
            <form className="grid-form" onSubmit={submitEvent}>
              <label>
                Person
                <select
                  value={eventForm.personId}
                  onChange={(event) => setEventForm((current) => ({ ...current, personId: event.target.value }))}
                >
                  <option value="">Select person</option>
                  {people.map((person) => (
                    <option key={person.id} value={person.id}>
                      {fullName(person)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Event type
                <select
                  value={eventForm.eventType}
                  onChange={(event) => setEventForm((current) => ({ ...current, eventType: event.target.value }))}
                >
                  <option value="infant_added">Infant added</option>
                  <option value="marriage">Marriage</option>
                  <option value="deceased">Death announcement</option>
                  <option value="funeral">Funeral notice</option>
                  <option value="matric_completed">Matric completed</option>
                  <option value="qualification_obtained">Qualification obtained</option>
                  <option value="new_business">New business</option>
                  <option value="new_job">New job</option>
                  <option value="xhosa_initiation">Xhosa initiation milestone</option>
                </select>
              </label>
              <label>
                Title
                <input
                  value={eventForm.title}
                  onChange={(event) => setEventForm((current) => ({ ...current, title: event.target.value }))}
                />
              </label>
              <label>
                Event date
                <input
                  type="date"
                  value={eventForm.eventDate}
                  onChange={(event) => setEventForm((current) => ({ ...current, eventDate: event.target.value }))}
                />
              </label>
              <label>
                Visibility
                <select
                  value={eventForm.visibilityLevel}
                  onChange={(event) => setEventForm((current) => ({ ...current, visibilityLevel: event.target.value }))}
                >
                  <option value="whole_tree">Whole family tree</option>
                  <option value="admins_only">Owner only</option>
                  <option value="selected_recipients">Selected recipients</option>
                </select>
              </label>
              <label className="full-width">
                Description
                <textarea
                  rows={3}
                  value={eventForm.description}
                  onChange={(event) => setEventForm((current) => ({ ...current, description: event.target.value }))}
                />
              </label>
              <button type="submit" className="btn-primary full-width">
                Publish event
              </button>
            </form>
          </article>

          <article>
            <h2>Published Events</h2>
            <div className="stack">
              {lifeEvents.length === 0 ? (
                <p className="muted">No events yet.</p>
              ) : (
                lifeEvents
                  .slice()
                  .reverse()
                  .map((lifeEvent) => (
                    <div className="queue-card" key={lifeEvent.id}>
                      <h3>{lifeEvent.title}</h3>
                      <p>
                        {lifeEvent.eventType} on {lifeEvent.eventDate}
                      </p>
                      <p>{lifeEvent.description || 'No description provided.'}</p>
                    </div>
                  ))
              )}
            </div>
          </article>
        </section>
      )}

      {activeTab === 'clan' && (
        <section className="panel split">
          <article>
            <h2>Add Clan Name</h2>
            <form className="grid-form" onSubmit={submitClanName}>
              <label>
                Surname
                <input
                  value={clanForm.surname}
                  onChange={(event) => setClanForm((current) => ({ ...current, surname: event.target.value }))}
                />
              </label>
              <label>
                Clan name
                <input
                  value={clanForm.clanName}
                  onChange={(event) => setClanForm((current) => ({ ...current, clanName: event.target.value }))}
                />
              </label>
              <label>
                Language
                <select
                  value={clanForm.language}
                  onChange={(event) => setClanForm((current) => ({ ...current, language: event.target.value }))}
                >
                  <option value="isiXhosa">isiXhosa</option>
                  <option value="isiZulu">isiZulu</option>
                  <option value="English">English</option>
                </select>
              </label>
              <label className="full-width">
                Description
                <textarea
                  rows={3}
                  value={clanForm.description}
                  onChange={(event) => setClanForm((current) => ({ ...current, description: event.target.value }))}
                />
              </label>
              <label className="full-width">
                Origin story
                <textarea
                  rows={3}
                  value={clanForm.originStory}
                  onChange={(event) => setClanForm((current) => ({ ...current, originStory: event.target.value }))}
                />
              </label>
              <button type="submit" className="btn-primary full-width">
                Publish clan name
              </button>
            </form>
          </article>
          <article>
            <h2>Clan Names by Surname</h2>
            <div className="stack">
              {Object.keys(clanBySurname).length === 0 ? (
                <p className="muted">No clan names yet.</p>
              ) : (
                Object.entries(clanBySurname).map(([surname, entries]) => (
                  <div className="queue-card" key={surname}>
                    <h3>{surname}</h3>
                    {entries.map((entry) => (
                      <p key={entry.id}>
                        {entry.clanName} ({entry.language})
                      </p>
                    ))}
                  </div>
                ))
              )}
            </div>
          </article>
        </section>
      )}

      {activeTab === 'invitations' && (
        <section className="panel split">
          <article>
            <h2>Invite by Email</h2>
            <form className="grid-form" onSubmit={submitInvitation}>
              <label>
                Person
                <select
                  value={inviteForm.personId}
                  onChange={(event) => setInviteForm((current) => ({ ...current, personId: event.target.value }))}
                >
                  <option value="">Select person</option>
                  {people.map((person) => (
                    <option value={person.id} key={person.id}>
                      {fullName(person)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Email
                <input
                  type="email"
                  value={inviteForm.email}
                  onChange={(event) => setInviteForm((current) => ({ ...current, email: event.target.value }))}
                />
              </label>
              <button type="submit" className="btn-primary full-width">
                Send invitation
              </button>
            </form>

            <h3>Cross-Tree Links</h3>
            <form className="grid-form" onSubmit={submitTreeLinkRequest}>
              <label>
                Person
                <select
                  value={treeLinkForm.personId}
                  onChange={(event) => setTreeLinkForm((current) => ({ ...current, personId: event.target.value }))}
                >
                  <option value="">Select person</option>
                  {people.map((person) => (
                    <option value={person.id} key={person.id}>
                      {fullName(person)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Linked tree name
                <input
                  value={treeLinkForm.linkedTreeName}
                  onChange={(event) => setTreeLinkForm((current) => ({ ...current, linkedTreeName: event.target.value }))}
                />
              </label>
              <label>
                Link type
                <select
                  value={treeLinkForm.requestType}
                  onChange={(event) => setTreeLinkForm((current) => ({ ...current, requestType: event.target.value }))}
                >
                  <option value="marriage">Marriage link</option>
                  <option value="maiden_family">Maiden family link</option>
                </select>
              </label>
              <button type="submit" className="btn-primary full-width">
                Add link
              </button>
            </form>
          </article>

          <article>
            <h2>Invitations</h2>
            <div className="stack">
              {invitations.map((invite) => {
                const expired = isExpired(invite.expiresAt)
                const person = peopleById[invite.personId]
                return (
                  <div className="queue-card" key={invite.id}>
                    <h3>{person ? fullName(person) : 'Unknown person'}</h3>
                    <p>{invite.email}</p>
                    <p>
                      Status: {expired && isPendingStatus(invite.status) ? 'expired' : invite.status} | Expires:{' '}
                      {new Date(invite.expiresAt).toLocaleDateString()}
                    </p>
                    {invite.status === 'pending' && !expired && (
                      <button type="button" className="btn-primary" onClick={() => acceptInvitation(invite.id)}>
                        Simulate accept invitation
                      </button>
                    )}
                  </div>
                )
              })}
            </div>

            <h2>Profile Photos</h2>
            <form className="grid-form" onSubmit={submitPhoto}>
              <label>
                Person
                <select
                  value={photoForm.personId}
                  onChange={(event) => setPhotoForm((current) => ({ ...current, personId: event.target.value }))}
                >
                  <option value="">Select person</option>
                  {people.map((person) => (
                    <option value={person.id} key={person.id}>
                      {fullName(person)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Photo URL (jpg, jpeg, png, webp)
                <input
                  placeholder="https://"
                  value={photoForm.sourceUrl}
                  onChange={(event) => setPhotoForm((current) => ({ ...current, sourceUrl: event.target.value }))}
                />
              </label>
              <button type="submit" className="btn-primary full-width">
                Add photo
              </button>
            </form>

            <div className="stack">
              {photos
                .filter((photo) => photo.status === 'approved')
                .slice(-5)
                .map((photo) => (
                  <div className="queue-card" key={photo.id}>
                    <p>
                      Photo {photo.id} for {fullName(peopleById[photo.personId])}
                    </p>
                    <button type="button" className="btn-ghost" onClick={() => removeApprovedPhoto(photo.id)}>
                      Remove photo
                    </button>
                  </div>
                ))}
            </div>
          </article>
        </section>
      )}

      {activeTab === 'settings' && (
        <section className="panel split">
          <article>
            <h2>Birthday Reminder Settings</h2>
            <div className="stack">
              {birthdayReminders.length === 0 ? (
                <p className="muted">No upcoming birthdays in reminder window.</p>
              ) : (
                birthdayReminders.map(({ person, birthday }) => {
                  const age = calculateAge(person.dateOfBirth, '', person.dateOfBirthYearEstimate)
                  return (
                    <div className="queue-card" key={person.id}>
                      <p>
                        {fullName(person)} in {birthday.inDays} days ({birthday.date})
                      </p>
                      <p>
                        {notificationPreferences.showAgeOnBirthday && age !== null
                          ? `Age shown: turning ${age + 1}`
                          : 'Age hidden by preference'}
                      </p>
                    </div>
                  )
                })
              )}
            </div>

            <label>
              Reminder window (days)
              <input
                type="number"
                min="1"
                max="30"
                value={notificationPreferences.remindersWindowDays}
                onChange={(event) =>
                  setNotificationPreferences((current) => ({
                    ...current,
                    remindersWindowDays: Number(event.target.value),
                  }))
                }
              />
            </label>
            <label>
              Send time
              <input
                type="time"
                value={notificationPreferences.sendTime}
                onChange={(event) =>
                  setNotificationPreferences((current) => ({
                    ...current,
                    sendTime: event.target.value,
                  }))
                }
              />
            </label>
            <label>
              Show age in birthday reminders
              <select
                value={notificationPreferences.showAgeOnBirthday ? 'yes' : 'no'}
                onChange={(event) =>
                  setNotificationPreferences((current) => ({
                    ...current,
                    showAgeOnBirthday: event.target.value === 'yes',
                  }))
                }
              >
                <option value="yes">Yes</option>
                <option value="no">No</option>
              </select>
            </label>
          </article>

          <article>
            <h2>Audit Log</h2>
            <div className="stack">
              {auditLog.length === 0 ? (
                <p className="muted">Audit log is empty.</p>
              ) : (
                auditLog
                  .slice()
                  .reverse()
                  .map((entry) => (
                    <div className="queue-card" key={entry.id}>
                      <h3>{entry.action}</h3>
                      <p>{entry.details}</p>
                      <p>
                        By {entry.actorName} at {new Date(entry.occurredAt).toLocaleString()}
                      </p>
                    </div>
                  ))
              )}
            </div>

            <h2>Notification Log</h2>
            <div className="stack">
              {notificationLog.length === 0 ? (
                <p className="muted">No notifications dispatched yet.</p>
              ) : (
                notificationLog
                  .slice()
                  .reverse()
                  .map((entry) => (
                    <div className="queue-card" key={entry.id}>
                      <h3>{entry.summary}</h3>
                      <p>
                        {entry.eventType} via {entry.deliveredChannels.join(', ')}
                      </p>
                      <p>Sent {new Date(entry.sentAt).toLocaleString()}</p>
                    </div>
                  ))
              )}
            </div>

            <h2>Upcoming Sample Notices</h2>
            <div className="queue-card">
              <p>Infant reminder example date: {iso(2)}</p>
              <p>Marriage reminder example date: {iso(14)}</p>
              <p>Funeral notices still require a date and respectful wording.</p>
              <p>Linked trees added: {treeLinkRequests.length}</p>
            </div>
          </article>
        </section>
      )}
      </main>
    </div>
  )
}

export default App
