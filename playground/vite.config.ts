import basicSsl from '@vitejs/plugin-basic-ssl';
import { appendFileSync, mkdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin } from 'vite';

// Takes what `?inspect` pages send (src/inspect.ts) and appends it, one JSON
// line per message, to inspect/<run>.jsonl. Dev server only.
function inspect(): Plugin {
  const dir = fileURLToPath(new URL('inspect/', import.meta.url));
  return {
    name: 'noctil-inspect',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__inspect', (req, res) => {
        let body = '';
        req.on('data', (chunk) => (body += chunk));
        req.on('end', () => {
          try {
            const message = JSON.parse(body) as { run: string };
            mkdirSync(dir, { recursive: true });
            appendFileSync(`${dir}${message.run.replace(/[^\w-]/g, '')}.jsonl`, JSON.stringify(message) + '\n');
            res.statusCode = 204;
          } catch {
            res.statusCode = 400;
          }
          res.end();
        });
      });
    },
  };
}

// HTTPS with a self-signed certificate: WebGPU needs a secure context, also
// when the page is opened from a phone on the local network.
export default defineConfig({
  plugins: [basicSsl(), inspect()],
  build: {
    rollupOptions: {
      input: {
        main: fileURLToPath(new URL('index.html', import.meta.url)),
        benchmark: fileURLToPath(new URL('benchmark.html', import.meta.url)),
        city: fileURLToPath(new URL('city.html', import.meta.url)),
        bistro: fileURLToPath(new URL('bistro.html', import.meta.url)),
        neon: fileURLToPath(new URL('neon.html', import.meta.url)),
      },
    },
  },
  resolve: {
    // One copy of three for the playground and the package source.
    dedupe: ['three'],
    alias: {
      // Before the main entry, which would otherwise take it as a subpath.
      '@noctil/three/extras': fileURLToPath(new URL('../packages/three/src/extras.ts', import.meta.url)),
      '@noctil/three': fileURLToPath(new URL('../packages/three/src/index.ts', import.meta.url)),
    },
  },
});
