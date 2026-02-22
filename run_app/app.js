// ★ APIキー
const MAPTILER_KEY = "w755VAo0pPyzjJXU442y";
const GH_KEY = "88e29fd2-98d7-4ba3-bec6-cd04bf60911e";

const LIGHT_STYLE = `https://api.maptiler.com/maps/streets-v2/style.json?key=${MAPTILER_KEY}`;
const DARK_STYLE  = `https://api.maptiler.com/maps/streets-v2-dark/style.json?key=${MAPTILER_KEY}`;

let map;
let goalMarker = null;
let currentMarker = null;
let currentRouteCoords = [];

let targetDistance = 0;
let rerouteCooldown = false;

let currentLat = null;
let currentLon = null;
let lastLatLon = null;

let runStartTime = null;
let totalDistance = 0;
let recentPositions = [];

let isPaused = false;
let isRunning = false;

let currentTheme = "light";

const DEFAULT_HEIGHT = 170;
const DEFAULT_WEIGHT = 65;

// -------------------------
// 初期化
// -------------------------
function init() {
  navigator.geolocation.getCurrentPosition((pos) => {
    currentLat = pos.coords.latitude;
    currentLon = pos.coords.longitude;

    const now = new Date();
    const times = SunCalc.getTimes(now, currentLat, currentLon);
    currentTheme = now >= times.sunrise && now < times.sunset ? "light" : "dark";

    initMap(
      currentLat,
      currentLon,
      currentTheme === "light" ? LIGHT_STYLE : DARK_STYLE
    );
    setupUI();
    startTracking();
    startThemeCheck();
  });
}

// -------------------------
// 地図初期化
// -------------------------
function initMap(lat, lon, styleUrl) {
  map = new maplibregl.Map({
    container: "map",
    style: styleUrl,
    center: [lon, lat],
    zoom: 14,
    fadeDuration: 300
  });

  map.on("load", () => {
    const el = document.createElement("div");
    el.style.width = "16px";
    el.style.height = "16px";
    el.style.borderRadius = "50%";
    el.style.backgroundColor = "#007aff";
    el.style.boxShadow = "0 0 0 2px rgba(255,255,255,0.9)";

    currentMarker = new maplibregl.Marker({ element: el })
      .setLngLat([lon, lat])
      .addTo(map);

    restoreRouteAndGoal();
  });
}

