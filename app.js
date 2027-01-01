/* Travel Route Map — Static GitHub Pages Web App */
const STORAGE_KEY = "travel_route_map_state_v1";
const THEME_KEY = "travel_route_map_theme_v1";

const CATEGORIES = {
  all: { label: "전체" },
  shop: { label: "공간·쇼핑" },
  cafe: { label: "카페·디저트" },
  food: { label: "맛집·먹거리" },
  walk: { label: "역사·산책" }
};

const DEFAULT_ZONES = [
  { id: 1, name: "구간 1", color: "#E05A47" },
  { id: 2, name: "구간 2", color: "#168F6E" },
  { id: 3, name: "구간 3", color: "#3466E8" }
];

const TILE_LAYERS = {
  osm: {
    url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    attr: "&copy; OpenStreetMap contributors",
    maxNativeZoom: 19,
    darkFilter: false
  },
  dark: {
    url: "https://tile.openstreetmap.org/{z}/{x}/{y}.png",
    attr: "&copy; OpenStreetMap contributors",
    maxNativeZoom: 19,
    darkFilter: true
  },
  esri: {
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
    attr: "&copy; Esri, HERE, Garmin, OpenStreetMap",
    maxNativeZoom: 18,
    darkFilter: false
  },
  satellite: {
    url: "https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}",
    attr: "&copy; Esri, Maxar, Earthstar Geographics",
    maxNativeZoom: 18,
    darkFilter: false
  }
};

// App State
let baseTrips = [];
let trips = [];
let currentTripId = null;
let selectedStopId = null;
let activeCategory = "all";
let ytPlayerOpen = false;
let playTimer = null;
let pickingForStopModal = false;

// Leaflet instances
let map = null;
let currentTileLayer = null;
let routeLayerGroup = null;
let activeLegLayer = null;
let markerMap = new Map();
let userLocMarker = null;

// --- Utilities ---
const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(el._t);
  el._t = setTimeout(() => el.classList.add("hidden"), 2300);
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

