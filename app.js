/* Travel Route Map v4 — Mobile-First KakaoTalk & Transit-Ready Web App */
const STORAGE_KEY = "travel_route_map_state_v2";
const THEME_KEY = "travel_route_map_theme_v1";

const CATEGORIES = {
  all: { label: "전체" },
  shop: { label: "공간·쇼핑" },
  cafe: { label: "카페·디저트" },
  food: { label: "맛집·먹거리" },
  walk: { label: "역사·산책" },
  arch: { label: "건축·전시" }
};

const DEFAULT_ZONES = [
  { id: 1, name: "구간 1", color: "#E05A47" },
  { id: 2, name: "구간 2", color: "#168F6E" },
  { id: 3, name: "구간 3", color: "#3466E8" },
  { id: 4, name: "구간 4", color: "#7C4DFF" }
];

// 100% API-key-free tile providers (Zero CARTO watermarks)
const TILE_LAYERS = {
  osm: {
    url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    attr: "&copy; OpenStreetMap contributors",
    maxNativeZoom: 19,
    darkFilter: false
  },
  hot: {
    url: "https://a.tile.openstreetmap.fr/hot/{z}/{x}/{y}.png",
    attr: "&copy; OpenStreetMap, Humanitarian style",
    maxNativeZoom: 19,
    darkFilter: false
  },
  dark: {
    url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    attr: "&copy; OpenStreetMap contributors",
    maxNativeZoom: 19,
    darkFilter: true
  }
};

// State
let baseTrips = [];
let trips = [];
let currentTripId = null;
let selectedStopId = null;
let activeCategory = "all";
let routeOrderMode = "optimal"; // "optimal" | "video"
let showLabels = true;
let ytPlayerOpen = false;
let playTimer = null;
let pickingForStopModal = false;
let mobileTab = "map";

// Leaflet instances
let map = null;
let currentTileLayer = null;
let routeLayerGroup = null;
let activeLegLayer = null;
let markerMap = new Map();
let userLocMarker = null;

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add("hidden"), 2300);
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function haversineMeters(a, b) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(b[0] - a[0]);
  const dLon = toRad(b[1] - a[1]);
  const lat1 = toRad(a[0]);
  const lat2 = toRad(b[0]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return Math.round(2 * R * Math.asin(Math.sqrt(h)));
}

function calcBearing(a, b) {
  const toRad = (d) => (d * Math.PI) / 180;
  const toDeg = (r) => (r * 180) / Math.PI;
  const lat1 = toRad(a[0]), lat2 = toRad(b[0]);
  const dLon = toRad(b[1] - a[1]);
  const y = Math.sin(dLon) * Math.cos(lat2);
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon);
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

function parseYouTubeUrl(url) {
  if (!url) return { videoId: "", start: 0 };
  try {
    const u = new URL(url.trim());
    let videoId = "";
    if (u.hostname.includes("youtu.be")) videoId = u.pathname.replace("/", "").split("/")[0];
    else if (u.pathname.startsWith("/shorts/")) videoId = u.pathname.split("/")[2] || "";
    else if (u.pathname.startsWith("/embed/")) videoId = u.pathname.split("/")[2] || "";
    else videoId = u.searchParams.get("v") || "";
    let start = 0;
    const t = u.searchParams.get("t") || u.searchParams.get("start") || "";
    if (t) {
      const m = t.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/i);
      if (m) start = Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
      else if (/^\d+$/.test(t)) start = Number(t);
    }
    return { videoId, start };
  } catch {
    return { videoId: "", start: 0 };
  }
}

function parseTimeToSec(str) {
  if (!str) return 0;
  const parts = str.trim().split(":").map(Number);
  if (parts.some(Number.isNaN)) return 0;
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  return parts[0] || 0;
}

function formatSec(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function getCurrentTrip() {
  return trips.find((t) => t.id === currentTripId) || trips[0] || null;
}

function getOrderedStops(trip) {
  if (!trip?.stops) return [];
  if (routeOrderMode === "video" && trip.videoOrder?.length === trip.stops.length) {
    const byId = new Map(trip.stops.map((s) => [s.id, s]));
    return trip.videoOrder.map((id) => byId.get(id)).filter(Boolean);
  }
  return trip.stops;
}

function getZoneColor(trip, zoneId) {
  const zones = trip?.zones?.length ? trip.zones : DEFAULT_ZONES;
  return (zones.find((z) => z.id === zoneId) || zones[0]).color;
}

function getTripLegs(trip) {
  const stops = getOrderedStops(trip);
  if (stops.length < 2) return [];
  const legByPair = new Map();
  (trip.legs || []).forEach((l) => legByPair.set(`${l.from}->${l.to}`, l));
  const result = [];
  for (let i = 0; i < stops.length - 1; i++) {
    const a = stops[i];
    const b = stops[i + 1];
    const existing = legByPair.get(`${a.id}->${b.id}`);
    if (existing && existing.coords?.length >= 2) {
      result.push(existing);
    } else {
      const dist = haversineMeters([a.lat, a.lng], [b.lat, b.lng]);
      result.push({
        from: a.id,
        to: b.id,
        dist,
        transit: existing?.transit || null,
        durationMin: existing?.durationMin || null,
        coords: [[a.lat, a.lng], [b.lat, b.lng]]
      });
    }
  }
  return result;
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 2, trips }));
  } catch (e) {
    console.warn("Storage write failed:", e);
  }
}

function updateUrlParams() {
  const url = new URL(window.location.href);
  if (currentTripId) url.searchParams.set("trip", currentTripId);
  if (selectedStopId != null) url.searchParams.set("stop", String(selectedStopId));
  else url.searchParams.delete("stop");
  window.history.replaceState({}, "", url.toString());
}

// --- Theme ---
function initTheme() {
  const saved = localStorage.getItem(THEME_KEY);
  const dark = saved ? saved === "dark" : false; // Default bright light theme for crisp mobile map readability
  applyTheme(dark);
}

function applyTheme(isDark) {
  document.documentElement.setAttribute("data-theme", isDark ? "dark" : "light");
  $("themeToggleBtn").textContent = isDark ? "☀️" : "🌙";
  localStorage.setItem(THEME_KEY, isDark ? "dark" : "light");
  if (map) {
    const desired = isDark ? "dark" : "osm";
    $("tileStyleSelect").value = desired;
    setTileLayer(desired);
  }
}

// --- Mobile Tabs ---
function setMobileTab(tab) {
  mobileTab = tab;
  $("workspace").setAttribute("data-mobile-tab", tab);
  document.querySelectorAll(".m-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mtab === tab);
  });
  if (tab === "map" && map) {
    setTimeout(() => map.invalidateSize(), 60);
  }
}

