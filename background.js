const ENDPOINT_BY_TYPE = {
  app: "prices/by-steam-app-id",
  sub: "prices/by-steam-sub-id",
  bundle: "prices/by-steam-bundle-id"
};

const REGION_FORMATS = {
  au: { locale: "en-AU", currency: "AUD" },
  br: { locale: "pt-BR", currency: "BRL" },
  ca: { locale: "en-CA", currency: "CAD" },
  ch: { locale: "de-CH", currency: "CHF" },
  eu: { locale: "en-IE", currency: "EUR" },
  gb: { locale: "en-GB", currency: "GBP" },
  pl: { locale: "pl-PL", currency: "PLN" },
  ru: { locale: "ru-RU", currency: "RUB" },
  tr: { locale: "tr-TR", currency: "TRY" },
  us: { locale: "en-US", currency: "USD" }
};

const VALIDATION_APP_ID = "413150";
const cache = new Map();
const CACHE_TTL_MS = 60 * 60 * 1000;
const STORAGE_CACHE_PREFIX = "ggDealsCache:";
const requestState = new Map();
const batchRequestState = new Map();
const API_REQUEST_COOLDOWN_MS = 1000;

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "openOptions") {
    chrome.runtime.openOptionsPage();
    sendResponse({ ok: true });
    return false;
  }

  if (message?.type === "fetchDeal") {
    fetchDeal(message)
      .then(sendResponse)
      .catch((error) => {
        sendResponse({
          ok: false,
          error: "unexpected_error",
          message: error?.message || "Nieoczekiwany blad podczas pobierania danych z GG.deals."
        });
      });

    return true;
  }

  if (message?.type === "fetchDealsBatch") {
    fetchDealsBatch(message)
      .then(sendResponse)
      .catch((error) => {
        sendResponse({
          ok: false,
          error: "unexpected_error",
          message: error?.message || "Nieoczekiwany blad podczas pobierania danych z GG.deals."
        });
      });

    return true;
  }

  if (message?.type === "validateApiKey") {
    validateApiKey(message)
      .then(sendResponse)
      .catch((error) => {
        sendResponse({
          validation: {
            key: String(message?.apiKey || "").trim(),
            valid: false,
            checkedAt: Date.now(),
            message: error?.message || "Nie udalo sie zweryfikowac klucza API."
          }
        });
      });

    return true;
  }

  return false;
});

async function fetchDeal({ steamId, steamType = "app", detectedRegion }) {
  const settings = await chrome.storage.local.get({
    apiKey: "",
    region: ""
  });

  const apiKey = settings.apiKey.trim();
  if (!apiKey) {
    return {
      ok: false,
      error: "missing_api_key",
      message: "Dodaj klucz API GG.deals w ustawieniach rozszerzenia."
    };
  }

  const itemType = ENDPOINT_BY_TYPE[steamType] ? steamType : "app";
  const region = normalizeRegion(settings.region) || normalizeRegion(detectedRegion) || "pl";
  const cacheKey = `${itemType}:${steamId}:${region}`;
  const cachedResult = await getCachedResult(cacheKey);

  if (cachedResult) {
    return { ok: true, result: cachedResult };
  }

  const requestKey = `${cacheKey}:${apiKey}`;
  const currentRequestState = requestState.get(requestKey);
  const now = Date.now();

  if (currentRequestState?.pendingPromise) {
    return currentRequestState.pendingPromise;
  }

  if (
    currentRequestState?.lastResponse &&
    currentRequestState?.lastCompletedAt &&
    now - currentRequestState.lastCompletedAt < API_REQUEST_COOLDOWN_MS
  ) {
    return currentRequestState.lastResponse;
  }

  const pendingPromise = runApiRequest({
    apiKey,
    cacheKey,
    itemType,
    region,
    requestKey,
    steamId
  });

  requestState.set(requestKey, {
    ...currentRequestState,
    pendingPromise
  });

  return pendingPromise;
}

