/** Shared by ingestion and deletion in the supported single API process. */
const tails = new Map<string, Promise<void>>();
export async function withDocumentLock<T>(key: string, action: () => Promise<T>): Promise<T> {
  const previous = tails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const tail = previous.then(() => gate);
  tails.set(key, tail);
  await previous;
  try { return await action(); }
  finally { release(); if (tails.get(key) === tail) tails.delete(key); }
}
