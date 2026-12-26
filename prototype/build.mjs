import { build } from 'esbuild'
import { copyFile } from 'node:fs/promises'

// Embed workers so the offline file:// preview does not need a server.
async function worker(entry) {
  const result = await build({ entryPoints: [entry], bundle: true, minify: true, write: false })
  return JSON.stringify(result.outputFiles[0].text)
}
await build({
  define: {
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
  outdir: 'dist'
})
await copyFile('index.html', 'dist/index.html')