async function runApiRequest({ apiKey, cacheKey, itemType, region, requestKey, steamId }) {
  let finalResponse;

  try {
    const endpoint = ENDPOINT_BY_TYPE[itemType];
    const url = new URL(`https://api.gg.deals/v1/${endpoint}/`);
    url.search = new URLSearchParams({
      ids: String(steamId),
      key: apiKey,
      region
    }).toString();

    let response;
    let payload;

    try {
      response = await fetch(url.toString(), {
        headers: {
          Accept: "application/json"
        }
      });
      payload = await safeParseJson(response);
      await persistSeenRateLimit(apiKey, response);
    } catch (_error) {
      finalResponse = {
        ok: false,
        error: "network_error",
        message: "Nie udalo sie polaczyc z GG.deals API."
      };
      return finalResponse;
    }

    if (!response.ok || payload?.success === false) {
      finalResponse = mapApiError(response.status, payload?.data?.message);
      return finalResponse;
    }

    const rawItem = payload?.data?.[steamId];
    if (!rawItem) {
      finalResponse = {
        ok: false,
        error: "not_found",
        message: "Brak danych GG.deals dla tej gry."
      };
      return finalResponse;
    }

    const result = shapeDealResult(rawItem, {
      region,
      steamId,
      steamType: itemType
    });

    if (!result) {
      finalResponse = {
        ok: false,
        error: "missing_prices",
        message: "GG.deals nie zwrocilo aktualnej ceny dla tej gry."
      };
      return finalResponse;
    }

    await storeCachedResults(new Map([[cacheKey, result]]));

    finalResponse = { ok: true, result };
    return finalResponse;
  } finally {
    requestState.set(requestKey, {
      lastCompletedAt: Date.now(),
      lastResponse: finalResponse || {
        ok: false,
        error: "unexpected_error",
        message: "Nieoczekiwany blad podczas pobierania danych z GG.deals."
      },
      pendingPromise: null
    });
  }
}

async function fetchDealsBatch({ steamIds, steamType = "app", detectedRegion }) {
  const settings = await chrome.storage.local.get({
    apiKey: "",
    region: ""
  });

  const apiKey = settings.apiKey.trim();
  if (!apiKey) {
    return {
      ok: false,
      error: "missing_api_key",
      message: "Dodaj klucz API GG.deals w ustawieniach rozszerzenia."
    };
  }

  const itemType = ENDPOINT_BY_TYPE[steamType] ? steamType : "app";
  const region = normalizeRegion(settings.region) || normalizeRegion(detectedRegion) || "pl";
  const ids = [...new Set((steamIds || []).map((id) => String(id).trim()).filter((id) => /^\d+$/.test(id)))];

  if (!ids.length) {
    return { ok: true, results: {} };
  }

  const results = {};
  const missingIds = [];
  const cacheKeys = ids.map((steamId) => `${itemType}:${steamId}:${region}`);
  const cachedResults = await getCachedResults(cacheKeys);

  for (const steamId of ids) {
    const cacheKey = `${itemType}:${steamId}:${region}`;
    const cachedResult = cachedResults.get(cacheKey);

    if (cachedResult) {
      results[steamId] = cachedResult;
      continue;
    }

    missingIds.push(steamId);
  }

  if (!missingIds.length) {
    return { ok: true, results };
  }

  const chunks = chunkArray(missingIds, 25);
  for (const chunk of chunks) {
    const chunkResponse = await fetchDealsBatchChunk({
      apiKey,
      itemType,
      region,
      steamIds: chunk
    });

    if (!chunkResponse.ok) {
      return chunkResponse;
    }

    Object.assign(results, chunkResponse.results);
  }

  return { ok: true, results };
}

