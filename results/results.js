(function () {
  "use strict";
  const MLP = globalThis.MLP;
  const el = (id) => document.getElementById(id);

  let allRecords = [];
  let filteredRecords = [];

  function esc(v) {
    return String(v ?? "").replace(/[&<>"']/g, (m) => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
    }[m]));
  }

  function download(content, name, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function getFilter() {
    return {
      preset: el("preset").value,
      without_website: el("withoutWebsite").checked,
      without_socials: el("withoutSocials").checked,
      require_phone: el("requirePhone").checked,
      without_phone: el("withoutPhone").checked,
      min_rating: el("minRating").value === "" ? null : Number(el("minRating").value),
      max_rating: el("maxRating").value === "" ? null : Number(el("maxRating").value),
      max_reviews: el("maxReviews").value === "" ? null : Number(el("maxReviews").value),
    };
  }

  function render() {
    let rows = MLP.applyLeadFilter(allRecords, getFilter());
    const q = el("search").value.trim().toLowerCase();
    if (q) {
      rows = rows.filter((r) =>
        [r.name, r.address, r.primary_category, r.city, r.query, r.contacts]
          .some((v) => String(v || "").toLowerCase().includes(q))
      );
    }
    filteredRecords = rows;
    el("countText").textContent = `Всего в базе: ${allRecords.length} | Подходит под фильтр: ${rows.length}`;

    const tb = el("tbody");
    if (!rows.length) {
      tb.innerHTML = `<tr><td colspan="${MLP.EXPORT_COLUMNS.length}" style="text-align:center; padding:24px; color:#94a3b8">Нет записей по выбранным фильтрам.</td></tr>`;
      return;
    }
    tb.innerHTML = rows.map((r) => "<tr>" + MLP.EXPORT_COLUMNS.map((c) => {
      const v = r[c.key];
      if (c.key === "card_url" && v) return `<td><a href="${esc(v)}" target="_blank" rel="noopener">Открыть</a></td>`;
      if ((c.key === "websites" || c.key === "socials") && v) {
        return "<td>" + String(v).split(";").map((s) => s.trim()).filter(Boolean)
          .map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(u.replace(/^https?:\/\//, "").slice(0, 30))}</a>`).join("<br>") + "</td>";
      }
      if (c.key === "lead_reasons" && v) return `<td><span class="badge">${esc(v)}</span></td>`;
      return `<td>${esc(v ?? "")}</td>`;
    }).join("") + "</tr>").join("");
  }

  function load() {
    chrome.runtime.sendMessage({ type: "MLP_GET_RECORDS" }, (resp) => {
      allRecords = (resp && resp.records) || [];
      render();
    });
  }

  function init() {
    const tr = document.createElement("tr");
    for (const c of MLP.EXPORT_COLUMNS) {
      const th = document.createElement("th");
      th.textContent = c.label;
      tr.appendChild(th);
    }
    el("thead").appendChild(tr);

    const sel = el("preset");
    for (const [k, info] of Object.entries(MLP.LEAD_PRESETS)) {
      const opt = document.createElement("option");
      opt.value = k;
      opt.textContent = info.title;
      sel.appendChild(opt);
    }

    ["preset", "search", "withoutWebsite", "withoutSocials", "requirePhone", "withoutPhone", "minRating", "maxRating", "maxReviews"]
      .forEach((id) => {
        el(id).addEventListener("input", render);
        el(id).addEventListener("change", render);
      });

    el("csvBtn").onclick = () => download(MLP.buildCSV(filteredRecords), `leads_${el("preset").value}.csv`, "text/csv;charset=utf-8");
    el("jsonBtn").onclick = () => download(MLP.buildJSON(filteredRecords), `leads_${el("preset").value}.json`, "application/json;charset=utf-8");
    el("csvAllBtn").onclick = () => download(MLP.buildCSV(allRecords), "leads_all.csv", "text/csv;charset=utf-8");
    el("refreshBtn").onclick = load;
    el("clearBtn").onclick = () => {
      if (!confirm("Очистить всю базу?")) return;
      chrome.runtime.sendMessage({ type: "MLP_CLEAR_RECORDS" }, load);
    };

    load();
  }

  init();
})();
