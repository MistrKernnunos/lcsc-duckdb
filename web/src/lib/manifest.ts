export interface PartitionFiles {
  components: string;
  components_bytes: number;
  attrs: string;
  attrs_bytes: number;
}

export interface ManifestCategory {
  category: string;
  slug: string;
  total_parts: number;
  in_stock_parts: number;
  basic_parts: number;
  in_stock: PartitionFiles | null;
  out_of_stock: PartitionFiles | null;
}

export interface Manifest {
  version: number;
  generated_at: string;
  source: string;
  catalog_built_at: string | null;
  prefix: string;
  include_oos: boolean;
  totals: { components: number; in_stock: number; basic_in_stock: number; parquet_bytes: number };
  meta: { meta: string; category_stats: string; category_attr_stats: string };
  index: { lookup_in_stock: string; [k: string]: string };
  categories: ManifestCategory[];
}

/**
 * VITE_DATA_BASE_URL defaults to "/data" (web/public/data in dev). Relative values resolve
 * against window.location.origin; absolute ones (https://data.lcsc-db.dev) are used as-is.
 * DuckDB-Wasm needs absolute URLs for read_parquet(), so everything is resolved here.
 */
export function dataBaseUrl(): string {
  const raw = (import.meta.env.VITE_DATA_BASE_URL as string | undefined)?.trim() || "/data";
  const u = new URL(raw.endsWith("/") ? raw : `${raw}/`, window.location.origin);
  return u.toString();
}

export function dataUrl(path: string): string {
  return new URL(path.replace(/^\/+/, ""), dataBaseUrl()).toString();
}

export class ManifestMissingError extends Error {
  constructor(
    message: string,
    public readonly url: string,
  ) {
    super(message);
  }
}

export async function fetchManifest(): Promise<{ manifest: Manifest; ms: number; url: string }> {
  const url = dataUrl("manifest.json");
  const t0 = performance.now();
  let res: Response;
  try {
    res = await fetch(url, { cache: "no-cache" });
  } catch (e) {
    throw new ManifestMissingError(`Could not reach ${url}: ${(e as Error).message}`, url);
  }
  if (!res.ok) throw new ManifestMissingError(`${url} returned ${res.status} ${res.statusText}.`, url);
  const text = await res.text();
  let manifest: Manifest;
  try {
    manifest = JSON.parse(text) as Manifest;
  } catch {
    // Vite's SPA fallback serves index.html for missing files.
    throw new ManifestMissingError(`${url} is not JSON. The export has probably not been run yet.`, url);
  }
  if (!manifest?.categories || !manifest.index?.lookup_in_stock) {
    throw new ManifestMissingError(`${url} does not look like an lcsc-db export manifest.`, url);
  }
  return { manifest, ms: performance.now() - t0, url };
}

export function categoryBySlug(m: Manifest, slug: string): ManifestCategory | undefined {
  return m.categories.find((c) => c.slug === slug);
}

export function categoryByName(m: Manifest, name: string): ManifestCategory | undefined {
  return m.categories.find((c) => c.category === name);
}

export function formatBytes(n: number): string {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  if (n >= 1e3) return `${(n / 1e3).toFixed(0)} KB`;
  return `${n} B`;
}
