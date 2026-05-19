const ROOT_ID = "ggdeals-steam-inline";
const LIST_PRICE_CLASS = "ggdeals-list-price";

const steamItem = getSteamItem();
if (steamItem) {
  void start();
}
if (shouldEnableListPrices()) {
  void startListPrices();
}

async function start() {
  const mount = await waitForMountPoint();
  if (!mount) {
    return;
  }

  const root = ensureRoot(mount);
  setLoadingState(root);

  const response = await chrome.runtime.sendMessage({
    type: "fetchDeal",
    steamId: steamItem.id,
    steamType: steamItem.type,
    detectedRegion: detectRegionFromSteamPrice()
  });

  if (response?.ok) {
    setSuccessState(root, response.result);
    return;
  }

  setErrorState(root, response?.message || "Nie udalo sie pobrac danych z GG.deals.");
}

function getSteamItem() {
  const match = window.location.pathname.match(/^\/(app|sub|bundle)\/(\d+)/);
  if (!match) {
    return null;
  }

  return {
    type: match[1],
    id: match[2]
  };
}

function findMountPoint() {
  const purchaseSection = document.querySelector(".game_area_purchase_game_wrapper .game_area_purchase_game");
  if (!purchaseSection) {
    return null;
  }

  const action = purchaseSection.querySelector(".game_purchase_action");
  if (!action) {
    return null;
  }

  return {
    parent: purchaseSection,
    anchor: action
  };
}

function ensureRoot(mount) {
  let root = document.getElementById(ROOT_ID);

  if (!root) {
    root = document.createElement("div");
    root.id = ROOT_ID;
  }

  root.className = "ggdeals-steam-inline";
  mount.parent.insertBefore(root, mount.anchor);

  return root;
}

function setLoadingState(root) {
  root.dataset.state = "loading";
  root.innerHTML = `
    <div class="ggdeals-steam-offer">
      <div class="ggdeals-steam-offer__bg">
        <div class="ggdeals-steam-offer__price">
          <div class="ggdeals-steam-offer__eyebrow">GG.deals</div>
          <div class="ggdeals-steam-offer__value">sprawdzam...</div>
        </div>
        <span class="ggdeals-steam-offer__button ggdeals-steam-offer__button--disabled">
          <span>GG.deals</span>
        </span>
      </div>
    </div>
  `;
  root.removeAttribute("title");
}

function setSuccessState(root, result) {
  const link = result.url
    ? `<a class="btn_green_steamui btn_medium ggdeals-steam-offer__button" href="${escapeHtml(result.url)}"><span>GG.deals</span></a>`
    : `<span class="ggdeals-steam-offer__button ggdeals-steam-offer__button--disabled"><span>GG.deals</span></span>`;

  root.dataset.state = "success";
  root.innerHTML = `
    <div class="ggdeals-steam-offer">
      <div class="ggdeals-steam-offer__bg">
        <div class="ggdeals-steam-offer__price">
          <div class="ggdeals-steam-offer__eyebrow">GG.deals</div>
          <div class="ggdeals-steam-offer__value">${escapeHtml(result.lowestPriceText)}</div>
        </div>
        ${link}
      </div>
    </div>
  `;
  root.removeAttribute("title");
}

function setErrorState(root, message) {
  root.dataset.state = "error";
  root.innerHTML = `
    <div class="ggdeals-steam-offer">
      <div class="ggdeals-steam-offer__bg ggdeals-steam-offer__bg--error">
        <div class="ggdeals-steam-offer__price ggdeals-steam-offer__price--error">
          <div class="ggdeals-steam-offer__eyebrow">GG.deals</div>
          <div class="ggdeals-steam-offer__value ggdeals-steam-offer__value--error">${escapeHtml(message)}</div>
          <div class="ggdeals-steam-offer__meta">sprawdz ustawienia lub konto</div>
        </div>
        <a class="btnv6_blue_hoverfade btn_medium ggdeals-steam-offer__button ggdeals-steam-offer__button--settings" href="#" data-open-options="true">
          <span>Ustawienia</span>
        </a>
      </div>
    </div>
  `;
  root.title = message;

  const actionLink = root.querySelector("[data-open-options='true']");
  if (actionLink) {
    actionLink.addEventListener("click", (event) => {
      event.preventDefault();
      chrome.runtime.sendMessage({ type: "openOptions" });
    });
  }
}