async function fetchDealsBatchChunk({ apiKey, itemType, region, steamIds }) {
  const requestKey = `${itemType}:${region}:${steamIds.join(",")}:${apiKey}`;
  const currentState = batchRequestState.get(requestKey);
  const now = Date.now();

  if (currentState?.pendingPromise) {
    return currentState.pendingPromise;
  }

  if (
    currentState?.lastResponse &&
    currentState?.lastCompletedAt &&
    now - currentState.lastCompletedAt < API_REQUEST_COOLDOWN_MS
  ) {
    return currentState.lastResponse;
  }

  const pendingPromise = runBatchApiRequest({
    apiKey,
    itemType,
    region,
    requestKey,
    steamIds
  });

  batchRequestState.set(requestKey, {
    ...currentState,
    pendingPromise
  });

  return pendingPromise;
}

async function runBatchApiRequest({ apiKey, itemType, region, requestKey, steamIds }) {
  let finalResponse;
  const resultsToCache = new Map();

  try {
    const endpoint = ENDPOINT_BY_TYPE[itemType];
    const url = new URL(`https://api.gg.deals/v1/${endpoint}/`);
    url.search = new URLSearchParams({
      ids: steamIds.join(","),
      key: apiKey,
      region
    }).toString();

    let response;
    let payload;

    try {
      response = await fetch(url.toString(), {
        headers: {
          Accept: "application/json"
        }
      });
      payload = await safeParseJson(response);
      await persistSeenRateLimit(apiKey, response);
    } catch (_error) {
      finalResponse = {
        ok: false,
        error: "network_error",
        message: "Nie udalo sie polaczyc z GG.deals API."
      };
      return finalResponse;
    }

    if (!response.ok || payload?.success === false) {
      finalResponse = mapApiError(response.status, payload?.data?.message);
      return finalResponse;
    }

    const results = {};

    for (const steamId of steamIds) {
      const rawItem = payload?.data?.[steamId];
      if (!rawItem) {
        continue;
      }

      const result = shapeDealResult(rawItem, {
        region,
        steamId,
        steamType: itemType
      });

      if (!result) {
        continue;
      }

      resultsToCache.set(`${itemType}:${steamId}:${region}`, result);

      results[steamId] = result;
    }

    if (resultsToCache.size) {
      await storeCachedResults(resultsToCache);
    }

    finalResponse = {
      ok: true,
      results
    };
    return finalResponse;
  } finally {
    batchRequestState.set(requestKey, {
      lastCompletedAt: Date.now(),
      lastResponse: finalResponse || {
        ok: false,
        error: "unexpected_error",
        message: "Nieoczekiwany blad podczas pobierania danych z GG.deals."
      },
      pendingPromise: null
    });
  }
}

async function validateApiKey({ apiKey, region }) {
  const normalizedApiKey = String(apiKey || "").trim();
  const normalizedRegion = normalizeRegion(region) || "pl";

  if (!normalizedApiKey) {
    return {
      validation: {
        key: "",
        valid: false,
        checkedAt: Date.now(),
        message: "Wpisz klucz API GG.deals."
      }
    };
  }

  const url = new URL(`https://api.gg.deals/v1/${ENDPOINT_BY_TYPE.app}/`);
  url.search = new URLSearchParams({
    ids: VALIDATION_APP_ID,
    key: normalizedApiKey,
    region: normalizedRegion
  }).toString();

  let response;
  let payload;

  try {
    response = await fetch(url.toString(), {
      headers: {
        Accept: "application/json"
      }
    });
    payload = await safeParseJson(response);
  } catch (_error) {
    return {
      validation: {
        key: normalizedApiKey,
        valid: false,
        checkedAt: Date.now(),
        message: "Nie udalo sie zweryfikowac klucza API."
      }
    };
  }

  const rateLimit = extractRateLimitInfo(response);
  const isValid =
    response.ok &&
    payload?.success === true &&
    payload?.data &&
    Object.prototype.hasOwnProperty.call(payload.data, VALIDATION_APP_ID);

  return {
    validation: {
      key: normalizedApiKey,
      valid: isValid,
      checkedAt: Date.now(),
      message: isValid
        ? "Klucz API jest prawidlowy."
        : mapApiError(response.status, payload?.data?.message).message,
      rateLimit
    }
  };
}

