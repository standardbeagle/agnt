// The prompts behind "Ask your AI" on the site, in README.md and in the npm and
// PyPI READMEs. They stay short: the instructions are in review.md and install.md
// at the root of the repo, so they can improve without a new release.
//
// A command puts the prompt inside double quotes in bash, zsh, PowerShell or
// cmd.exe, so it stays in ASCII, without quotes, backticks, $, %, ! or backslashes.
const DOCS = 'https://raw.githubusercontent.com/standardbeagle/agnt/main';

export const REVIEW = `Read ${DOCS}/review.md and tell me where agnt would improve this project.`;
export const INSTALL = `Read ${DOCS}/install.md and set up agnt in this project.`;

// One-shot commands, checked on 2026-12-26 against each tool's own docs or --help.
// A one-shot run cannot ask before it opens a link, so Claude Code and Copilot
// get permission for that and nothing else.
export const TOOLS = [
  {id: 'claude', name: 'Claude Code', command: 'claude -p', run: 'claude --allowedTools WebFetch -p'},
  {id: 'codex', name: 'Codex', command: 'codex exec'},
  {id: 'opencode', name: 'opencode', command: 'opencode run'},
  {id: 'copilot', name: 'GitHub Copilot CLI', command: 'copilot -p', run: 'copilot --allow-url=raw.githubusercontent.com -p'},
  // agy -p prints nothing once it needs a permission; -i opens a session that can ask.
  {id: 'agy', name: 'Antigravity', command: 'agy -i'},
];

export const commandFor = (tool) => `${tool.run ?? tool.command} "${REVIEW}"`;
