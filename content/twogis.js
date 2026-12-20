/* Content script для 2ГИС: быстрый сбор открытой карточки и проход по списку */
(function () {
  "use strict";

  const MLP = globalThis.MLP;
  let running = false;
  let stopRequested = false;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  function getSearchQuery() {
    const m = location.pathname.match(/\/search\/([^/]+)/);
    if (m) {
      try { return MLP.cleanText(decodeURIComponent(m[1])); } catch {}
    }
    const input = document.querySelector('input[type="text"], input[placeholder*="Поиск"]');
    return MLP.cleanText(input ? input.value : "");
  }

  function extractOrgId(url) {
    const m = String(url || "").match(/\/firm\/(\d+)/);
    return m ? m[1] : "";
  }

  function parseCoordsFromUrl(url) {
    const m = String(url || "").match(/[?&]m=([0-9.\-]+)(?:%2C|,)([0-9.\-]+)/);
    return m ? MLP.formatCoords(m[2], m[1]) : "";
  }

  function parseCityFromAddress(address) {
    if (!address) return "";
    const parts = address.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length && /(^г\.|город|москва|санкт-петербург)/i.test(parts[0])) return parts[0];
    return "";
  }

  function readOpenCard(queryFallback = "", regionFallback = "", cityFallback = "") {
    const nameEl = document.querySelector("h1");
    const name = nameEl ? MLP.cleanText(nameEl.innerText || nameEl.textContent) : "";
    if (!name) return null;

    const categoryEl = document.querySelector('a[href*="/search/"], div[class*="rubric"]');
    const category = categoryEl ? MLP.cleanText(categoryEl.innerText) : "";

    const addressEl = document.querySelector('a[href*="/geo/"], [class*="address"]');
    const address = addressEl ? MLP.cleanText(addressEl.innerText) : "";

    const cardRoot = nameEl.closest("div[role='main'], main, section") || document;
    const bodyText = (document.body.innerText || "").slice(0, 9000);

    const links = Array.from(cardRoot.querySelectorAll("a[href]")).map((a) => a.getAttribute("href") || "").filter(Boolean);
    const phones = links.filter((h) => /^tel:/i.test(h)).map((h) => MLP.normalizePhone(h.replace(/^tel:/i, ""))).filter(Boolean);
    if (!phones.length) phones.push(...MLP.extractPhones(bodyText));

    const emails = links.filter((h) => /^mailto:/i.test(h)).map((h) => h.replace(/^mailto:/i, "").split("?")[0].toLowerCase()).filter(Boolean);
    if (!emails.length) emails.push(...MLP.extractEmails(bodyText));

    const extLinks = links.filter((h) => /^https?:\/\//i.test(h));
    const { websites, socials } = MLP.splitWebsitesAndSocials(extLinks);

    const ratingMatch = bodyText.match(/(?:^|\n)\s*([1-5][.,]\d)\s*(?:\n|$)/);
    const ratingsMatch = bodyText.match(/(\d[\d\s]*)\s*(?:оценк|оценок|оценки)/i);
    const reviewsMatch = bodyText.match(/(\d[\d\s]*)\s*(?:отзыв|отзыва|отзывов)/i);

    const orgId = extractOrgId(location.href);
    const cardUrl = orgId ? `https://2gis.ru/firm/${orgId}` : location.href.split("?")[0];

    return {
      query: queryFallback || getSearchQuery(),
      org_id: orgId,
      name,
      address,
      region: regionFallback || "",
      city: cityFallback || parseCityFromAddress(address),
      coordinates: parseCoordsFromUrl(location.href),
      primary_category: category,
      rating: ratingMatch ? MLP.parseFloatVal(ratingMatch[1]) : null,
      ratings_count: ratingsMatch ? MLP.parseIntVal(ratingsMatch[1]) : null,
      reviews_count: reviewsMatch ? MLP.parseIntVal(reviewsMatch[1]) : null,
      contacts: MLP.uniqueJoin([...phones, ...emails]),
      websites: MLP.uniqueJoin(websites),
      socials: MLP.uniqueJoin(socials),
      card_url: cardUrl,
      source: "2ГИС",
    };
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

  function getCardTitle() {
    const el = document.querySelector("h1");
    return el ? MLP.cleanText(el.innerText || el.textContent) : "";
  }

  function findListScrollBox(links) {
    if (links && links.length) {
      let node = links[0].parentElement;
      while (node && node !== document.body) {
        const style = getComputedStyle(node);
        const canScroll = /(auto|scroll)/.test(style.overflowY) && node.scrollHeight > node.clientHeight + 20;
        if (canScroll) return node;
        node = node.parentElement;
      }
    }
    return null;
  }

  function findNextUnseenLink(seen) {
    const links = Array.from(document.querySelectorAll('a[href*="/firm/"]'));
    for (const link of links) {
      const href = (link.href || "").split("?")[0];
      const id = extractOrgId(href);
      const key = id || href;
      if (!key || seen.has(key)) continue;
      return { link, href, id, key };
    }
    return null;
  }

  async function waitForCardReady(expectedId, prevTitle, timeoutMs) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (stopRequested) return false;
      const curId = extractOrgId(location.href);
      const curTitle = getCardTitle();
      if (expectedId && curId === expectedId && curTitle) return true;
      if (curTitle && curTitle !== prevTitle) return true;
      await sleep(100);
    }
    return Boolean(getCardTitle());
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

    emitProgress({ running: true, source: "2ГИС", collected: 0, limit, status: "Сканирование списка..." });

    try {
      while (!stopRequested && collected < limit && stagnant < maxStagnant) {
        if (MLP.isCaptchaPage()) {
          emitProgress({ running: false, source: "2ГИС", collected, limit, status: "Пауза: обнаружена CAPTCHA. Пройдите проверку вручную." });
          break;
        }

        let processed = 0;
        let nextItem = findNextUnseenLink(seen);

        while (nextItem && !stopRequested && collected < limit) {
          const { link, id, key } = nextItem;
          seen.add(key);
          processed++;

          try {
            const prevTitle = getCardTitle();
            link.scrollIntoView({ behavior: "instant", block: "center" });
            await sleep(80);
            link.click();

            await waitForCardReady(id, prevTitle, Math.max(2000, delayMs * 4));
            await sleep(delayMs);

            if (MLP.isCaptchaPage()) {
              emitProgress({ running: false, source: "2ГИС", collected, limit, status: "Пауза: обнаружена CAPTCHA." });
              running = false;
              return;
            }

            const rec = readOpenCard(query, opts.region || "", opts.city || "");
            if (rec) {
              await saveBatch([rec]);
              collected++;
              emitProgress({ running: true, source: "2ГИС", collected, limit, status: `Собрано ${collected}/${limit}: ${rec.name}` });
            }
          } catch (err) {
            emitProgress({ running: true, source: "2ГИС", collected, limit, status: `Пропуск сбойной карточки (${collected}/${limit})...` });
          }

          nextItem = findNextUnseenLink(seen);
        }

        if (processed === 0) stagnant++;
        else stagnant = 0;

        const nextBtn = Array.from(document.querySelectorAll("div, button, a")).find(
          (el) => el.childElementCount === 0 && /^(далее|следующая)$/i.test(MLP.cleanText(el.innerText))
        );
        if (nextBtn && processed === 0) {
          nextBtn.click();
          await sleep(1000);
        } else {
          const links = Array.from(document.querySelectorAll('a[href*="/firm/"]'));
          const scrollBox = findListScrollBox(links);
          if (scrollBox) {
            const prevTop = scrollBox.scrollTop;
            scrollBox.scrollTop += 1400;
            if (scrollBox.scrollTop === prevTop && links.length) {
              links[links.length - 1].scrollIntoView({ behavior: "instant", block: "end" });
            }
          } else {
            window.scrollBy(0, 1200);
          }
          await sleep(Math.max(700, delayMs + 250));
        }
      }

      if (!MLP.isCaptchaPage()) {
        emitProgress({
          running: false,
          source: "2ГИС",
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
      sendResponse({ ok: Boolean(rec), record: rec, source: "2ГИС" });
      return true;
    }
    if (msg.type === "MLP_START_COLLECT") {
      runAutoCollect(msg.options || {});
      sendResponse({ ok: true, started: true, source: "2ГИС" });
      return true;
    }
    if (msg.type === "MLP_STOP_COLLECT") {
      stopRequested = true;
      sendResponse({ ok: true });
      return true;
    }
    if (msg.type === "MLP_PING") {
      sendResponse({ ok: true, source: "2ГИС", running });
      return true;
    }
  });
})();