function shapeDealResult(item, { region, steamId, steamType }) {
  const prices = item.prices || {};
  const retailValue = parseNumber(prices.currentRetail);
  const keyshopValue = parseNumber(prices.currentKeyshops);
  const candidates = [];

  if (retailValue !== null) {
    candidates.push({
      type: "official",
      label: "oficjalne sklepy",
      value: retailValue
    });
  }

  if (keyshopValue !== null) {
    candidates.push({
      type: "keyshop",
      label: "keyshopy",
      value: keyshopValue
    });
  }

  if (!candidates.length) {
    return null;
  }

  const lowest = candidates.reduce((best, current) => {
    return current.value < best.value ? current : best;
  });

  return {
    currentKeyshops: keyshopValue,
    currentRetail: retailValue,
    historicalKeyshops: parseNumber(prices.historicalKeyshops),
    historicalRetail: parseNumber(prices.historicalRetail),
    lowestPrice: lowest.value,
    lowestPriceText: formatPrice(lowest.value, region, prices.currency),
    lowestType: lowest.type,
    lowestTypeLabel: lowest.label,
    region,
    url: item.url || `https://gg.deals/steam/${steamType}/${steamId}/`
  };
}

async function getCachedResult(cacheKey) {
  const memoryResult = getFreshMemoryResult(cacheKey);
  if (memoryResult) {
    return memoryResult;
  }

  const persistentResults = await getCachedResults([cacheKey]);
  return persistentResults.get(cacheKey) || null;
}

async function getCachedResults(cacheKeys) {
  const results = new Map();
  const missingKeys = [];

  for (const cacheKey of cacheKeys) {
    const memoryResult = getFreshMemoryResult(cacheKey);
    if (memoryResult) {
      results.set(cacheKey, memoryResult);
      continue;
    }

    missingKeys.push(cacheKey);
  }

  if (!missingKeys.length) {
    return results;
  }

  const storageKeys = missingKeys.map(toStorageCacheKey);
  const storedEntries = await chrome.storage.local.get(storageKeys);
  const staleStorageKeys = [];

  for (const cacheKey of missingKeys) {
    const storageKey = toStorageCacheKey(cacheKey);
    const entry = storedEntries[storageKey];

    if (!isFreshCacheEntry(entry)) {
      if (entry) {
        staleStorageKeys.push(storageKey);
      }
      continue;
    }

    cache.set(cacheKey, entry);
    results.set(cacheKey, entry.result);
  }

  if (staleStorageKeys.length) {
    await chrome.storage.local.remove(staleStorageKeys);
  }

  return results;
}

async function storeCachedResults(resultsByCacheKey) {
  const expiresAt = Date.now() + CACHE_TTL_MS;
  const storagePayload = {};

  for (const [cacheKey, result] of resultsByCacheKey.entries()) {
    const entry = {
      expiresAt,
      result
    };

    cache.set(cacheKey, entry);
    storagePayload[toStorageCacheKey(cacheKey)] = entry;
  }

  await chrome.storage.local.set(storagePayload);
}

async function persistSeenRateLimit(apiKey, response) {
  const rateLimit = extractRateLimitInfo(response);
  if (!rateLimit) {
    return;
  }

  const { apiKeyValidation = null } = await chrome.storage.local.get({
    apiKeyValidation: null
  });

  if (!apiKeyValidation?.valid || apiKeyValidation.key !== apiKey) {
    return;
  }

  const previous = apiKeyValidation.rateLimit || null;
  const unchanged =
    previous?.limit === rateLimit.limit &&
    previous?.remaining === rateLimit.remaining &&
    previous?.reset === rateLimit.reset;

  if (unchanged) {
    return;
  }

  await chrome.storage.local.set({
    apiKeyValidation: {
      ...apiKeyValidation,
      rateLimit
    }
  });
}