function parseYouTubeUrl(url) {
  if (!url) return { videoId: "", start: 0 };
  try {
    const u = new URL(url.trim());
    let videoId = "";
    if (u.hostname.includes("youtu.be")) {
      videoId = u.pathname.replace("/", "").split("/")[0];
    } else if (u.pathname.startsWith("/shorts/")) {
      videoId = u.pathname.split("/")[2] || "";
    } else if (u.pathname.startsWith("/embed/")) {
      videoId = u.pathname.split("/")[2] || "";
    } else {
      videoId = u.searchParams.get("v") || "";
    }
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
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${m}:${String(r).padStart(2, "0")}`;
}

function getCurrentTrip() {
  return trips.find((t) => t.id === currentTripId) || trips[0] || null;
}

function getZoneColor(trip, zoneId) {
  const zones = trip?.zones?.length ? trip.zones : DEFAULT_ZONES;
  return (zones.find((z) => z.id === zoneId) || zones[0]).color;
}

function getTripLegs(trip) {
  if (!trip || !trip.stops || trip.stops.length < 2) return [];
  const legByPair = new Map();
  (trip.legs || []).forEach((l) => legByPair.set(`${l.from}->${l.to}`, l));
  const result = [];
  for (let i = 0; i < trip.stops.length - 1; i++) {
    const a = trip.stops[i];
    const b = trip.stops[i + 1];
    const existing = legByPair.get(`${a.id}->${b.id}`);
    if (existing && existing.coords?.length >= 2) {
      result.push(existing);
    } else {
      const dist = haversineMeters([a.lat, a.lng], [b.lat, b.lng]);
      result.push({ from: a.id, to: b.id, dist, coords: [[a.lat, a.lng], [b.lat, b.lng]] });
    }
  }
  return result;
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ version: 1, trips }));
  } catch (e) {
    console.warn("Failed to persist state:", e);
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
  const dark = saved ? saved === "dark" : window.matchMedia?.("(prefers-color-scheme: dark)").matches;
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

// --- Map Setup ---
function initMap() {
  map = L.map("map", { zoomControl: false, preferCanvas: false }).setView([37.558, 126.979], 16);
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
    chip.innerHTML = `<span class="zone-dot" style="background:${z.color}"></span>${z.name}`;
    legend.appendChild(chip);
  });

  const legs = getTripLegs(trip);
  legs.forEach((leg) => {
    const dest = trip.stops.find((s) => s.id === leg.to);
    const col = getZoneColor(trip, dest?.zone || 1);
    L.polyline(leg.coords, { color: "#ffffff", weight: 7, opacity: 0.7 }).addTo(routeLayerGroup);
    L.polyline(leg.coords, { color: col, weight: 4, opacity: 0.85 }).addTo(routeLayerGroup);
  });

  // Markers
  trip.stops.forEach((s, idx) => {
    const col = getZoneColor(trip, s.zone);
    const icon = L.divIcon({
      className: "custom-pin",
      iconSize: [32, 32],
      iconAnchor: [16, 16],
      html: `<div class="pin-wrap" data-id="${s.id}" style="color:${col}">
        <div class="pin-halo hidden"></div>
        <div class="pin-badge" style="background:${col}">${idx + 1}</div>
      </div>`
    });
    const m = L.marker([s.lat, s.lng], { icon, zIndexOffset: 100 }).addTo(routeLayerGroup);
    m.bindTooltip(`${idx + 1}. ${s.name}`, { direction: "top", offset: [0, -14], className: "stop-tooltip" });
    m.on("click", () => {
      if (pickingForStopModal) return;
      stopPlayback();
      selectStop(s.id, true);
    });
    markerMap.set(s.id, m);
  });

  if (fitBounds && trip.stops.length > 0) {
    const bounds = L.latLngBounds(trip.stops.map((s) => [s.lat, s.lng]));
    map.fitBounds(bounds, { padding: [46, 46], maxZoom: 17 });
  }
  updateMapActiveState();
}

function updateMapActiveState() {
  const trip = getCurrentTrip();
  if (!trip) return;
  const legs = getTripLegs(trip);
  const inLeg = legs.find((l) => l.to === selectedStopId);

  if (activeLegLayer) {
    map.removeLayer(activeLegLayer);
    activeLegLayer = null;
  }

  if (inLeg) {
    activeLegLayer = L.polyline(inLeg.coords, {
      color: "#1f5eff",
      weight: 5,
      dashArray: "8 8",
      opacity: 0.95
    }).addTo(map);
    const prevIdx = trip.stops.findIndex((s) => s.id === inLeg.from) + 1;
    const curIdx = trip.stops.findIndex((s) => s.id === inLeg.to) + 1;
    $("legInfoPill").textContent = `${prevIdx}→${curIdx} 구간 · 약 ${inLeg.dist}m (도보 ${Math.max(1, Math.round(inLeg.dist / 65))}분)`;
  } else {
    $("legInfoPill").textContent = trip.stops.length ? "출발 지점" : "장소를 추가해 보세요";
  }

  trip.stops.forEach((s) => {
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
    m.setZIndexOffset(isSel ? 900 : 100);
  });
}

// --- Rendering Side Panel ---
function renderAll(fitMap = true) {
  const trip = getCurrentTrip();
  $("tripCountBadge").textContent = String(trips.length);
  if (!trip) return;

  if (!trip.stops.some((s) => s.id === selectedStopId)) {
    selectedStopId = trip.stops[0]?.id ?? null;
  }

  const legs = getTripLegs(trip);
  const totalDist = legs.reduce((acc, l) => acc + l.dist, 0);

  $("headerTripTitle").textContent = trip.title;
  $("tripTitle").textContent = trip.title;
  $("tripSubtitle").textContent = trip.subtitle || "";
  $("tripRegionBadge").textContent = trip.region || "여행 코스";
  $("tripDurationText").textContent = trip.durationText || "";
  $("statStops").textContent = `${trip.stops.length}곳`;
  $("statDist").textContent = totalDist >= 1000 ? `${(totalDist / 1000).toFixed(2)} km` : `${totalDist} m`;
  $("statWalk").textContent = `약 ${Math.max(1, Math.round(totalDist / 65))}분`;

  renderYouTubeBlock(trip);
  renderCategoryFilters(trip);
  renderStopDetail(trip);
  renderStopTimeline(trip);
  renderGoogleFullRouteLink(trip);
  renderMapForTrip(fitMap);
  updateUrlParams();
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

  const stop = trip.stops.find((s) => s.id === selectedStopId);
  const sec = stop?.sec || yt.defaultStart || 0;
  $("openYtExternalLink").href = `https://www.youtube.com/watch?v=${yt.videoId}${sec ? `&t=${sec}s` : ""}`;
  $("toggleYtPlayerBtn").textContent = ytPlayerOpen ? "영상 접기" : "영상 열기";
  $("ytEmbedWrap").classList.toggle("hidden", !ytPlayerOpen);
  $("ytPreviewRow").classList.toggle("hidden", ytPlayerOpen);
}

function playYouTubeAt(sec) {
  const trip = getCurrentTrip();
  if (!trip?.youtube?.videoId) return;
  ytPlayerOpen = true;
  $("ytEmbedWrap").classList.remove("hidden");
  $("ytPreviewRow").classList.add("hidden");
  $("toggleYtPlayerBtn").textContent = "영상 접기";
  $("ytIframe").src = `https://www.youtube.com/embed/${trip.youtube.videoId}?start=${Math.max(0, Math.floor(sec || 0))}&autoplay=1&rel=0`;
  $("youtubeBlock").scrollIntoView({ behavior: "smooth", block: "nearest" });
}

function renderCategoryFilters(trip) {
  const bar = $("categoryFilterBar");
  bar.innerHTML = "";
  Object.entries(CATEGORIES).forEach(([key, cfg]) => {
    const count = key === "all" ? trip.stops.length : trip.stops.filter((s) => s.category === key).length;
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

function renderStopDetail(trip) {
  const card = $("stopDetailCard");
  const idx = trip.stops.findIndex((s) => s.id === selectedStopId);
  if (idx === -1) {
    card.innerHTML = `<div class="muted-xs">등록된 장소가 없습니다. 우측 <strong>＋ 장소 추가</strong> 버튼으로 첫 장소를 추가해 보세요.</div>`;
    return;
  }
  const s = trip.stops[idx];
  const col = getZoneColor(trip, s.zone);
  const legs = getTripLegs(trip);
  const inLeg = legs.find((l) => l.to === s.id);
  const prev = inLeg ? trip.stops.find((x) => x.id === inLeg.from) : null;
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
          </div>
          ${s.sub ? `<p class="stop-sub">${escapeHtml(s.sub)}</p>` : ""}
        </div>
      </div>
      <button id="editStopBtn" class="btn btn-xs btn-ghost">수정</button>
    </div>

    <div class="detail-addr-box">
      <div class="detail-addr-text">
        <div class="muted-xs">${prev ? `${idx}번(${escapeHtml(prev.name)})에서 약 ${inLeg.dist}m · 도보 ${Math.max(1, Math.round(inLeg.dist / 65))}분` : "출발 지점"}</div>
        <div class="detail-addr-main">${escapeHtml(s.address || `${s.lat}, ${s.lng}`)}</div>
      </div>
      <button id="copyStopAddrBtn" class="btn btn-xs btn-ghost">복사</button>
    </div>

    ${s.highlight ? `<div class="detail-body">${escapeHtml(s.highlight)}</div>` : ""}
    ${s.tip ? `<div class="detail-tip">💡 ${escapeHtml(s.tip)}</div>` : ""}

    ${ytVid ? `
      <div class="detail-yt-row">
        <button id="playStopYtBtn" class="btn btn-xs btn-primary">▶ 이 구간 영상 보기 (${s.time || formatSec(s.sec)})</button>
        <a href="${ytDirectUrl}" target="_blank" rel="noopener noreferrer" class="btn btn-xs btn-ghost">YouTube 앱에서 열기 ↗</a>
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
  if (ytVid) {
    $("playStopYtBtn").onclick = () => playYouTubeAt(s.sec || 0);
  }
}

function renderStopTimeline(trip) {
  const wrap = $("stopTimeline");
  wrap.innerHTML = "";
  const legs = getTripLegs(trip);
  const filtered = trip.stops.filter((s) => activeCategory === "all" || s.category === activeCategory);

  if (filtered.length === 0) {
    wrap.innerHTML = `<div style="padding:16px" class="muted-xs">해당 카테고리의 장소가 없습니다.</div>`;
    return;
  }

  filtered.forEach((s) => {
    const order = trip.stops.findIndex((x) => x.id === s.id) + 1;
    const inLeg = legs.find((l) => l.to === s.id);
    const col = getZoneColor(trip, s.zone);
    const row = document.createElement("button");
    row.className = `stop-row ${s.id === selectedStopId ? "active" : ""}`;
    row.innerHTML = `
      <span class="stop-row-num" style="background:${col}">${order}</span>
      <div class="stop-row-main">
        <div class="stop-row-name">${escapeHtml(s.name)}</div>
        <div class="stop-row-addr">${escapeHtml(s.address || s.sub || "")}</div>
      </div>
      <div class="stop-row-right">
        ${s.time ? `<div class="stop-row-time">${escapeHtml(s.time)}</div>` : ""}
        <div class="stop-row-dist">${inLeg ? `+${inLeg.dist}m` : "출발"}</div>
      </div>
    `;
    row.onclick = () => {
      stopPlayback();
      selectStop(s.id, true);
    };
    wrap.appendChild(row);
  });
}

function buildGoogleMultiStopUrl(trip) {
  if (!trip?.stops || trip.stops.length < 2) return "#";
  const stops = trip.stops;
  const origin = `${stops[0].lat},${stops[0].lng}`;
  const dest = `${stops[stops.length - 1].lat},${stops[stops.length - 1].lng}`;
  const middle = stops.slice(1, -1);
  // Google Maps supports up to 9 waypoints; subsample evenly if more than 9
  let sampled = middle;
  if (middle.length > 9) {
    sampled = [];
    for (let i = 0; i < 9; i++) {
      const idx = Math.round((i * (middle.length - 1)) / 8);
      sampled.push(middle[idx]);
    }
  }
  const wp = sampled.map((s) => `${s.lat},${s.lng}`).join("|");
  return `https://www.google.com/maps/dir/?api=1&origin=${origin}&destination=${dest}${wp ? `&waypoints=${encodeURIComponent(wp)}` : ""}&travelmode=walking`;
}

function renderGoogleFullRouteLink(trip) {
  const link = $("googleFullRouteLink");
  if (!trip?.stops || trip.stops.length < 2) {
    link.classList.add("hidden");
    return;
  }
  link.classList.remove("hidden");
  link.href = buildGoogleMultiStopUrl(trip);
}

function selectStop(id, panMap = false) {
  const trip = getCurrentTrip();
  if (!trip) return;
  selectedStopId = id;
  const s = trip.stops.find((x) => x.id === id);
  renderStopDetail(trip);
  renderStopTimeline(trip);
  renderYouTubeBlock(trip);
  updateMapActiveState();
  updateUrlParams();

  if (panMap && s) {
    // Zoom deeper if adjacent stops are clustered closely
    const nearAnother = trip.stops.some(
      (o) => o.id !== s.id && haversineMeters([s.lat, s.lng], [o.lat, o.lng]) < 35
    );
    const targetZoom = nearAnother ? Math.max(map.getZoom(), 18) : Math.max(map.getZoom(), 17);
    map.flyTo([s.lat, s.lng], targetZoom, { duration: 0.55 });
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
  if (!trip || !trip.stops.length) return;
  if (playTimer) {
    stopPlayback();
    return;
  }
  $("playRouteBtn").textContent = "⏸ 정지";
  let curIdx = trip.stops.findIndex((s) => s.id === selectedStopId);
  if (curIdx < 0 || curIdx >= trip.stops.length - 1) curIdx = 0;
  selectStop(trip.stops[curIdx].id, true);

  playTimer = setInterval(() => {
    const t = getCurrentTrip();
    const idx = t.stops.findIndex((s) => s.id === selectedStopId);
    if (idx >= t.stops.length - 1) {
      stopPlayback();
      const bounds = L.latLngBounds(t.stops.map((s) => [s.lat, s.lng]));
      map.fitBounds(bounds, { padding: [46, 46], maxZoom: 17 });
      return;
    }
    selectStop(t.stops[idx + 1].id, true);
  }, 2400);
}

// --- Modals: Trip Library ---
function openTripsModal() {
  const grid = $("tripsGrid");
  grid.innerHTML = "";
  trips.forEach((t) => {
    const legs = getTripLegs(t);
    const dist = legs.reduce((a, l) => a + l.dist, 0);
    const distStr = dist >= 1000 ? `${(dist / 1000).toFixed(2)} km` : `${dist} m`;
    const thumb = t.youtube?.videoId
      ? `<img class="trip-card-thumb" src="https://img.youtube.com/vi/${t.youtube.videoId}/hqdefault.jpg" alt="" />`
      : `<div class="trip-card-thumb">🗺️</div>`;
    const card = document.createElement("div");
    card.className = `trip-card ${t.id === currentTripId ? "active" : ""}`;
    card.innerHTML = `
      ${thumb}
      <div class="trip-card-body">
        <div class="summary-meta-row">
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
  if (!videoId) {
    box.classList.add("hidden");
    return;
  }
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
  const youtube = videoId
    ? {
        videoId,
        channel: $("tfYtChannel").value.trim() || "YouTube",
        title: $("tfYtTitle").value.trim() || title,
        defaultStart: start
      }
    : null;

  if (existingId) {
    const t = trips.find((x) => x.id === existingId);
    if (t) {
      t.title = title;
      t.region = $("tfRegion").value.trim();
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
    showToast("새 여행 코스를 만들었습니다! 장소를 추가해 보세요.");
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
  $("pickModeBanner").classList.remove("hidden");
}

function endPickMode(reopenModal = false) {
  pickingForStopModal = false;
  $("pickModeBanner").classList.add("hidden");
  if (reopenModal) openModal("stopFormModal");
}

async function geocodeAddressInput() {
  const q = $("sfAddress").value.trim() || $("sfName").value.trim();
  if (!q) {
    $("geocodeStatus").textContent = "주소나 장소명을 입력해 주세요.";
    return;
  }
  $("geocodeStatus").textContent = "좌표를 검색하는 중...";
  try {
    const url = `https://nominatim.openstreetmap.org/search?format=json&limit=1&q=${encodeURIComponent(q)}`;
    const res = await fetch(url, { headers: { "Accept-Language": "ko" } });
    const data = await res.json();
    if (data && data.length > 0) {
      $("sfLat").value = Number(data[0].lat).toFixed(6);
      $("sfLng").value = Number(data[0].lon).toFixed(6);
      $("geocodeStatus").textContent = `찾음: ${data[0].display_name}`;
    } else {
      $("geocodeStatus").textContent = "검색 결과가 없습니다. '지도에서 직접 위치 클릭'을 이용해 보세요.";
    }
  } catch {
    $("geocodeStatus").textContent = "검색 요청에 실패했습니다. 지도에서 직접 클릭해 지정해 주세요.";
  }
}

function handleStopFormSubmit(e) {
  e.preventDefault();
  const trip = getCurrentTrip();
  if (!trip) return;

  const origId = $("sfOrigId").value ? Number($("sfOrigId").value) : null;
  const lat = Number($("sfLat").value);
  const lng = Number($("sfLng").value);
  if (Number.isNaN(lat) || Number.isNaN(lng)) {
    showToast("올바른 위도·경도를 입력해 주세요");
    return;
  }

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
    lat,
    lng,
    highlight: $("sfHighlight").value.trim(),
    tip: $("sfTip").value.trim()
  };

  if (origId != null) {
    const idx = trip.stops.findIndex((s) => s.id === origId);
    if (idx !== -1) {
      trip.stops[idx] = { ...trip.stops[idx], ...payload };
      selectedStopId = origId;
    }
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
  const legs = getTripLegs(trip);
  const totalDist = legs.reduce((a, l) => a + l.dist, 0);
  const distStr = totalDist >= 1000 ? `${(totalDist / 1000).toFixed(2)}km` : `${totalDist}m`;

  const lines = [
    `🗺️ [${trip.title}] 여행 동선 지도`,
    `📍 ${trip.region || ""} · ${trip.stops.length}곳 · 도보 약 ${distStr}`,
    "",
    `👉 인터랙티브 동선 지도 열기:`,
    pageUrl
  ];
  if (trip.youtube?.videoId) {
    lines.push("", `▶️ 관련 유튜브 (${trip.youtube.channel || "YouTube"}):`, `https://www.youtube.com/watch?v=${trip.youtube.videoId}`);
  }
  lines.push("", "📌 이동 순서:");
  trip.stops.forEach((s, i) => {
    lines.push(`${i + 1}. ${s.name}${s.time ? ` (${s.time})` : ""}${s.address ? ` - ${s.address}` : ""}`);
  });
  if (trip.stops.length >= 2) {
    lines.push("", "🚶 구글지도 전체 도보 길찾기:", buildGoogleMultiStopUrl(trip));
  }
  return lines.join("\n");
}

function openShareModal() {
  const trip = getCurrentTrip();
  if (!trip) return;
  $("kakaoPreviewText").value = buildKakaoShareMessage(trip);
  openModal("shareModal");
}

function exportTripsJson() {
  const blob = new Blob([JSON.stringify({ version: 1, updatedAt: new Date().toISOString().slice(0, 10), trips }, null, 2)], {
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

// --- Modal & Helper Primitives ---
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

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// --- Bootstrap ---
async function init() {
  initTheme();
  initMap();

  try {
    const res = await fetch("./data/trips.json", { cache: "no-cache" });
    const data = await res.json();
    baseTrips = data.trips || [];
  } catch (e) {
    console.error("Failed to load data/trips.json", e);
    baseTrips = [];
  }

  // Merge localStorage edits with baseTrips (add any new repo trips that aren't in localStorage yet)
  const savedRaw = localStorage.getItem(STORAGE_KEY);
  if (savedRaw) {
    try {
      const saved = JSON.parse(savedRaw);
      if (Array.isArray(saved.trips) && saved.trips.length) {
        trips = saved.trips;
        const existingIds = new Set(trips.map((t) => t.id));
        baseTrips.forEach((bt) => {
          if (!existingIds.has(bt.id)) trips.push(JSON.parse(JSON.stringify(bt)));
        });
      }
    } catch {
      trips = JSON.parse(JSON.stringify(baseTrips));
    }
  }
  if (!trips.length) trips = JSON.parse(JSON.stringify(baseTrips));

  // Read URL params (?trip=...&stop=...)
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
  $("themeToggleBtn").onclick = () => {
    const isDark = document.documentElement.getAttribute("data-theme") === "dark";
    applyTheme(!isDark);
  };
  $("tileStyleSelect").onchange = (e) => setTileLayer(e.target.value);

  $("fitAllBtn").onclick = () => {
    const trip = getCurrentTrip();
    if (!trip?.stops.length) return;
    stopPlayback();
    const bounds = L.latLngBounds(trip.stops.map((s) => [s.lat, s.lng]));
    map.fitBounds(bounds, { padding: [46, 46], maxZoom: 17 });
  };

  $("locateMeBtn").onclick = () => {
    if (!navigator.geolocation) {
      showToast("이 브라우저에서는 위치 정보를 지원하지 않습니다");
      return;
    }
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

  $("prevStopBtn").onclick = () => {
    const trip = getCurrentTrip();
    if (!trip?.stops.length) return;
    stopPlayback();
    const idx = trip.stops.findIndex((s) => s.id === selectedStopId);
    const prev = idx > 0 ? trip.stops[idx - 1] : trip.stops[trip.stops.length - 1];
    selectStop(prev.id, true);
  };
  $("nextStopBtn").onclick = () => {
    const trip = getCurrentTrip();
    if (!trip?.stops.length) return;
    stopPlayback();
    const idx = trip.stops.findIndex((s) => s.id === selectedStopId);
    const next = idx < trip.stops.length - 1 ? trip.stops[idx + 1] : trip.stops[0];
    selectStop(next.id, true);
  };
  $("playRouteBtn").onclick = startPlayback;

  // YouTube toggles
  $("toggleYtPlayerBtn").onclick = () => {
    if (ytPlayerOpen) {
      ytPlayerOpen = false;
      $("ytIframe").src = "";
      renderYouTubeBlock(getCurrentTrip());
    } else {
      const trip = getCurrentTrip();
      const stop = trip?.stops.find((s) => s.id === selectedStopId);
      playYouTubeAt(stop?.sec || trip?.youtube?.defaultStart || 0);
    }
  };
  $("ytPreviewRow").onclick = () => {
    const trip = getCurrentTrip();
    const stop = trip?.stops.find((s) => s.id === selectedStopId);
    playYouTubeAt(stop?.sec || trip?.youtube?.defaultStart || 0);
  };

  // Modals
  $("openTripsBtn").onclick = openTripsModal;
  $("newTripBtn").onclick = () => openTripFormModal(null);
  $("modalNewTripBtn").onclick = () => { closeModal("tripsModal"); openTripFormModal(null); };
  $("editTripBtn").onclick = () => openTripFormModal(getCurrentTrip());
  $("addStopBtn").onclick = () => openStopFormModal(null);
  $("shareBtn").onclick = openShareModal;

  $("tfYtUrl").addEventListener("input", updateTripYtPreview);
  $("tripForm").onsubmit = handleTripFormSubmit;
  $("deleteTripBtn").onclick = () => {
    if (trips.length <= 1) return;
    if (!confirm("이 여행 코스를 삭제할까요?")) return;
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
  $("importJsonInput").onchange = (e) => {
    if (e.target.files?.[0]) importTripsJson(e.target.files[0]);
    e.target.value = "";
  };
  $("resetDataBtn").onclick = () => {
    if (!confirm("브라우저에 저장된 수정 내역을 지우고 GitHub 기본 데이터로 복원할까요?")) return;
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
    bd.addEventListener("click", (e) => {
      if (e.target === bd) bd.classList.add("hidden");
    });
  });
}

init();
