const BROWSE_PATH = "/buyer/properties";
const FILTER_KEYS = ["q", "location", "type", "minPrice", "maxPrice", "beds", "tour"] as const;

function propertyFilterQuery(params: Pick<URLSearchParams, "get">): string {
  const query = new URLSearchParams();
  for (const key of FILTER_KEYS) {
    const value = params.get(key);
    if (value && (key !== "tour" || value === "1")) query.set(key, value);
  }
  const serialized = query.toString();
  return serialized ? `?${serialized}` : "";
}

export function propertyDetailsHref(id: string, params: Pick<URLSearchParams, "get">): string {
  return `${BROWSE_PATH}/${encodeURIComponent(id)}${propertyFilterQuery(params)}`;
}

export function propertyBrowseHref(params: Pick<URLSearchParams, "get">): string {
  return BROWSE_PATH + propertyFilterQuery(params);
}
