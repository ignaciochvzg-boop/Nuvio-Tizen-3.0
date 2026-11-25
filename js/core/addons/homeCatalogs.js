export function catalogRequiresExtras(catalog) {
  // Catalogs that cannot be requested without extra params (required search,
  // genre, ...) belong to the search/discover screens, not the home screen.
  return Array.isArray(catalog?.extra) && catalog.extra.some((entry) => Boolean(entry?.isRequired));
}

export function catalogShouldShowOnHome(catalog = {}) {
  // A required extra (search, genre, ...) makes the catalog unusable as a
  // parameterless Home row; AIOStreams/AIOMetadata also mark those catalogs
  // showInHome=false, but not every addon does.
  if (catalogRequiresExtras(catalog)) {
    return false;
  }
  return catalog?.hasExplicitShowInHome !== true || catalog?.showInHome === true;
}

export function catalogSupportsExtra(catalog = {}, name = "") {
  const target = String(name || "")
    .trim()
    .toLowerCase();
  if (!target) {
    return false;
  }
  return (
    (Array.isArray(catalog?.extra) &&
      catalog.extra.some(
        (entry) =>
          String(entry?.name || entry || "")
            .trim()
            .toLowerCase() === target
      )) ||
    (Array.isArray(catalog?.extraSupported) &&
      catalog.extraSupported.some(
        (entry) =>
          String(entry || "")
            .trim()
            .toLowerCase() === target
      )) ||
    (Array.isArray(catalog?.extraRequired) &&
      catalog.extraRequired.some(
        (entry) =>
          String(entry || "")
            .trim()
            .toLowerCase() === target
      ))
  );
}