// -------------------------
// UI セットアップ
// -------------------------
function setupUI() {
  const settingsPanel   = document.getElementById("settings-panel");
  const settingsHandle  = document.getElementById("settings-handle");
  const settingsOverlay = document.getElementById("settings-overlay");
  const endBtn          = document.getElementById("btn-end");

  const slider          = document.getElementById("distance-slider");
  const label           = document.getElementById("distance-label");
  const settingsDistLbl = document.getElementById("settings-distance-display");

  const heightSlider = document.getElementById("height-slider");
  const weightSlider = document.getElementById("weight-slider");
  const heightValue  = document.getElementById("height-value");
  const weightValue  = document.getElementById("weight-value");

  // 設定パネル開閉
  settingsHandle.addEventListener("click", () => {
    const willOpen = !settingsPanel.classList.contains("open");
    settingsPanel.classList.toggle("open", willOpen);
    settingsOverlay.classList.toggle("show", willOpen);

    if (willOpen) {
      endBtn.classList.add("move-left");
    } else {
      endBtn.classList.remove("move-left");
    }
  });

  settingsOverlay.addEventListener("click", () => {
    settingsPanel.classList.remove("open");
    settingsOverlay.classList.remove("show");
    endBtn.classList.remove("move-left");
  });

  // 距離スライダー
  slider.addEventListener("input", () => {
    if (slider.value === "0") {
      label.textContent = "-- km";
      settingsDistLbl.textContent = "-- km";
    } else {
      label.textContent = `${slider.value} km`;
      settingsDistLbl.textContent = `${slider.value} km`;
    }
  });

  slider.addEventListener("change", async () => {
    if (isRunning) return;

    const v = Number(slider.value);

    if (v === 0) {
      targetDistance = 0;
      clearRoute();
      return;
    }

    targetDistance = v;

    const routeData = await generateRoute(currentLat, currentLon, targetDistance);

    if (!routeData.paths || !routeData.paths.length) {
      console.warn("ルートなし:", routeData);
      return;
    }

    const coords = routeData.paths[0].points.coordinates;
    if (!coords || !coords.length) {
      console.warn("coords 空:", routeData);
      return;
    }

    drawRoute(coords);
    drawGoalPin(routeData.goal.lon, routeData.goal.lat);
  });

  // 身長・体重スライダー
  heightSlider.addEventListener("input", () => {
    heightValue.textContent = `${heightSlider.value} cm`;
  });
  weightSlider.addEventListener("input", () => {
    weightValue.textContent = `${weightSlider.value} kg`;
  });

  // Start / Stop / End
  document.getElementById("btn-start").addEventListener("click", () => {
    if (!currentRouteCoords.length) return;

    isRunning = true;
    isPaused  = false;

    runStartTime   = Date.now();
    totalDistance  = 0;
    recentPositions = [];
    lastLatLon     = null;

    document.getElementById("distance-ui").classList.add("minimized");
    document.getElementById("start-ui").classList.add("minimized");
    settingsPanel.classList.remove("open");
    settingsOverlay.classList.remove("show");
    endBtn.classList.remove("move-left");

    slider.disabled = true;
  });

  document.getElementById("btn-stop").addEventListener("click", () => {
    if (!isRunning) return;
    isPaused = !isPaused;
    document.getElementById("btn-stop").textContent = isPaused ? "Resume" : "Stop";
  });

  document.getElementById("btn-end").addEventListener("click", () => {
    isRunning = false;
    isPaused  = false;

    totalDistance   = 0;
    recentPositions = [];
    lastLatLon      = null;
    updatePaceUI("--", "--", 0, targetDistance);

    clearRoute();

    document.getElementById("distance-ui").classList.remove("minimized");
    document.getElementById("start-ui").classList.remove("minimized");
    slider.disabled = false;
    document.getElementById("btn-stop").textContent = "Stop";

    // 俯瞰に戻す
    if (map) {
      map.setPitch(0);
    }
  });

  // 初期表示
  label.textContent = "-- km";
  settingsDistLbl.textContent = "-- km";
  heightValue.textContent = `${heightSlider.value} cm`;
  weightValue.textContent = `${weightSlider.value} kg`;
}

// -------------------------
// 円周上ランダム点（ヘルパー）
// -------------------------
function randomPointOnCircle(lat, lon, radiusMeters, angle) {
  const r = radiusMeters / 6371000;
  const lat1 = lat * Math.PI / 180;
  const lon1 = lon * Math.PI / 180;

  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(r) +
    Math.cos(lat1) * Math.sin(r) * Math.cos(angle)
  );

  const lon2 = lon1 + Math.atan2(
    Math.sin(angle) * Math.sin(r) * Math.cos(lat1),
    Math.cos(r) - Math.sin(lat1) * Math.sin(lat2)
  );

  return {
    lat: lat2 * 180 / Math.PI,
    lon: lon2 * 180 / Math.PI
  };
}

