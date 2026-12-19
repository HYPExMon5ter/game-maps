import { copyFileSync, mkdirSync, readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { defineConfig } from 'vitepress'

const REPO = 'https://github.com/HYPExMon5ter/game-maps'
const BASE = '/game-maps/'

const GAMES = [
  ['Sons of the Forest', 'sons-of-the-forest'],
  ['Grounded 2', 'grounded-2'],
  ['Sunkenland', 'sunkenland'],
  ['Valheim', 'valheim'],
  ['Stranded Deep', 'stranded-deep'],
  ['Enshrouded', 'enshrouded'],
  ['Subnautica 2', 'subnautica-2'],
  ['The Long Dark', 'the-long-dark'],
]

export default defineConfig({
  title: 'Game Maps',
  description: 'An in-game map overlay for PC games: searchable locations, your live position, other players, and teleport.',
  base: BASE,
  cleanUrls: true,
  lastUpdated: true,
  // The Markdown reads the same on GitHub: links go to `.md` files and pictures sit beside them.
  srcExclude: ['README.md', 'releases/**'],
  head: [
    ['link', { rel: 'icon', type: 'image/svg+xml', href: `${BASE}icon.svg` }],
    ['meta', { name: 'theme-color', content: '#16231d' }],
    ['meta', { property: 'og:image', content: `https://hypexmon5ter.github.io${BASE}images/map.webp` }],
  ],
  sitemap: { hostname: `https://hypexmon5ter.github.io${BASE}` },
  markdown: {
    image: { lazyLoading: true },
    // Pictures written in HTML, to size and float them, load once they're near the view too.
    config(md) {
      const lazy = (html: string) => html.replace(/<img\b(?![^>]*\bloading=)/g, '<img loading="lazy" decoding="async"')
      md.core.ruler.push('lazy_html_images', (state) => {
        for (const token of state.tokens) {
          if (token.type === 'html_block') token.content = lazy(token.content)
          for (const child of token.children ?? []) if (child.type === 'html_inline') child.content = lazy(child.content)
        }
      })
    },
  },
  vite: {
    // The game covers and the app's font come from the app itself.
    server: { fs: { allow: [resolve(import.meta.dirname, '../..')] } },
  },
  // The pictures at the top of `images/` also under a fixed address, for release notes and links
  // from elsewhere. The pages have their own copies, hashed, in `assets/`.
  buildEnd(site) {
    const [from, to] = [join(site.srcDir, 'images'), join(site.outDir, 'images')]
    mkdirSync(to, { recursive: true })
    for (const f of readdirSync(from, { withFileTypes: true })) if (f.isFile()) copyFileSync(join(from, f.name), join(to, f.name))
  },
  themeConfig: {
    logo: '/icon.svg',
    nav: [
      { text: 'Guide', link: '/install', activeMatch: '^/(install|first-run|map|playing-together|hud|3d|settings|controller|troubleshooting|privacy|languages|linux)' },
      { text: 'Games', link: '/supported-games/', activeMatch: '^/supported-games/' },
      { text: 'Developers', link: '/development', activeMatch: '^/(architecture|development|releasing|planned-features|games|research)' },
      { text: 'Download', link: `${REPO}/releases/latest` },
    ],
    sidebar: [
      {
        text: 'Getting started',
        items: [
          { text: 'Install', link: '/install' },
          { text: 'First run', link: '/first-run' },
        ],
      },
      {
        text: 'Playing',
        items: [
          { text: 'The map', link: '/map' },
          { text: 'Playing together', link: '/playing-together' },
          { text: 'Over the game', link: '/hud' },
          { text: '3D and flying', link: '/3d' },
          { text: 'Settings', link: '/settings' },
          { text: 'Controller, touch and TV', link: '/controller' },
        ],
      },
      {
        text: 'Supported games',
        link: '/supported-games/',
        collapsed: false,
        items: GAMES.map(([text, id]) => ({ text, link: `/supported-games/${id}` })),
      },
      {
        text: 'Help',
        items: [
          { text: 'Steam Deck and Linux', link: '/linux' },
          { text: 'Troubleshooting', link: '/troubleshooting' },
          { text: 'Languages', link: '/languages' },
          { text: 'Privacy', link: '/privacy' },
        ],
      },
      {
        text: 'Developers',
        collapsed: true,
        items: [
          { text: 'Architecture', link: '/architecture' },
          { text: 'Development', link: '/development' },
          { text: 'Releasing', link: '/releasing' },
          { text: 'Planned features', link: '/planned-features' },
          {
            text: 'Game internals',
            collapsed: true,
            items: GAMES.map(([text, id]) => ({ text, link: `/games/${id}` })),
          },
          { text: 'Research: wand maps', link: '/research/wand-maps' },
        ],
      },
    ],
    search: { provider: 'local' },
    socialLinks: [{ icon: 'github', link: REPO }],
    editLink: { pattern: `${REPO}/edit/master/docs/:path`, text: 'Edit this page on GitHub' },
    outline: { level: [2, 3] },
    footer: {
      message: 'Released under the GPL-3.0 license. A fan project, not affiliated with the games’ developers or publishers.',
    },
  },
})