function parseAndroidInt(value) {
  if (typeof value === "number") {
    if (!Number.isInteger(value)) {
      return null;
    }
  } else if (!/^[+-]?\d+$/.test(String(value ?? "").trim())) {
    return null;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= -2147483648 && parsed <= 2147483647
    ? parsed
    : null;
}

export function catalogSkipStep(catalog = {}, defaultStep = 100) {
  const fallback = parseAndroidInt(defaultStep);
  const safeFallback = fallback && fallback > 0 ? fallback : 100;
  const pageSize = parseAndroidInt(catalog?.pageSize);
  if (pageSize && pageSize > 0) {
    return pageSize;
  }

  const skipExtra = Array.isArray(catalog?.extra)
    ? catalog.extra.find(
        (entry) =>
          String(entry?.name || entry || "")
            .trim()
            .toLowerCase() === "skip"
      )
    : null;
  const numericOptions = (Array.isArray(skipExtra?.options) ? skipExtra.options : [])
    .map((option) => parseAndroidInt(option))
    .filter((option) => option !== null && option >= 0)
    .filter((option, index, values) => values.indexOf(option) === index)
    .sort((left, right) => left - right);
  let minimumPositiveDifference = null;
  for (let index = 1; index < numericOptions.length; index += 1) {
    const step = numericOptions[index] - numericOptions[index - 1];
    if (step > 0) {
      minimumPositiveDifference =
        minimumPositiveDifference === null ? step : Math.min(minimumPositiveDifference, step);
    }
  }
  return minimumPositiveDifference || safeFallback;
}

export function buildCatalogOrderKey(addonId, type, catalogId) {
  return `${addonId}_${type}_${catalogId}`;
}

export function buildCatalogDisableKey(addonBaseUrl, type, catalogId, catalogName) {
  return `${addonBaseUrl}_${type}_${catalogId}_${catalogName}`;
}

// La clave canónica con la que las pantallas deshabilitan un catálogo: tiene
// que ser exactamente la que el sync deriva de los ítems (syncItemKey), o el
// blob remoto y la lista local viven en espacios de claves distintos.
export function catalogToggleKey(item = {}) {
  return String(item?.key || item?.disableKey || "").trim();
}

// ¿Representa esta clave huérfana (id de catálogo antiguo) a la entrada dada?
// Confianza por identidad: misma base + tipo + nombre, o — para claves de
// orden, que no llevan nombre — el mismo addon + tipo con candidato único.
export function matchEntryForOrphanKey(orphanKey, entries = []) {
  const byName = (entries || []).filter((entry) => {
    if (!entry || entry.isCollection) {
      return false;
    }
    const baseUrl = String(entry.addonBaseUrl || "").trim();
    const name = String(entry.originalCatalogName || "").trim();
    if (!baseUrl || !name) {
      return false;
    }
    const prefix = `${baseUrl}_${entry.type}_`;
    const suffix = `_${name}`;
    return (
      orphanKey.startsWith(prefix) &&
      orphanKey.endsWith(suffix) &&
      orphanKey.length > prefix.length + suffix.length
    );
  });
  if (byName.length === 1) {
    return byName[0];
  }
  if (byName.length > 1) {
    return null;
  }
  const byPrefix = (entries || []).filter((entry) => {
    if (!entry || entry.isCollection) {
      return false;
    }
    const addonId = String(entry.addonId || "").trim();
    if (!addonId) {
      return false;
    }
    return orphanKey.startsWith(`${addonId}_${entry.type}_`) && orphanKey !== entry.key;
  });
  return byPrefix.length === 1 ? byPrefix[0] : null;
}

// Herencia de deshabilitado: cuando el addon cambia los ids de sus catálogos
// (o su baseUrl), la clave guardada queda huérfana y el catálogo nuevo nacería
// habilitado. Si otra clave deshabilitada tiene la misma identidad
// (addon + tipo + nombre normalizado), la entrada nueva nace deshabilitada.
export function inheritDisabledKeys(entries = [], disabledKeys = []) {
  const disabled = new Set(
    (disabledKeys || []).map((key) => String(key || "").trim()).filter(Boolean)
  );
  if (!disabled.size) {
    return disabled;
  }
  const covered = (entry) => disabled.has(entry.key) || disabled.has(entry.disableKey);
  const orphans = [...disabled].filter(
    (key) =>
      !(entries || []).some((entry) => entry && (entry.key === key || entry.disableKey === key))
  );
  orphans.forEach((orphan) => {
    const candidates = (entries || []).filter((entry) => entry && !covered(entry));
    const match = matchEntryForOrphanKey(orphan, candidates);
    if (match) {
      disabled.add(match.key);
    }
  });
  return disabled;
}

export function buildCollectionOrderKey(collectionId) {
  const id = String(collectionId || "").trim();
  return id ? `collection_${id}` : "";
}

export function toDisplayTypeLabel(value) {
  const raw = String(value || "").trim();
  if (!raw) {
    return "";
  }
  return raw.charAt(0).toUpperCase() + raw.slice(1).toLowerCase();
}

function customTitleForKey(customTitles = {}, key = "") {
  return String(customTitles?.[key] || "").trim();
}

export function buildOrderedCatalogItems(
  addons,
  savedOrderKeys = [],
  disabledKeys = [],
  customTitles = {}
) {
  return buildOrderedHomeCatalogItems(addons, [], savedOrderKeys, disabledKeys, customTitles);
}

export function buildOrderedHomeCatalogItems(
  addons,
  collections = [],
  savedOrderKeys = [],
  disabledKeys = [],
  customTitles = {}
) {
  const defaultEntries = [];
  const seenKeys = new Set();

  (addons || []).forEach((addon) => {
    (addon.catalogs || [])
      .filter((catalog) => catalogShouldShowOnHome(catalog))
      .forEach((catalog) => {
        const key = buildCatalogOrderKey(addon.id, catalog.apiType, catalog.id);
        if (seenKeys.has(key)) {
          return;
        }
        seenKeys.add(key);
        defaultEntries.push({
          key,
          disableKey: buildCatalogDisableKey(
            addon.baseUrl,
            catalog.apiType,
            catalog.id,
            catalog.name
          ),
          addonBaseUrl: addon.baseUrl,
          addonId: addon.id,
          addonName: addon.displayName,
          catalogId: catalog.id,
          catalogName: customTitleForKey(customTitles, key) || catalog.name,
          originalCatalogName: catalog.name,
          type: catalog.apiType,
          isDisabled: false
        });
      });
  });

  (collections || []).forEach((collection) => {
    const key = buildCollectionOrderKey(collection?.id);
    if (!key || seenKeys.has(key)) {
      return;
    }
    seenKeys.add(key);
    const folderCount = Array.isArray(collection?.folders) ? collection.folders.length : 0;
    defaultEntries.push({
      key,
      disableKey: key,
      addonBaseUrl: "",
      addonId: "",
      addonName: folderCount === 1 ? "1 folder" : `${folderCount} folders`,
      catalogId: collection.id,
      catalogName: customTitleForKey(customTitles, key) || collection.title,
      originalCatalogName: collection.title,
      type: "collection",
      isCollection: true,
      collectionId: collection.id,
      isDisabled: false
    });
  });

  const entryByKey = new Map(defaultEntries.map((entry) => [entry.key, entry]));
  // Efectivo = lista guardada + herencia por identidad para claves huérfanas.
  const disabledSet = inheritDisabledKeys(defaultEntries, disabledKeys);
  const defaultOrderKeys = defaultEntries.map((entry) => entry.key);
  const savedValid = (savedOrderKeys || []).filter(
    (key, index, array) => array.indexOf(key) === index && entryByKey.has(key)
  );
  const savedSet = new Set(savedValid);
  const effectiveOrder = [...savedValid, ...defaultOrderKeys.filter((key) => !savedSet.has(key))];

  function isEntryDisabled(entry) {
    return disabledSet.has(entry.disableKey) || disabledSet.has(entry.key);
  }

  return effectiveOrder
    .map((key) => entryByKey.get(key))
    .filter(Boolean)
    .map((entry, index, array) => ({
      ...entry,
      disableKey:
        disabledSet.has(entry.key) && !disabledSet.has(entry.disableKey)
          ? entry.key
          : entry.disableKey,
      isDisabled: isEntryDisabled(entry),
      canMoveUp: index > 0,
      canMoveDown: index < array.length - 1
    }));
}
