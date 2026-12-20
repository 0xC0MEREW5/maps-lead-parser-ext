/* Content script для Яндекс Карт: быстрый сбор открытой карточки и проход по списку */
(function () {
  "use strict";

  const MLP = globalThis.MLP;
  let running = false;
  let stopRequested = false;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function getSearchQuery() {
    try {
      const u = new URL(location.href);
      const q = u.searchParams.get("text");
      if (q) return MLP.cleanText(q);
    } catch {}
    const input = document.querySelector('input.input__control, input[placeholder*="Поиск"]');
    return MLP.cleanText(input ? input.value : "");
  }

  function extractOrgId(url) {
    const m = String(url || "").match(/\/org\/[^/]+\/(\d+)|\/org\/(\d+)/);
    return m ? (m[1] || m[2] || "") : "";
  }

  function parseCoordsFromUrl(url) {
    const m = String(url || "").match(/[?&]ll=([0-9.\-]+)(?:%2C|,)([0-9.\-]+)/);
    return m ? MLP.formatCoords(m[2], m[1]) : "";
  }

  function parseCityFromAddress(address) {
    if (!address) return "";
    const parts = address.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2 && /^(россия|казахстан|беларусь)$/i.test(parts[0])) return parts[1];
    return parts[0] || "";
  }

  function readOpenCard(queryFallback = "", regionFallback = "", cityFallback = "") {
    const txt = (sel) => {
      const el = document.querySelector(sel);
      return el ? MLP.cleanText(el.innerText || el.textContent) : "";
    };

    const name = txt("h1.orgpage-header-view__header") || txt("h1.card-title-view__title") || txt("h1");
    if (!name) return null;

    const category =
      txt("a.breadcrumbs-view__breadcrumb:last-of-type") ||
      txt(".business-card-title-view__category") ||
      txt(".orgpage-header-view__category");

    const address =
      txt(".orgpage-header-view__address") ||
      txt(".business-contacts-view__address-link") ||
      txt('[itemprop="address"]');

    const ratingRaw =
      txt(".business-rating-badge-view__rating-text") ||
      txt(".business-summary-rating-badge-view__rating");
    const ratingsRaw = txt(".business-header-rating-view__text");
    const reviewsTab = txt(".tabs-select-view__title._name_reviews");

    const phonesDom = Array.from(
      document.querySelectorAll('.orgpage-phones-view__phone-number, a[href^="tel:"]')
    ).map((el) => (el.innerText || el.getAttribute("href") || "").replace(/^tel:/i, ""));

    const cardRoot = document.querySelector(".business-card-view, .orgpage-header-view, .sidebar-panel-view") || document;
    const bodyText = (cardRoot.innerText || "").slice(0, 8000);
    const phones = phonesDom.map(MLP.normalizePhone).filter(Boolean);
    if (!phones.length) phones.push(...MLP.extractPhones(bodyText));
    const emails = MLP.extractEmails(bodyText);

    const extLinks = Array.from(cardRoot.querySelectorAll("a[href]"))
      .map((a) => a.getAttribute("href") || "")
      .filter((h) => /^https?:\/\//i.test(h));

    const { websites, socials } = MLP.splitWebsitesAndSocials(extLinks);

    const latMeta = document.querySelector('meta[itemprop="latitude"]')?.getAttribute("content");
    const lonMeta = document.querySelector('meta[itemprop="longitude"]')?.getAttribute("content");
    const coordinates = MLP.formatCoords(latMeta, lonMeta) || parseCoordsFromUrl(location.href);

    const orgId = extractOrgId(location.href);
    const cardUrl = orgId ? `https://yandex.ru/maps/org/${orgId}/` : location.href.split("?")[0];

    return {
      query: queryFallback || getSearchQuery(),
      org_id: orgId,
      name,
      address,
      region: regionFallback || "",
      city: cityFallback || parseCityFromAddress(address),
      coordinates,
      primary_category: category,
      rating: MLP.parseFloatVal(ratingRaw),
      ratings_count: MLP.parseIntVal(ratingsRaw),
      reviews_count: MLP.parseIntVal(reviewsTab),
      contacts: MLP.uniqueJoin([...phones, ...emails]),
      websites: MLP.uniqueJoin(websites),
      socials: MLP.uniqueJoin(socials),
      card_url: cardUrl,
      source: "Яндекс Карты",
    };
  }

  function collectListCards() {
    return Array.from(document.querySelectorAll("li.search-snippet-view, div.search-business-snippet-view"));
  }

  function getCardTitle() {
    const el = document.querySelector("h1.orgpage-header-view__header, h1.card-title-view__title, h1");
    return el ? MLP.cleanText(el.innerText || el.textContent) : "";
  }

  function findListScrollBox(cards) {
    if (cards && cards.length) {
      let node = cards[0].parentElement;
      while (node && node !== document.body) {
        const style = getComputedStyle(node);
        const canScroll = /(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 20;
        if (canScroll) return node;
        node = node.parentElement;
      }
    }
    return document.querySelector(".search-list-view .scroll__container, .search-list-view");
  }

  function findNextUnseenCard(seen) {
    const cards = collectListCards();
    for (const card of cards) {
      const link = card.querySelector('a[href*="/org/"]');
      const href = link ? link.href.split("?")[0] : "";
      const key = extractOrgId(href) || href || MLP.cleanText(card.innerText).slice(0, 60);
      if (!key || seen.has(key)) continue;
      return { card, link, href, key, orgId: extractOrgId(href) };
    }
    return null;
  }

  async function ensureListVisible() {
    if (collectListCards().length > 0) return true;

    // 1. Сначала пробуем безопасную кнопку «Назад» (НЕ общий крестик, который сбрасывает поиск)
    const backSelectors = [
      'button[aria-label*="Назад"]',
      'a[aria-label*="Назад"]',
      ".card-header-view__back",
      ".sidebar-panel-header-view__back-button",
      '[class*="back-button"]',
    ];
    for (const sel of backSelectors) {
      const btn = document.querySelector(sel);
      if (btn && btn.offsetParent !== null) {
        btn.click();
        if (await waitForList(1500)) return true;
      }
    }

    // 2. Если открыта страница карточки /org/..., возвращаемся назад по истории браузера
    if (/\/org\//.test(location.pathname)) {
      history.back();
      if (await waitForList(2000)) return true;
    }

    return collectListCards().length > 0;
  }

  async function waitForList(timeoutMs) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (stopRequested) return false;
      if (collectListCards().length > 0) return true;
      await sleep(80);
    }
    return false;
  }

  async function waitForCardReady(expectedOrgId, prevTitle, timeoutMs) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (stopRequested) return false;
      const curId = extractOrgId(location.href);
      const curTitle = getCardTitle();
      if (expectedOrgId && curId === expectedOrgId && curTitle) return true;
      if (curTitle && curTitle !== prevTitle) return true;
      await sleep(100);
    }
    return Boolean(getCardTitle());
  }

  async function saveBatch(records) {
    if (!records.length) return { added: 0, updated: 0 };
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: "MLP_SAVE_RECORDS", records }, (resp) => {
        resolve(resp || { added: 0, updated: 0 });
      });
    });
  }

  function emitProgress(state) {
    chrome.runtime.sendMessage({ type: "MLP_PROGRESS", state }).catch(() => {});
  }

  async function runAutoCollect(opts) {
    if (running) return;
    running = true;
    stopRequested = false;

    const limit = Math.max(1, Number(opts.limit) || 50);
    const delayMs = Math.max(40, Number(opts.delayMs) || 400);
    const query = opts.query || getSearchQuery();
    const seen = new Set();
    let collected = 0;
    let stagnant = 0;
    const maxStagnant = 8;

    emitProgress({ running: true, source: "Яндекс Карты", collected: 0, limit, status: "Сканирование списка..." });

    try {
      while (!stopRequested && collected < limit && stagnant < maxStagnant) {
        if (MLP.isCaptchaPage()) {
          emitProgress({ running: false, source: "Яндекс Карты", collected, limit, status: "Пауза: обнаружена CAPTCHA. Пройдите проверку вручную и запустите снова." });
          break;
        }

        await ensureListVisible();

        let processedThisRound = 0;
        let nextItem = findNextUnseenCard(seen);

        while (nextItem && !stopRequested && collected < limit) {
          const { card, link, key, orgId } = nextItem;
          seen.add(key);
          processedThisRound++;

          try {
            const prevTitle = getCardTitle();
            card.scrollIntoView({ behavior: "instant", block: "center" });
            await sleep(80);
            (link || card).click();

            await waitForCardReady(orgId, prevTitle, Math.max(2000, delayMs * 4));
            await sleep(delayMs);

            if (MLP.isCaptchaPage()) {
              emitProgress({ running: false, source: "Яндекс Карты", collected, limit, status: "Пауза: обнаружена CAPTCHA." });
              running = false;
              return;
            }

            const rec = readOpenCard(query, opts.region || "", opts.city || "");
            if (rec) {
              await saveBatch([rec]);
              collected++;
              emitProgress({ running: true, source: "Яндекс Карты", collected, limit, status: `Собрано ${collected}/${limit}: ${rec.name}` });
            }
          } catch (err) {
            emitProgress({ running: true, source: "Яндекс Карты", collected, limit, status: `Пропуск сбойной карточки (${collected}/${limit})...` });
          }

          if (collectListCards().length === 0) {
            await ensureListVisible();
          }
          nextItem = findNextUnseenCard(seen);
        }

        if (processedThisRound === 0) stagnant++;
        else stagnant = 0;

        const cards = collectListCards();
        const scrollBox = findListScrollBox(cards);
        if (scrollBox) {
          const prevTop = scrollBox.scrollTop;
          scrollBox.scrollTop += 1400;
          if (scrollBox.scrollTop === prevTop && cards.length) {
            cards[cards.length - 1].scrollIntoView({ behavior: "instant", block: "end" });
          }
        } else {
          window.scrollBy(0, 1200);
        }
        await sleep(Math.max(700, delayMs + 250));
      }

      if (!MLP.isCaptchaPage()) {
        emitProgress({
          running: false,
          source: "Яндекс Карты",
          collected,
          limit,
          status: stopRequested ? `Остановлено (собрано ${collected})` : `Готово! Собрано ${collected}`,
        });
      }
    } finally {
      running = false;
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (!msg || !msg.type) return;
    if (msg.type === "MLP_PARSE_CURRENT") {
      const rec = readOpenCard(msg.query || "", msg.region || "", msg.city || "");
      sendResponse({ ok: Boolean(rec), record: rec, source: "Яндекс Карты" });
      return true;
    }
    if (msg.type === "MLP_START_COLLECT") {
      runAutoCollect(msg.options || {});
      sendResponse({ ok: true, started: true, source: "Яндекс Карты" });
      return true;
    }
    if (msg.type === "MLP_STOP_COLLECT") {
      stopRequested = true;
      sendResponse({ ok: true });
      return true;
    }
    if (msg.type === "MLP_PING") {
      sendResponse({ ok: true, source: "Яндекс Карты", running });
      return true;
    }
  });
})();
