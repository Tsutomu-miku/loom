<p align="center">
  <img src="web/public/brand/loom-mark.svg" alt="Loom Logo" width="72" height="72" />
</p>

<h1 align="center">Loom</h1>

<p align="center">
  <strong>A Single-Center, Multi-Daemon Plugin Workbench &amp; Capability Control Plane for Humans and AI Agents</strong><br />
  Keep your brain &amp; private data at home on your own NAS / Homelab, and weave every machine, tool, and AI agent into one unified console.
</p>

<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="ARCHITECTURE.md">Architecture</a> ·
  <a href="docs/README.md">Design RFCs</a> ·
  <a href="https://github.com/Tsutomu-miku/loom-plugins">Official Plugins</a> ·
  <a href="CONTRIBUTING.md">Contributing</a>
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-24.x-339933?logo=node.js&logoColor=white" alt="Node.js 24" />
  <img src="https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/MCP-Compatible-111827" alt="MCP Compatible" />
  <img src="https://img.shields.io/badge/Architecture-Single%20Center%20%2B%20Multi--Daemon-4F46E5" alt="Single Center + Multi-Daemon" />
  <img src="https://img.shields.io/badge/License-MIT-blue" alt="MIT License" />
</p>

---

## What is Loom?

**Loom** is a self-hosted **microkernel plugin workbench and capability control plane** designed for personal servers, homelabs, NAS setups, and multi-device AI workflows.

Instead of scattering scripts across SSH sessions, hardcoding monolith dashboards, or handing raw shell/Docker access to AI agents, Loom gives you:

- **One private center (`Loom Server`)** that owns all persistent state, audit logs, memory, credentials, and approvals;
- **Lightweight outbound daemons (`loom node`)** on any cloud VPS, laptop, or edge box — merged seamlessly into one sidebar and one MCP catalog;
- **Zero-friction GitHub URL plugin installation**, turning scripts, microservices, and full web apps into uniform human + AI capabilities.

---

## Key Capabilities

- **Single Brain, Multi-Daemon**: Run one center on your trusted home NAS or server. Attach remote hosts via outbound WebSocket (`loom node`) with zero inbound ports needed on remote devices. Manage plugins on any online daemon directly from `/plugins`, and browse all local + remote plugins in a single unified sidebar with compact device badges.
- **Microkernel with Six Built-In Buses**: The core stays minimal and exposes six clean extension buses to plugins — `actions`, `routes / ui slots`, encrypted `kv`, `events`, `engines`, `channels`, and `summaries` — all flattened transparently across attached daemons.
- **Human & AI Agent First-Class Parity**: Every declared Action Schema simultaneously powers:
  - Auto-generated **Web Console** forms, live SSE log streaming, dry-run previews, and approval queues;
  - Two-stage discovery **MCP Server** (`catalog_list` → `describe_action` → `invoke_action`) via `@modelcontextprotocol/sdk`;
  - Equivalent **CLI** (`loom` / `nas-hub`) with `--json` output.
- **Defense-in-Depth Security**: `AES-256-GCM` encrypted plugin KV, automatic secret redaction across logs/snapshots/MCP responses, risk-tiered actions (`read` / `write` / `confirm`), concurrency locks, and zero-token-leak remote MCP bridging (`hub.mcp_http`).
- **One-Click Plugin Ecosystem**: Install ready-to-use plugins by pasting a GitHub repository URL — including [`Tsutomu-miku/loom-plugins`](https://github.com/Tsutomu-miku/loom-plugins) (`nas-dashboard`, `docker-manager`, `connectors`, `channels`, `notification-center`, `ai-engines`, `memory`, `loom-bot`, `subscriptions`) and [`Tsutomu-miku/dsh-task-board`](https://github.com/Tsutomu-miku/dsh-task-board).

---

## Architecture Overview

```mermaid
flowchart TB
  subgraph Clients["Clients (Human + AI Agents)"]
    Web["Web Console\n(Unified Sidebar / Schema Forms / Plugin Orchestration / Approvals)"]
    CLI["Loom CLI"]
    Agent["AI Agents\n(Codex / Claude / DSH / Multica)"]
  end

  subgraph Center["Single Center · Loom Server (NAS / Homelab)"]
    API["HTTP API / SSE / Auth"]
    MCP["MCP Server (stdio two-stage discovery)"]
    Kernel["Microkernel\nActions · Routes/UI · KV · Events · Engines · Channels · Summaries"]
    Nodes["NodeRegistry (WSS Tunnel)\nTransparent Action / HTTP / Plugin / Engine / Summary Routing"]
    DB[("SQLite WAL + AES-256-GCM KV")]
  end

  subgraph Daemons["Remote Thin Daemons · loom node"]
    VPS["Cloud VPS Daemon"]
    Edge["Laptop / Edge Daemon"]
  end

  Web --> API
  CLI --> API
  Agent -->|MCP| MCP --> API
  API --> Kernel
  API --> Nodes
  Kernel --> DB
  Nodes <==>|Outbound WSS| VPS
  Nodes <==>|Outbound WSS| Edge
```

See **[ARCHITECTURE.md](ARCHITECTURE.md)** for full details on the microkernel buses, multi-daemon WSS protocol, and security boundaries.

---

## Quick Start

### Prerequisites

- **Node.js 24** (`node:sqlite`)
- **pnpm 10+**
- **Git**

### 1. Install & Build

```bash
git clone https://github.com/Tsutomu-miku/loom.git
cd loom
pnpm install --frozen-lockfile
pnpm build
```

### 2. Start the Control Plane

```bash
export LOOM_ADMIN_TOKEN="$(node -p 'require("node:crypto").randomBytes(32).toString("hex")')"
echo "Admin Token: $LOOM_ADMIN_TOKEN"

pnpm start
```

Open **`http://127.0.0.1:3080`** and sign in with `LOOM_ADMIN_TOKEN`. Use `LOOM_MOCK=1 pnpm start` for offline mock mode.

### 3. Install Plugins from GitHub

Open **Plugins** (`/plugins`) in the Web Console, click **+ Add Plugin**, and paste:
- `https://github.com/Tsutomu-miku/loom-plugins`
- `https://github.com/Tsutomu-miku/dsh-task-board`

Select the plugins you need — they hot-load immediately into the sidebar and capability catalog.

### 4. Connect an MCP Client

Configure an agent identity in `LOOM_AGENTS` and point any MCP-compatible client to:

```json
{
  "mcpServers": {
    "loom": {
      "command": "node",
      "args": ["/path/to/loom/control-plane/dist/cli.js", "mcp"],
      "env": {
        "LOOM_API_URL": "http://127.0.0.1:3080",
        "LOOM_TOKEN": "<YOUR_AGENT_TOKEN>"
      }
    }
  }
}
```

### 5. Attach Remote Devices (`loom node`)

Create a device under **Devices** (`/nodes`) to mint a `loom_node_*` token, save it with mode `0600`, and run on the remote machine:

```bash
node control-plane/dist/cli.js node \
  --hub https://your-loom-gateway.example \
  --token-file ./loom-node.token
```

---

## Development & Verification

```bash
pnpm typecheck
pnpm lint
pnpm test
```

## License

Released under the **[MIT License](LICENSE)**.
