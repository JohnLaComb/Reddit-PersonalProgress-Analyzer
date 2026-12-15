(function (global) {
  'use strict';

  const ThreadBench = (global.ThreadBench = global.ThreadBench || {});

  const DB_NAME = 'threadbench_db';
  const DB_VERSION = 1;
  const CHUNK_SIZE = 500;

  let dbPromise = null;

  /**
   * Opens (and initializes if needed) the ThreadBench IndexedDB database.
   * @returns {Promise<IDBDatabase>}
   */
  function openDB() {
    if (dbPromise) return dbPromise;

    dbPromise = new Promise((resolve, reject) => {
      if (!global.indexedDB) {
        reject(new Error('IndexedDB is unavailable in this browser context.'));
        return;
      }

      const request = global.indexedDB.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = event.target.result;

        if (!db.objectStoreNames.contains('runs')) {
          const runsStore = db.createObjectStore('runs', { keyPath: 'runId' });
          runsStore.createIndex('by_updatedAt', 'updatedAt', { unique: false });
          runsStore.createIndex('by_fingerprint', 'fileFingerprint', { unique: false });
        }

        if (!db.objectStoreNames.contains('posts')) {
          const postsStore = db.createObjectStore('posts', { keyPath: 'uid' });
          postsStore.createIndex('by_run', 'runId', { unique: false });
          postsStore.createIndex('by_run_bucket', ['runId', 'bucket'], { unique: false });
        }

        if (!db.objectStoreNames.contains('extractions')) {
          const extStore = db.createObjectStore('extractions', { keyPath: 'uid' });
          extStore.createIndex('by_run', 'runId', { unique: false });
          extStore.createIndex('by_run_pass', ['runId', 'pass'], { unique: false });
        }
      };

      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          dbPromise = null;
        };
        resolve(db);
      };

      request.onerror = () => {
        dbPromise = null;
        reject(request.error || new Error('Failed to open IndexedDB.'));
      };
    });

    return dbPromise;
  }

  /**
   * Computes a deterministic fingerprint for an uploaded File object.
   * @param {File} file
   * @returns {string}
   */
  function computeFingerprint(file) {
    if (!file) return '';
    return `${file.name}::${file.size}::${file.lastModified || 0}`;
  }

  /**
   * Generates a unique run ID for a new analysis session.
   * @param {string} prefix
   * @returns {string}
   */
  function createRunId(prefix = 'run') {
    const rand = Math.random().toString(36).slice(2, 8);
    return `${prefix}_${Date.now()}_${rand}`;
  }

  /**
   * Saves or updates a run metadata record.
   * @param {object} runRecord
   * @returns {Promise<object>}
   */
  async function saveRun(runRecord) {
    const db = await openDB();
    const record = {
      ...runRecord,
      updatedAt: Date.now(),
      createdAt: runRecord.createdAt || Date.now()
    };

    return new Promise((resolve, reject) => {
      const tx = db.transaction('runs', 'readwrite');
      tx.objectStore('runs').put(record);
      tx.oncomplete = () => resolve(record);
      tx.onerror = () => reject(tx.error || new Error('Failed to save run metadata.'));
    });
  }

  /**
   * Fetches a single run metadata record by runId.
   * @param {string} runId
   * @returns {Promise<object|null>}
   */
  async function getRun(runId) {
    if (!runId) return null;
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('runs', 'readonly');
      const req = tx.objectStore('runs').get(runId);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error || new Error('Failed to read run record.'));
    });
  }

  /**
   * Lists all saved runs ordered by most recently updated first.
   * @returns {Promise<object[]>}
   */
  async function listRuns() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('runs', 'readonly');
      const req = tx.objectStore('runs').getAll();
      req.onsuccess = () => {
        const items = Array.isArray(req.result) ? req.result : [];
        items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        resolve(items);
      };
      req.onerror = () => reject(req.error || new Error('Failed to list saved runs.'));
    });
  }

  /**
   * Finds saved runs matching a file fingerprint.
   * @param {string} fingerprint
   * @returns {Promise<object[]>}
   */
  async function findRunsByFingerprint(fingerprint) {
    if (!fingerprint) return [];
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('runs', 'readonly');
      const index = tx.objectStore('runs').index('by_fingerprint');
      const req = index.getAll(fingerprint);
      req.onsuccess = () => {
        const items = Array.isArray(req.result) ? req.result : [];
        items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
        resolve(items);
      };
      req.onerror = () => reject(req.error || new Error('Failed to query runs by fingerprint.'));
    });
  }

  /**
   * Writes records into a store in chunked transactions to keep UI responsive.
   * @param {string} storeName
   * @param {object[]} records
   * @returns {Promise<number>}
   */
  async function putChunked(storeName, records) {
    if (!records || records.length === 0) return 0;
    const db = await openDB();

    for (let i = 0; i < records.length; i += CHUNK_SIZE) {
      const slice = records.slice(i, i + CHUNK_SIZE);
      await new Promise((resolve, reject) => {
        const tx = db.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        for (let j = 0; j < slice.length; j++) {
          store.put(slice[j]);
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error(`Failed chunked write to ${storeName}.`));
      });
    }
    return records.length;
  }

  /**
   * Saves normalized Stage-1 surviving posts for a run.
   * @param {string} runId
   * @param {object[]} posts
   * @returns {Promise<number>}
   */
  async function savePosts(runId, posts) {
    const keyed = posts.map((post) => ({
      ...post,
      runId,
      uid: `${runId}::${post.post_id}`
    }));
    return putChunked('posts', keyed);
  }

  /**
   * Replaces existing posts for a run before saving newly re-parsed posts.
   * @param {string} runId
   * @param {object[]} posts
   * @returns {Promise<number>}
   */
  async function replacePosts(runId, posts) {
    await deleteByRunFromStore('posts', runId);
    return savePosts(runId, posts);
  }

  /**
   * Retrieves all saved posts for a given runId, ordered chronologically.
   * @param {string} runId
   * @returns {Promise<object[]>}
   */
  async function getPosts(runId) {
    if (!runId) return [];
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('posts', 'readonly');
      const index = tx.objectStore('posts').index('by_run');
      const req = index.getAll(runId);
      req.onsuccess = () => {
        const posts = Array.isArray(req.result) ? req.result : [];
        posts.sort((a, b) => (a.created_utc || 0) - (b.created_utc || 0));
        resolve(posts);
      };
      req.onerror = () => reject(req.error || new Error('Failed to load posts from IndexedDB.'));
    });
  }

  /**
   * Saves Gemini extraction results for a specific pass ('pass1' | 'pass2').
   * @param {string} runId
   * @param {'pass1'|'pass2'} pass
   * @param {object[]} records
   * @returns {Promise<number>}
   */
  async function saveExtractions(runId, pass, records) {
    const keyed = records.map((rec) => ({
      ...rec,
      runId,
      pass,
      uid: `${runId}::${pass}::${rec.post_id}`
    }));
    return putChunked('extractions', keyed);
  }

  /**
   * Loads saved Gemini extraction results for a run (optionally filtered by pass).
   * @param {string} runId
   * @param {'pass1'|'pass2'} [pass]
   * @returns {Promise<object[]>}
   */
  async function getExtractions(runId, pass) {
    if (!runId) return [];
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('extractions', 'readonly');
      const store = tx.objectStore('extractions');
      const req = pass
        ? store.index('by_run_pass').getAll([runId, pass])
        : store.index('by_run').getAll(runId);

      req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
      req.onerror = () => reject(req.error || new Error('Failed to load extractions from IndexedDB.'));
    });
  }

  /**
   * Deletes all entries belonging to a runId from a given store via cursor.
   * @param {string} storeName
   * @param {string} runId
   * @returns {Promise<void>}
   */
  async function deleteByRunFromStore(storeName, runId) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeName, 'readwrite');
      const index = tx.objectStore(storeName).index('by_run');
      const req = index.openKeyCursor(IDBKeyRange.only(runId));

      req.onsuccess = (event) => {
        const cursor = event.target.result;
        if (cursor) {
          tx.objectStore(storeName).delete(cursor.primaryKey);
          cursor.continue();
        }
      };

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error(`Failed clearing ${storeName} for run ${runId}.`));
    });
  }

  /**
   * Deletes a saved run along with its associated posts and extractions.
   * @param {string} runId
   * @returns {Promise<void>}
   */
  async function deleteRun(runId) {
    if (!runId) return;
    await deleteByRunFromStore('posts', runId);
    await deleteByRunFromStore('extractions', runId);
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('runs', 'readwrite');
      tx.objectStore('runs').delete(runId);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error(`Failed deleting run ${runId}.`));
    });
  }

  /**
   * Wipes all ThreadBench data from IndexedDB.
   * @returns {Promise<void>}
   */
  async function clearAll() {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['runs', 'posts', 'extractions'], 'readwrite');
      tx.objectStore('runs').clear();
      tx.objectStore('posts').clear();
      tx.objectStore('extractions').clear();
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error || new Error('Failed to clear IndexedDB stores.'));
    });
  }

  ThreadBench.Storage = {
    openDB,
    computeFingerprint,
    createRunId,
    saveRun,
    getRun,
    listRuns,
    findRunsByFingerprint,
    savePosts,
    replacePosts,
    getPosts,
    saveExtractions,
    getExtractions,
    deleteRun,
    clearAll
  };
})(window);
