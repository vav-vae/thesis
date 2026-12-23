import { getApps, initializeApp } from "firebase/app";
import { collection, documentId, getDocs, getFirestore, query, where } from "firebase/firestore/lite";
import { projectId } from "@/lib/firebase-project";
import { featuredProperties } from "@/lib/featured-properties";
import { loadTourSummaries } from "@/lib/tour-summaries";

// Public reads only. Never forward visitor cookies or load broker credentials.
const name = "public-featured";
const app = getApps().find(a => a.name === name) ?? initializeApp({ projectId }, name);
const db = getFirestore(app);
const remote = (value: unknown): value is string => typeof value === "string" && /^https:\/\//i.test(value);

export async function GET() {
  try {
    const tours = await loadTourSummaries(projectId);
    const cards = await featuredProperties(tours, async ids => {
      const results = await getDocs(query(collection(db, "properties"), where(documentId(), "in", ids)));
      return results.docs.map(item => ({ ...item.data(), id: item.id }));
    });
    await Promise.all(cards.map(async card => {
      if (remote(card.image)) return;
      delete card.image;
      try {
        const rooms = await getDocs(query(collection(db, "roomImages"), where("propertyId", "==", card.id)));
        card.image = rooms.docs.flatMap(room => room.data().imageUrls ?? []).find(remote);
      } catch {
        // A missing cover should not hide the listing.
      }
    }));
    return Response.json(cards, { headers: { "Cache-Control": "public, max-age=0, s-maxage=30" } });
  } catch {
    return Response.json([], { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
