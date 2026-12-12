import { blank, presets, type Search } from './model.ts'

export function rangePath(lo: number, hi: number) {
  return `/search?preset=current-sense&lo=${lo}&hi=${hi}`
}

// null means overview. An unspecified search lets the catalog choose its default.
export function route(url: URL): { search?: Search } | null {
  const [hash, query] = url.hash.split('?')
  const params = new URLSearchParams(url.search)
  new URLSearchParams(query).forEach((value, key) => params.set(key, value))
  const term = (params.get('q') ?? params.get('query'))?.trim()
  if (term) return { search: { ...blank, query: term } }
  const key = params.get('preset')
  const preset = presets.find((p) => p.key === key)
  if (preset) {
    const { search } = preset
    const lo = Number(params.get('lo')),
      hi = Number(params.get('hi'))
    if (
      key === 'current-sense' &&
      params.get('lo') &&
      params.get('hi') &&
      Number.isFinite(lo) &&
      Number.isFinite(hi) &&
      lo < hi
    ) {
      const [voltage, bandwidth] = search.rules
      return {
        search: {
          ...search,
          sort: 'price_asc',
          rules: [{ ...voltage, values: [lo + 'V', hi + 'V'] }, bandwidth],
        },
      }
    }
    return { search }
  }
  return /^\/(app|search)\/?$/.test(url.pathname) || /^#\/?(workbench|search)\/?$/.test(hash)
    ? {}
    : null
}

export function navigate(path: string) {
  history.pushState(null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
  window.scrollTo(0, 0)
}
