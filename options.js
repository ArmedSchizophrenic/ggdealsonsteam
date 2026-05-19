const form = document.getElementById("settings-form");
const apiKeyInput = document.getElementById("api-key");
const apiKeyMetaElement = document.getElementById("api-key-meta");
const regionInput = document.getElementById("region");
const showKeyInput = document.getElementById("show-key");
const statusElement = document.getElementById("status");

let currentSettings = {
  apiKey: "",
  region: ""
};

let currentValidation = null;

void loadSettings();

showKeyInput.addEventListener("change", () => {
  apiKeyInput.type = showKeyInput.checked ? "text" : "password";
});

apiKeyInput.addEventListener("input", () => {
  renderApiKeyMeta();
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();

  const apiKey = apiKeyInput.value.trim();
  const region = regionInput.value.trim().toLowerCase();
  const shouldValidate =
    apiKey !== currentSettings.apiKey ||
    !currentValidation ||
    currentValidation.key !== apiKey;

  let validation = currentValidation;

  if (shouldValidate) {
    setStatus("Sprawdzam klucz...");

    const response = await chrome.runtime.sendMessage({
      type: "validateApiKey",
      apiKey,
      region
    });

    validation = response?.validation || {
      key: apiKey,
      valid: false,
      checkedAt: Date.now(),
      message: "Nie udalo sie zweryfikowac klucza API."
    };
  }

  await chrome.storage.local.set({
    apiKey,
    region,
    apiKeyValidation: validation
  });

  currentSettings = {
    apiKey,
    region
  };
  currentValidation = validation;

  renderApiKeyMeta();

  if (shouldValidate) {
    setStatus(validation?.message || "Zapisano.");
    return;
  }

  setStatus("Zapisano.");
});

async function loadSettings() {
  const settings = await chrome.storage.local.get({
    apiKey: "",
    region: "",
    apiKeyValidation: null
  });

  currentSettings = {
    apiKey: settings.apiKey,
    region: settings.region
  };
  currentValidation = settings.apiKeyValidation;

  apiKeyInput.value = settings.apiKey;
  regionInput.value = settings.region;

  if (needsValidation(settings.apiKey, settings.apiKeyValidation)) {
    await validateStoredApiKey(settings.apiKey, settings.region);
  }

  renderApiKeyMeta();
}

function needsValidation(apiKey, validation) {
  const normalizedApiKey = String(apiKey || "").trim();
  if (!normalizedApiKey) {
    return false;
  }

  if (!validation) {
    return true;
  }

  if (validation.key !== normalizedApiKey) {
    return true;
  }

  if (!validation.valid) {
    return false;
  }

  return !validation.rateLimit?.limit || validation.rateLimit.remaining === null || validation.rateLimit.remaining === undefined;
}

async function validateStoredApiKey(apiKey, region) {
  const response = await chrome.runtime.sendMessage({
    type: "validateApiKey",
    apiKey: String(apiKey || "").trim(),
    region: String(region || "").trim().toLowerCase()
  });

  const validation = response?.validation || {
    key: String(apiKey || "").trim(),
    valid: false,
    checkedAt: Date.now(),
    message: "Nie udalo sie zweryfikowac klucza API."
  };

  currentValidation = validation;

  await chrome.storage.local.set({
    apiKeyValidation: validation
  });
}

function renderApiKeyMeta() {
  const currentApiKey = apiKeyInput.value.trim();
  const validationMatches =
    currentValidation?.valid &&
    currentValidation.key &&
    currentValidation.key === currentApiKey;
  const rateLimit = currentValidation?.rateLimit;

  if (!validationMatches || !rateLimit?.limit || rateLimit.remaining === null || rateLimit.remaining === undefined) {
    apiKeyMetaElement.hidden = true;
    apiKeyMetaElement.textContent = "";
    return;
  }

  const usageText = `Zuzycie API: ${rateLimit.used}/${rateLimit.limit}`;
  const resetText = rateLimit.reset ? ` Reset: ${formatResetTime(rateLimit.reset)}` : "";

  apiKeyMetaElement.hidden = false;
  apiKeyMetaElement.textContent = `${usageText}.${resetText}`;
}

function formatResetTime(resetValue) {
  const timestamp = resetValue > 1e12 ? resetValue : resetValue * 1000;
  const date = new Date(timestamp);

  if (Number.isNaN(date.getTime())) {
    return "-";
  }

  return date.toLocaleTimeString("pl-PL");
}

function setStatus(message) {
  statusElement.textContent = message;

  window.clearTimeout(setStatus.timeoutId);
  setStatus.timeoutId = window.setTimeout(() => {
    statusElement.textContent = "";
  }, 2500);
}
