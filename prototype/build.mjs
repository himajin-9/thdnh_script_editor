import { build } from 'esbuild'
import { readFile, writeFile, rm } from 'node:fs/promises'

const tauri = process.argv.includes('--tauri')
const outdir = tauri ? 'dist-tauri' : 'dist'
const version = tauri ? JSON.parse(await readFile('src-tauri/tauri.conf.json', 'utf8')).version : ''
// frontendDist embeds every file. Never carry stale assets into the executable.
if (tauri) await rm(outdir, { recursive: true, force: true })

// Embed workers so the offline file:// preview does not need a server.
async function worker(entry) {
  const result = await build({ entryPoints: [entry], bundle: true, minify: true, write: false })
  return JSON.stringify(result.outputFiles[0].text)
}
await build({
  define: {
    TAURI_VERSION: JSON.stringify(version),
    EDITOR_WORKER: await worker('monaco-editor/editor/editor.worker.js'),
    SEMANTIC_WORKER: await worker('semantic-worker.ts'),
    EXPORT_WORKER: await worker('export-worker.ts'),
    GREP_WORKER: await worker('grep-worker.ts')
  },
  entryPoints: { editor: 'editor.ts' },
  // Monaco 0.58 embeds DOMPurify 3.4.17 separately from its npm dependency.
  plugins: [{
    name: 'monaco-dompurify',
    setup(builder) {
      builder.onResolve({ filter: /^\.\/dompurify\/dompurify\.js$/ }, args =>
        builder.resolve('dompurify', { kind: args.kind, resolveDir: process.cwd() }))
    }
  }],
  bundle: true,
  minify: true,
  loader: { '.ttf': 'dataurl' },
  outdir
})
const html = await readFile('index.html', 'utf8')
await writeFile(outdir + '/index.html', tauri
  ? html.replace("connect-src 'none'", 'connect-src ipc: http://ipc.localhost')
  : html)