function extractRateLimitInfo(response) {
  const limit = parseIntegerHeader(response.headers.get("x-ratelimit-limit"));
  const remaining = parseIntegerHeader(response.headers.get("x-ratelimit-remaining"));
  const reset = parseIntegerHeader(response.headers.get("x-ratelimit-reset"));

  if (limit === null || remaining === null) {
    return null;
  }

  return {
    limit,
    remaining,
    reset,
    used: Math.max(0, limit - remaining)
  };
}

function parseIntegerHeader(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  const parsed = Number.parseInt(String(value), 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function getFreshMemoryResult(cacheKey) {
  const entry = cache.get(cacheKey);

  if (!isFreshCacheEntry(entry)) {
    if (entry) {
      cache.delete(cacheKey);
    }
    return null;
  }

  return entry.result;
}

function isFreshCacheEntry(entry) {
  return Boolean(entry?.result) && Number.isFinite(entry?.expiresAt) && entry.expiresAt > Date.now();
}

function toStorageCacheKey(cacheKey) {
  return `${STORAGE_CACHE_PREFIX}${cacheKey}`;
}

function parseNumber(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }

  const parsed = Number.parseFloat(String(value).replace(",", "."));
  return Number.isFinite(parsed) ? parsed : null;
}

function chunkArray(items, size) {
  const chunks = [];

  for (let index = 0; index < items.length; index += size) {
    chunks.push(items.slice(index, index + size));
  }

  return chunks;
}

function formatPrice(value, region, currencyHint) {
  if (value === 0) {
    return "Darmo";
  }

  const preferredFormat = REGION_FORMATS[region];
  const hintedFormat = currencyHint
    ? {
        locale: preferredFormat?.locale || "en-US",
        currency: String(currencyHint).toUpperCase()
      }
    : null;
  const format = preferredFormat || hintedFormat;

  if (!format) {
    return `${value.toFixed(2)}`;
  }

  try {
    return new Intl.NumberFormat(format.locale, {
      style: "currency",
      currency: format.currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }).format(value);
  } catch (_error) {
    return `${value.toFixed(2)}`;
  }
}

function normalizeRegion(region) {
  const normalized = String(region || "").trim().toLowerCase();
  return normalized || "";
}

async function safeParseJson(response) {
  const text = await response.text();
  if (!text) {
    return null;
  }

  try {
    return JSON.parse(text);
  } catch (_error) {
    return null;
  }
}

function mapApiError(status, message) {
  const normalizedMessage = String(message || "").toLowerCase();

  if (status === 400 && normalizedMessage.includes("confirm your email")) {
    return {
      ok: false,
      error: "email_confirmation_required",
      message: "Potwierdz adres e-mail w koncie GG.deals, zanim uzyjesz tego klucza API."
    };
  }

  if (status === 400) {
    return {
      ok: false,
      error: "bad_request",
      message: message || "GG.deals odrzucilo zapytanie. Sprawdz klucz API i region."
    };
  }

  if (status === 401 || status === 403) {
    return {
      ok: false,
      error: "unauthorized",
      message: "GG.deals nie zaakceptowalo klucza API."
    };
  }

  if (status === 404) {
    return {
      ok: false,
      error: "not_found",
      message: "GG.deals nie znalazlo danych dla tej gry."
    };
  }

  if (status === 429) {
    return {
      ok: false,
      error: "rate_limited",
      message: "GG.deals API chwilowo ograniczylo liczbe zapytan. Sprobuj ponownie za chwile."
    };
  }

  return {
    ok: false,
    error: "api_error",
    message: message || `GG.deals API zwrocilo blad HTTP ${status}.`
  };
}
