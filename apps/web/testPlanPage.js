// The /test-plan page: docs/ZOOM_TEST_PLAN.md as HTML, for Zoom's Marketplace reviewers. The
// release notes link here rather than to GitHub, so the plan stays readable when the repository
// is private. vite.config.js builds it from the doc every time; there is no copy to keep in step.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Marked } from 'marked'

const PLAN = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../docs/ZOOM_TEST_PLAN.md')

const escapeHtml = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

// The plan has no HTML of its own, only placeholders such as <date>: show them as written.
const markdown = new Marked({ gfm: true, renderer: { html: ({ text }) => escapeHtml(text) } })

/** The whole page. `source` is the plan's Markdown; it starts with the page's only "# " heading. */
export function testPlanHtml(source = fs.readFileSync(PLAN, 'utf8')) {
  const title = escapeHtml(source.match(/^# (.+)$/m)[1])
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${title}</title>
  <meta name="robots" content="noindex, nofollow" />
  <link rel="icon" type="image/png" sizes="32x32" href="/favicon-32x32.png" />
  <link rel="icon" href="/favicon.ico" sizes="48x48" />
  <link rel="stylesheet" href="/content-pages.css" />
  <style>
    .static-content { overflow-wrap: break-word; }
    .static-content code { font-size: 0.875em; background: rgba(28, 27, 26, 0.06); border-radius: 0.25rem; padding: 0.1em 0.3em; }
    .static-content pre { overflow-x: auto; background: rgba(28, 27, 26, 0.06); border-radius: 0.625rem; padding: 0.875rem; margin-bottom: 1rem; }
    .static-content pre code { background: none; padding: 0; }
    .static-content blockquote { border-left: 3px solid var(--border); padding-left: 1rem; margin: 0 0 1rem; }
    .static-content table { display: block; overflow-x: auto; border-collapse: collapse; margin: 1rem 0; font-size: 0.9375rem; }
    .static-content th, .static-content td { text-align: left; vertical-align: top; padding: 0.5rem 0.625rem; border-bottom: 1px solid var(--border); }
    .static-content hr { border: 0; border-top: 1px solid var(--border); margin: 2rem 0; }
  </style>
</head>
<body>
  <div class="static-landing">
    <div class="static-overlay" aria-hidden="true"></div>
    <header class="static-header">
      <div class="static-header-inner">
        <a href="/">
          <img src="/Toastmasters-Timer-logo.jpg" alt="Toastmusters Timer app logo" class="static-header-logo" />
        </a>
        <span class="static-header-title">Toastmusters Timer</span>
      </div>
    </header>
    <main class="static-main">
      <article class="static-card static-content">
${markdown.parse(source)}
      </article>
    </main>
    <footer class="static-footer">
      <p class="static-footer-copy"><a href="/about">About</a> · <a href="/support">Support</a> · <a href="/privacy">Privacy Policy</a></p>
    </footer>
  </div>
</body>
</html>
`
}

/** Serves the page in dev and writes test-plan.html in a build. */
export function testPlanPage() {
  return {
    name: 'test-plan-page',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (req.url.split('?')[0] !== '/test-plan') return next()
        res.setHeader('Content-Type', 'text/html')
        res.end(testPlanHtml())
      })
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'test-plan.html', source: testPlanHtml() })
    },
  }
}
