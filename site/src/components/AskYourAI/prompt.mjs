// The one prompt behind "Ask your AI" on the site, in README.md and in the npm
// and PyPI READMEs. scripts/ask-your-ai.test.mjs keeps the copies the same.
//
// Pasted, it has one sentence per line. In a command it is one line inside double
// quotes in bash, zsh, PowerShell or cmd.exe, so it stays in ASCII, without
// quotes, backticks, $, %, ! or backslashes.
const LINES = [
  'Read this project and tell me where agnt would improve it. Do not install, change or start anything.',
  'agnt is an open source dev tool that shows you the live page in my browser, through a local proxy, plus the build output.',
  'It finds buttons that are covered, panels in the wrong place and sideways scrolling on phones; catches browser, API and build errors with their cause; audits accessibility, speed, security, SEO and design; makes chosen requests fail or crawl to show what the page does; and lets me draw or redesign on the page to show you what I want.',
  'Its README is at https://github.com/standardbeagle/agnt if you can open it. It only sees pages opened through its proxy, and it does not replace a test suite.',
  'First work out how this app starts and which pages matter most.',
  'Then give me the 3 to 5 places agnt would help most, best first.',
  'For each one, name the page and file, say what could go wrong there that reading the code cannot settle, and say which agnt check would settle it.',
  'Keep what you saw in the code apart from what you are guessing.',
  'If agnt would not help this project, say so and stop.',
  'End with how to try it: in a new terminal in this folder I run npx -y @standardbeagle/agnt, open the proxy link it shows, and ask for the first check on your list.',
  'If you run inside an editor, point me to Connect through MCP in the agnt README instead.',
];

export const PASTE = LINES.join('\n');
export const PROMPT = LINES.join(' ');

// One-shot commands, checked on 2026-12-26 against each tool's own docs or --help.
export const TOOLS = [
  {id: 'claude', name: 'Claude Code', command: 'claude -p'},
  {id: 'codex', name: 'Codex', command: 'codex exec'},
  {id: 'opencode', name: 'opencode', command: 'opencode run'},
  {id: 'copilot', name: 'GitHub Copilot CLI', command: 'copilot -p'},
  // agy -p prints nothing once it needs a permission; -i opens a session that can ask.
  {id: 'agy', name: 'Antigravity', command: 'agy -i'},
];

export const commandFor = (tool) => `${tool.command} "${PROMPT}"`;