// -------------------------
// 片道ルート生成（内部用）
// -------------------------
async function generateOneWayRoute(lat, lon, distanceKm) {
  if (distanceKm <= 0) return null;

  const R = distanceKm * 1000;
  const attempts = 20;
  const startAngle = Math.random() * 2 * Math.PI;

  for (let i = 0; i < attempts; i++) {
    const angle = startAngle + (i / attempts) * 2 * Math.PI;
    const factor = 0.9 + Math.random() * 0.2;
    const r = R * factor;

    const goal = randomPointOnCircle(lat, lon, r, angle);

    const body = {
      profile: "foot",
      points: [
        [lon, lat],
        [goal.lon, goal.lat]
      ],
      points_encoded: false
    };

    const res = await fetch(`https://graphhopper.com/api/1/route?key=${GH_KEY}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });

    const data = await res.json();

    if (data.paths && data.paths.length > 0) {
      data.goal = goal;
      return data;
    }
  }

  return null;
}

// -------------------------
// 往復ルート生成
// -------------------------
async function generateRoundTripRoute(lat, lon, distanceKm) {
  const half = distanceKm / 2;
  const oneWay = await generateOneWayRoute(lat, lon, half);
  if (!oneWay || !oneWay.paths || !oneWay.paths.length) {
    return { paths: [] };
  }

  const coords = oneWay.paths[0].points.coordinates;
  if (!coords || !coords.length) {
    return { paths: [] };
  }

  const back = [...coords].slice(0, -1).reverse();
  const roundCoords = coords.concat(back);

  return {
    goal: { lat, lon },
    paths: [
      {
        points: {
          coordinates: roundCoords
        }
      }
    ]
  };
}

// -------------------------
// ルート生成（公開）
// -------------------------
async function generateRoute(lat, lon, distanceKm) {
  if (distanceKm <= 0) return { paths: [] };

  const returnToStart = document.getElementById("return-to-start").checked;

  if (returnToStart) {
    return await generateRoundTripRoute(lat, lon, distanceKm);
  } else {
    const data = await generateOneWayRoute(lat, lon, distanceKm);
    return data || { paths: [] };
  }
}

// -------------------------
// ルート描画
// -------------------------
function drawRoute(coords) {
  currentRouteCoords = coords;

  if (map.getSource("route")) {
    map.removeLayer("route");
    map.removeSource("route");
  }

  map.addSource("route", {
    type: "geojson",
    data: {
      type: "Feature",
      geometry: { type: "LineString", coordinates: coords }
    }
  });

  map.addLayer({
    id: "route",
    type: "line",
    source: "route",
    paint: {
      "line-width": 5,
      "line-opacity": 1.0,
      "line-color": currentTheme === "dark" ? "#4cc3ff" : "#007aff"
    }
  });
}

// -------------------------
// ゴールピン
// -------------------------
function drawGoalPin(lon, lat) {
  if (goalMarker) goalMarker.remove();

  const el = document.createElement("div");
  el.style.width = "18px";
  el.style.height = "18px";
  el.style.borderRadius = "50%";
  el.style.backgroundColor = "red";
  el.style.border = "2px solid white";

  goalMarker = new maplibregl.Marker({ element: el })
    .setLngLat([lon, lat])
    .addTo(map);
}

// -------------------------
// 現在地追跡
// -------------------------
function startTracking() {
  navigator.geolocation.watchPosition((pos) => {
    currentLat = pos.coords.latitude;
    currentLon = pos.coords.longitude;

    if (currentMarker) {
      currentMarker.setLngLat([currentLon, currentLat]);
    }

    if (isRunning && !isPaused) {
      // 進行方向を上に
      if (lastLatLon && map) {
        const bearing = calcBearing(lastLatLon.lat, lastLatLon.lon, currentLat, currentLon);
        map.setBearing(bearing);
        map.setPitch(60);
      }
      lastLatLon = { lat: currentLat, lon: currentLon };

      updateDistanceAndPace(currentLat, currentLon);

      if (currentRouteCoords.length > 0) {
        const dist = distanceToRoute(currentLat, currentLon);
        if (dist > 25) reroute(currentLat, currentLon);
      }
    }
  });
}

// -------------------------
// 距離・ペース・カロリー計算
// -------------------------
function updateDistanceAndPace(lat, lon) {
  const now = Date.now();

  recentPositions.push({ lat, lon, time: now });
  recentPositions = recentPositions.filter(p => now - p.time <= 10000);

  if (recentPositions.length > 1) {
    const last = recentPositions[recentPositions.length - 2];
    totalDistance += calcDistance(last.lat, last.lon, lat, lon);
  }

  const elapsedSec = (now - runStartTime) / 1000;

  let currentPaceStr = "--";
  let avgPaceStr     = "--";

  if (recentPositions.length >= 2) {
    const first = recentPositions[0];
    const last  = recentPositions[recentPositions.length - 1];

    const dist = calcDistance(first.lat, first.lon, last.lat, last.lon);
    const sec  = (last.time - first.time) / 1000;

    if (dist > 0) {
      const pace    = sec / (dist / 1000);
      const paceMin = Math.floor(pace / 60);
      const paceSec = Math.floor(pace % 60);
      currentPaceStr = `${paceMin}:${paceSec.toString().padStart(2, "0")}`;
    }
  }

  if (totalDistance > 0) {
    const avg    = elapsedSec / (totalDistance / 1000);
    const avgMin = Math.floor(avg / 60);
    const avgSec = Math.floor(avg % 60);
    avgPaceStr   = `${avgMin}:${avgSec.toString().padStart(2, "0")}`;
  }

  const distKm = totalDistance / 1000;
  updatePaceUI(
    currentPaceStr,
    avgPaceStr,
    distKm,
    targetDistance
  );
}

// -------------------------
// リルート
// -------------------------
async function reroute(lat, lon) {
  if (rerouteCooldown || targetDistance <= 0) return;
  rerouteCooldown = true;

  const routeData = await generateRoute(lat, lon, targetDistance);

  if (!routeData.paths || !routeData.paths.length) {
    console.warn("リルート失敗:", routeData);
    rerouteCooldown = false;
    return;
  }

  const coords = routeData.paths[0].points.coordinates;
  if (!coords || !coords.length) {
    console.warn("リルート coords 空:", routeData);
    rerouteCooldown = false;
    return;
  }

  drawRoute(coords);
  drawGoalPin(routeData.goal.lon, routeData.goal.lat);

  setTimeout(() => {
    rerouteCooldown = false;
  }, 3000);
}

// -------------------------
// Light / Dark 自動切替
// -------------------------
function startThemeCheck() {
  setInterval(() => {
    if (!currentLat || !currentLon) return;

    const now   = new Date();
    const times = SunCalc.getTimes(now, currentLat, currentLon);
    const isDay = now >= times.sunrise && now < times.sunset;

    const newTheme = isDay ? "light" : "dark";
    if (newTheme === currentTheme) return;

    currentTheme = newTheme;
    map.setStyle(newTheme === "light" ? LIGHT_STYLE : DARK_STYLE);

    map.once("styledata", () => {
      restoreRouteAndGoal();
    });
  }, 60000);
}

// -------------------------
// スタイル切替後の復元
// -------------------------
function restoreRouteAndGoal() {
  if (currentRouteCoords.length > 0) {
    drawRoute(currentRouteCoords);
  }
  if (goalMarker) {
    const pos = goalMarker.getLngLat();
    drawGoalPin(pos.lng, pos.lat);
  }
}

// -------------------------
// ユーティリティ
// -------------------------
function calcDistance(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = d => d * Math.PI / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

function distanceToRoute(lat, lon) {
  if (!currentRouteCoords.length) return 0;
  let min = Infinity;
  for (const [lngR, latR] of currentRouteCoords) {
    const d = calcDistance(lat, lon, latR, lngR);
    if (d < min) min = d;
  }
  return min;
}

function calcBearing(lat1, lon1, lat2, lon2) {
  const toRad = d => d * Math.PI / 180;
  const φ1 = toRad(lat1);
  const φ2 = toRad(lat2);
  const λ1 = toRad(lon1);
  const λ2 = toRad(lon2);

  const y = Math.sin(λ2 - λ1) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) -
            Math.sin(φ1) * Math.cos(φ2) * Math.cos(λ2 - λ1);
  const brng = Math.atan2(y, x) * 180 / Math.PI;
  return (brng + 360) % 360;
}

function getCurrentWeight() {
  const slider = document.getElementById("weight-slider");
  if (!slider) return DEFAULT_WEIGHT;
  const v = Number(slider.value);
  return Number.isFinite(v) && v > 0 ? v : DEFAULT_WEIGHT;
}

function updatePaceUI(currentPace, avgPace, distKm, targetKm) {
  document.getElementById("pace-current").textContent = currentPace;
  document.getElementById("pace-average").textContent = avgPace;
  document.getElementById("distance").textContent =
    `${distKm.toFixed(2)} / ${targetKm.toFixed(2)}`;

  const weight = getCurrentWeight();
  const calories = weight * distKm * 1.036;
  document.getElementById("calories").textContent =
    `${calories.toFixed(0)} kcal`;
}

function clearRoute() {
  currentRouteCoords = [];
  if (map && map.getSource("route")) {
    map.removeLayer("route");
    map.removeSource("route");
  }
  if (goalMarker) {
    goalMarker.remove();
    goalMarker = null;
  }
}

// -------------------------
init();
