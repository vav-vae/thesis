import { isBrowsableProperty } from "./property-visibility.ts";
import { isPublishedTour } from "./published-tour.ts";

export type Featured = { id: string; title?: string; location?: string; price?: string | number; image?: string };
type Tour = { status?: string; propertyId?: string; panoramaUrl?: string };

export async function featuredProperties(
  tours: Tour[],
  load: (ids: string[]) => Promise<(Featured & { status?: unknown })[]>,
) {
  const ids = [...new Set(tours.filter(isPublishedTour).map(t => t.propertyId)
    .filter((id): id is string => Boolean(id && !id.includes("/"))))].sort();
  const result: Featured[] = [];
  // Keep the previous document order. Skip removed and moderated properties.
  for (let i = 0; i < ids.length && result.length < 3; i += 3) {
    for (const item of await load(ids.slice(i, i + 3))) {
      if (!isBrowsableProperty(item)) continue;
      const { id, title, price, location, image } = item;
      result.push({ id, title, price, location, image });
      if (result.length === 3) break;
    }
  }
  return result;
}
