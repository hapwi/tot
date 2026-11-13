/** File bytes are draft-owned and scoped by the same machine/conversation key as their metadata. */
export async function draftFile(
  scope: string,
  id: string,
  operation: "read" | "write" | "delete",
  file?: File,
): Promise<File | undefined> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("tot-draft-files", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("files");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  try {
    return await new Promise<File | undefined>((resolve, reject) => {
      const transaction = db.transaction("files", operation === "read" ? "readonly" : "readwrite");
      const store = transaction.objectStore("files");
      const key = [scope, id];
      const request =
        operation === "read"
          ? store.get(key)
          : operation === "write"
            ? store.put(file, key)
            : store.delete(key);
      transaction.oncomplete = () => resolve(operation === "read" ? request.result : undefined);
      transaction.onabort = () =>
        reject(transaction.error ?? new Error("Draft file storage was interrupted."));
      transaction.onerror = () => reject(transaction.error);
    });
  } finally {
    db.close();
  }
}
