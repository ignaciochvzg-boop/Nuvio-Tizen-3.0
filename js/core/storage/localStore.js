import { LocalStoreBackup } from "./localStoreBackup.js";
import { compactLocalStorage, isStorageQuotaError } from "./localStorageCompaction.js";

let storageRevision = 0;
const revisions = new Map();
let clearRevision = 0;

function bumpRevision(key) {
  revisions.set(key, ++storageRevision);
}

LocalStoreBackup.setOnKeyRestored(bumpRevision);

export const LocalStore = {
  revision(key) {
    return revisions.get(key) || clearRevision;
  },
  get(key, defaultValue = null) {
    try {
      const value = localStorage.getItem(key);
      return value !== null ? JSON.parse(value) : defaultValue;
    } catch (e) {
      console.error("LocalStore get error:", e);
      return defaultValue;
    }
  },

  set(key, value) {
    let rawValue;
    try {
      rawValue = JSON.stringify(value);
    } catch (e) {
      console.error("LocalStore set error:", e);
      return;
    }
    try {
      localStorage.setItem(key, rawValue);
      revisions.set(key, ++storageRevision);
      if (typeof rawValue === "string") {
        LocalStoreBackup.scheduleSet(key, rawValue);
      }
    } catch (e) {
      // FASE 5: con la cuota llena se liberan solo caches reconstruibles y se
      // reintenta una vez; el dato del usuario que se está guardando manda.
      if (isStorageQuotaError(e) && compactLocalStorage() > 0) {
        try {
          localStorage.setItem(key, rawValue);
          revisions.set(key, ++storageRevision);
          if (typeof rawValue === "string") {
            LocalStoreBackup.scheduleSet(key, rawValue);
          }
          return;
        } catch (retryError) {
          console.error("LocalStore set error:", retryError);
          return;
        }
      }
      console.error("LocalStore set error:", e);
    }
  },

  remove(key) {
    localStorage.removeItem(key);
    revisions.set(key, ++storageRevision);
    LocalStoreBackup.remove(key);
  },

  clear() {
    localStorage.clear();
    revisions.clear();
    clearRevision = ++storageRevision;
    LocalStoreBackup.clear();
  }
};
