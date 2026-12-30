import { defineConfig } from 'vitepress';

const repo = 'https://github.com/abhinavk001/luma';

export default defineConfig({
  title: 'luma',
  description: 'Share agent skills and subagents across your team from a Git repository',
  // The site is served from https://abhinavk001.github.io/luma/.
  base: '/luma/',
  cleanUrls: true,
  lastUpdated: true,
  themeConfig: {
    nav: [
      { text: 'Guide', link: '/guide/getting-started', activeMatch: '/guide/' },
      { text: 'Commands', link: '/reference/commands' },
    ],
    sidebar: [
      {
        text: 'Guide',
        items: [
          { text: 'What is luma?', link: '/guide/what-is-luma' },
          { text: 'Getting started', link: '/guide/getting-started' },
        ],
      },
      { text: 'Reference', items: [{ text: 'Commands', link: '/reference/commands' }] },
    ],
    outline: [2, 3],
    search: { provider: 'local' },
    socialLinks: [{ icon: 'github', link: repo }],
    editLink: {
      pattern: `${repo}/edit/main/docs/:path`,
      text: 'Edit this page on GitHub',
    },
  },
  markdown: {
    config(md) {
      // ```mermaid blocks become diagrams, drawn in the browser by theme/Mermaid.vue.
      const fence = md.renderer.rules.fence!;
      md.renderer.rules.fence = (tokens, idx, options, env, self) => {
        const token = tokens[idx]!;
        if (token.info.trim() !== 'mermaid') return fence(tokens, idx, options, env, self);
        return `<Mermaid code="${encodeURIComponent(token.content)}" />\n`;
      };
    },
  },
});
