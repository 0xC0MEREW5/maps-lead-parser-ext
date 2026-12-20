/* Общие утилиты, 15 полей, пресеты режимов лидов, дедупликация и экспорт */
(function (root) {
  "use strict";

  const EXPORT_COLUMNS = [
    { key: "query", label: "Ключевой запрос" },
    { key: "org_id", label: "ID организации" },
    { key: "name", label: "Название" },
    { key: "address", label: "Адрес" },
    { key: "region", label: "Регион" },
    { key: "city", label: "Город" },
    { key: "coordinates", label: "Координаты" },
    { key: "primary_category", label: "Основная категория" },
    { key: "rating", label: "Рейтинг" },
    { key: "ratings_count", label: "Оценок" },
    { key: "reviews_count", label: "Отзывов" },
    { key: "contacts", label: "Контакты" },
    { key: "websites", label: "Сайты" },
    { key: "socials", label: "Соцсети" },
    { key: "card_url", label: "Ссылка на карточку" },
    { key: "source", label: "Источник" },
    { key: "lead_reasons", label: "Почему лид" },
  ];

  const LEAD_PRESETS = {
    all: { title: "Все организации", description: "Показать все собранные карточки без ограничений." },
    no_website: { title: "Без сайта", description: "Компании без сайта (для веб-студий и таргетологов)." },
    no_socials: { title: "Без соцсетей", description: "Компании без указанных соцсетей (для SMM)." },
    no_website_and_socials: { title: "Без сайта и соцсетей", description: "Только карточка на картах, без сайта и соцсетей." },
    no_website_with_phone: { title: "Без сайта, с телефоном", description: "Готовые к обзвону клиенты без сайта." },
    low_rating: { title: "Низкий рейтинг (< 4.0)", description: "Компании с проблемами репутации (ORM / отзывы)." },
    few_reviews: { title: "Мало отзывов (≤ 10)", description: "Новые или слабо продвинутые карточки." },
    hot_leads: { title: "Горячие лиды", description: "Есть телефон + хотя бы один пробел (нет сайта, нет соцсетей, рейтинг < 4.2 или ≤ 10 отзывов)." },
  };

  const SOCIAL_DOMAINS = [
    "vk.com", "m.vk.com", "vk.ru",
    "t.me", "telegram.me", "telegram.org",
    "wa.me", "api.whatsapp.com", "whatsapp.com", "chat.whatsapp.com",
    "instagram.com", "facebook.com", "fb.com",
    "ok.ru", "odnoklassniki.ru",
    "youtube.com", "youtu.be", "tiktok.com",
    "twitter.com", "x.com",
    "dzen.ru", "zen.yandex.ru", "rutube.ru",
    "viber.click", "viber.com", "linkedin.com",
    "pinterest.com", "tenchat.ru", "max.ru",
  ];

  const NOISE_PATTERNS = [
    "yandex.ru", "yandex.com", "ya.ru", "yastatic.net", "passport.yandex",
    "metrika.yandex", "2gis.ru", "2gis.com", "2gis.kz", "2gis.by", "doublegis",
    "google.com/maps", "google.com/store", "play.google.com", "apps.apple.com",
    "apple.com/maps", "rustore.ru", "appgallery",
  ];

  function cleanText(val) {
    if (val === null || val === undefined) return "";
    return String(val).replace(/\u00a0/g, " ").replace(/\u200b/g, "").replace(/\s+/g, " ").trim();
  }

  function normalizeUrl(raw) {
    let u = cleanText(raw);
    if (!u) return "";
    if (u.startsWith("//")) u = "https:" + u;
    else if (!/^[a-zA-Z][a-zA-Z0-9+\-.]*:/.test(u)) {
      if (u.includes(".") && !u.includes(" ")) u = "https://" + u;
      else return "";
    }
    return u.replace(/\/+$/, "");
  }

  function getDomain(raw) {
    try {
      const host = new URL(normalizeUrl(raw)).hostname.toLowerCase();
      return host.startsWith("www.") ? host.slice(4) : host;
    } catch {
      return "";
    }
  }

  function isSocialUrl(raw) {
    const host = getDomain(raw);
    if (!host) return false;
    return SOCIAL_DOMAINS.some((d) => host === d || host.endsWith("." + d));
  }

  function isNoiseUrl(raw) {
    const u = normalizeUrl(raw).toLowerCase();
    if (!u) return true;
    return NOISE_PATTERNS.some((n) => u.includes(n));
  }

  function splitWebsitesAndSocials(urls) {
    const websites = [];
    const socials = [];
    const seenW = new Set();
    const seenS = new Set();
    for (const raw of urls || []) {
      const norm = normalizeUrl(raw);
      if (!norm || isNoiseUrl(norm)) continue;
      const key = norm.toLowerCase();
      if (isSocialUrl(norm)) {
        if (!seenS.has(key)) {
          seenS.add(key);
          socials.push(norm);
        }
      } else {
        if (!seenW.has(key)) {
          seenW.add(key);
          websites.push(norm);
        }
      }
    }
    return { websites, socials };
  }

  function normalizePhone(raw) {
    const digits = String(raw || "").replace(/\D/g, "");
    if (digits.length === 11 && (digits[0] === "7" || digits[0] === "8")) {
      const d = "7" + digits.slice(1);
      return `+7 (${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7, 9)}-${d.slice(9, 11)}`;
    }
    if (digits.length === 10) {
      return `+7 (${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6, 8)}-${digits.slice(8, 10)}`;
    }
    return digits.length >= 7 ? cleanText(raw) : "";
  }

  function extractPhones(text) {
    const re = /(?:\+7|8|7)[\s\-()]*\d(?:[\s\-()]*\d){9}/g;
    const found = [];
    const seen = new Set();
    const matches = String(text || "").match(re) || [];
    for (const m of matches) {
      const norm = normalizePhone(m);
      const key = norm.replace(/\D/g, "");
      if (norm && !seen.has(key)) {
        seen.add(key);
        found.push(norm);
      }
    }
    return found;
  }

  function extractEmails(text) {
    const re = /[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/g;
    const found = [];
    const seen = new Set();
    for (const m of String(text || "").match(re) || []) {
      const low = m.toLowerCase();
      if (!seen.has(low)) {
        seen.add(low);
        found.push(low);
      }
    }
    return found;
  }

  function uniqueJoin(values, sep = "; ") {
    const out = [];
    const seen = new Set();
    for (const v of values || []) {
      const c = cleanText(v);
      if (!c) continue;
      const k = c.toLowerCase();
      if (!seen.has(k)) {
        seen.add(k);
        out.push(c);
      }
    }
    return out.join(sep);
  }

  function hasPhone(contacts) {
    if (!contacts) return false;
    return /\d{7,}/.test(String(contacts).replace(/[\s\-()]/g, ""));
  }

  function parseFloatVal(v) {
    if (v === null || v === undefined || v === "") return null;
    const m = String(v).replace(",", ".").match(/\d+(?:\.\d+)?/);
    return m ? parseFloat(m[0]) : null;
  }

  function parseIntVal(v) {
    if (v === null || v === undefined || v === "") return null;
    const m = String(v).replace(/\s+/g, "").match(/\d+/);
    return m ? parseInt(m[0], 10) : null;
  }

  function formatCoords(lat, lon) {
    const la = parseFloatVal(lat);
    const lo = parseFloatVal(lon);
    if (la === null || lo === null) return "";
    return `${la.toFixed(6)}, ${lo.toFixed(6)}`;
  }

  function detectLeadReasons(rec) {
    const reasons = [];
    if (!cleanText(rec.websites)) reasons.push("Нет сайта");
    if (!cleanText(rec.socials)) reasons.push("Нет соцсетей");
    if (!hasPhone(rec.contacts)) reasons.push("Нет телефона");
    if (rec.rating !== null && rec.rating !== undefined && rec.rating < 4.2) {
      reasons.push(`Низкий рейтинг (${Number(rec.rating).toFixed(1)})`);
    }
    if (rec.reviews_count !== null && rec.reviews_count !== undefined && rec.reviews_count <= 10) {
      reasons.push(`Мало отзывов (${rec.reviews_count})`);
    } else if ((rec.reviews_count === null || rec.reviews_count === undefined) && (!rec.ratings_count || rec.ratings_count <= 10)) {
      reasons.push("Мало оценок/отзывов");
    }
    return reasons;
  }

  function normalizeFilter(raw) {
    const f = Object.assign({
      preset: "all",
      without_website: false,
      without_socials: false,
      without_phone: false,
      require_phone: false,
      require_website: false,
      require_socials: false,
      min_rating: null,
      max_rating: null,
      min_reviews: null,
      max_reviews: null,
    }, raw || {});

    if (f.preset === "no_website") f.without_website = true;
    else if (f.preset === "no_socials") f.without_socials = true;
    else if (f.preset === "no_website_and_socials") { f.without_website = true; f.without_socials = true; }
    else if (f.preset === "no_website_with_phone") { f.without_website = true; f.require_phone = true; }
    else if (f.preset === "low_rating" && f.max_rating === null) f.max_rating = 4.0;
    else if (f.preset === "few_reviews" && f.max_reviews === null) f.max_reviews = 10;
    else if (f.preset === "hot_leads") f.require_phone = true;
    return f;
  }

  function matchesFilter(rec, rawFilter) {
    const f = normalizeFilter(rawFilter);
    const hasSite = Boolean(cleanText(rec.websites));
    const hasSoc = Boolean(cleanText(rec.socials));
    const hasPh = hasPhone(rec.contacts);

    if (f.without_website && hasSite) return false;
    if (f.require_website && !hasSite) return false;
    if (f.without_socials && hasSoc) return false;
    if (f.require_socials && !hasSoc) return false;
    if (f.without_phone && hasPh) return false;
    if (f.require_phone && !hasPh) return false;

    if (f.min_rating !== null && f.min_rating !== "" && (rec.rating === null || rec.rating === undefined || rec.rating < Number(f.min_rating))) return false;
    if (f.max_rating !== null && f.max_rating !== "" && (rec.rating === null || rec.rating === undefined || rec.rating >= Number(f.max_rating))) return false;
    if (f.min_reviews !== null && f.min_reviews !== "" && (rec.reviews_count === null || rec.reviews_count === undefined || rec.reviews_count < Number(f.min_reviews))) return false;
    if (f.max_reviews !== null && f.max_reviews !== "" && (rec.reviews_count === null || rec.reviews_count === undefined || rec.reviews_count > Number(f.max_reviews))) return false;

    if (f.preset === "hot_leads") {
      const meaningful = detectLeadReasons(rec).filter((r) => r !== "Нет телефона");
      if (!hasPh || meaningful.length === 0) return false;
    }
    return true;
  }

  function applyLeadFilter(records, filter) {
    return (records || [])
      .map((rec) => Object.assign({}, rec, { lead_reasons: detectLeadReasons(rec).join(", ") }))
      .filter((rec) => matchesFilter(rec, filter));
  }

  function mergeRecords(existingList, newList) {
    const result = existingList.map((r) => Object.assign({}, r));
    const idMap = new Map();
    const sigMap = new Map();

    const makeSig = (r) => {
      const n = String(r.name || "").toLowerCase().replace(/[^a-zа-яё0-9]+/g, " ").trim();
      const a = String(r.address || "").toLowerCase().replace(/[^a-zа-яё0-9]+/g, " ").trim();
      return n && a ? `${n}|${a}` : "";
    };

    result.forEach((r, idx) => {
      if (r.org_id) idMap.set(`${(r.source || "").toLowerCase()}::${r.org_id}`, idx);
      const s = makeSig(r);
      if (s) sigMap.set(s, idx);
    });

    let added = 0;
    let updated = 0;

    for (const raw of newList || []) {
      const rec = Object.assign({}, raw);
      const idKey = rec.org_id ? `${(rec.source || "").toLowerCase()}::${rec.org_id}` : "";
      const sig = makeSig(rec);
      let idx = -1;
      if (idKey && idMap.has(idKey)) idx = idMap.get(idKey);
      else if (sig && sigMap.has(sig)) idx = sigMap.get(sig);

      if (idx >= 0) {
        const ex = result[idx];
        let changed = false;
        for (const field of ["address", "region", "city", "coordinates", "primary_category", "contacts", "websites", "socials", "card_url", "query"]) {
          if (!ex[field] && rec[field]) { ex[field] = rec[field]; changed = true; }
        }
        for (const field of ["rating", "ratings_count", "reviews_count"]) {
          if ((ex[field] === null || ex[field] === undefined) && rec[field] !== null && rec[field] !== undefined) {
            ex[field] = rec[field];
            changed = true;
          }
        }
        ex.lead_reasons = detectLeadReasons(ex).join(", ");
        if (changed) updated++;
      } else {
        rec.lead_reasons = detectLeadReasons(rec).join(", ");
        const newIdx = result.length;
        result.push(rec);
        if (idKey) idMap.set(idKey, newIdx);
        if (sig) sigMap.set(sig, newIdx);
        added++;
      }
    }

    return { records: result, added, updated };
  }

  function csvEscape(v) {
    const s = String(v === null || v === undefined ? "" : v);
    return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function buildCSV(records) {
    const lines = [EXPORT_COLUMNS.map((c) => csvEscape(c.label)).join(";")];
    for (const r of records || []) {
      lines.push(EXPORT_COLUMNS.map((c) => csvEscape(r[c.key])).join(";"));
    }
    return "\uFEFF" + lines.join("\r\n");
  }

  function buildJSON(records) {
    const rows = (records || []).map((r) => {
      const obj = {};
      for (const c of EXPORT_COLUMNS) {
        obj[c.label] = r[c.key] === null || r[c.key] === undefined ? "" : r[c.key];
      }
      return obj;
    });
    return JSON.stringify(rows, null, 2);
  }

  function isCaptchaPage() {
    const hay = `${location.href} ${document.title} ${(document.body?.innerText || "").slice(0, 1200)}`.toLowerCase();
    return [
      "showcaptcha", "smartcaptcha", "recaptcha", "hcaptcha",
      "подтвердите, что вы не робот", "подтвердите, что запросы отправляли вы",
      "вы не робот", "are you a robot", "verify you are human",
    ].some((m) => hay.includes(m));
  }

  root.MLP = {
    EXPORT_COLUMNS,
    LEAD_PRESETS,
    cleanText,
    normalizeUrl,
    splitWebsitesAndSocials,
    normalizePhone,
    extractPhones,
    extractEmails,
    uniqueJoin,
    hasPhone,
    parseFloatVal,
    parseIntVal,
    formatCoords,
    detectLeadReasons,
    matchesFilter,
    applyLeadFilter,
    mergeRecords,
    buildCSV,
    buildJSON,
    isCaptchaPage,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
