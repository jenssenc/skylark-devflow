<div align="center">

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/media/skylark-bilingual-dark.svg">
  <img src=".github/media/skylark-bilingual-light.svg" alt="Skylark DevFlow" width="220">
</picture>

# Skylark DevFlow（云雀研发平台）

**An Agent-Ready Collaborative R&D Workbench for Human Teams and External Coding Agents**

[![Version](https://img.shields.io/badge/Version-v0.2.3-0F766E.svg)](package.json)
[![Node.js](https://img.shields.io/badge/Node.js-%3E%3D24.12-339933.svg)](package.json)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6.svg)](package-lock.json)
[![Fastify](https://img.shields.io/badge/Fastify-5-000000.svg)](server/api.ts)
[![React](https://img.shields.io/badge/React-19-61DAFB.svg)](src/App.tsx)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-17-4169E1.svg)](server/migrations/)
[![MCP](https://img.shields.io/badge/MCP-stdio-7C3AED.svg)](connector/README.md)

[简体中文](README.md) · **English**

[Why Skylark](#why-skylark) · [Live Workflows](#live-workflows) · [Architecture](#architecture) · [Invariants](#engineering-invariants) · [Quick Start](#quick-start) · [Agent Connector](#agent-connector)

</div>

---

<a id="why-skylark"></a>

## Why Skylark DevFlow?

> **Coding agents generate code; Skylark DevFlow governs how human teams and multiple external agents safely, accountably, and verifiably ship software from requirements to production.**

Traditional issue trackers were built solely for manual clicking, while ad-hoc agent scripts lack project-level RBAC, verification gates, release traceability, and human takeover interfaces. **Skylark DevFlow** is a **client- and model-neutral R&D collaboration platform**: PMs, engineers, QA, and authorized external agents (via MCP / CLI / Worker) work side by side on the exact same requirements, subtasks, Kanban/Gantt boards, defects, and release gates. No model API keys are required on the server, and teams can run the complete manual workflow without connecting a single agent.

| Dimension | Traditional Issue Trackers | Ad-Hoc Agent Scripts | **Skylark DevFlow** |
| :--- | :--- | :--- | :--- |
| **Collaboration Model** | Manual status clicks & scattered updates | Isolated chat/CLI loops with no shared board | **Unified Web Workbench + MCP / CLI / Worker dual-mode collaboration** |
| **Client & Model Lock-In** | No native agent execution contract | Coupled to a single model or vendor runtime | **Client- and model-neutral** (Claude Code, Codex, Cursor, or custom adapters) |
| **Authority & Write Safety** | UI-level checks only | Prone to privilege bypass or duplicate writes | **Server-side RBAC, per-actor tool pruning, revision CAS, leases & idempotent receipts** |
| **Verification & Takeover** | Fully manual | Weak QA separation and release gates | **Manual / Hybrid / Autonomous progression; strict QA separation & instant human takeover** |

---

<a id="live-workflows"></a>

## Live R&D Workflows

All screenshots below are captured directly from a running local workspace seeded with the sample project.

### 1. Requirement Board, Test-Date Search & Real `.xlsx` Export

Drag-to-pan Kanban columns, persistent **Board / List / Gantt** views with full-window focus mode, **Test-Date Range Search** (quick presets, custom range, cross-version lookup), and one-click `.xlsx` export with version schedules, expected/actual test dates, work hours, and subtask breakdown sheets.

<p align="center">
  <img src=".github/media/skylark-board-overview.png" alt="Skylark DevFlow Requirement Board, Test Date Filter, and Excel Export" width="100%">
</p>

### 2. End-to-End Requirement Delivery, Gantt, Agent Delegation & Release Gates

<table>
  <tr>
    <td width="50%" valign="top">
      <p><strong>Requirement Detail, Interactive Prototypes & Subtasks</strong></p>
      <p>Rich Markdown with <code>@</code> mentions and <code>#</code> cross-references, HTML prototype & rule tabs, acceptance criteria coverage, and subtask splitting/editing with creator & admin RBAC.</p>
      <img src=".github/media/skylark-req-detail.png" alt="Requirement Detail and Subtasks" width="100%">
    </td>
    <td width="50%" valign="top">
      <p><strong>Requirement Gantt & Test-Date Risk Tracking</strong></p>
      <p>Track expected vs. actual test submissions across single or all versions, highlight overdue or post-release risks, and expand into focus view.</p>
      <img src=".github/media/skylark-gantt.png" alt="Requirement Gantt Timeline" width="100%">
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <p><strong>Fine-Grained Agent Grants & Execution Queue</strong></p>
      <p>Issue per-project agent tokens scoped by capabilities, project knowledge tiers, managed branches, and concurrency caps, with live queue health and manual takeover.</p>
      <img src=".github/media/skylark-agent-auth.png" alt="Agent Authorization and Queue" width="100%">
    </td>
    <td width="50%" valign="top">
      <p><strong>Release Notes, Sign-Offs & Release Gates</strong></p>
      <p>Manage versioned release notes, multi-signer confirmations, pre-release gate checks (acceptance, independent QA, blocking defects, rollback checks), and release simulations.</p>
      <img src=".github/media/skylark-versions.png" alt="Version Management and Release Gates" width="100%">
    </td>
  </tr>
</table>

---

<a id="architecture"></a>

## System Architecture

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/media/skylark-devflow-arch-dark.svg">
    <img src=".github/media/skylark-devflow-arch-light.svg" alt="Skylark DevFlow Architecture" width="100%">
  </picture>
</p>

---

<a id="engineering-invariants"></a>

## Core Engineering Invariants

| Invariant | Enforcement |
| :--- | :--- |
| **Single Business Rule Plane** | Humans, MCP, CLI, and Workers execute against the same server-side validation and RBAC engine. Client UI, model output, and caches never grant privileges. |
| **Strict Separation of Duties** | Planning, delivery, independent QA verification, product acceptance, and production release recording are separated; a deliverer cannot verify their own submission. |
| **Idempotency & Optimistic Concurrency** | Writes carry `operationId` payload fingerprints, entity `revision` CAS checks, and execution lease fencing. On timeout or disconnect, clients query original receipts instead of re-sending with new keys. |
| **Dual-Tier Admin & Scoped Knowledge** | Platform Admin and Project Admin roles are strictly separated. External agents only see permitted project knowledge, skills, and defect media; credentials never enter logs or repositories. |
| **Removable Work-Hours Module** | The work-hours & planning subsystem (`server/wh/`, `src/wh/`) can be toggled per project, disabled globally via `DEVFLOW_WH=off`, or removed entirely without impacting core delivery flows. |

---

<a id="quick-start"></a>

## Quick Start

Prerequisites: **Node.js >= 24.12**, **npm**, and **PostgreSQL 17** (macOS or Linux; set `DEVFLOW_PG_BIN` if PG binaries are outside `PATH`).

```bash
git clone https://github.com/jenssenc/skylark-devflow.git
cd skylark-devflow
npm ci
npm run dev
```

- **Workspace**: http://127.0.0.1:5196/ (API on `127.0.0.1:5197`, loopback only; automatically boots a private local PostgreSQL Unix-socket cluster under `.devflow/db17`)
- **Static Design Book (102 Screens)**: http://127.0.0.1:5196/design/index.html#board&mode=both
- **Multi-Account Team Mode**: `npm run team` (http://127.0.0.1:5200/, isolated `devflow_team` database, passwordless demo disabled; initial role credentials written locally to `.devflow/团队账号.md`)
- **Production Build & Start**: `npm run build && NODE_ENV=production npm start` (see [.env.example](.env.example) for `DEVFLOW_DATABASE_URL`, `DEVFLOW_ORIGIN`, `DEVFLOW_BASE_PATH`, and initial admin bootstrap variables)

---

<a id="agent-connector"></a>

## Connecting External Agents

Issue a per-project token under **Agent Authorization**, then connect via MCP stdio, CLI, or Worker:

```bash
# Inspect tools pruned for the current token & project
node connector/cli.ts tools

# Read scoped project context / listen to inbox updates
node connector/cli.ts get_project_context
node connector/cli.ts listen

# Run continuous or single-shot worker with a vetted local adapter
node connector/worker.ts --once
```

Full connector contract, MCP stdio configuration, sandbox vs. trusted adapter modes, and verification rules are documented in [connector/README.md](connector/README.md).

---

## Verification & Governance

- `npm run check` — Full TypeScript type-check (`tsc --noEmit`)
- `npm run build && npm run test:sites` — Production client build & static asset hosting check
- `npm run test:unit` — Isolated PostgreSQL integration, RBAC, export, work-hours & connector contract tests
- `npm run test:all` — Docs validation, type-check, 102-screen design verification, unit & Playwright E2E regression
- Governance & documentation index: [AGENTS.md](AGENTS.md#product-governance) · [docs/文档导航.md](docs/文档导航.md) · [vendor/zelo/LICENSE](vendor/zelo/LICENSE)