// --- Map Setup ---
function initMap() {
  map = L.map("map", { zoomControl: false }).setView([37.558, 126.979], 16);
  L.control.zoom({ position: "topright" }).addTo(map);

  const isDark = document.documentElement.getAttribute("data-theme") === "dark";
  const initialStyle = isDark ? "dark" : "osm";
  $("tileStyleSelect").value = initialStyle;
  setTileLayer(initialStyle);

  routeLayerGroup = L.layerGroup().addTo(map);

  map.on("click", (e) => {
    if (!pickingForStopModal) return;
    const lat = Number(e.latlng.lat.toFixed(6));
    const lng = Number(e.latlng.lng.toFixed(6));
    $("sfLat").value = lat;
    $("sfLng").value = lng;
    endPickMode(true);
    showToast(`위치 선택 완료 (${lat}, ${lng})`);
  });
}

function setTileLayer(styleKey) {
  const cfg = TILE_LAYERS[styleKey] || TILE_LAYERS.osm;
  if (currentTileLayer) map.removeLayer(currentTileLayer);
  currentTileLayer = L.tileLayer(cfg.url, {
    attribution: cfg.attr,
    maxNativeZoom: cfg.maxNativeZoom || 19,
    maxZoom: 20
  }).addTo(map);
  $("map").classList.toggle("dark-tiles", Boolean(cfg.darkFilter));
}

function addDirectionArrow(coords, color) {
  if (!coords || coords.length < 2) return;
  const midIdx = Math.floor((coords.length - 1) / 2);
  const p1 = coords[midIdx];
  const p2 = coords[Math.min(midIdx + 1, coords.length - 1)];
  if (haversineMeters(p1, p2) < 18) return;
  const midLat = (p1[0] + p2[0]) / 2;
  const midLng = (p1[1] + p2[1]) / 2;
  const angle = calcBearing(p1, p2);
  const icon = L.divIcon({
    className: "route-arrow-icon",
    iconSize: [18, 18],
    iconAnchor: [9, 9],
    html: `<svg width="18" height="18" viewBox="0 0 18 18" style="transform:rotate(${Math.round(angle - 90)}deg);display:block;">
      <circle cx="9" cy="9" r="7.5" fill="#ffffff" fill-opacity="0.92" stroke="${color}" stroke-width="1.5"/>
      <path d="M6.5 5.2 L12.5 9 L6.5 12.8 Z" fill="${color}"/>
    </svg>`
  });
  L.marker([midLat, midLng], { icon, interactive: false, zIndexOffset: 50 }).addTo(routeLayerGroup);
}

function renderMapForTrip(fitBounds = true) {
  const trip = getCurrentTrip();
  routeLayerGroup.clearLayers();
  markerMap.clear();
  if (activeLegLayer) {
    map.removeLayer(activeLegLayer);
    activeLegLayer = null;
  }
  if (!trip) return;

  // Legend
  const legend = $("zoneLegend");
  legend.innerHTML = "";
  (trip.zones || DEFAULT_ZONES).forEach((z) => {
    const chip = document.createElement("span");
    chip.className = "zone-chip";
    chip.innerHTML = `<span class="zone-dot" style="background:${z.color}"></span>${escapeHtml(z.name)}`;
    legend.appendChild(chip);
  });

  const stops = getOrderedStops(trip);
  const legs = getTripLegs(trip);
  const isTransit = trip.transportMode === "transit";

  // Route polylines + direction arrows
  legs.forEach((leg) => {
    const dest = stops.find((s) => s.id === leg.to);
    const col = getZoneColor(trip, dest?.zone || 1);
    L.polyline(leg.coords, { color: "#ffffff", weight: isTransit ? 6 : 8, opacity: 0.85 }).addTo(routeLayerGroup);
    L.polyline(leg.coords, {
      color: col,
      weight: isTransit ? 3.5 : 4.5,
      dashArray: isTransit ? "9 7" : null,
      opacity: 0.9
    }).addTo(routeLayerGroup);
    addDirectionArrow(leg.coords, col);
  });

  // Numbered Markers with clean permanent place-name tags (toggleable)
  stops.forEach((s, idx) => {
    const col = getZoneColor(trip, s.zone);
    const isFirst = idx === 0;
    const isLast = idx === stops.length - 1 && stops.length > 1;
    const endChip = isFirst ? `<span class="pin-end-chip">출발</span>` : isLast ? `<span class="pin-end-chip" style="background:#168f6e">도착</span>` : "";

    const icon = L.divIcon({
      className: "custom-pin",
      iconSize: [30, 30],
      iconAnchor: [0, 0],
      html: `<div class="pin-wrap" data-id="${s.id}" style="color:${col}">
        <div class="pin-circle-box">
          <div class="pin-halo hidden"></div>
          <div class="pin-badge" style="background:${col}">${idx + 1}</div>
        </div>
        <span class="pin-name-tag">${endChip}${escapeHtml(s.name)}</span>
      </div>`
    });
    const m = L.marker([s.lat, s.lng], { icon, zIndexOffset: isFirst || isLast ? 300 : 120 }).addTo(routeLayerGroup);
    m.on("click", () => {
      if (pickingForStopModal) return;
      stopPlayback();
      selectStop(s.id, true);
    });
    markerMap.set(s.id, m);
  });

  $("map").classList.toggle("hide-labels", !showLabels);

  if (fitBounds && stops.length > 0) {
    const bounds = L.latLngBounds(stops.map((s) => [s.lat, s.lng]));
    map.fitBounds(bounds, { padding: [38, 38], maxZoom: isTransit ? 13 : 16 });
  }
  updateMapActiveState();
}

