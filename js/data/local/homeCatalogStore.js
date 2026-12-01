import { createProfileScopedStore } from "./profileScopedStore.js";
import { catalogToggleKey } from "../../core/addons/homeCatalogs.js";

const KEY = "homeCatalogPrefs";

const DEFAULTS = {
  order: [],
  disabled: [],
  customTitles: {},
  disabledUpdatedAt: {}
};

function unique(array) {
  return Array.from(new Set(array || []));
}

function sameArray(left = [], right = []) {
  if (left.length !== right.length) {
    return false;
  }
  return left.every((entry, index) => entry === right[index]);
}

function normalizeCustomTitles(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return Object.entries(value).reduce((accumulator, [key, title]) => {
    const normalizedKey = String(key || "").trim();
    const normalizedTitle = String(title || "").trim();
    if (normalizedKey && normalizedTitle) {
      accumulator[normalizedKey] = normalizedTitle;
    }
    return accumulator;
  }, {});
}

// Marca por clave de cuándo cambió el estado de deshabilitado por decisión
// local. applyPayload la compara con blob.updatedAt: si la marca local es más
// reciente (o hay un push pendiente), lo local gana y el remoto no reactiva.
function normalizeDisabledUpdatedAt(value = {}) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  return Object.entries(value).reduce((accumulator, [key, timestamp]) => {
    const normalizedKey = String(key || "").trim();
    const parsed = Number(timestamp);
    if (normalizedKey && Number.isFinite(parsed) && parsed > 0) {
      accumulator[normalizedKey] = parsed;
    }
    return accumulator;
  }, {});
}

function sameObject(left = {}, right = {}) {
  const leftKeys = Object.keys(left || {}).sort();
  const rightKeys = Object.keys(right || {}).sort();
  if (!sameArray(leftKeys, rightKeys)) {
    return false;
  }
  return leftKeys.every((key) => left[key] === right[key]);
}

function normalizeHomeCatalogPrefs(value = {}) {
  return {
    order: unique(Array.isArray(value.order) ? value.order : []),
    disabled: unique(Array.isArray(value.disabled) ? value.disabled : []),
    customTitles: normalizeCustomTitles(value.customTitles || value.custom_titles),
    disabledUpdatedAt: normalizeDisabledUpdatedAt(value.disabledUpdatedAt)
  };
}

const store = createProfileScopedStore({
  key: KEY,
  normalize: normalizeHomeCatalogPrefs
});

function queueHomeCatalogSettingsSync(profileId = null) {
  import("../../core/profile/homeCatalogSettingsSyncService.js")
    .then(({ HomeCatalogSettingsSyncService }) =>
      HomeCatalogSettingsSyncService.triggerPush(profileId)
    )
    .catch((error) => {
      console.warn("Home catalog settings sync enqueue failed", error);
    });
}

export const HomeCatalogStore = {
  getForProfile(profileId) {
    return store.getForProfile(profileId);
  },

  get() {
    return store.get();
  },

  setForProfile(profileId, partial, options = {}) {
    const current = this.getForProfile(profileId);
    const next = normalizeHomeCatalogPrefs({
      ...current,
      ...(partial || {})
    });
    if (
      sameArray(current.order, next.order) &&
      sameArray(current.disabled, next.disabled) &&
      sameObject(current.customTitles, next.customTitles)
    ) {
      return;
    }
    let toWrite = next;
    // Cambio de usuario (no un pull silencioso): sellar por clave las claves
    // cuyo estado cambió para que applyPayload pueda decidir quién gana.
    if (!options.silentSync && !sameArray(current.disabled, next.disabled)) {
      const stamp = Date.now();
      const changedKeys = new Set([
        ...current.disabled.filter((key) => !next.disabled.includes(key)),
        ...next.disabled.filter((key) => !current.disabled.includes(key))
      ]);
      if (changedKeys.size > 0) {
        const stamps = { ...(next.disabledUpdatedAt || {}) };
        changedKeys.forEach((key) => {
          stamps[key] = stamp;
        });
        toWrite = { ...next, disabledUpdatedAt: stamps };
      }
    }
    store.replaceForProfile(profileId, toWrite, options);
    if (!options.silentSync) {
      queueHomeCatalogSettingsSync(profileId);
    }
  },

  set(partial, { silentSync = false, profileId = null } = {}) {
    this.setForProfile(profileId, partial, { silentSync });
  },

  isDisabled(key) {
    return this.get().disabled.includes(key);
  },

  // API del upstream; mantener por compatibilidad con merges. Alterna la clave
  // canónica (catalogToggleKey): la pantalla puede traer el key con espacios o
  // con el formato legado, y la escritura tiene que caer en el mismo espacio
  // de claves que el sync (syncItemKey) o el blob remoto no la reconoce.
  toggleDisabled(key, options = {}) {
    const toggleKey = catalogToggleKey({ key });
    if (!toggleKey) {
      return;
    }
    const current = this.get();
    const disabled = current.disabled.includes(toggleKey)
      ? current.disabled.filter((item) => item !== toggleKey)
      : [...current.disabled, toggleKey];
    this.set({ disabled }, options);
  },

  setOrder(order, options = {}) {
    this.set({ order: unique(order || []) }, options);
  },

  setCustomTitles(customTitles, options = {}) {
    this.set({ customTitles: normalizeCustomTitles(customTitles) }, options);
  },

  ensureOrderKeys(keys) {
    const current = this.get();
    const saved = unique(current.order || []).filter(Boolean);
    const savedSet = new Set(saved);
    const missing = unique(keys || []).filter((key) => key && !savedSet.has(key));
    const next = [...saved, ...missing];
    if (!sameArray(current.order, next)) {
      this.set({ order: next }, { silentSync: true });
    }
    return next;
  },

  reset(options = {}) {
    store.replaceForProfile(options.profileId || null, DEFAULTS, {
      silentSync: Boolean(options.silentSync)
    });
  }
};
