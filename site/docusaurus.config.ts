import {themes as prismThemes} from 'prism-react-renderer';
import type {Config} from '@docusaurus/types';
import type * as Preset from '@docusaurus/preset-classic';

// Single source of truth for the description shown in search results and in
// Slack/Discord/X link unfurls.
const SITE_DESCRIPTION =
  'agnt is an MCP server that shows your AI coding assistant the live browser: screenshots, DOM and layout inspection, live error capture, quality audits, sketch and design mode, and guided walkthroughs.';

const config: Config = {
  title: 'agnt',
  tagline: 'agnt wraps your AI coding tools, and gives them a supercharged view of your live browser and build output.',
  favicon: 'img/favicon.ico',

  future: {
    v4: true,
  },

  // GitHub Pages configuration
  url: 'https://dev.standardbeagle.com',
  baseUrl: '/agnt/',

  // GitHub repository info
  organizationName: 'standardbeagle',
  projectName: 'agnt',
  trailingSlash: false,
  deploymentBranch: 'gh-pages',

  onBrokenLinks: 'throw',
  markdown: {
    hooks: {
      onBrokenMarkdownLinks: 'warn',
    },
  },

  scripts: [
    {
      src: 'https://static.cloudflareinsights.com/beacon.min.js',
      type: 'module',
      'data-cf-beacon': '{"token": "e77d64f1f6f24ed9b18d06d0320e7d1a"}',
    },
  ],

  headTags: [
    {tagName: 'link', attributes: {rel: 'icon', type: 'image/svg+xml', href: '/agnt/img/favicon.svg'}},
    {tagName: 'link', attributes: {rel: 'apple-touch-icon', href: '/agnt/img/apple-touch-icon.png'}},
    {
      tagName: 'script',
      attributes: {type: 'application/ld+json'},
      innerHTML: JSON.stringify({
        '@context': 'https://schema.org',
        '@type': 'SoftwareApplication',
        name: 'agnt',
        applicationCategory: 'DeveloperApplication',
        operatingSystem: 'Linux, macOS, Windows',
        description: SITE_DESCRIPTION,
        url: 'https://dev.standardbeagle.com/agnt/',
        offers: {
          '@type': 'Offer',
          price: '0',
          priceCurrency: 'USD',
        },
        sourceOrganization: {
          '@type': 'Organization',
          name: 'Standard Beagle',
          url: 'https://github.com/standardbeagle',
        },
      }),
    },
  ],

  i18n: {
    defaultLocale: 'en',
    locales: ['en'],
  },

  presets: [
    [
      'classic',
      {
        docs: {
          sidebarPath: './sidebars.ts',
          routeBasePath: '/',
          editUrl: 'https://github.com/standardbeagle/agnt/tree/main/site/',
        },
        blog: false,
        theme: {
          customCss: './src/css/custom.css',
        },
      } satisfies Preset.Options,
    ],
  ],

  themeConfig: {
    // Site-wide social card, for pages that are not docs. Every doc gets its own
    // card at img/social/<doc id>.png (src/theme/DocItem/Metadata); a doc's
    // front-matter `image:` overrides both. Docusaurus expands these to absolute
    // og:image + twitter:image URLs. Regenerate on a fleet runner with:
    // npm run social-cards (source: scripts/social-cards.mjs).
    image: 'img/agnt-social-card.png',
    metadata: [
      // Google-only removal (2026-09-25): the whole dev host is disowned from
      // Google — frozen since 2026-08-18 and dragging the parent domain.
      // Bingbot ignores the googlebot name and indexes normally.
      {name: 'googlebot', content: 'noindex, follow'},
      {name: 'keywords', content: 'MCP server, browser debugging, AI coding assistant, Claude Code, Codex, Cursor, frontend debugging, error tracking, DOM inspection, screenshots'},
      // Site-level tags only. og:title / og:description / og:url / og:image are
      // emitted per page by the theme (from the page title + front-matter
      // `description` + themeConfig.image) — do not duplicate them here or every
      // subpage unfurls with the homepage's copy.
      // NOTE: no hardcoded absolute og:image here on purpose. themeConfig.image
      // is a RELATIVE path that Docusaurus expands against `url` above, so a
      // domain change (e.g. github.io → dev.standardbeagle.com) propagates on
      // its own instead of needing this line edited in lockstep.
      {property: 'og:type', content: 'website'},
      {property: 'og:site_name', content: 'agnt'},
      {property: 'og:image:width', content: '1200'},
      {property: 'og:image:height', content: '630'},
      {property: 'og:image:type', content: 'image/png'},
      // Docs replace this with their own page title (src/theme/DocItem/Metadata).
      {property: 'og:image:alt', content: 'agnt: your AI coding assistant sees the live browser'},
      {name: 'twitter:image:alt', content: 'agnt: your AI coding assistant sees the live browser'},
      {name: 'twitter:card', content: 'summary_large_image'},
    ],
    colorMode: {
      defaultMode: 'dark',
      respectPrefersColorScheme: true,
    },
    navbar: {
      title: 'agnt',
      logo: {alt: '', src: 'img/logo.svg', width: 26, height: 26},
      items: [
        {
          type: 'docSidebar',
          sidebarId: 'docsSidebar',
          position: 'left',
          label: 'Documentation',
        },
        {
          type: 'docSidebar',
          sidebarId: 'apiSidebar',
          position: 'left',
          label: 'API Reference',
        },
        {
          type: 'docSidebar',
          sidebarId: 'useCasesSidebar',
          position: 'left',
          label: 'Guides & Use Cases',
        },
        {to: '/live-demos', label: 'Live demos', position: 'left'},
        {
          href: 'https://github.com/standardbeagle/agnt',
          label: 'GitHub',
          position: 'right',
        },
      ],
    },
    footer: {
      style: 'dark',
      links: [
        {
          title: 'Documentation',
          items: [
            {
              label: 'Getting Started',
              to: '/getting-started',
            },
            {
              label: 'API Reference',
              to: '/api/detect',
            },
            {
              label: 'Use Cases',
              to: '/use-cases/debugging-web-apps',
            },
            {
              label: 'Compare tools',
              to: '/compare',
            },
          ],
        },
        {
          title: 'Features',
          items: [
            {
              label: 'Project Detection',
              to: '/features/project-detection',
            },
            {
              label: 'Process Management',
              to: '/features/process-management',
            },
            {
              label: 'Reverse Proxy',
              to: '/features/reverse-proxy',
            },
          ],
        },
        {
          title: 'Guides',
          items: [
            {
              label: 'What is MCP?',
              to: '/guides/ecosystem/what-is-mcp',
            },
            {
              label: 'agnt with Claude Code',
              to: '/guides/ai-tools/claude-code',
            },
            {
              label: 'agnt with Next.js',
              to: '/guides/frameworks/next-js',
            },
            {
              label: 'Debug Browser Errors with AI',
              to: '/guides/debug-browser-errors-ai',
            },
          ],
        },
        {
          title: 'More',
          items: [
            {
              label: 'GitHub',
              href: 'https://github.com/standardbeagle/agnt',
            },
            {
              label: 'MCP Protocol',
              href: 'https://modelcontextprotocol.io',
            },
          ],
        },
      ],
      copyright: `Copyright © ${new Date().getFullYear()} agnt. Built with Docusaurus.`,
    },
    prism: {
      theme: prismThemes.github,
      darkTheme: prismThemes.dracula,
      additionalLanguages: ['bash', 'json', 'go', 'javascript', 'typescript'],
    },
  } satisfies Preset.ThemeConfig,
};

export default config;