function updateMapActiveState() {
  const trip = getCurrentTrip();
  if (!trip) return;
  const stops = getOrderedStops(trip);
  const legs = getTripLegs(trip);
  const inLeg = legs.find((l) => l.to === selectedStopId);

  if (activeLegLayer) {
    map.removeLayer(activeLegLayer);
    activeLegLayer = null;
  }

  if (inLeg) {
    activeLegLayer = L.polyline(inLeg.coords, {
      color: "#1f5eff",
      weight: 5.5,
      dashArray: "8 8",
      opacity: 0.98
    }).addTo(map);
    const prevIdx = stops.findIndex((s) => s.id === inLeg.from) + 1;
    const curIdx = stops.findIndex((s) => s.id === inLeg.to) + 1;
    if (inLeg.transit) {
      $("legInfoPill").textContent = `${prevIdx}→${curIdx} · ${inLeg.transit}`;
    } else {
      const distStr = inLeg.dist >= 1000 ? `${(inLeg.dist / 1000).toFixed(1)}km` : `${inLeg.dist}m`;
      $("legInfoPill").textContent = `${prevIdx}→${curIdx} 구간 · 약 ${distStr} (${inLeg.durationMin || Math.max(1, Math.round(inLeg.dist / 65))}분)`;
    }
  } else {
    $("legInfoPill").textContent = stops.length ? "1번 출발 지점" : "장소를 추가해 보세요";
  }

  stops.forEach((s) => {
    const m = markerMap.get(s.id);
    if (!m) return;
    const el = m.getElement();
    if (!el) return;
    const wrap = el.querySelector(".pin-wrap");
    const halo = el.querySelector(".pin-halo");
    const isSel = s.id === selectedStopId;
    const matches = activeCategory === "all" || s.category === activeCategory;
    wrap.classList.toggle("active", isSel);
    wrap.classList.toggle("dimmed", !matches && !isSel);
    halo.classList.toggle("hidden", !isSel);
    m.setZIndexOffset(isSel ? 950 : 120);
  });
}

// --- Rendering All UI ---
function renderAll(fitMap = true) {
  const trip = getCurrentTrip();
  $("tripCountBadge").textContent = String(trips.length);
  if (!trip) return;

  const stops = getOrderedStops(trip);
  if (!stops.some((s) => s.id === selectedStopId)) {
    selectedStopId = stops[0]?.id ?? null;
  }

  const legs = getTripLegs(trip);
  const totalDist = legs.reduce((acc, l) => acc + l.dist, 0);
  const isTransit = trip.transportMode === "transit";
  const totalTransitMin = legs.reduce((acc, l) => acc + (l.durationMin || Math.max(1, Math.round(l.dist / (isTransit ? 320 : 65)))), 0);

  $("headerTripTitle").textContent = trip.title;
  $("tripTitle").textContent = trip.title;
  $("tripSubtitle").textContent = trip.subtitle || "";
  $("tripModeBadge").textContent = isTransit ? "🚇 대중교통 코스" : "🚶 도보 코스";
  $("tripRegionBadge").textContent = trip.region || "여행 코스";
  $("tripDurationText").textContent = trip.durationText || "";
  $("statStops").textContent = `${stops.length}곳`;
  $("statDistLabel").textContent = isTransit ? "총 이동 거리" : "총 도보 거리";
  $("statDist").textContent = totalDist >= 1000 ? `${(totalDist / 1000).toFixed(1)} km` : `${totalDist} m`;
  $("statWalk").textContent = totalTransitMin >= 60
    ? `약 ${Math.floor(totalTransitMin / 60)}시간 ${totalTransitMin % 60}분`
    : `약 ${totalTransitMin}분`;

  const noteEl = $("tripGuideNote");
  if (trip.guideNote) {
    noteEl.innerHTML = trip.guideNote;
    noteEl.classList.remove("hidden");
  } else {
    noteEl.classList.add("hidden");
  }

  const hasAltOrder = Boolean(trip.videoOrder?.length === trip.stops.length);
  $("orderToggleRow").classList.toggle("hidden", !hasAltOrder);
  if (hasAltOrder) {
    $("orderOptimalBtn").classList.toggle("active", routeOrderMode === "optimal");
    $("orderVideoBtn").classList.toggle("active", routeOrderMode === "video");
  }

  $("timelineHeading").textContent = isTransit
    ? (routeOrderMode === "optimal" ? "추천 대중교통 동선 (1 → N)" : "영상 순위 순서")
    : `전체 도보 동선 (1 → ${stops.length})`;

  renderQuickRouteStrip(trip);
  renderYouTubeBlock(trip);
  renderCategoryFilters(trip);
  renderStopDetail(trip);
  renderStopTimeline(trip);
  renderGoogleFullRouteLink(trip);
  renderMapForTrip(fitMap);
  updateUrlParams();
}

function renderQuickRouteStrip(trip) {
  const strip = $("quickRouteStrip");
  strip.innerHTML = "";
  const stops = getOrderedStops(trip);
  stops.forEach((s, idx) => {
    const col = getZoneColor(trip, s.zone);
    const btn = document.createElement("button");
    btn.className = `q-stop-pill ${s.id === selectedStopId ? "active" : ""}`;
    btn.innerHTML = `<span class="q-stop-num" style="background:${col}">${idx + 1}</span><span>${escapeHtml(s.name)}</span>`;
    btn.onclick = () => {
      stopPlayback();
      selectStop(s.id, true);
    };
    strip.appendChild(btn);
    if (s.id === selectedStopId) {
      requestAnimationFrame(() => btn.scrollIntoView({ behavior: "smooth", inline: "center", block: "nearest" }));
    }
    if (idx < stops.length - 1) {
      const arr = document.createElement("span");
      arr.className = "q-arrow";
      arr.textContent = "→";
      strip.appendChild(arr);
    }
  });
}

function renderYouTubeBlock(trip) {
  const yt = trip.youtube;
  const block = $("youtubeBlock");
  if (!yt || !yt.videoId) {
    block.classList.add("hidden");
    return;
  }
  block.classList.remove("hidden");
  $("ytChannel").textContent = yt.channel || "YouTube";
  $("ytTitle").textContent = yt.title || trip.title;
  $("ytThumb").src = `https://img.youtube.com/vi/${yt.videoId}/hqdefault.jpg`;

  const stops = getOrderedStops(trip);
  const stop = stops.find((s) => s.id === selectedStopId);
  const sec = stop?.sec || yt.defaultStart || 0;
  $("openYtExternalLink").href = `https://www.youtube.com/watch?v=${yt.videoId}${sec ? `&t=${sec}s` : ""}`;
  $("toggleYtPlayerBtn").textContent = ytPlayerOpen ? "영상 접기" : "영상 열기";
  $("ytEmbedWrap").classList.toggle("hidden", !ytPlayerOpen);
  $("ytPreviewRow").classList.toggle("hidden", ytPlayerOpen);

  // Mobile YouTube chapter jump list
  const chapList = $("ytChapterList");
  chapList.innerHTML = "";
  stops.forEach((s, i) => {
    const b = document.createElement("button");
    b.className = "yt-chapter-btn";
    b.innerHTML = `<span>${i + 1}. ${escapeHtml(s.name)}</span><span style="color:var(--primary)">▶ ${escapeHtml(s.time || formatSec(s.sec))}</span>`;
    b.onclick = () => playYouTubeAt(s.sec || 0);
    chapList.appendChild(b);
  });
}

