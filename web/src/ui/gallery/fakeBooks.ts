export interface FakeBook {
  id: string;
  title: string;
  author: string;
}

const FIRST = ["The Lighthouse", "A Small Map of", "Salt &", "The Quiet", "Notes from the", "Hollow Crown of", "Everything We", "Ninety Days of"];
const SECOND = ["Cartographer", "Everything", "Static", "Orchard", "Last Ferry", "Winter", "Borrowed", "Rain", "Lanterns", "Small Hours"];
const AUTHORS = ["Mara Ellison", "Teo Okafor", "J. R. Whitlock", "Hana Sato", "Priya Raman", "Callum Reyes", "Ines Duarte", "Oskar Lind"];

/** n deterministic fake books for demos. */
export function makeFakeBooks(n: number): FakeBook[] {
  return Array.from({ length: n }, (_, i) => ({
    id: `b${i + 1}`,
    title: `${FIRST[i % FIRST.length]} ${SECOND[Math.floor(i / FIRST.length) % SECOND.length]}${i >= 80 ? ` ${Math.floor(i / 80) + 1}` : ""}`,
    author: AUTHORS[(i * 7) % AUTHORS.length],
  }));
}

/** A fetchPage over an in-memory list with a little latency. */
export function fakeFetch<T>(all: T[], delayMs = 350) {
  return ({ offset, limit }: { offset: number; limit: number }) =>
    new Promise<{ items: T[]; total: number }>((resolve) =>
      setTimeout(() => resolve({ items: all.slice(offset, offset + limit), total: all.length }), delayMs),
    );
}
