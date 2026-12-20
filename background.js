/* Service Worker: хранилище базы организаций, дедупликация и обмен сообщениями */
importScripts("shared/utils.js");

const STORAGE_KEY = "mlp_records_v1";
const PROGRESS_KEY = "mlp_progress_v1";

async function loadRecords() {
  const data = await chrome.storage.local.get([STORAGE_KEY]);
  return Array.isArray(data[STORAGE_KEY]) ? data[STORAGE_KEY] : [];
}

async function saveRecords(records) {
  await chrome.storage.local.set({ [STORAGE_KEY]: records });
  chrome.action.setBadgeText({ text: records.length ? String(records.length) : "" });
  chrome.action.setBadgeBackgroundColor({ color: "#111111" });
}

chrome.runtime.onInstalled.addListener(async () => {
  const records = await loadRecords();
  chrome.action.setBadgeText({ text: records.length ? String(records.length) : "" });
  chrome.action.setBadgeBackgroundColor({ color: "#111111" });
});

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === "MLP_SAVE_RECORDS") {
    (async () => {
      const existing = await loadRecords();
      const merged = globalThis.MLP.mergeRecords(existing, msg.records || []);
      await saveRecords(merged.records);
      sendResponse({ ok: true, total: merged.records.length, added: merged.added, updated: merged.updated });
    })();
    return true;
  }

  if (msg.type === "MLP_GET_RECORDS") {
    (async () => {
      const records = await loadRecords();
      const p = await chrome.storage.local.get([PROGRESS_KEY]);
      sendResponse({ ok: true, records, progress: p[PROGRESS_KEY] || null });
    })();
    return true;
  }

  if (msg.type === "MLP_CLEAR_RECORDS") {
    (async () => {
      await saveRecords([]);
      await chrome.storage.local.remove([PROGRESS_KEY]);
      sendResponse({ ok: true, total: 0 });
    })();
    return true;
  }

  if (msg.type === "MLP_DELETE_INDEX") {
    (async () => {
      const records = await loadRecords();
      const filtered = records.filter((_, i) => i !== msg.index);
      await saveRecords(filtered);
      sendResponse({ ok: true, total: filtered.length });
    })();
    return true;
  }

  if (msg.type === "MLP_PROGRESS") {
    chrome.storage.local.set({ [PROGRESS_KEY]: msg.state || null }).catch(() => {});
    sendResponse({ ok: true });
    return true;
  }
});
