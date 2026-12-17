# Hibiki — instructions for agents and contributors

Read README.md, docs/continuation.md, and the relevant open GitHub Issues before making changes. Treat the repository and issue tracker as the canonical project context, not the current chat history or an old assistant summary. Verify current files, issue state and deployment before assuming any milestone is complete.

## Product rules
- Before authoring a lesson, read docs/teaching-protocol.md for the flexible editorial and audio-quality checklist.
- ChatGPT authors original, useful Japanese learning content in conversation; Hibiki renders the provided script faithfully and provides a private library. Do not add server-side LLM authoring, prompt pipelines, or rigid teaching algorithms.
- Author complete monolingual speech utterances. Use the three selected voices in the teaching protocol; no further TTS experiments unless the owner requests them. Keep explicit pedagogical pauses independent of provider limitations.
- Keep Japanese natural and appropriate to the owner's level. Spoken Russian translation, repetition, pace, and pauses are deliberate script utterances, not auto-reading transcript metadata. Length follows the learning goal; the first 66-second pilot was only a technical test.
- Mobile-first, audio-first simplicity. Use #2 as the UX feedback inbox. Keep raw ideas there; extract separate actionable issues when appropriate.
- Preserve stable episode IDs and the last playable revision; an unsuccessful generation must not replace working audio.

## UI consistency
- Treat every UI change as a whole-interface consistency task, not a spot fix: inventory comparable controls and states across the app, apply shared rules to all affected cases, and verify the complete set on desktop and touch layouts. Report any exceptions or unverified cases.
- Mobile-first, audio-first: reuse existing controls, colors, typography, spacing and dialogs rather than introducing one-off variants.
- Use the accent-filled button for a screen or dialog's main action, neutral buttons for secondary actions, and red only for destructive actions. Keep icon, menu and player controls visually consistent within their own roles.
- Standard buttons and menu rows have at least 44 px touch targets; compact them to at least 36 px only for fine, hover-capable pointers. Preserve larger targets where useful, visible keyboard focus, readable contrast and accessible names for icon-only controls.
- Use compact, consistent spacing; allow long text and controls to wrap without horizontal overflow. Keep mobile input text at least 16 px to avoid iOS zoom.
- Dialogs must keep keyboard focus usable, support Escape, and confirm before discarding unsaved input. Surface progress, disabled states and errors clearly without duplicate status text. Verify on narrow screens, desktop and, when available, iPhone.

## Engineering and safety
- Neon Postgres + private Neon Object Storage; Vercel web/API/MCP; Azure Speech is the verified Preview TTS adapter. No migration or changes to the old Japanese Shadowing Generator.
- Production is a protected empty placeholder, and must remain unconnected to working data/credentials until the owner explicitly approves promotion. Use Preview/development only; no new paid services, exposure, credential changes, or weakening auth without owner approval.
- Ordinary episode rendering uses authenticated MCP in DEV/Preview; the user's request for audio is sufficient authorization. No per-render grant or extra confirmation. No automatic provider retry or concurrent use of the Azure resource during a render.
- Keep the public MCP alias isolated from the protected web app; never deploy the combined repo root to the public alias. Local Neon MCP is project-scoped, not branch-scoped: explicitly verify and target the development branch and database hibiki for every query; do not call credential tools or rely on client tool allowlists.
- The authenticated Neon CLI profile has account-level permissions and is not a Production access barrier. For every CLI or MCP database operation explicitly specify project `steep-hat-81587037`, DEV branch `br-flat-hat-bgr0jn4f`, and database `hibiki`; verify the target and use the read-only role for inspection. Separate owner approval is required for migrations; never access Production.
- Never request or print raw credentials, embedded secret URLs, or tokens in chat, code, Git, tests, logs, screenshots, or handoff notes. Store secrets directly in the authorized provider settings; do not assume sensitive Vercel secrets can be retrieved.
- Develop the UI with `npm run dev` (offline, read-only MOCK), `npm run dev:local` (offline local PostgreSQL/audio, optional real Azure Speech), and `npm run dev:real` (DEV Neon database/object storage and real Azure Speech); run `npm test`. LOCAL never loads Neon/Vercel configuration. CLOUD is unauthenticated and writable only against the verified DEV target; fail closed on ambiguous or Production configuration. All development modes share HTTPS/Host/Origin/fetch-site/iframe protections, and the LOCAL/CLOUD render queue serializes Azure use. Automated tests must use simulated TTS exclusively. Keep credentials in ignored environment files and never print them. See README for launch, JSON import, trusted-LAN risks, and the separate DEV transfer procedure. Prefer small scoped changes, test at least the relevant behavior, and keep code in Git.
- Do not claim successful MCP/OAuth, iPhone behavior, production readiness, a deployed change, or an accepted lesson unless actually verified. Keep unresolved items open, with evidence and limitations.

## Continuity
For every meaningful implementation milestone or owner decision, update docs/continuation.md and the relevant issue before considering the milestone complete. Keep the handoff short: current state, verified results, active Preview link, decisions, open blockers, next action, and source links. Update technical detail in docs/bootstrap.md only when infrastructure changes. New chats should start by reading these files and issues, not rebuilding the project. Do not wait for the context window to run out; checkpoint at normal milestones. Do not include secrets.
