export async function savedQuestion(mode, value) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('line-test-input', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('questions');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  return new Promise((resolve, reject) => {
    const tx = db.transaction('questions', mode === 'get' ? 'readonly' : 'readwrite');
    const store = tx.objectStore('questions');
    const request = mode === 'get' ? store.get('latest') :
      mode === 'put' ? store.put(value, 'latest') : store.delete('latest');
    tx.oncomplete = () => { db.close(); resolve(request.result); };
    tx.onabort = () => { db.close(); reject(tx.error); };
  });
}