function playYouTubeAt(sec) {
  const trip = getCurrentTrip();
  if (!trip?.youtube?.videoId) return;
  ytPlayerOpen = true;
  if (window.innerWidth < 1024) setMobileTab("youtube");
  $("ytEmbedWrap").classList.remove("hidden");
  $("ytPreviewRow").classList.add("hidden");
  $("toggleYtPlayerBtn").textContent = "영상 접기";
  $("ytIframe").src = `https://www.youtube.com/embed/${trip.youtube.videoId}?start=${Math.max(0, Math.floor(sec || 0))}&autoplay=1&rel=0`;
  $("youtubeBlock").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function renderCategoryFilters(trip) {
  const bar = $("categoryFilterBar");
  bar.innerHTML = "";
  const stops = getOrderedStops(trip);
  Object.entries(CATEGORIES).forEach(([key, cfg]) => {
    const count = key === "all" ? stops.length : stops.filter((s) => s.category === key).length;
    if (key !== "all" && count === 0) return;
    const btn = document.createElement("button");
    btn.className = `filter-pill ${activeCategory === key ? "active" : ""}`;
    btn.textContent = `${cfg.label} (${count})`;
    btn.onclick = () => {
      activeCategory = key;
      renderCategoryFilters(trip);
      renderStopTimeline(trip);
      updateMapActiveState();
    };
    bar.appendChild(btn);
  });
}

function buildLegTransitUrl(fromStop, toStop, isTransit) {
  const mode = isTransit ? "transit" : "walking";
  return `https://www.google.com/maps/dir/?api=1&origin=${fromStop.lat},${fromStop.lng}&destination=${toStop.lat},${toStop.lng}&travelmode=${mode}`;
}

function renderStopDetail(trip) {
  const card = $("stopDetailCard");
  const stops = getOrderedStops(trip);
  const idx = stops.findIndex((s) => s.id === selectedStopId);
  if (idx === -1) {
    card.innerHTML = `<div class="muted-xs">등록된 장소가 없습니다. <strong>＋ 장소 추가</strong>로 첫 장소를 등록해 보세요.</div>`;
    return;
  }
  const s = stops[idx];
  const col = getZoneColor(trip, s.zone);
  const legs = getTripLegs(trip);
  const inLeg = legs.find((l) => l.to === s.id);
  const prev = inLeg ? stops.find((x) => x.id === inLeg.from) : null;
  const isTransit = trip.transportMode === "transit";
  const catLabel = CATEGORIES[s.category]?.label || "장소";

  const q = encodeURIComponent(s.searchQuery || `${s.name} ${s.address || ""}`.trim());
  const naverUrl = `https://map.naver.com/p/search/${q}`;
  const kakaoUrl = `https://map.kakao.com/link/map/${encodeURIComponent(s.name)},${s.lat},${s.lng}`;
  const googleUrl = `https://www.google.com/maps/search/?api=1&query=${s.lat},${s.lng}`;
  const ytVid = trip.youtube?.videoId;
  const ytDirectUrl = ytVid ? `https://www.youtube.com/watch?v=${ytVid}&t=${s.sec || 0}s` : "";

  card.innerHTML = `
    <div class="stop-detail-head">
      <div class="stop-title-wrap">
        <span class="stop-num-lg" style="background:${col}">${idx + 1}</span>
        <div style="min-width:0">
          <div class="stop-name-row">
            <h3 class="stop-name">${escapeHtml(s.name)}</h3>
            <span class="badge badge-muted">${catLabel}</span>
            ${s.rankBadge ? `<span class="badge badge-accent">${escapeHtml(s.rankBadge)}</span>` : ""}
          </div>
          ${s.sub ? `<p class="stop-sub">${escapeHtml(s.sub)}</p>` : ""}
        </div>
      </div>
      <button id="editStopBtn" class="btn btn-xs btn-ghost">수정</button>
    </div>

    ${prev && inLeg.transit ? `
      <div class="detail-transit-box">
        <span>🚇 ${idx}번→${idx + 1}번: ${escapeHtml(inLeg.transit)}</span>
        <a href="${buildLegTransitUrl(prev, s, true)}" target="_blank" rel="noopener noreferrer" class="leg-dir-link">길찾기 ↗</a>
      </div>
    ` : ""}

    <div class="detail-addr-box">
      <div class="detail-addr-text">
        <div class="muted-xs">${prev ? `${idx}번(${escapeHtml(prev.name)})에서 약 ${inLeg.dist >= 1000 ? (inLeg.dist / 1000).toFixed(1) + "km" : inLeg.dist + "m"}${inLeg.durationMin ? ` · 약 ${inLeg.durationMin}분` : ` · 도보 ${Math.max(1, Math.round(inLeg.dist / 65))}분`}` : "출발 지점"}</div>
        <div class="detail-addr-main">${escapeHtml(s.address || `${s.lat}, ${s.lng}`)}</div>
      </div>
      <button id="copyStopAddrBtn" class="btn btn-xs btn-ghost">복사</button>
    </div>

    ${s.highlight ? `<div class="detail-body">${escapeHtml(s.highlight)}</div>` : ""}
    ${s.tip ? `<div class="detail-tip">💡 ${escapeHtml(s.tip)}</div>` : ""}

    ${ytVid ? `
      <div class="detail-yt-row">
        <button id="playStopYtBtn" class="btn btn-xs btn-primary">▶ 이 구간 영상 보기 (${s.time || formatSec(s.sec)})</button>
        <a href="${ytDirectUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-xs btn-ghost">YouTube 앱 ↗</a>
      </div>
    ` : ""}

    <div class="nav-links-grid">
      <a href="${naverUrl}" target="_blank" rel="noopener noreferrer" class="nav-btn">네이버지도 ↗</a>
      <a href="${kakaoUrl}" target="_blank" rel="noopener noreferrer" class="nav-btn">카카오맵 ↗</a>
      <a href="${googleUrl}" target="_blank" rel="noopener noreferrer" class="nav-btn">구글지도 ↗</a>
    </div>
  `;

  $("copyStopAddrBtn").onclick = () => copyText(s.address || `${s.lat}, ${s.lng}`, "주소가 복사되었습니다");
  $("editStopBtn").onclick = () => openStopFormModal(s);
  if (ytVid) $("playStopYtBtn").onclick = () => playYouTubeAt(s.sec || 0);
}

function renderStopTimeline(trip) {
  const wrap = $("stopTimeline");
  wrap.innerHTML = "";
  const stops = getOrderedStops(trip);
  const legs = getTripLegs(trip);
  const isTransit = trip.transportMode === "transit";
  const filtered = stops.filter((s) => activeCategory === "all" || s.category === activeCategory);

  if (filtered.length === 0) {
    wrap.innerHTML = `<div style="padding:16px" class="muted-xs">해당 카테고리의 장소가 없습니다.</div>`;
    return;
  }

  filtered.forEach((s) => {
    const order = stops.findIndex((x) => x.id === s.id) + 1;
    const inLeg = legs.find((l) => l.to === s.id);
    const prev = inLeg ? stops.find((x) => x.id === inLeg.from) : null;
    const col = getZoneColor(trip, s.zone);

    // Show clean visual leg connector in full overview
    if (inLeg && prev && activeCategory === "all") {
      const conn = document.createElement("div");
      conn.className = "leg-connector";
      const distStr = inLeg.dist >= 1000 ? `${(inLeg.dist / 1000).toFixed(1)}km` : `${inLeg.dist}m`;
      if (inLeg.transit) {
        conn.innerHTML = `<span>↓ <strong>${escapeHtml(inLeg.transit)}</strong></span>
          <a href="${buildLegTransitUrl(prev, s, true)}" target="_blank" rel="noopener noreferrer" class="leg-dir-link">길찾기 ↗</a>`;
      } else {
        conn.innerHTML = `<span>↓ ${isTransit ? "이동" : "도보"} 약 ${distStr} (${inLeg.durationMin || Math.max(1, Math.round(inLeg.dist / 65))}분)</span>`;
      }
      wrap.appendChild(conn);
    }

    const row = document.createElement("button");
    row.className = `stop-row ${s.id === selectedStopId ? "active" : ""}`;
    row.innerHTML = `
      <span class="stop-row-num" style="background:${col}">${order}</span>
      <div class="stop-row-main">
        <div class="stop-row-name">${escapeHtml(s.name)} ${s.rankBadge ? `<span class="muted-xs">(${escapeHtml(s.rankBadge)})</span>` : ""}</div>
        <div class="stop-row-addr">${escapeHtml(s.address || s.sub || "")}</div>
      </div>
      <div class="stop-row-right">
        ${s.time ? `<div class="stop-row-time">▶ ${escapeHtml(s.time)}</div>` : ""}
        <div class="stop-row-dist">${s.stationHint ? escapeHtml(s.stationHint) : (inLeg ? (inLeg.dist >= 1000 ? (inLeg.dist/1000).toFixed(1)+"km" : `+${inLeg.dist}m`) : "출발")}</div>
      </div>
    `;
    row.onclick = () => {
      stopPlayback();
      selectStop(s.id, true);
      if (window.innerWidth < 1024) setMobileTab("map");
    };
    wrap.appendChild(row);
  });
}

function buildGoogleMultiStopUrl(trip) {
  const stops = getOrderedStops(trip);
  if (stops.length < 2) return "#";
  const isTransit = trip.transportMode === "transit";
  const origin = `${stops[0].lat},${stops[0].lng}`;
  const dest = `${stops[stops.length - 1].lat},${stops[stops.length - 1].lng}`;
  if (isTransit) {
    // Google Maps transit mode works best per-leg or origin->destination; link first->last or multi-waypoint driving/walking preview
    const middle = stops.slice(1, -1).slice(0, 8);
    const wp = middle.map((s) => `${s.lat},${s.lng}`).join("|");
    return `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${dest}${wp ? `&waypoints=${encodeURIComponent(wp)}` : ""}&travelmode=driving`;
  }
  const middle = stops.slice(1, -1);
  let sampled = middle;
  if (middle.length > 9) {
    sampled = [];
    for (let i = 0; i < 9; i++) sampled.push(middle[Math.round((i * (middle.length - 1)) / 8)]);
  }
  const wp = sampled.map((s) => `${s.lat},${s.lng}`).join("|");
  return `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${dest}${wp ? `&waypoints=${encodeURIComponent(wp)}` : ""}&travelmode=walking`;
}

function renderGoogleFullRouteLink(trip) {
  const link = $("googleFullRouteLink");
  const stops = getOrderedStops(trip);
  if (stops.length < 2) {
    link.classList.add("hidden");
    return;
  }
  link.classList.remove("hidden");
  link.href = buildGoogleMultiStopUrl(trip);
  link.textContent = trip.transportMode === "transit"
    ? "🗺️ 구글지도 전체 10곳 동선 한눈에 보기 ↗"
    : "🚶 구글지도 전체 코스 도보 길찾기 ↗";
}

function selectStop(id, panMap = false) {
  const trip = getCurrentTrip();
  if (!trip) return;
  const stops = getOrderedStops(trip);
  selectedStopId = id;
  const s = stops.find((x) => x.id === id);
  renderQuickRouteStrip(trip);
  renderStopDetail(trip);
  renderStopTimeline(trip);
  renderYouTubeBlock(trip);
  updateMapActiveState();
  updateUrlParams();

  if (panMap && s) {
    const isTransit = trip.transportMode === "transit";
    const nearAnother = stops.some((o) => o.id !== s.id && haversineMeters([s.lat, s.lng], [o.lat, o.lng]) < 35);
    const targetZoom = isTransit ? Math.max(map.getZoom(), 15) : (nearAnother ? Math.max(map.getZoom(), 18) : Math.max(map.getZoom(), 17));
    map.flyTo([s.lat, s.lng], targetZoom, { duration: 0.5 });
  }
}

// --- Playback ---
function stopPlayback() {
  if (playTimer) {
    clearInterval(playTimer);
    playTimer = null;
    $("playRouteBtn").textContent = "▶ 동선 재생";
  }
}

function startPlayback() {
  const trip = getCurrentTrip();
  const stops = getOrderedStops(trip);
  if (!stops.length) return;
  if (playTimer) {
    stopPlayback();
    return;
  }
  $("playRouteBtn").textContent = "⏸ 정지";
  let curIdx = stops.findIndex((s) => s.id === selectedStopId);
  if (curIdx < 0 || curIdx >= stops.length - 1) curIdx = 0;
  selectStop(stops[curIdx].id, true);

  playTimer = setInterval(() => {
    const t = getCurrentTrip();
    const st = getOrderedStops(t);
    const idx = st.findIndex((s) => s.id === selectedStopId);
    if (idx >= st.length - 1) {
      stopPlayback();
      const bounds = L.latLngBounds(st.map((s) => [s.lat, s.lng]));
      map.fitBounds(bounds, { padding: [38, 38], maxZoom: t.transportMode === "transit" ? 13 : 16 });
      return;
    }
    selectStop(st[idx + 1].id, true);
  }, 2400);
}

// --- Modals: Trip Library ---
function openTripsModal() {
  const grid = $("tripsGrid");
  grid.innerHTML = "";
  trips.forEach((t) => {
    const legs = getTripLegs(t);
    const dist = legs.reduce((a, l) => a + l.dist, 0);
    const distStr = dist >= 1000 ? `${(dist / 1000).toFixed(1)} km` : `${dist} m`;
    const modeLabel = t.transportMode === "transit" ? "🚇 대중교통" : "🚶 도보";
    const thumb = t.youtube?.videoId
      ? `<img class="trip-card-thumb" src="https://img.youtube.com/vi/${t.youtube.videoId}/hqdefault.jpg" alt="" />`
      : `<div class="trip-card-thumb">🗺️</div>`;
    const card = document.createElement("div");
    card.className = `trip-card ${t.id === currentTripId ? "active" : ""}`;
    card.innerHTML = `
      ${thumb}
      <div class="trip-card-body">
        <div class="summary-meta-row">
          <span class="badge badge-mode">${modeLabel}</span>
          <span class="badge badge-accent">${escapeHtml(t.region || "여행")}</span>
          <span class="muted-xs">${t.stops.length}곳 · ${distStr}</span>
        </div>
        <div class="trip-card-title">${escapeHtml(t.title)}</div>
        <div class="trip-card-meta">${escapeHtml(t.youtube?.channel || t.subtitle || "")}</div>
      </div>
    `;
    card.onclick = () => {
      stopPlayback();
      ytPlayerOpen = false;
      routeOrderMode = "optimal";
      $("ytIframe").src = "";
      currentTripId = t.id;
      selectedStopId = t.stops[0]?.id ?? null;
      activeCategory = "all";
      closeModal("tripsModal");
      renderAll(true);
    };
    grid.appendChild(card);
  });
  openModal("tripsModal");
}

// --- Modals: Trip Create / Edit ---
function openTripFormModal(tripToEdit = null) {
  $("tripFormTitle").textContent = tripToEdit ? "여행 코스 수정" : "새 여행 코스 만들기";
  $("tfId").value = tripToEdit?.id || "";
  $("tfTitle").value = tripToEdit?.title || "";
  $("tfRegion").value = tripToEdit?.region || "";
  $("tfMode").value = tripToEdit?.transportMode || "walking";
  $("tfDuration").value = tripToEdit?.durationText || "";
  $("tfSubtitle").value = tripToEdit?.subtitle || "";
  $("tfYtUrl").value = tripToEdit?.youtube?.videoId ? `https://www.youtube.com/watch?v=${tripToEdit.youtube.videoId}` : "";
  $("tfYtChannel").value = tripToEdit?.youtube?.channel || "";
  $("tfYtTitle").value = tripToEdit?.youtube?.title || "";
  $("deleteTripBtn").classList.toggle("hidden", !tripToEdit || trips.length <= 1);
  updateTripYtPreview();
  openModal("tripFormModal");
}

function updateTripYtPreview() {
  const { videoId } = parseYouTubeUrl($("tfYtUrl").value);
  const box = $("tfYtPreview");
  if (!videoId) { box.classList.add("hidden"); return; }
  box.classList.remove("hidden");
  $("tfYtThumb").src = `https://img.youtube.com/vi/${videoId}/mqdefault.jpg`;
  $("tfYtIdText").textContent = `YouTube ID: ${videoId}`;
}

function handleTripFormSubmit(e) {
  e.preventDefault();
  const existingId = $("tfId").value;
  const title = $("tfTitle").value.trim();
  if (!title) return;

  const { videoId, start } = parseYouTubeUrl($("tfYtUrl").value);
  const youtube = videoId ? {
    videoId,
    channel: $("tfYtChannel").value.trim() || "YouTube",
    title: $("tfYtTitle").value.trim() || title,
    defaultStart: start
  } : null;

  if (existingId) {
    const t = trips.find((x) => x.id === existingId);
    if (t) {
      t.title = title;
      t.region = $("tfRegion").value.trim();
      t.transportMode = $("tfMode").value;
      t.durationText = $("tfDuration").value.trim();
      t.subtitle = $("tfSubtitle").value.trim();
      t.youtube = youtube;
    }
    showToast("여행 정보를 수정했습니다");
  } else {
    const newTrip = {
      id: `trip-${Date.now()}`,
      title,
      region: $("tfRegion").value.trim() || "새 여행",
      transportMode: $("tfMode").value,
      subtitle: $("tfSubtitle").value.trim(),
      durationText: $("tfDuration").value.trim(),
      youtube,
      zones: JSON.parse(JSON.stringify(DEFAULT_ZONES)),
      stops: [],
      legs: []
    };
    trips.unshift(newTrip);
    currentTripId = newTrip.id;
    selectedStopId = null;
    ytPlayerOpen = false;
    $("ytIframe").src = "";
    showToast("새 여행 코스를 만들었습니다!");
  }

  saveState();
  closeModal("tripFormModal");
  renderAll(true);
}

// --- Modals: Stop Create / Edit ---
function openStopFormModal(stopToEdit = null) {
  $("stopFormTitle").textContent = stopToEdit ? "장소 정보 수정" : "새 장소 추가";
  $("sfOrigId").value = stopToEdit ? String(stopToEdit.id) : "";
  $("sfName").value = stopToEdit?.name || "";
  $("sfSub").value = stopToEdit?.sub || "";
  $("sfCategory").value = stopToEdit?.category || "cafe";
  $("sfZone").value = String(stopToEdit?.zone || 1);
  $("sfTime").value = stopToEdit?.time || "";
  $("sfAddress").value = stopToEdit?.address || "";
  $("sfLat").value = stopToEdit?.lat ?? "";
  $("sfLng").value = stopToEdit?.lng ?? "";
  $("sfHighlight").value = stopToEdit?.highlight || "";
  $("sfTip").value = stopToEdit?.tip || "";
  $("geocodeStatus").textContent = "";
  $("deleteStopBtn").classList.toggle("hidden", !stopToEdit);
  openModal("stopFormModal");
}

function startPickMode() {
  pickingForStopModal = true;
  closeModal("stopFormModal");
  if (window.innerWidth < 1024) setMobileTab("map");
  $("pickModeBanner").classList.remove("hidden");
}

function endPickMode(reopenModal = false) {
  pickingForStopModal = false;
  $("pickModeBanner").classList.add("hidden");
  if (reopenModal) openModal("stopFormModal");
}

async function geocodeAddressInput() {
  const q = $("sfAddress").value.trim() || $("sfName").value.trim();
  if (!q) { $("geocodeStatus").textContent = "주소나 장소명을 입력해 주세요."; return; }
  $("geocodeStatus").textContent = "좌표를 검색하는 중...";
  try {
    const res = await fetch(`https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`, { headers: { "Accept-Language": "ko" } });
    const data = await res.json();
    if (data?.length) {
      $("sfLat").value = Number(data[0].lat).toFixed(6);
      $("sfLng").value = Number(data[0].lon).toFixed(6);
      $("geocodeStatus").textContent = `찾음: ${data[0].display_name}`;
    } else {
      $("geocodeStatus").textContent = "검색 결과가 없습니다. '지도에서 직접 위치 클릭'을 이용해 보세요.";
    }
  } catch {
    $("geocodeStatus").textContent = "검색 실패. 지도에서 직접 클릭해 지정해 주세요.";
  }
}

function handleStopFormSubmit(e) {
  e.preventDefault();
  const trip = getCurrentTrip();
  if (!trip) return;
  const origId = $("sfOrigId").value ? Number($("sfOrigId").value) : null;
  const lat = Number($("sfLat").value);
  const lng = Number($("sfLng").value);
  if (Number.isNaN(lat) || Number.isNaN(lng)) { showToast("올바른 위도·경도를 입력해 주세요"); return; }

  const timeStr = $("sfTime").value.trim();
  const sec = parseTimeToSec(timeStr);
  const payload = {
    name: $("sfName").value.trim(),
    sub: $("sfSub").value.trim(),
    category: $("sfCategory").value,
    zone: Number($("sfZone").value) || 1,
    time: timeStr || (sec ? formatSec(sec) : ""),
    sec,
    address: $("sfAddress").value.trim(),
    searchQuery: `${$("sfName").value.trim()} ${$("sfAddress").value.trim()}`.trim(),
    lat, lng,
    highlight: $("sfHighlight").value.trim(),
    tip: $("sfTip").value.trim()
  };

  if (origId != null) {
    const idx = trip.stops.findIndex((s) => s.id === origId);
    if (idx !== -1) { trip.stops[idx] = { ...trip.stops[idx], ...payload }; selectedStopId = origId; }
    showToast("장소 정보를 수정했습니다");
  } else {
    const nextId = trip.stops.reduce((m, s) => Math.max(m, Number(s.id) || 0), 0) + 1;
    trip.stops.push({ id: nextId, ...payload });
    selectedStopId = nextId;
    showToast("새 장소를 추가했습니다");
  }
  saveState();
  closeModal("stopFormModal");
  renderAll(true);
}

// --- Share & Backup ---
function buildKakaoShareMessage(trip) {
  const pageUrl = window.location.href;
  const stops = getOrderedStops(trip);
  const legs = getTripLegs(trip);
  const totalDist = legs.reduce((a, l) => a + l.dist, 0);
  const distStr = totalDist >= 1000 ? `${(totalDist / 1000).toFixed(1)}km` : `${totalDist}m`;
  const modeIcon = trip.transportMode === "transit" ? "🚇 대중교통" : "🚶 도보";

  const lines = [
    `🗺️ [${trip.title}] 여행 동선 지도`,
    `📍 ${trip.region || ""} · ${stops.length}곳 · ${modeIcon} 약 ${distStr}`,
    "",
    `👉 동선 지도 바로 열기:`,
    pageUrl
  ];
  if (trip.youtube?.videoId) {
    lines.push("", `▶️ 관련 유튜브 (${trip.youtube.channel || "YouTube"}):`, `https://www.youtube.com/watch?v=${trip.youtube.videoId}`);
  }
  lines.push("", "📌 이동 순서:");
  stops.forEach((s, i) => {
    lines.push(`${i + 1}. ${s.name}${s.time ? ` (${s.time})` : ""}${s.address ? ` - ${s.address}` : ""}`);
  });
  return lines.join("\n");
}

function openShareModal() {
  const trip = getCurrentTrip();
  if (!trip) return;
  $("kakaoPreviewText").value = buildKakaoShareMessage(trip);
  openModal("shareModal");
}

function exportTripsJson() {
  const blob = new Blob([JSON.stringify({ version: 2, updatedAt: new Date().toISOString().slice(0, 10), trips }, null, 2)], {
    type: "application/json;charset=utf-8"
  });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = "trips.json";
  a.click();
  URL.revokeObjectURL(a.href);
  showToast("trips.json 파일로 백업했습니다");
}

function importTripsJson(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const parsed = JSON.parse(String(reader.result));
      const imported = Array.isArray(parsed) ? parsed : parsed.trips;
      if (!Array.isArray(imported) || !imported.length) throw new Error("empty");
      trips = imported;
      currentTripId = trips[0].id;
      selectedStopId = trips[0].stops[0]?.id ?? null;
      saveState();
      closeModal("shareModal");
      renderAll(true);
      showToast(`${trips.length}개 여행 코스를 불러왔습니다`);
    } catch {
      showToast("올바른 trips.json 형식이 아닙니다");
    }
  };
  reader.readAsText(file, "utf-8");
}

