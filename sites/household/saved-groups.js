// The groups joined in this browser, so a buyer can close the tab and come back for the result.
//
// Each entry holds what returning needs: the group, the signed records exactly as sent, the
// relay's signed acknowledgements, and the signing identity. The private key is a
// non-extractable CryptoKey, which IndexedDB can store without any script being able to read
// it out. The buyer's private limit is never stored.
//
// Storage can be missing (private windows) or cleared by the browser later, so every caller
// has to cope with these functions throwing, and the receipt link works without them.

const DATABASE = 'accord';
const STORE = 'groups';

const settled = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

async function withStore(mode, task) {
  const opening = indexedDB.open(DATABASE, 1);
  opening.onupgradeneeded = () => opening.result.createObjectStore(STORE, {keyPath: 'coalition_id'});
  const database = await settled(opening);
  try {
    const transaction = database.transaction(STORE, mode);
    const finished = new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error);
    });
    finished.catch(() => {}); // Reported below, or by the request that caused it.
    const result = await settled(task(transaction.objectStore(STORE)));
    await finished;
    return result;
  } finally {
    database.close();
  }
}

/**
 * Save a group only if this browser has no entry for it yet. Two tabs joining at once can't
 * both succeed, so one person isn't counted twice from one browser.
 *
 * :return: true if saved, false if the group was already there.
 */
export async function addGroup(group) {
  try {
    await withStore('readwrite', (store) => store.add(group));
    return true;
  } catch (error) {
    if (error?.name === 'ConstraintError') return false;
    throw error;
  }
}

/** Replace a group's entry. */
export const updateGroup = (group) => withStore('readwrite', (store) => store.put(group));

/** One group's entry, or undefined. */
export const savedGroup = (coalitionId) => withStore('readonly', (store) => store.get(coalitionId));

/** Forget a group the relay refused. */
export const removeGroup = (coalitionId) => withStore('readwrite', (store) => store.delete(coalitionId));

/** Every saved group, newest first. */
export const savedGroups = async () => (await withStore('readonly', (store) => store.getAll()))
  .sort((a, b) => b.joined_at.localeCompare(a.joined_at));
