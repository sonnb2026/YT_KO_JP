// public/dashboard.js
//
// Dashboard tổng hợp theo VPH, nằm giữa thanh tab và thanh điều khiển (index.html #dashboard).
// Dùng chung dữ liệu/biến toàn cục của app.js (allVideos, selectedChannelIds, ...), được
// app.js gọi qua renderDashboard() mỗi khi dữ liệu hoặc bộ lọc KÊNH thay đổi.
//
// Quy ước:
//  - 3 ô tổng + 2 khung "theo nhóm kênh" / "theo thời gian đăng" tính trên các kênh ĐANG LỌC
//    (không chọn kênh nào = tất cả kênh của tab). Không bị ảnh hưởng bởi ô tìm kiếm / chip.
//  - 2 khung Top 10 luôn xếp hạng TẤT CẢ kênh của tab (để còn bấm đổi sang kênh khác);
//    kênh đang lọc được tô sáng. Bấm 1 kênh = lọc bảng video bên dưới theo kênh đó.
//  - Video đang live/sắp phát không tính VPH (giống Tổng VPH trên header).

(function () {
  const DAY = 86400000;
  const HOT_VPH = 100; // "video > 100" ở dưới tên kênh trong Top VPH
  const TOP_N = 10;
  const BASELINE_TOLERANCE_MS = 36 * 3600000; // mốc snapshot 7 ngày trước được phép lệch ±36h
  const MANUAL_KEY = "ytko_manual_view7d_v1";

  const $ = (id) => document.getElementById(id);
  const root = $("dashboard");
  if (!root) return;

  const GROUPS = [
    { cls: "new", label: "Kênh mới", hint: "< 2K sub", color: "var(--teal)" },
    { cls: "small", label: "Kênh nhỏ", hint: "2K – 10K sub", color: "var(--violet)" },
    { cls: "large", label: "Kênh lớn", hint: "> 10K sub", color: "var(--gold)" },
    { cls: "unknown", label: "Không rõ", hint: "kênh ẩn số sub", color: "var(--text-faint)" },
  ];

  // Các khoảng KHÔNG chồng nhau, tính theo "Lịch sử đăng" (đăng hôm nay = ngày 0).
  const TIME_BUCKETS = [
    { key: "lt2", label: "Dưới 2 ngày", hint: "ngày 0 – 1", color: "#ff6fb5", test: (d) => d < 2 },
    { key: "lt10", label: "Dưới 10 ngày", hint: "ngày 2 – 9", color: "#4ade80", test: (d) => d >= 2 && d < 10 },
    { key: "lt30", label: "Dưới 30 ngày", hint: "ngày 10 – 30", color: "#ff8a5c", test: (d) => d >= 10 && d <= 30 },
    { key: "gt30", label: "Trên 30 ngày", hint: "từ ngày 31", color: "#60a5fa", test: (d) => d > 30 },
  ];

  let manualVersion = 0;
  let lastSig = null;
  let view7Cache = { version: -1, map: null };

  // ---------- Tiện ích ----------
  const num = (n) => fmtNumber(Math.round(n || 0));
  function pct(part, total) {
    if (!total) return "0%";
    const p = Math.round((part / total) * 1000) / 10;
    return `${String(p).replace(".", ",")}%`;
  }
  const pctWidth = (part, total) => (total ? Math.max(0, Math.min(100, (part / total) * 100)) : 0);

  function loadManual() {
    try {
      const o = JSON.parse(localStorage.getItem(MANUAL_KEY) || "{}");
      return o && typeof o === "object" ? o : {};
    } catch {
      return {};
    }
  }
  function saveManual(o) {
    try {
      localStorage.setItem(MANUAL_KEY, JSON.stringify(o));
    } catch {
      /* bộ nhớ đầy / chế độ riêng tư: bỏ qua */
    }
  }
  const getManual = (channelId) => {
    const v = loadManual()[currentList]?.[channelId];
    return Number.isFinite(v) ? v : null;
  };

  function isFilterActive() {
    return selectedChannelIds.size > 0 && selectedChannelIds.size < allChannelIds.length;
  }

  // ---------- Gom số liệu theo kênh ----------
  function aggregateChannels(videos) {
    const map = new Map();
    for (const v of videos) {
      let c = map.get(v.channelId);
      if (!c) {
        c = {
          id: v.channelId,
          title: v.channelTitle || v.channelId,
          thumb: v.channelThumbnail || "",
          sub: v.subscriberCount,
          group: classifyChannelGroup(v.subscriberCount),
          vph: 0,
          videos: 0,
          hot: 0,
        };
        map.set(v.channelId, c);
      }
      if (isVphExcluded(v)) continue;
      c.videos += 1;
      const vph = v.viewsPerHour || 0;
      c.vph += vph;
      if (vph > HOT_VPH) c.hot += 1;
    }
    return map;
  }

  // ---------- View phát sinh trong N ngày ----------
  // = tổng view video ĐĂNG trong N ngày (toàn bộ view của chúng là view phát sinh trong
  //   khoảng đó) + phần view TĂNG THÊM trong N ngày của các video đăng trước đó
  //   (viewCount hiện tại - viewCount ở snapshot cách đây ~N ngày).
  // Kênh "đủ dữ liệu" khi tính được phần tăng thêm cho ít nhất 1 video cũ (có snapshot ~N ngày
  // trước), hoặc không có video nào cũ hơn N ngày (mọi video đều mới => số đã đầy đủ).
  function computeView7() {
    if (view7Cache.version === dataVersion && view7Cache.map) return view7Cache.map;
    const refMs = currentMeta?.lastUpdated ? Date.parse(currentMeta.lastUpdated) : Date.now();
    const target = refMs - 7 * DAY;
    const map = new Map();
    for (const v of allVideos) {
      let c = map.get(v.channelId);
      if (!c) {
        c = { id: v.channelId, gain: 0, hasOld: false, hasBase: false };
        map.set(v.channelId, c);
      }
      const pub = Date.parse(v.publishedAt);
      if (!Number.isFinite(pub)) continue;
      if (refMs - pub <= 7 * DAY) {
        c.gain += v.viewCount || 0;
        continue;
      }
      c.hasOld = true;
      let best = null;
      let bestDiff = Infinity;
      for (const s of v.snapshots || []) {
        const diff = Math.abs(s[0] - target);
        if (diff <= BASELINE_TOLERANCE_MS && diff < bestDiff) {
          best = s;
          bestDiff = diff;
        }
      }
      if (best) {
        c.hasBase = true;
        c.gain += Math.max(0, (v.viewCount || 0) - best[1]);
      }
    }
    for (const c of map.values()) c.enough = !c.hasOld || c.hasBase;
    view7Cache = { version: dataVersion, map };
    return map;
  }

  // ---------- Vẽ ----------
  function rankRow(i, c, opts) {
    const selected = isFilterActive() && selectedChannelIds.has(c.id) ? " is-selected" : "";
    const avatar = c.thumb
      ? `<img class="dash-rank__avatar" src="${escapeAttr(c.thumb)}" alt="" loading="lazy" decoding="async" />`
      : `<span class="dash-rank__avatar"></span>`;
    return `
      <button type="button" class="dash-rank__item${selected}" data-channel-id="${escapeAttr(c.id)}" title="Bấm để lọc bảng video theo kênh này (bấm lại để bỏ lọc)">
        <span class="dash-rank__no dash-rank__no--${i < 3 ? i + 1 : "n"}">${i + 1}</span>
        <span class="dash-rank__main">
          <span class="dash-rank__line">
            ${avatar}
            <span class="dash-rank__name">${escapeHtml(c.title)}</span>
            <span class="dash-rank__value" style="color:${opts.color(i)}">${opts.value}</span>
            <span class="dash-rank__pct">${opts.pct}</span>
          </span>
          <span class="dash-rank__bar"><i style="width:${opts.width.toFixed(1)}%;background:${opts.color(i)}"></i></span>
          <span class="dash-rank__sub">${opts.sub}</span>
        </span>
      </button>`;
  }

  const view7Colors = ["var(--gold)", "#e8e8f5", "#ff8a5c"];
  const vphColor = () => "var(--teal)";
  const view7Color = (i) => view7Colors[i] || "var(--teal)";

  // Giữ nguyên vị trí cuộn của danh sách khi vẽ lại (vd. bấm chọn 1 kênh ở hạng 8).
  function setListHtml(el, html) {
    const top = el.scrollTop;
    el.innerHTML = html;
    el.scrollTop = top;
  }

  function renderDashboard(force) {
    const filterActive = isFilterActive();
    const sig = [currentList, dataVersion, manualVersion, filterActive ? [...selectedChannelIds].sort().join(",") : "*"].join("|");
    if (!force && sig === lastSig) return;
    lastSig = sig;

    if (!allVideos.length) {
      $("dashScope").textContent = `Dashboard VPH · ${currentList}`;
      $("dashStats").innerHTML = "";
      $("dashGroupBody").innerHTML = `<div class="dash-empty">Chưa có dữ liệu.</div>`;
      $("dashTimeBody").innerHTML = `<div class="dash-empty">Chưa có dữ liệu.</div>`;
      $("dashTopVph").innerHTML = `<div class="dash-empty">Chưa có dữ liệu.</div>`;
      $("dashTopView7").innerHTML = `<div class="dash-empty">Chưa có dữ liệu.</div>`;
      $("dashView7Foot").textContent = "";
      $("dashGroupSub").textContent = "";
      $("dashTimeSub").textContent = "";
      return;
    }

    const scoped = filterActive ? allVideos.filter((v) => selectedChannelIds.has(v.channelId)) : allVideos;
    const scopedChannels = new Set(scoped.map((v) => v.channelId)).size;
    let scopeLabel = "tất cả";
    if (filterActive) {
      scopeLabel =
        selectedChannelIds.size === 1 ? scoped[0]?.channelTitle || "1 kênh" : `${selectedChannelIds.size} kênh đã chọn`;
    }
    $("dashScope").textContent = `Dashboard VPH · ${currentList} · ${filterActive ? scopeLabel : "tất cả kênh"}`;

    // --- Tổng trên phạm vi đang lọc ---
    let totalVph = 0;
    let vphVideos = 0;
    const groupVph = {};
    const groupVideos = {};
    const timeVph = {};
    const timeVideos = {};
    for (const v of scoped) {
      if (isVphExcluded(v)) continue;
      const vph = v.viewsPerHour || 0;
      totalVph += vph;
      vphVideos += 1;
      const g = classifyChannelGroup(v.subscriberCount).cls;
      groupVph[g] = (groupVph[g] || 0) + vph;
      groupVideos[g] = (groupVideos[g] || 0) + 1;
      const d = getDaysAgo(v);
      if (d !== null) {
        const day = Math.max(0, d);
        const b = TIME_BUCKETS.find((t) => t.test(day));
        if (b) {
          timeVph[b.key] = (timeVph[b.key] || 0) + vph;
          timeVideos[b.key] = (timeVideos[b.key] || 0) + 1;
        }
      }
    }

    // --- 3 ô tổng ---
    const now = Date.now();
    let views14 = 0;
    let n14 = 0;
    let views30 = 0;
    let n30 = 0;
    for (const v of scoped) {
      if (!v.publishedAt) continue;
      const age = now - new Date(v.publishedAt).getTime();
      if (age <= 14 * DAY) {
        views14 += v.viewCount || 0;
        n14++;
      }
      if (age <= 30 * DAY) {
        views30 += v.viewCount || 0;
        n30++;
      }
    }
    $("dashStats").innerHTML = `
      <div class="dash-stat dash-stat--cyan" title="Tổng view/giờ (không tính video đang live/sắp phát)">
        <span class="dash-stat__label">Tổng VPH · ${filterActive ? "kênh đang chọn" : "tất cả video"}</span>
        <span class="dash-stat__value">${num(totalVph)}</span>
        <span class="dash-stat__sub">${num(vphVideos)} video · ${num(scopedChannels)} kênh</span>
      </div>
      <div class="dash-stat dash-stat--orange" title="Tổng lượt xem của các video ĐĂNG trong 14 ngày gần nhất">
        <span class="dash-stat__label">View 14 ngày</span>
        <span class="dash-stat__value">${num(views14)}</span>
        <span class="dash-stat__sub">${num(n14)} video · ${escapeHtml(scopeLabel)}</span>
      </div>
      <div class="dash-stat dash-stat--violet" title="Tổng lượt xem của các video ĐĂNG trong 30 ngày gần nhất">
        <span class="dash-stat__label">View 30 ngày</span>
        <span class="dash-stat__value">${num(views30)}</span>
        <span class="dash-stat__sub">${num(n30)} video · ${escapeHtml(scopeLabel)}</span>
      </div>`;

    // --- Khung 1: VPH theo nhóm kênh ---
    $("dashGroupSub").textContent = `Tổng ${num(totalVph)} · ${filterActive ? scopeLabel : "tất cả kênh"}`;
    setListHtml(
      $("dashGroupBody"),
      GROUPS.filter((g) => g.cls !== "unknown" || (groupVph.unknown || 0) > 0)
        .map((g) => {
          const val = groupVph[g.cls] || 0;
          return `
        <div class="dash-row">
          <div class="dash-row__line">
            <span class="dash-dot" style="background:${g.color}"></span>
            <span class="dash-row__label">${g.label}</span>
            <span class="dash-row__value" style="color:${g.color}">${num(val)}</span>
            <span class="dash-row__pct">${pct(val, totalVph)}</span>
          </div>
          <div class="dash-bar"><i style="width:${pctWidth(val, totalVph).toFixed(1)}%;background:${g.color}"></i></div>
          <div class="dash-row__sub"><span>${g.hint}</span><span>${num(groupVideos[g.cls] || 0)} video</span></div>
        </div>`;
        })
        .join("")
    );

    // --- Khung 2: VPH theo thời gian đăng ---
    $("dashTimeSub").textContent = `Tổng ${num(totalVph)} · ${filterActive ? scopeLabel : "tất cả kênh"}`;
    setListHtml(
      $("dashTimeBody"),
      TIME_BUCKETS.map((b) => {
        const val = timeVph[b.key] || 0;
        return `
        <div class="dash-row">
          <div class="dash-row__line">
            <span class="dash-dot" style="background:${b.color}"></span>
            <span class="dash-row__label">${b.label}</span>
            <span class="dash-row__value" style="color:${b.color}">${num(val)}</span>
            <span class="dash-row__pct">${pct(val, totalVph)}</span>
          </div>
          <div class="dash-bar"><i style="width:${pctWidth(val, totalVph).toFixed(1)}%;background:${b.color}"></i></div>
          <div class="dash-row__sub"><span>${b.hint}</span><span>${num(timeVideos[b.key] || 0)} video</span></div>
        </div>`;
      }).join("")
    );

    // --- Khung 3: Top 10 kênh VPH cao nhất (mọi kênh của tab) ---
    const channels = [...aggregateChannels(allVideos).values()];
    const tabTotalVph = channels.reduce((s, c) => s + c.vph, 0);
    const topVph = channels.sort((a, b) => b.vph - a.vph).slice(0, TOP_N);
    const maxVph = topVph[0]?.vph || 0;
    setListHtml(
      $("dashTopVph"),
      topVph.length
        ? topVph
            .map((c, i) =>
              rankRow(i, c, {
                value: num(c.vph),
                pct: pct(c.vph, tabTotalVph),
                width: pctWidth(c.vph, maxVph),
                color: vphColor,
                sub: `<span>${c.group.label} · ${num(c.videos)} video</span><span class="dash-hot${c.hot ? "" : " is-zero"}">${num(c.hot)} video &gt;${HOT_VPH}</span>`,
              })
            )
            .join("")
        : `<div class="dash-empty">Chưa có dữ liệu VPH.</div>`
    );

    // --- Khung 4: Top 10 kênh · view 7 ngày (mọi kênh của tab) ---
    const view7 = computeView7();
    const meta = new Map(channels.map((c) => [c.id, c]));
    const manual = loadManual()[currentList] || {};
    const rows = [];
    let notEnough = 0;
    for (const [id, c] of meta) {
      const v7 = view7.get(id);
      if (!v7) continue;
      if (v7.enough) rows.push({ c, value: v7.gain, source: "tự động" });
      else if (Number.isFinite(manual[id])) rows.push({ c, value: manual[id], source: "nhập tay" });
      else notEnough++;
    }
    rows.sort((a, b) => b.value - a.value);
    const total7 = rows.reduce((s, r) => s + r.value, 0);
    const top7 = rows.slice(0, TOP_N);
    const max7 = top7[0]?.value || 0;
    setListHtml(
      $("dashTopView7"),
      top7.length
        ? top7
            .map((r, i) =>
              rankRow(i, r.c, {
                value: num(r.value),
                pct: pct(r.value, total7),
                width: pctWidth(r.value, max7),
                color: view7Color,
                sub: `<span>${r.c.group.label} · ${r.source}</span>`,
              })
            )
            .join("")
        : `<div class="dash-empty">Chưa kênh nào đủ dữ liệu 7 ngày. Dùng "Nhập tay" hoặc đợi vài lần fetch.</div>`
    );
    $("dashView7Foot").innerHTML =
      `Tổng ${num(total7)} view phát sinh 7 ngày` +
      (notEnough ? ` · <b>${notEnough} kênh chưa đủ dữ liệu</b> (bấm "Nhập tay")` : "");
  }
  window.renderDashboard = renderDashboard;

  // ---------- Bấm kênh -> lọc bảng video ----------
  function toggleChannel(id) {
    const already = selectedChannelIds.size === 1 && selectedChannelIds.has(id);
    selectedChannelIds = already ? new Set() : new Set([id]);
    els.channelFilterList.querySelectorAll('input[type="checkbox"]').forEach((cb) => {
      cb.checked = selectedChannelIds.has(cb.value);
    });
    updateChannelFilterLabel();
    applyFilters();
    if (!already) {
      const wrap = document.querySelector(".controls");
      if (wrap && wrap.getBoundingClientRect().top > window.innerHeight * 0.6) {
        wrap.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }
  }

  root.addEventListener("click", (e) => {
    const item = e.target.closest(".dash-rank__item");
    if (item) return toggleChannel(item.dataset.channelId);
    if (e.target.closest("#dashManualBtn")) openManual();
  });

  // ---------- Nhập tay view 7 ngày cho kênh chưa có dữ liệu lịch sử ----------
  let manualOverlay = null;

  function ensureManualModal() {
    if (manualOverlay) return manualOverlay;
    manualOverlay = document.createElement("div");
    manualOverlay.className = "modal-overlay";
    manualOverlay.innerHTML = `
      <div class="modal modal--manual">
        <button class="modal__close" id="manualClose" aria-label="Đóng">✕</button>
        <h2 class="manual__title">Nhập tay view 7 ngày</h2>
        <p class="manual__hint">Chỉ dành cho kênh <b>chưa có đủ dữ liệu lịch sử</b>. Nhập số view phát sinh trong 7 ngày gần nhất của kênh (lấy từ YouTube Studio hoặc nguồn khác). Khi app đã tự thống kê được kênh đó, số tự động sẽ thay thế số nhập tay. Số nhập tay được lưu trong trình duyệt này.</p>
        <div class="manual__list" id="manualList"></div>
        <div class="manual__actions">
          <button type="button" class="fetch-trigger__submit" id="manualSave">Lưu</button>
        </div>
      </div>`;
    document.body.appendChild(manualOverlay);
    manualOverlay.addEventListener("click", (e) => {
      if (e.target === manualOverlay) closeManual();
    });
    manualOverlay.querySelector("#manualClose").addEventListener("click", closeManual);
    manualOverlay.querySelector("#manualSave").addEventListener("click", saveManualFromModal);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") closeManual();
    });
    return manualOverlay;
  }

  function closeManual() {
    if (manualOverlay) manualOverlay.classList.remove("open");
  }

  function openManual() {
    ensureManualModal();
    const channels = aggregateChannels(allVideos);
    const view7 = computeView7();
    const manual = loadManual()[currentList] || {};
    const list = [...channels.values()]
      .filter((c) => view7.get(c.id) && !view7.get(c.id).enough)
      .sort((a, b) => a.title.localeCompare(b.title));
    $("manualList").innerHTML = list.length
      ? list
          .map((c) => {
            const val = Number.isFinite(manual[c.id]) ? manual[c.id] : "";
            return `
          <label class="manual__item">
            <span class="manual__name">${c.thumb ? `<img src="${escapeAttr(c.thumb)}" alt="" loading="lazy" />` : ""}<span>${escapeHtml(c.title)}</span></span>
            <input type="number" min="0" step="1" inputmode="numeric" data-channel-id="${escapeAttr(c.id)}" value="${val}" placeholder="view 7 ngày" />
          </label>`;
          })
          .join("")
      : `<div class="dash-empty">Tất cả kênh trong tab này đều đã đủ dữ liệu - app tự thống kê, không cần nhập tay.</div>`;
    manualOverlay.querySelector("#manualSave").style.display = list.length ? "" : "none";
    manualOverlay.classList.add("open");
  }

  function saveManualFromModal() {
    const all = loadManual();
    const tab = { ...(all[currentList] || {}) };
    manualOverlay.querySelectorAll("input[data-channel-id]").forEach((inp) => {
      const id = inp.dataset.channelId;
      const raw = inp.value.trim();
      if (raw === "") delete tab[id];
      else {
        const n = Math.round(Number(raw));
        if (Number.isFinite(n) && n >= 0) tab[id] = n;
      }
    });
    all[currentList] = tab;
    saveManual(all);
    manualVersion++;
    closeManual();
    renderDashboard(true);
  }
})();