function openModal(id) { $(id).classList.remove("hidden"); }
function closeModal(id) { $(id).classList.add("hidden"); }

async function copyText(text, successMsg) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(successMsg);
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
    showToast(successMsg);
  }
}

// --- Bootstrap ---
async function init() {
  initTheme();
  initMap();

  try {
    const res = await fetch("./data/trips.json?v=4", { cache: "no-store" });
    const data = await res.json();
    baseTrips = data.trips || [];
  } catch (e) {
    console.error("Failed to load data/trips.json", e);
    baseTrips = [];
  }

  // Merge user custom trips while always refreshing built-in repo trips from data/trips.json
  const baseById = new Map(baseTrips.map((t) => [t.id, t]));
  const savedRaw = localStorage.getItem(STORAGE_KEY);
  trips = JSON.parse(JSON.stringify(baseTrips));
  if (savedRaw) {
    try {
      const saved = JSON.parse(savedRaw);
      if (Array.isArray(saved.trips)) {
        saved.trips.forEach((st) => {
          if (!baseById.has(st.id)) trips.push(st);
        });
      }
    } catch { /* ignore */ }
  }

  const params = new URLSearchParams(window.location.search);
  const paramTrip = params.get("trip");
  const paramStop = params.get("stop");
  currentTripId = trips.some((t) => t.id === paramTrip) ? paramTrip : trips[0]?.id ?? null;
  const activeTrip = getCurrentTrip();
  if (paramStop && activeTrip?.stops.some((s) => String(s.id) === paramStop)) {
    selectedStopId = Number(paramStop);
  } else {
    selectedStopId = activeTrip?.stops[0]?.id ?? null;
  }

  bindEvents();
  renderAll(true);
}

