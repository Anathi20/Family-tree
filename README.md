# Ubani Ka Bani - Family Tree

Ubani Ka Bani is a private, invitation-based family tree MVP built with React + Vite.

This version currently focuses on a single-owner flow for one family tree line with:
- unlimited generation traversal in tree navigation
- direct publishing by the owner (no admin workflow yet)
- clan names management
- life events proposals and publishing
- invitation handling with expiry logic
- profile photo management
- birthday reminder preview rules
- audit logging for major actions

## Current MVP Coverage

The UI implements the following core concepts in local state:
- One family tree with surname root and timezone defaults (Africa/Johannesburg)
- Entity-oriented state for:
	- User
	- FamilyTree
	- Person
	- Relationship
	- Invitation
	- Photo
	- ClanName
	- LifeEvent
	- NotificationPreference
	- NotificationLog
	- TreeLinkRequest
	- AuditLog
- Owner-driven direct publishing flow for:
	- new people
	- life events
	- clan names
	- photo uploads
	- cross-tree links
- Relationship support including:
	- parent-child
	- spouse links
	- maiden/cross-tree links (via tree link requests)
	- biological/adoptive/step labels on parent links
- Person profile behavior:
	- living/deceased status
	- auto age calculation
	- estimated birth year support
- Interactive tree view:
	- full / ancestors / descendants modes
	- zoom control
	- branch expand/collapse
	- click to recenter
	- spouse display at the same level
	- approved photo or initials fallback
- Invitation flow:
	- create invitation by email
	- default 14-day expiry
	- simulate acceptance
- Notification preview:
	- birthday reminder window
	- age visibility preference
	- deceased members excluded

## Run

- npm run dev
- npm run build
- npm run preview
- npm run server

## GitHub And Vercel Deployment

This project is now structured for GitHub source control and a Vercel-hosted frontend.

Important deployment note:
- The backend now uses MongoDB Atlas through Mongoose instead of a local SQLite file.
- That makes it suitable for a hosted backend on Render, Railway, Fly, a VPS, or similar.
- Keep the frontend on Vercel and point it at the hosted API through `VITE_API_URL`.

Recommended setup:
1. Initialize git in this folder, create a GitHub repo, and push the code.
2. Create a MongoDB Atlas cluster and copy the connection string.
3. Deploy the backend separately to a persistent host and set `MONGODB_URI`.
4. Set `VITE_API_URL` in Vercel to the deployed backend API base, for example `https://your-backend.example.com/api`.
5. Import the GitHub repo into Vercel and deploy the frontend.

Environment variables:
- Frontend: `VITE_API_URL`
- Backend: `MONGODB_URI`, `MONGODB_DB_NAME`, `ALLOWED_ORIGINS`, `PORT`

Local development:
- Frontend: `npm run dev`
- Backend: `npm run server`
- Build check: `npm run build`

## Project Structure

- src/App.jsx: main product logic and state-driven workflows
- src/App.css: module UI layout and responsive styles
- src/index.css: global typography and background styling

## Important Note

This is a front-end MVP prototype using in-memory state.

For production, add:
- backend API and database
- secure authentication and invitation token validation
- email/SMS providers
- image storage and moderation services
- permission enforcement server-side (including future admin/member roles)
- persistent audit and notification pipelines

## Authentication migration
Google sign-in is disabled. Existing username/password accounts are unchanged. Existing Google-only accounts retain their database records, but require a verified account-recovery/migration process before their users can sign in again. Do not overwrite or delete their records.

## Tree data v2 and sessions
Each account now stores a map of records keyed by tree ID. Legacy unscoped records are preserved together in the last active tree (or a recovered tree when no tree exists); the prior schema cannot identify which tree each record originally belonged to. Make a MongoDB backup before deployment. Login upgrades existing local SHA-256 password hashes to salted scrypt after password verification. New sessions expire after seven days, and a new sign-in rotates the single active session. Existing sessions must sign in again. Saves use an optimistic revision check; frontend and backend must be deployed together. Cross-account tree sharing is not yet implemented.
