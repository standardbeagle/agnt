---
sidebar_position: 2
description: Install agnt, run it in your project, open your app through the proxy, and run your first live-page check.
---

# Getting Started

agnt wraps your AI coding tools, and gives them an augmented view of the browser and your build output. This guide gets you from install to your first check on a live page.

import {PastePrompt, InstallPrompt, RunPrompt} from '@site/src/components/AskYourAI';

## 1. Ask the AI you already have open

Paste this into your AI coding tool, in the project you're working on:

<PastePrompt />

It follows [review.md](https://github.com/standardbeagle/agnt/blob/main/review.md), which tells it to read your code and change nothing. If you like the answer, have it set agnt up from [install.md](https://github.com/standardbeagle/agnt/blob/main/install.md):

<InstallPrompt />

## 2. Or ask from a terminal

The same question as one command, in your project directory:

<RunPrompt />

## 3. Start it yourself

In your project directory:

```bash
npx @standardbeagle/agnt
```

In a terminal, a bare `agnt` looks for AI coding tools on your PATH in this order: Claude Code, Codex, opencode, Cursor Agent, Copilot CLI, Aider, then others. It starts the first one it finds under `agnt run` and names the rest. When agnt recognises your project it writes a starter `.agnt.kdl`, then starts your dev server and the proxy. Open your app through the proxy URL, and your AI can inspect the page you are looking at.

To start a specific tool, name it:

```bash
agnt run claude
```

The rest of this page installs agnt permanently and wires it up by hand.

## Prerequisites

- An MCP-compatible AI assistant (Claude Code, Cursor, etc.)
- **Go 1.26** or later (only if building from source)

## Installation

### Binary (Recommended)

Install the `agnt` binary with your preferred package manager:

```bash
# npm
npm install -g @standardbeagle/agnt

# pip
pip install agnt

# Go
go install github.com/standardbeagle/agnt/cmd/agnt@latest
```

Then register it as an MCP server with your AI coding tool. For Claude Code:

```bash
claude mcp add agnt -s user -- agnt mcp
```

### Claude Code Plugin

To install the agnt plugin (skills + slash commands) from the marketplace:

```bash
/plugin marketplace add standardbeagle/standardbeagle-tools
/plugin install agnt@standardbeagle-tools
```

### One-Shot Skills Install

`agnt skills` installs the agnt skills and registers the MCP server in one step:

```bash
agnt skills
```

### From Source

```bash
git clone https://github.com/standardbeagle/agnt.git
cd agnt
make install-local   # installs to ~/.local/bin
```

### Verify Installation

```bash
agnt --version
# agnt v0.16.0   (your installed version)
```

## Configuration

### Claude Code CLI

```bash
# Register as MCP server
claude mcp add agnt -s user -- agnt mcp
```

### Manual Configuration

To share the setup with your team, put it in a `.mcp.json` at the root of the project instead. Claude Code asks you to approve it the first time:

```json
{
  "mcpServers": {
    "agnt": {
      "command": "agnt",
      "args": ["mcp"]
    }
  }
}
```

### Other MCP Clients

agnt communicates over stdio. Configure your MCP client to spawn `agnt mcp` and communicate over stdin/stdout.

### Project Configuration (.agnt.kdl)

Create a `.agnt.kdl` file in your project root to auto-start scripts and proxies:

```kdl
// Scripts to run automatically
scripts {
    dev {
        run "npm run dev"
        autostart true
    }
}

// Reverse proxies for browser debugging
proxies {
    frontend {
        target "http://localhost:3000"
        autostart true
    }
}

// Browser notifications when AI responds
hooks {
    on-response {
        toast true
        indicator true
    }
}

// Toast notification settings
toast {
    duration 4000
    position "bottom-right"
    max-visible 3
}
```

Run `/agnt:setup-project` in Claude Code to interactively generate this configuration.

**Script Options:**
- `run` - Shell command (e.g., `"npm run dev"`)
- `command` / `args` - Command with arguments
- `autostart` - Start automatically (`true`/`false`)
- `env` - Environment variables block
- `cwd` - Working directory
- `url-matchers` - Patterns for URL auto-detection

**Proxy Options:**
- `target` - Full target URL
- `port` / `host` - Shorthand for localhost proxies
- `script` - Link to a script for URL auto-detection
- `autostart` - Start automatically
- `max-log-size` - Max log entries (default: 1000)

**Common Framework URL Matchers:**
| Framework | url-matchers Pattern |
|-----------|---------------------|
| Next.js / Vite | `"(Local\|Network):\\s*{url}"` |
| Wails | `"DevServer URL:\\s*{url}"` |
| Astro | `"Local\\s+{url}"` |
| Jekyll | `"Server address:\\s*{url}"` |
| Hugo | `"Web Server.*available at {url}"` |

## Quick Start

Once configured, your AI assistant has access to all agnt tools. Here's a typical workflow:

### 1. Detect Your Project

```json
detect {path: "."}
```

Returns your project type, package manager, and available scripts:

```json
{
  "type": "node",
  "package_manager": "pnpm",
  "name": "my-app",
  "scripts": ["dev", "build", "test", "lint", "typecheck"]
}
```

### 2. Start Your Dev Server

```json
run {script_name: "dev"}
```

Starts the dev server in the background. The AI can now:

- Check status: `proc {action: "status", process_id: "dev"}`
- View output: `proc {action: "output", process_id: "dev", tail: 50}`
- Stop it: `proc {action: "stop", process_id: "dev"}`

### 3. Put the Proxy in Front of Your App

```json
proxy {action: "start", id: "app", target_url: "http://localhost:3000"}
```

The proxy auto-assigns a stable port based on the target URL (check `listen_addr` in response). The proxy:

- Logs all HTTP requests and responses
- Captures frontend JavaScript errors
- Collects performance metrics
- Injects the `window.__devtool` API with 50+ diagnostic primitives
- Shows a floating indicator, so you can message your AI from the page

### 4. Debug Frontend Issues

Query captured data:

```json
// View recent HTTP traffic
proxylog {proxy_id: "app", types: ["http"], limit: 20}

// Check for JavaScript errors
proxylog {proxy_id: "app", types: ["error"]}

// See page load performance
proxylog {proxy_id: "app", types: ["performance"]}
```

Run a named check on the live page. Layout diagnostics returns every layout bug with its cause and fix (containing-block traps, ineffective z-index, click interception, clipped descendants, content spill):

```json
proxy {action: "exec", id: "app", code: "window.__devtool.diagnoseLayoutIssues()"}
```

After the fix, run the same call again and expect zero findings. That re-check is the loop every [demo](/demos) shows; [What agnt catches](/scenarios) lists the checks and what each one finds.

Other browser commands:

```json
// Take a screenshot
proxy {action: "exec", id: "app", code: "window.__devtool.screenshot('debug')"}

// Inspect an element
proxy {action: "exec", id: "app", code: "window.__devtool.inspect('#problem-button')"}

// Run accessibility audit
proxy {action: "exec", id: "app", code: "window.__devtool.auditAccessibility()"}

// Check text fragility
proxy {action: "exec", id: "app", code: "window.__devtool.checkTextFragility()"}

// Check responsive risks
proxy {action: "exec", id: "app", code: "window.__devtool.checkResponsiveRisk()"}
```

## Example Session

Here's a complete debugging session:

```
User: "My app has a layout bug on the dashboard page"

AI: Let me help debug that. First, I'll check your project setup.

[detect {path: "."}]
→ Node.js project with pnpm, scripts: dev, build, test

AI: I'll start the dev server and set up debugging.

[run {script_name: "dev"}]
→ Dev server started on port 3000

[proxy {action: "start", id: "app", target_url: "http://localhost:3000"}]
→ Proxy running on port 45849

AI: Please open http://localhost:45849/dashboard in your browser.
    Once loaded, I'll analyze the layout.

[User navigates to the page]

[proxy {action: "exec", id: "app", code: "window.__devtool.diagnoseLayoutIssues()"}]
→ 2 findings: containing-block-trap on .modal (cause: .header transform),
  content-spill on .stats (covers .feed)

[proxy {action: "exec", id: "app", code: "window.__devtool.checkTextFragility()"}]
→ Found text with long words that may overflow on mobile

AI: I found layout issues. Let me check responsive risks.

[proxy {action: "exec", id: "app", code: "window.__devtool.checkResponsiveRisk()"}]
→ 3 elements have fixed widths that break on mobile

AI: The dashboard has several issues:
    1. Text with long words needs word-break
    2. Fixed-width elements need max-width: 100%
    3. Some touch targets are too small

    Should I fix these issues?
```

## Using the Floating Indicator

When you browse through the proxy, you'll see a floating bug icon. Click it to:

- **Send messages** directly to your AI
- **Take screenshots** of selected areas
- **Run audits** from a dropdown menu
- **Open sketch mode** for wireframing

## Next Steps

- See [What agnt catches](/scenarios): the defects agnt finds, and how each fix is verified
- Watch the [demos](/demos)

- Learn about [Project Detection](/features/project-detection)
- Master [Process Management](/features/process-management)
- Explore the [Reverse Proxy](/features/reverse-proxy)
- Deep dive into [Frontend Diagnostics](/features/frontend-diagnostics)
- Check [Layout Robustness](/api/frontend/layout-robustness) audits
