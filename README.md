# Multi-Agent AI Team Kanban Platform

A desktop-first, local-first multi-agent work platform where a user connects existing AI accounts and local models, then coordinates them through a guarded Kanban board.

## Current implementation

This repository contains the first v1 implementation slice:

- React + Vite desktop UI prepared for Tauri
- Node runtime over loopback HTTP/WebSocket
- Shared contracts for tasks, providers, runs, approvals, reviews, and audit events
- SQLite persistence through `sql.js` with Drizzle schema definitions
- Deterministic guardrail policy for file, shell, git, and decision proposals
- Provider adapters for OpenAI Codex, Claude Code, Gemini CLI, and Ollama
- Manager planning, dependency gating, review flow, approval queue, and audit log APIs

## Commands

```bash
npm install
npm run dev
npm test
npm run typecheck
npm run build
```

The runtime listens on `127.0.0.1:41417` by default. The desktop UI dev server listens on the Vite-selected local port, usually `5173`.
