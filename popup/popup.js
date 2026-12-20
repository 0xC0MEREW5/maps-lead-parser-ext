(function () {
  "use strict";
  const MLP = globalThis.MLP;
  const el = (id) => document.getElementById(id);

  const FORM_STORAGE_KEY = "mlp_form_v1";
  let activeTabId = null;
  let activeTabUrl = "";
  let allRecords = [];
  let pollTimer = null;

  function loadFormState() {
    chrome.storage.local.get([FORM_STORAGE_KEY], (data) => {
      const f = data && data[FORM_STORAGE_KEY];
      if (!f) return;
      if (typeof f.city === "string") el("city").value = f.city;
      if (typeof f.region === "string") el("region").value = f.region;
      if (f.limit) el("limit").value = String(f.limit);
      if (f.delayMs) el("delayMs").value = String(Math.max(40, Number(f.delayMs) || 400));
    });
  }

  function saveFormState() {
    chrome.storage.local.set({
      [FORM_STORAGE_KEY]: {
        city: el("city").value.trim(),
        region: el("region").value.trim(),
        limit: Number(el("limit").value) || 50,
        delayMs: Math.max(40, Number(el("delayMs").value) || 400),
      },
    }).catch(() => {});
  }

  function getFilter() {
    return {
      preset: el("preset").value,
      without_website: el("withoutWebsite").checked,
      without_socials: el("withoutSocials").checked,
      require_phone: el("requirePhone").checked,
      without_phone: el("withoutPhone").checked,
    };
  }

  function updateCounts() {
    el("totalCount").textContent = String(allRecords.length);
    const filtered = MLP.applyLeadFilter(allRecords, getFilter());
    el("filteredCount").textContent = String(filtered.length);
    el("csvBtn").disabled = filtered.length === 0;
    el("jsonBtn").disabled = filtered.length === 0;
  }

  function downloadFile(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function refreshState() {
    chrome.runtime.sendMessage({ type: "MLP_GET_RECORDS" }, (resp) => {
      if (!resp) return;
      allRecords = resp.records || [];
      updateCounts();
      if (resp.progress) {
        el("statusText").textContent = resp.progress.status || "";
        el("stopBtn").disabled = !resp.progress.running;
      }
    });
  }

  function initPresets() {
    const sel = el("preset");
    for (const [key, info] of Object.entries(MLP.LEAD_PRESETS)) {
      const opt = document.createElement("option");
      opt.value = key;
      opt.textContent = info.title;
      sel.appendChild(opt);
    }
    const updateDesc = () => {
      const info = MLP.LEAD_PRESETS[sel.value];
      el("presetDesc").textContent = info ? info.description : "";
      updateCounts();
    };
    sel.addEventListener("change", updateDesc);
    ["withoutWebsite", "withoutSocials", "requirePhone", "withoutPhone"].forEach((id) => {
      el(id).addEventListener("change", updateCounts);
    });
    updateDesc();
  }

  async function checkActiveTab() {
    const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
    const tab = tabs[0];
    if (!tab) return;
    activeTabId = tab.id;
    activeTabUrl = tab.url || "";
    const url = activeTabUrl;

    const isYandex = /^https:\/\/yandex\.(ru|com)\/maps/.test(url);
    const is2GIS = /^https:\/\/2gis\.(ru|kz|by|com)\//.test(url);

    if (!isYandex && !is2GIS) {
      el("siteBadge").textContent = "Не карты";
      el("siteBadge").className = "badge warn";
      el("statusText").textContent = "Откройте Яндекс Карты или 2ГИС, чтобы начать сбор.";
      return;
    }

    el("siteBadge").textContent = isYandex ? "Яндекс Карты" : "2ГИС";
    el("siteBadge").className = "badge ok";
    el("startBtn").disabled = false;
    el("oneBtn").disabled = false;

    chrome.tabs.sendMessage(activeTabId, { type: "MLP_PING" }, (resp) => {
      if (chrome.runtime.lastError) {
        el("statusText").textContent = "Обновите страницу (F5) после установки расширения.";
        el("startBtn").disabled = true;
        el("oneBtn").disabled = true;
        return;
      }
      if (resp && resp.running) {
        el("stopBtn").disabled = false;
      } else {
        el("stopBtn").disabled = true;
      }
    });
  }

  ["city", "region", "limit", "delayMs"].forEach((id) => {
    el(id).addEventListener("input", saveFormState);
    el(id).addEventListener("change", saveFormState);
  });

  el("startBtn").onclick = () => {
    if (!activeTabId) return;
    saveFormState();
    const safeDelay = Math.max(40, Number(el("delayMs").value) || 400);
    el("delayMs").value = String(safeDelay);
    const options = {
      limit: Math.max(1, Number(el("limit").value) || 50),
      delayMs: safeDelay,
      city: el("city").value.trim(),
      region: el("region").value.trim(),
    };
    chrome.tabs.sendMessage(activeTabId, { type: "MLP_START_COLLECT", options }, (resp) => {
      if (resp && resp.ok) {
        el("stopBtn").disabled = false;
        el("statusText").textContent = "Сбор запущен — можно следить здесь или в таблице.";
      } else {
        el("statusText").textContent = "Не удалось запустить. Обновите страницу (F5).";
      }
    });
  };

  el("oneBtn").onclick = () => {
    if (!activeTabId) return;
    saveFormState();
    chrome.tabs.sendMessage(
      activeTabId,
      {
        type: "MLP_PARSE_CURRENT",
        city: el("city").value.trim(),
        region: el("region").value.trim(),
      },
      (resp) => {
        if (resp && resp.ok && resp.record) {
          chrome.runtime.sendMessage({ type: "MLP_SAVE_RECORDS", records: [resp.record] }, () => {
            el("statusText").textContent = `Добавлено: ${resp.record.name}`;
            refreshState();
          });
        } else {
          el("statusText").textContent = "Сначала откройте карточку организации.";
        }
      }
    );
  };

  el("stopBtn").onclick = () => {
    if (!activeTabId) return;
    chrome.tabs.sendMessage(activeTabId, { type: "MLP_STOP_COLLECT" }, () => {
      el("statusText").textContent = "Остановка...";
    });
  };

  el("csvBtn").onclick = () => {
    const filtered = MLP.applyLeadFilter(allRecords, getFilter());
    downloadFile(MLP.buildCSV(filtered), `leads_${el("preset").value}.csv`, "text/csv;charset=utf-8");
  };

  el("jsonBtn").onclick = () => {
    const filtered = MLP.applyLeadFilter(allRecords, getFilter());
    downloadFile(MLP.buildJSON(filtered), `leads_${el("preset").value}.json`, "application/json;charset=utf-8");
  };

  el("tableBtn").onclick = () => {
    chrome.tabs.create({ url: chrome.runtime.getURL("results/results.html") });
  };

  el("clearBtn").onclick = () => {
    if (!confirm("Очистить всю собранную базу?")) return;
    chrome.runtime.sendMessage({ type: "MLP_CLEAR_RECORDS" }, () => {
      allRecords = [];
      updateCounts();
      el("statusText").textContent = "База очищена.";
    });
  };

  loadFormState();
  initPresets();
  checkActiveTab();
  refreshState();
  pollTimer = setInterval(refreshState, 900);
  window.addEventListener("unload", () => clearInterval(pollTimer));
})();