function bindEvents() {
  document.querySelectorAll(".m-tab").forEach((btn) => {
    btn.onclick = () => setMobileTab(btn.dataset.mtab);
  });

  $("themeToggleBtn").onclick = () => {
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    applyTheme(!isDark);
  };
  $("tileStyleSelect").onchange = (e) => setTileLayer(e.target.value);

  $("toggleLabelsBtn").onclick = () => {
    showLabels = !showLabels;
    $("toggleLabelsBtn").classList.toggle("active", showLabels);
    $("map").classList.toggle("hide-labels", !showLabels);
  };

  $("expandMapBtn").onclick = () => {
    const sec = document.querySelector(".map-section");
    const expanded = sec.classList.toggle("expanded");
    $("expandMapBtn").textContent = expanded ? "⤡ 기본" : "⤢ 크게";
    setTimeout(() => map.invalidateSize(), 260);
  };

  $("fitAllBtn").onclick = () => {
    const trip = getCurrentTrip();
    const stops = getOrderedStops(trip);
    if (!stops.length) return;
    stopPlayback();
    const bounds = L.latLngBounds(stops.map((s) => [s.lat, s.lng]));
    map.fitBounds(bounds, { padding: [38, 38], maxZoom: trip.transportMode === "transit" ? 13 : 16 });
  };

  $("locateMeBtn").onclick = () => {
    if (!navigator.geolocation) { showToast("이 브라우저에서는 위치 정보를 지원하지 않습니다"); return; }
    showToast("현재 위치를 확인하는 중...");
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const { latitude, longitude } = pos.coords;
        if (userLocMarker) map.removeLayer(userLocMarker);
        userLocMarker = L.circleMarker([latitude, longitude], {
          radius: 9, fillColor: "#1f5eff", color: "#ffffff", weight: 3, fillOpacity: 0.95
        }).addTo(map).bindTooltip("내 현재 위치");
        map.flyTo([latitude, longitude], 17, { duration: 0.7 });
      },
      () => showToast("위치 권한이 허용되지 않았습니다")
    );
  };

  $("orderOptimalBtn").onclick = () => {
    routeOrderMode = "optimal";
    renderAll(true);
  };
  $("orderVideoBtn").onclick = () => {
    routeOrderMode = "video";
    renderAll(true);
  };

  $("prevStopBtn").onclick = () => {
    const stops = getOrderedStops(getCurrentTrip());
    if (!stops.length) return;
    stopPlayback();
    const idx = stops.findIndex((s) => s.id === selectedStopId);
    selectStop((idx > 0 ? stops[idx - 1] : stops[stops.length - 1]).id, true);
  };
  $("nextStopBtn").onclick = () => {
    const stops = getOrderedStops(getCurrentTrip());
    if (!stops.length) return;
    stopPlayback();
    const idx = stops.findIndex((s) => s.id === selectedStopId);
    selectStop((idx < stops.length - 1 ? stops[idx + 1] : stops[0]).id, true);
  };
  $("playRouteBtn").onclick = startPlayback;

  $("toggleYtPlayerBtn").onclick = () => {
    if (ytPlayerOpen) {
      ytPlayerOpen = false;
      $("ytIframe").src = "";
      renderYouTubeBlock(getCurrentTrip());
    } else {
      const trip = getCurrentTrip();
      const stop = getOrderedStops(trip).find((s) => s.id === selectedStopId);
      playYouTubeAt(stop?.sec || trip?.youtube?.defaultStart || 0);
    }
  };
  $("ytPreviewRow").onclick = () => {
    const trip = getCurrentTrip();
    const stop = getOrderedStops(trip).find((s) => s.id === selectedStopId);
    playYouTubeAt(stop?.sec || trip?.youtube?.defaultStart || 0);
  };

  $("openTripsBtn").onclick = openTripsModal;
  $("newTripBtn").onclick = () => openTripFormModal(null);
  $("modalNewTripBtn").onclick = () => { closeModal("tripsModal"); openTripFormModal(null); };
  $("editTripBtn").onclick = () => openTripFormModal(getCurrentTrip());
  $("addStopBtn").onclick = () => openStopFormModal(null);
  $("shareBtn").onclick = openShareModal;

  $("tfYtUrl").addEventListener("input", updateTripYtPreview);
  $("tripForm").onsubmit = handleTripFormSubmit;
  $("deleteTripBtn").onclick = () => {
    if (trips.length <= 1 || !confirm("이 여행 코스를 삭제할까요?")) return;
    trips = trips.filter((t) => t.id !== currentTripId);
    currentTripId = trips[0].id;
    selectedStopId = trips[0].stops[0]?.id ?? null;
    saveState();
    closeModal("tripFormModal");
    renderAll(true);
    showToast("여행 코스를 삭제했습니다");
  };

  $("geocodeBtn").onclick = geocodeAddressInput;
  $("pickOnMapBtn").onclick = startPickMode;
  $("cancelPickBtn").onclick = () => endPickMode(true);
  $("stopForm").onsubmit = handleStopFormSubmit;
  $("deleteStopBtn").onclick = () => {
    const trip = getCurrentTrip();
    const origId = Number($("sfOrigId").value);
    if (!trip || !confirm("이 장소를 코스에서 삭제할까요?")) return;
    trip.stops = trip.stops.filter((s) => s.id !== origId);
    selectedStopId = trip.stops[0]?.id ?? null;
    saveState();
    closeModal("stopFormModal");
    renderAll(true);
    showToast("장소를 삭제했습니다");
  };

  $("copyKakaoMsgBtn").onclick = () => copyText($("kakaoPreviewText").value, "카카오톡 공유 메시지가 복사되었습니다!");
  $("copyPageUrlBtn").onclick = () => copyText(window.location.href, "현재 여행 링크가 복사되었습니다!");
  $("exportJsonBtn").onclick = exportTripsJson;
  $("importJsonInput").onchange = (e) => { if (e.target.files?.[0]) importTripsJson(e.target.files[0]); e.target.value = ""; };
  $("resetDataBtn").onclick = () => {
    if (!confirm("브라우저 수정 내역을 지우고 GitHub 기본 데이터로 복원할까요?")) return;
    localStorage.removeItem(STORAGE_KEY);
    trips = JSON.parse(JSON.stringify(baseTrips));
    currentTripId = trips[0]?.id ?? null;
    selectedStopId = trips[0]?.stops[0]?.id ?? null;
    closeModal("shareModal");
    renderAll(true);
    showToast("기본 데이터로 복원했습니다");
  };

  document.querySelectorAll("[data-close]").forEach((btn) => {
    btn.onclick = () => closeModal(btn.dataset.close);
  });
  document.querySelectorAll(".modal-backdrop").forEach((bd) => {
    bd.addEventListener("click", (e) => { if (e.target === bd) bd.classList.add("hidden"); });
  });
}

init();
