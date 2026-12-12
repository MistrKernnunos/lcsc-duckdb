import * as duckdb from '@duckdb/duckdb-wasm'
import worker from '@duckdb/duckdb-wasm/dist/duckdb-browser-eh.worker.js?url'
import wasm from '@duckdb/duckdb-wasm/dist/duckdb-eh.wasm?url'
import type { Manifest, Subcategory, Spec, Attribute, Detail, Part } from './model'
import { parquet, quote, readonlyQuery } from './query'

const base = new URL(
  (import.meta.env.VITE_DATA_BASE_URL || '/data').replace(/\/+$/, '') + '/',
  window.location.origin,
).href

function records<T>(table: { toArray(): unknown[] }): T[] {
  // Arrow can return int64 even inside a list or a struct.
  return JSON.parse(
    JSON.stringify(table.toArray(), (_, v) =>
      typeof v === 'bigint' ? (Number.isSafeInteger(Number(v)) ? Number(v) : v.toString()) : v,
    ),
  )
}
async function engine() {
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), new Worker(worker))
  let url = wasm
  try {
    if (wasm.endsWith('.wasm.bin')) {
      const response = await fetch(wasm)
      if (!response.ok || !response.body) throw Error('Could not download DuckDB.')
      const bytes = response.body.pipeThrough(new DecompressionStream('gzip'))
      url = URL.createObjectURL(
        await new Response(bytes, { headers: { 'Content-Type': 'application/wasm' } }).blob(),
      )
    }
    await db.instantiate(url)
    // Explicitly enable range probes even on hosts that return 200 for HEAD.
    await db.open({
      maximumThreads: 1,
      filesystem: {
        forceFullHTTPReads: false,
        allowFullHTTPReads: true,
        reliableHeadRequests: false,
      },
    })
    return db
  } catch (e) {
    await db.terminate()
    throw e
  } finally {
    if (url !== wasm) URL.revokeObjectURL(url)
  }
}
export async function boot() {
  const start = performance.now()
  const url = base + 'manifest.json'
  const manifest: Manifest = await fetch(url, { cache: 'no-cache' })
    .then((r) => {
      if (!r.ok) throw Error(r.statusText)
      return r.json()
    })
    .catch(() => {
      throw Error('Could not load ' + url)
    })
  if (!manifest.categories?.length || !manifest.meta || !manifest.index)
    throw Error('Check the catalog manifest at ' + url)
  const db = await engine()
  const conn = await db.connect()
  async function query<T>(sql: string) {
    return records<T>(await conn.query(sql))
  }
  try {
    await conn.query("SET memory_limit = '1GB'")
    await conn.query(
      'SET custom_extension_repository = ' + quote(window.location.origin + '/duckdb'),
    )
    await conn.query('LOAD parquet')
    await conn.query('SET autoload_known_extensions = false')
    for (const name of ['category_stats', 'category_attr_stats'] as const) {
      await conn.query(
        `CREATE TABLE ${name} AS SELECT * FROM ${parquet(base, manifest.meta[name])}`,
      )
    }
    const subs = await query<Subcategory>('SELECT * FROM category_stats ORDER BY subcategory')
    const stats = await query<Spec & { category: string; subcategory: string }>(
      'SELECT * FROM category_attr_stats ORDER BY part_count DESC',
    )
    function specs(category: string, sub: string) {
      if (!category) return []
      const map = new Map<string, Spec>()
      for (const a of stats) {
        if (a.category !== category || (sub && a.subcategory !== sub)) continue
        const prev = map.get(a.attr_slug)
        if (!prev) {
          map.set(a.attr_slug, { ...a })
          continue
        }
        if (a.numeric_count && !prev.numeric_count) prev.unit_type = a.unit_type
        prev.part_count += a.part_count
        prev.numeric_count += a.numeric_count
        if (a.min_val != null) prev.min_val = Math.min(prev.min_val ?? Infinity, a.min_val)
        if (a.max_val != null) prev.max_val = Math.max(prev.max_val ?? -Infinity, a.max_val)
      }
      return [...map.values()].sort((a, b) => b.part_count - a.part_count)
    }
    const pkgCache = new Map<string, Promise<{ name: string; count: number }[]>>()
    function packages(category: string, sub: string) {
      const key = category + '\0' + sub
      const cached = pkgCache.get(key)
      if (cached) return cached
      const files = category
        ? manifest.categories.find((c) => c.category === category)?.in_stock
        : null
      const source = files?.components ?? manifest.index.lookup_in_stock
      const where = [
        "package IS NOT NULL AND trim(package) <> ''",
        sub && files ? 'subcategory = ' + quote(sub) : '',
      ]
        .filter(Boolean)
        .join(' AND ')
      const sql = `SELECT package AS name, CAST(COUNT(*) AS INTEGER) AS count FROM ${parquet(base, source)} WHERE ${where} GROUP BY package ORDER BY count DESC, package ASC LIMIT 120`
      const promise = query<{ name: string; count: number }>(sql).catch(() => [])
      pkgCache.set(key, promise)
      return promise
    }
    async function detail(part: Part) {
      const files = manifest.categories.find((c) => c.category === part.category)?.in_stock
      if (!files) throw Error('Category files are missing. Refresh the catalog.')
      const where = ' WHERE lcsc = ' + quote(part.lcsc)
      const [full] = await query<Detail>(
        'SELECT * FROM ' + parquet(base, files.components) + where + ' LIMIT 1',
      )
      if (!full) throw Error('Part missing. Refresh the catalog.')
      const attrs = await query<Attribute>(
        'SELECT * FROM ' + parquet(base, files.attrs) + where + ' ORDER BY attr_name',
      )
      return { full, attrs }
    }
    async function run(input: string) {
      const sql = readonlyQuery(input)
      const c = await db.connect()
      try {
        await c.query('BEGIN TRANSACTION READ ONLY')
        const result = await c.send(sql)
        let columns: string[] = []
        const rows: Record<string, unknown>[] = []
        for await (const batch of result) {
          if (!columns.length) columns = batch.schema.fields.map((f) => f.name)
          rows.push(...records<Record<string, unknown>>(batch.slice(0, 501 - rows.length)))
          if (rows.length > 500) break
        }
        return { columns, rows: rows.slice(0, 500), more: rows.length > 500 }
      } finally {
        await c.close()
      }
    }
    return {
      manifest,
      base,
      subs,
      specs,
      packages,
      query,
      detail,
      run,
      ms: Math.round(performance.now() - start),
    }
  } catch (e) {
    await db.terminate()
    throw e
  }
}
export type Catalog = Awaited<ReturnType<typeof boot>>
