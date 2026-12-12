import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'

// The EH worker in duckdb-wasm 1.32.0 dynamically links this official extension.
// Verify at install time and serve it alongside the worker, even when offline.
const file = 'v1.4.3/wasm_eh/parquet.duckdb_extension.wasm'
const dest = 'public/duckdb/' + file
const expected = '22765c8f7dc741cda2b571a66ac7bb355295d7d69a6c37e5315b265672984f55'
const hash = (data) => createHash('sha256').update(data).digest('hex')
if (
  (await readFile(dest)
    .then(hash)
    .catch(() => null)) !== expected
) {
  const response = await fetch('https://extensions.duckdb.org/' + file)
  if (!response.ok) throw Error('Parquet extension download failed (' + response.status + ')')
  const data = new Uint8Array(await response.arrayBuffer())
  if (hash(data) !== expected) throw Error('Unexpected Parquet extension digest')
  await mkdir('public/duckdb/v1.4.3/wasm_eh', { recursive: true })
  await writeFile(dest, data)
}
