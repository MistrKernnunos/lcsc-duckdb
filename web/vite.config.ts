import { appendFileSync, existsSync, readFileSync, rmSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import {
  MAX_EVENT_BYTES,
  aggregateEvents,
  clampWindowDays,
  parseEventBody,
  sanitizeEventPayload,
  type TelemetryEvent,
} from './src/telemetry.ts'

function readBody(req: IncomingMessage, maxBytes: number): Promise<string | null> {
  return new Promise((done) => {
    const chunks: Buffer[] = []
    let total = 0
    let tooLarge = false
    req.on('data', (chunk: Buffer) => {
      total += chunk.length
      if (total > maxBytes) {
        tooLarge = true
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => done(tooLarge ? null : Buffer.concat(chunks).toString('utf8')))
    req.on('error', () => done(null))
  })
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.setHeader('Cache-Control', 'no-store')
  res.end(JSON.stringify(body))
}

function localAnalytics(): Plugin {
  const logFile = resolve(__dirname, '.local-analytics.jsonl')

  const handler = async (
    req: IncomingMessage,
    res: ServerResponse,
    next: () => void,
  ) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname === '/api/events') {
      if (req.method !== 'POST') {
        res.setHeader('Allow', 'POST')
        return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      }
      const raw = await readBody(req, MAX_EVENT_BYTES)
      if (raw === null) {
        return sendJson(res, 400, { ok: false, error: `Payload exceeds ${MAX_EVENT_BYTES} bytes` })
      }
      const parsed = parseEventBody(raw, { source: 'web' })
      if (!parsed.ok) {
        return sendJson(res, 400, { ok: false, error: parsed.error })
      }
      try {
        appendFileSync(logFile, JSON.stringify(parsed.event) + '\n', 'utf8')
      } catch {
        // Ignore local disk errors in dev
      }
      return sendJson(res, 202, { ok: true })
    }

    if (url.pathname === '/api/analytics/summary') {
      if (req.method !== 'GET') {
        res.setHeader('Allow', 'GET')
        return sendJson(res, 405, { ok: false, error: 'Method not allowed' })
      }
      const days = clampWindowDays(url.searchParams.get('days'), 7)
      const events: TelemetryEvent[] = []
      if (existsSync(logFile)) {
        const lines = readFileSync(logFile, 'utf8').split(/\r?\n/)
        for (const line of lines) {
          if (!line.trim()) continue
          try {
            const ev = sanitizeEventPayload(JSON.parse(line), { preserveTs: true })
            if (ev) events.push(ev)
          } catch {
            // Skip corrupted lines
          }
        }
      }
      return sendJson(res, 200, aggregateEvents(events, days))
    }

    next()
  }

  return {
    name: 'lcsc:local-analytics',
    configureServer(server) {
      server.middlewares.use(handler)
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler)
    },
  }
}

/** Remove copied `dist/data` when building for an external R2/CDN `VITE_DATA_BASE_URL`. */
function stripExternalData(externalData: boolean): Plugin {
  let outDir = 'dist'
  return {
    name: 'lcsc:strip-external-data',
    apply: 'build',
    configResolved(cfg) {
      outDir = cfg.build.outDir
    },
    closeBundle() {
      if (!externalData) return
      const dataDir = resolve(__dirname, outDir, 'data')
      if (existsSync(dataDir)) {
        rmSync(dataDir, { recursive: true, force: true })
      }
    },
  }
}

// The raw EH build exceeds Workers' individual static asset size limit.
// Use an opaque extension to keep HTTP content negotiation independent.
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, __dirname, '')
  const dataBase = env.VITE_DATA_BASE_URL || process.env.VITE_DATA_BASE_URL || ''
  const externalData = /^https?:\/\//i.test(dataBase.trim())

  return {
    server: {
      allowedHosts: ['.ts.net'],
    },
    preview: {
      allowedHosts: ['.ts.net'],
    },
    plugins: [
      react(),
      localAnalytics(),
      stripExternalData(externalData),
      {
        name: 'compress-duckdb',
        apply: 'build',
        generateBundle(_, bundle) {
          for (const asset of Object.values(bundle)) {
            if (asset.type === 'asset' && asset.fileName.endsWith('.wasm.bin'))
              asset.source = gzipSync(asset.source)
          }
        },
      },
    ],
    build: {
      rollupOptions: {
        output: {
          assetFileNames: (asset) =>
            asset.names.includes('duckdb-eh.wasm')
              ? 'assets/[name]-[hash].wasm.bin'
              : 'assets/[name]-[hash][extname]',
        },
      },
    },
  }
})