function waitForMountPoint(maxAttempts = 40, delayMs = 250) {
  return new Promise((resolve) => {
    let attempts = 0;

    const check = () => {
      const mount = findMountPoint();
      if (mount) {
        resolve(mount);
        return;
      }

      attempts += 1;
      if (attempts >= maxAttempts) {
        resolve(null);
        return;
      }

      window.setTimeout(check, delayMs);
    };

    check();
  });
}

async function startListPrices() {
  let scanTimerId = 0;
  let scanInFlight = false;
  let rescanRequested = false;

  const runScan = async () => {
    if (scanInFlight) {
      rescanRequested = true;
      return;
    }

    scanInFlight = true;

    try {
      const entries = findListPriceEntries();
      if (!entries.length) {
        return;
      }

      const uniqueIds = [...new Set(entries.map((entry) => entry.steamId))];
      const response = await chrome.runtime.sendMessage({
        type: "fetchDealsBatch",
        steamIds: uniqueIds,
        steamType: "app",
        detectedRegion: detectRegionFromPagePrice()
      });

      if (!response?.ok || !response.results) {
        return;
      }

      for (const entry of entries) {
        const result = response.results[entry.steamId];
        if (!result?.lowestPriceText) {
          continue;
        }

        renderListPrice(entry.priceElement, result.lowestPriceText);
      }
    } finally {
      scanInFlight = false;

      if (rescanRequested) {
        rescanRequested = false;
        scheduleScan(100);
      }
    }
  };

  const scheduleScan = (delayMs = 0) => {
    window.clearTimeout(scanTimerId);
    scanTimerId = window.setTimeout(() => {
      void runScan();
    }, delayMs);
  };

  const observer = new MutationObserver(() => {
    scheduleScan(150);
  });

  observer.observe(document.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["class", "style"]
  });

  scheduleScan(0);
  scheduleScan(600);
  scheduleScan(1800);
}

function shouldEnableListPrices() {
  return !window.location.pathname.startsWith("/search");
}

function findListPriceEntries() {
  return Array.from(document.querySelectorAll("[data-ds-appid]"))
    .map((container) => {
      if (!isVisible(container)) {
        return null;
      }

      const steamId = container.getAttribute("data-ds-appid")?.trim() || "";
      if (!/^\d+$/.test(steamId)) {
        return null;
      }

      const priceElement = container.querySelector(".discount_final_price");
      if (!priceElement) {
        return null;
      }

      if (priceElement.querySelector(`.${LIST_PRICE_CLASS}`)) {
        return null;
      }

      const officialPrice = priceElement.textContent?.trim() || "";
      if (!officialPrice || /\bfree\b/i.test(officialPrice)) {
        return null;
      }

      return {
        steamId,
        priceElement
      };
    })
    .filter(Boolean);
}

function renderListPrice(priceElement, priceText) {
  priceElement.classList.add("ggdeals-list-price-host");

  const inlinePrice = document.createElement("span");
  inlinePrice.className = LIST_PRICE_CLASS;
  inlinePrice.textContent = priceText;
  inlinePrice.title = "GG.deals";

  priceElement.append(inlinePrice);
}

function isVisible(element) {
  if (!element.isConnected) {
    return false;
  }

  const style = window.getComputedStyle(element);
  if (style.display === "none" || style.visibility === "hidden") {
    return false;
  }

  return element.getClientRects().length > 0;
}

function detectRegionFromSteamPrice() {
  return detectRegionFromPagePrice();
}

function detectRegionFromPagePrice() {
  const text =
    document.querySelector(".game_purchase_action .discount_final_price")?.textContent?.trim() ||
    document.querySelector(".game_purchase_action .game_purchase_price")?.textContent?.trim() ||
    document.querySelector(".discount_final_price")?.textContent?.trim() ||
    document.querySelector(".game_purchase_price")?.textContent?.trim() ||
    "";

  if (!text) {
    return null;
  }

  if (text.includes("zł")) return "pl";
  if (text.includes("CA$")) return "ca";
  if (text.includes("A$")) return "au";
  if (text.includes("R$")) return "br";
  if (text.includes("CHF")) return "ch";
  if (text.includes("₽")) return "ru";
  if (text.includes("₺")) return "tr";
  if (text.includes("£")) return "gb";
  if (text.includes("€")) return "eu";
  if (text.includes(" kr")) return "se";
  if (text.includes("$")) return "us";

  return null;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
