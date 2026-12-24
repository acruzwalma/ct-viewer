import { createHash } from 'node:crypto';
import { defineConfig, type Plugin } from 'vite';

/**
 * Folds the script and stylesheet into the page, so each build is one self-contained file.
 *
 * - `index.html` is for hosting.
 * - `CT Viewer.html` is the office copy: saved on a computer and opened with a double-click. Its
 *   security policy lets it run only the code inside it and forbids every connection, so the
 *   browser itself stops the page from sending or fetching anything.
 */
function singleFile(): Plugin {
  const hash = (text: string) => `'sha256-${createHash('sha256').update(text).digest('base64')}'`;
  return {
    name: 'single-file',
    apply: 'build',
    enforce: 'post',
    generateBundle(_options, bundle) {
      const page = bundle['index.html'];
      if (page?.type !== 'asset') throw new Error('index.html is missing from the build');
      let js = '';
      let css = '';
      for (const [name, item] of Object.entries(bundle)) {
        if (item === page) continue;
        if (item.type === 'chunk') js += item.code;
        else if (name.endsWith('.css')) css += item.source;
        else throw new Error(`Do not know how to fold ${name} into the page`);
        delete bundle[name];
      }
      // Text that would end or confuse the script element early.
      js = js.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
      const bare = String(page.source)
        .replace(/\s*<script[^>]*src=[^>]*><\/script>/g, '')
        .replace(/\s*<link[^>]*rel="(stylesheet|modulepreload)"[^>]*>/g, '');
      const build = (head: string) =>
        bare
          .replace('</head>', () => `${head}<style>${css}</style>\n  </head>`)
          .replace('</body>', () => `  <script type="module">${js}</script>\n  </body>`);
      // The owner's notice, as the first thing in each built file.
      const notice = '<!--\n  CT viewer. Copyright (c) 2026 acruzwalma. All rights reserved.\n  Not to be copied, shared, published or changed without the owner\'s written permission.\n  Provided as it is, with no warranty; an aid to viewing and planning, not a cleared medical device.\n  The nerve canal networks inside were trained on ToothFairy2 and are offered under CC BY-SA 4.0.\n  Includes dicom-parser, copyright (c) 2014 Chris Hafey, MIT licence.\n-->\n';
      const signed = (html: string) => html.replace(/<!doctype html>\s*/i, (m) => `${m.trimEnd()}\n${notice}`);
      page.source = signed(build('  '));

      const policy = [
        "default-src 'none'",
        `script-src ${hash(js)}`,
        `style-src ${hash(css)}`,
        'worker-src blob:',
        'img-src data: blob:',
        "connect-src 'none'",
        "form-action 'none'",
        "base-uri 'none'",
      ].join('; ');
      const office = signed(build('  '))
        .replace(/\s*<meta name="claude:search"[^>]*>/, '')
        .replace(/<meta charset="UTF-8" \/>/i, (m) => `${m}\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`);
      if (!office.includes('Content-Security-Policy')) throw new Error('The office copy has no security policy');
      if (!office.includes('Copyright (c) 2026 acruzwalma')) throw new Error('The office copy has no copyright notice');
      this.emitFile({ type: 'asset', fileName: 'CT Viewer.html', source: office });
    },
  };
}

export default defineConfig({
  base: './',
  build: { target: 'es2022', modulePreload: false, cssCodeSplit: false },
  worker: { format: 'iife' },
  define: { __BUILT__: JSON.stringify(new Date().toISOString().slice(0, 10)) },
  plugins: [singleFile()],
});
