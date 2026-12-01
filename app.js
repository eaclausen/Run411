const views = {
  login: document.querySelector("#loginView"),
  dashboard: document.querySelector("#dashboardView"),
  add: document.querySelector("#addRunView"),
  plan: document.querySelector("#planRunView"),
};

const storageKeys = {
  user: "strideSafeUser",
  reports: "strideSafeReports",
  locations: "run411Locations",
};

const darkTimeOptions = new Set(["early morning", "evening", "night"]);
const motivationalMessages = [
  "Strong miles start with smart plans.",
  "Pick the route that makes you feel steady.",
  "Your pace, your plan, your call.",
  "A thoughtful run is still a powerful run.",
  "Check the light, trust your gut, enjoy the miles.",
  "You do not have to prove anything to the pavement.",
  "Start where you feel comfortable.",
  "The best route is the one you can own with confidence.",
  "Let the weather inform the plan, not ruin it.",
  "Future you will appreciate the prep.",
];
const darkTwilightMessage =
  "it's getting dark! consider running on a treadmill, taking the night off, or making sure you're on a well-lit, comfy path";

let pendingReport = null;
let lastLocation = null;
let selectedTwilightPeriod = "AM";
let twilightRanges = null;
let routeBuilderMap = null;
let routeBuilderLine = null;
let routePoints = [];
let routeHazards = [];
let activeHazardId = null;
let routeHazardMarkers = new Map();
let personalMap = null;
let personalRouteLayer = null;
let editingReportId = null;

const defaultMapCenter = [38.9717, -95.2353];
const hazardDetails = {
  "poor-lighting": { label: "Poor lighting", symbol: "◐" },
  "poor-path": { label: "Poor path conditions", symbol: "⌁" },
  "no-sidewalk": { label: "No sidewalk", symbol: "⊘" },
  "safety-incident": { label: "Safety incident", symbol: "!" },
};

const showView = (name) => {
  Object.values(views).forEach((view) => view.classList.remove("active"));
  views[name].classList.add("active");
  window.scrollTo({ top: 0, behavior: "smooth" });
};

const getUser = () => JSON.parse(localStorage.getItem(storageKeys.user) || "null");
const getReports = () => JSON.parse(localStorage.getItem(storageKeys.reports) || "[]");
const saveReports = (reports) => localStorage.setItem(storageKeys.reports, JSON.stringify(reports));
const getSavedLocations = () => JSON.parse(localStorage.getItem(storageKeys.locations) || "{}");
const getSavedLocation = () => {
  const email = getUser()?.email;
  if (!email) return "";
  return getSavedLocations()[email] || "";
};
const saveLocation = (location) => {
  const email = getUser()?.email;
  if (!email || !location) return;
  localStorage.setItem(storageKeys.locations, JSON.stringify({ ...getSavedLocations(), [email]: location }));
};

const routeColor = (score) => {
  if (score >= 8) return "#2f8f4e";
  if (score >= 6) return "#f5c542";
  return "#d94b43";
};

const routeRating = (score) => {
  if (score >= 8) return "Strong comfort";
  if (score >= 6) return "Medium comfort";
  return "Caution";
};

const routeThumbnail = (points = [], hazards = []) => {
  const validPoints = points.filter((point) => Array.isArray(point) && Number.isFinite(Number(point[0])) && Number.isFinite(Number(point[1])));
  const width = 184;
  const height = 112;
  const padding = 16;

  if (validPoints.length < 2) {
    const empty = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#fffdf0"/><path d="M18 84C58 52 83 70 113 38S155 45 168 22" fill="none" stroke="#d9b195" stroke-width="7" stroke-linecap="round"/></svg>`;
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(empty)}`;
  }

  const latitudes = validPoints.map(([latitude]) => Number(latitude));
  const longitudes = validPoints.map(([, longitude]) => Number(longitude));
  const minLat = Math.min(...latitudes);
  const maxLat = Math.max(...latitudes);
  const minLng = Math.min(...longitudes);
  const maxLng = Math.max(...longitudes);
  const scale = Math.min((width - padding * 2) / Math.max(maxLng - minLng, 0.0001), (height - padding * 2) / Math.max(maxLat - minLat, 0.0001));
  const offsetX = (width - (maxLng - minLng) * scale) / 2;
  const offsetY = (height - (maxLat - minLat) * scale) / 2;
  const project = ([latitude, longitude]) => [offsetX + (Number(longitude) - minLng) * scale, height - offsetY - (Number(latitude) - minLat) * scale];
  const path = validPoints.map((point, index) => {
    const [x, y] = project(point);
    return `${index ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
  }).join(" ");
  const markerColors = { "poor-lighting": "#4a2018", "poor-path": "#ff62bb", "no-sidewalk": "#d77731", "safety-incident": "#dc534c" };
  const markers = hazards.filter((hazard) => Number.isFinite(Number(hazard.latitude)) && Number.isFinite(Number(hazard.longitude))).map((hazard) => {
    const [x, y] = project([hazard.latitude, hazard.longitude]);
    return `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="6" fill="${markerColors[hazard.type] || "#4a2018"}" stroke="#fffdf0" stroke-width="2"/>`;
  }).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="100%" height="100%" fill="#fffdf0"/><path d="${path}" fill="none" stroke="#ffca95" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/><path d="${path}" fill="none" stroke="#4a2018" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/>${markers}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
};

const mapTileLayer = () =>
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19,
    attribution: "&copy; OpenStreetMap contributors",
  });

const setMapStatus = (id, message) => {
  const status = document.querySelector(id);
  if (status) status.textContent = message;
};

const hazardIcon = (type, active = false) => {
  const details = hazardDetails[type] || hazardDetails["poor-lighting"];
  return L.divIcon({
    className: "hazard-icon-wrapper",
    html: `<span class="hazard-pin hazard-${type}${active ? " active" : ""}" aria-label="${details.label}">${details.symbol}</span>`,
    iconSize: [38, 38],
    iconAnchor: [19, 19],
  });
};

const snapToRoute = (latlng) => {
  if (!routeBuilderMap || routePoints.length < 2) return latlng;

  const target = routeBuilderMap.latLngToLayerPoint(latlng);
  let closest = null;
  let closestDistance = Infinity;

  for (let index = 0; index < routePoints.length - 1; index += 1) {
    const start = routeBuilderMap.latLngToLayerPoint(routePoints[index]);
    const end = routeBuilderMap.latLngToLayerPoint(routePoints[index + 1]);
    const dx = end.x - start.x;
    const dy = end.y - start.y;
    const segmentLength = dx * dx + dy * dy;
    const ratio = segmentLength ? Math.max(0, Math.min(1, ((target.x - start.x) * dx + (target.y - start.y) * dy) / segmentLength)) : 0;
    const point = L.point(start.x + ratio * dx, start.y + ratio * dy);
    const distance = point.distanceTo(target);

    if (distance < closestDistance) {
      closest = point;
      closestDistance = distance;
    }
  }

  return closest ? routeBuilderMap.layerPointToLatLng(closest) : latlng;
};

const updateHazardEditor = () => {
  const editor = document.querySelector("#hazardEditor");
  const activeHazard = routeHazards.find((hazard) => hazard.id === activeHazardId);
  editor.classList.toggle("hidden", !activeHazard);
  if (activeHazard) document.querySelector("#hazardTypeSelect").value = activeHazard.type;
};

const removeRouteHazardMarkers = () => {
  routeHazardMarkers.forEach((marker) => routeBuilderMap?.removeLayer(marker));
  routeHazardMarkers.clear();
};

const renderRouteHazards = () => {
  if (!routeBuilderMap || !window.L) return;
  removeRouteHazardMarkers();

  routeHazards.forEach((hazard) => {
    const marker = L.marker([hazard.latitude, hazard.longitude], {
      draggable: true,
      icon: hazardIcon(hazard.type, hazard.id === activeHazardId),
      title: hazardDetails[hazard.type].label,
    }).addTo(routeBuilderMap);

    marker.on("click", () => {
      activeHazardId = hazard.id;
      renderRouteHazards();
      updateHazardEditor();
    });

    marker.on("dragend", () => {
      const snappedPoint = snapToRoute(marker.getLatLng());
      const currentHazard = routeHazards.find((item) => item.id === hazard.id);
      if (currentHazard) {
        currentHazard.latitude = snappedPoint.lat;
        currentHazard.longitude = snappedPoint.lng;
      }
      activeHazardId = hazard.id;
      renderRouteHazards();
      updateHazardEditor();
    });

    routeHazardMarkers.set(hazard.id, marker);
  });

  updateHazardEditor();
};

const addRouteHazard = () => {
  if (routePoints.length < 2 || !routeBuilderMap) {
    setMapStatus("#routeBuilderStatus", "Draw at least two route points before adding a warning.");
    return;
  }

  const middleIndex = Math.floor((routePoints.length - 1) / 2);
  const start = routePoints[middleIndex];
  const end = routePoints[middleIndex + 1];
  const hazard = {
    id: crypto.randomUUID(),
    type: "poor-lighting",
    latitude: (start[0] + end[0]) / 2,
    longitude: (start[1] + end[1]) / 2,
  };

  routeHazards.push(hazard);
  activeHazardId = hazard.id;
  renderRouteHazards();
  setMapStatus("#routeBuilderStatus", "Drag the warning symbol to the relevant part of the route, then choose its warning type.");
};

const removeActiveRouteHazard = () => {
  routeHazards = routeHazards.filter((hazard) => hazard.id !== activeHazardId);
  activeHazardId = routeHazards.at(-1)?.id || null;
  renderRouteHazards();
};

const updateRouteBuilderLine = () => {
  if (!routeBuilderMap || !window.L) return;
  if (routeBuilderLine) routeBuilderMap.removeLayer(routeBuilderLine);

  if (routePoints.length >= 2) {
    routeBuilderLine = L.polyline(routePoints, { color: "#4a2018", weight: 6, opacity: 0.88 }).addTo(routeBuilderMap);
  } else if (routePoints.length === 1) {
    routeBuilderLine = L.circleMarker(routePoints[0], { color: "#4a2018", fillColor: "#ffca95", fillOpacity: 1, radius: 7 }).addTo(routeBuilderMap);
  } else {
    routeBuilderLine = null;
    routeHazards = [];
    activeHazardId = null;
  }

  const pointLabel = routePoints.length === 1 ? "point" : "points";
  setMapStatus(
    "#routeBuilderStatus",
    routePoints.length ? `${routePoints.length} ${pointLabel} marked. Keep clicking to trace the route.` : "Click the map to add points along the route you ran.",
  );
  renderRouteHazards();
};

const centerRouteBuilderOnSavedLocation = async () => {
  const savedLocation = getSavedLocation();
  if (!savedLocation || !routeBuilderMap) return;

  try {
    const params = new URLSearchParams({ name: savedLocation.split(",")[0], count: "1", language: "en", format: "json" });
    const response = await fetch(`https://geocoding-api.open-meteo.com/v1/search?${params.toString()}`);
    const data = await response.json();
    const place = data.results?.[0];
    if (place) routeBuilderMap.setView([place.latitude, place.longitude], 13);
  } catch {
    // The default map center remains available when location search is unavailable.
  }
};

const initializeRouteBuilderMap = () => {
  if (!window.L) {
    setMapStatus("#routeBuilderStatus", "The route map could not initialize. Refresh the page and try again.");
    return;
  }

  if (!routeBuilderMap) {
    routeBuilderMap = L.map("routeBuilderMap", { zoomControl: true }).setView(defaultMapCenter, 12);
    mapTileLayer().addTo(routeBuilderMap);
    routeBuilderMap.on("click", (event) => {
      routePoints.push([event.latlng.lat, event.latlng.lng]);
      updateRouteBuilderLine();
    });
    centerRouteBuilderOnSavedLocation();
  }

  updateRouteBuilderLine();
  setTimeout(() => routeBuilderMap.invalidateSize(), 0);
};

const resetRouteBuilder = () => {
  routePoints = [];
  routeHazards = [];
  activeHazardId = null;
  updateRouteBuilderLine();
};

const renderPersonalMap = () => {
  const user = getUser();
  const savedRoutes = getReports().filter(
    (report) => report.email === user?.email && Array.isArray(report.routePoints) && report.routePoints.length >= 2,
  );

  if (!window.L) {
    setMapStatus("#personalMapStatus", "The route map could not initialize. Refresh the page and try again.");
    return;
  }

  if (!personalMap) {
    personalMap = L.map("personalMap", { zoomControl: true }).setView(defaultMapCenter, 12);
    mapTileLayer().addTo(personalMap);
  }

  if (personalRouteLayer) personalMap.removeLayer(personalRouteLayer);
  personalRouteLayer = L.featureGroup().addTo(personalMap);

  if (!savedRoutes.length) {
    setMapStatus("#personalMapStatus", "Draw and save a route to see its comfort color here.");
    setTimeout(() => personalMap.invalidateSize(), 0);
    return;
  }

  savedRoutes.forEach((report) => {
    L.polyline(report.routePoints, { color: routeColor(report.score), weight: 7, opacity: 0.88 })
      .bindPopup(`<strong>${report.name}</strong><br>${report.score}/10 comfort score`)
      .addTo(personalRouteLayer);

    (report.hazards || []).forEach((hazard) => {
      L.marker([hazard.latitude, hazard.longitude], {
        icon: hazardIcon(hazard.type),
        interactive: false,
      })
        .bindPopup(`<strong>${hazardDetails[hazard.type]?.label || "Route warning"}</strong><br>${report.name}`)
        .addTo(personalRouteLayer);
    });
  });

  personalMap.fitBounds(personalRouteLayer.getBounds(), { padding: [32, 32], maxZoom: 15 });
  setMapStatus("#personalMapStatus", "Route colors reflect your personal comfort scores. They are private to this browser.");
  setTimeout(() => personalMap.invalidateSize(), 0);
};

const formatDate = (date = new Date()) =>
  date.toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });

const formatTime = (date) => date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

const formatCompactTime = (date) =>
  formatTime(date)
    .replace(" AM", "a")
    .replace(" PM", "p");

const possessiveName = (name) => {
  if (!name) return "Your";
  return name.endsWith("s") ? `${name}'` : `${name}'s`;
};

const addMinutes = (date, minutes) => new Date(date.getTime() + minutes * 60000);

const showRandomPlanMessage = () => {
  const message = motivationalMessages[Math.floor(Math.random() * motivationalMessages.length)];
  document.querySelector("#planMessage").textContent = message;
};

const updateRangeOutput = (input) => {
  const output = document.querySelector(`#${input.dataset.output}`);
  if (output) output.value = input.value;
};

const isDarkTime = (value) => darkTimeOptions.has(value);

const updateLightingVisibility = () => {
  const timeValue = document.querySelector("#timeSelect").value;
  document.querySelector("#lightingQuestion").classList.toggle("hidden", !isDarkTime(timeValue));
};

const getCurrentTimeOfDay = (date = new Date()) => {
  const hour = date.getHours();
  if (hour < 8) return "early morning";
  if (hour < 12) return "morning";
  if (hour < 16) return "afternoon";
  if (hour < 18) return "late afternoon";
  if (hour < 21) return "evening";
  return "night";
};

const scoreLabel = (score) => {
  if (score >= 8) return "felt dependable";
  if (score >= 6) return "felt workable with a few watch points";
  if (score >= 4) return "needs caution before repeating";
  return "should be reconsidered or adjusted";
};

const numberWords = {
  0: "zero",
  1: "one",
  2: "two",
  3: "three",
  4: "four",
  5: "five",
  6: "six",
  7: "seven",
  8: "eight",
  9: "nine",
};

const ordinalWords = {
  "1st": "first",
  "2nd": "second",
  "3rd": "third",
  "4th": "fourth",
  "5th": "fifth",
  "6th": "sixth",
  "7th": "seventh",
  "8th": "eighth",
  "9th": "ninth",
};

const removeNumericCharacters = (text) =>
  text
    .replace(/\b[1-9](?:st|nd|rd|th)\b/gi, (ordinal) => ordinalWords[ordinal.toLowerCase()] || ordinal)
    .replace(/\d/g, (digit) => numberWords[digit]);

const describeSafety = (value) => {
  if (value >= 8) return "felt reassuring";
  if (value >= 6) return "felt mostly comfortable";
  if (value >= 4) return "felt a little uncertain";
  return "felt uncomfortable";
};

const describePedestrians = (value) => {
  if (value >= 8) return "plenty of people nearby";
  if (value >= 5) return "some people nearby";
  if (value >= 3) return "only a few people around";
  return "very little foot traffic";
};

const describeStreetTraffic = (value) => {
  if (value >= 8) return "busy street traffic";
  if (value >= 5) return "noticeable street traffic";
  if (value >= 3) return "light street traffic";
  return "quiet streets";
};

const describeSidewalk = (value) => {
  if (value >= 8) return "smooth sidewalks";
  if (value >= 5) return "usable sidewalks";
  if (value >= 3) return "some rough sidewalk stretches";
  return "sidewalk conditions that need caution";
};

const describeLighting = (value) => {
  if (value >= 8) return "strong lighting";
  if (value >= 5) return "moderate lighting";
  if (value >= 3) return "dim lighting";
  return "poor lighting";
};

const buildSummarySentence = (values, timeLabel, notes) => {
  const lightingText = values.dark ? `, ${describeLighting(values.lighting)}` : "";
  const notesText = notes ? `, and a note to remember: ${notes}` : "";
  return removeNumericCharacters(
    `This ${timeLabel} route ${describeSafety(values.safe)}, with ${describePedestrians(values.pedestrians)}, ${describeStreetTraffic(values.street)}, ${describeSidewalk(values.sidewalk)}${lightingText}${notesText}.`,
  );
};

const calculateScore = (values) => {
  const lightingScore = values.dark ? values.lighting : 8;
  const weighted =
    (values.safe * 2 + lightingScore + values.pedestrians + values.sidewalk) /
    5;
  return Math.max(1, Math.min(10, Math.round(weighted)));
};

const reportCardMarkup = (report, options = {}) => `
  <article class="report-card${options.suggestion ? " suggestion-card" : ""}">
    <img class="route-thumbnail" src="${routeThumbnail(report.routePoints || [], report.hazards || [])}" alt="Drawn route preview" />
    <div>
      <h3>${report.name}</h3>
      <p>${report.date} - ${report.summary}</p>
    </div>
    <div class="route-score">
      <div class="mini-score">${report.score}/10</div>
      <span class="route-rating" style="--route-color: ${routeColor(report.score)}">${routeRating(report.score)}</span>
    </div>
    ${
      options.deletable
        ? `<button class="edit-report-btn" type="button" data-edit-report="${report.id}" aria-label="Edit ${report.name}">Edit</button>
           <button class="delete-report-btn" type="button" data-delete-report="${report.id}" aria-label="Delete ${report.name}">Delete</button>`
        : ""
    }
  </article>
`;

const renderReports = () => {
  const user = getUser();
  const welcomeName = document.querySelector("#welcomeName");
  const reportsList = document.querySelector("#reportsList");
  const reportCount = document.querySelector("#reportCount");
  const reports = getReports().filter((report) => report.email === user?.email);

  welcomeName.textContent = user?.name ? `${possessiveName(user.name)} routes` : "Your routes";
  reportCount.textContent = `${reports.length} ${reports.length === 1 ? "route" : "routes"}`;

  if (!reports.length) {
    reportsList.innerHTML = `<div class="empty-state">Saved route reports will appear here after you finish a run reflection.</div>`;
    renderPersonalMap();
    return;
  }

  reportsList.innerHTML = reports.map((report) => reportCardMarkup(report, { deletable: true })).join("");
  renderPersonalMap();
};

const renderRouteSuggestions = () => {
  const user = getUser();
  const suggestionList = document.querySelector("#routeSuggestions");
  const suggestionTime = document.querySelector("#suggestionTime");
  if (!suggestionList || !suggestionTime) return;

  const currentTimeOfDay = getCurrentTimeOfDay();
  const suggestions = getReports().filter(
    (report) => report.email === user?.email && report.timeOfDay === currentTimeOfDay && Number(report.score) > 5,
  );

  suggestionTime.textContent = `Now: ${currentTimeOfDay}`;
  if (!suggestions.length) {
    suggestionList.innerHTML = `<div class="empty-state">No saved routes above 5/10 for ${currentTimeOfDay} yet.</div>`;
    return;
  }

  suggestionList.innerHTML = suggestions.map((report) => reportCardMarkup(report, { suggestion: true })).join("");
};

const deleteReport = (reportId) => {
  saveReports(getReports().filter((report) => report.id !== reportId));
  renderReports();
  renderRouteSuggestions();
};

const setFormRating = (name, value) => {
  const input = document.querySelector(`[name="${name}"]`);
  if (!input || value == null) return;
  input.value = value;
  updateRangeOutput(input);
};

const editReport = (reportId) => {
  const report = getReports().find((item) => item.id === reportId && item.email === getUser()?.email);
  if (!report) return;

  resetRunForm();
  editingReportId = report.id;
  document.querySelector("#runName").value = report.name || "";
  document.querySelector("#notes").value = report.notes || "";
  document.querySelector("#timeSelect").value = report.timeOfDay || "afternoon";

  const ratings = report.ratings || {};
  setFormRating("safe", ratings.safe ?? report.score ?? 6);
  setFormRating("lighting", ratings.lighting ?? report.score ?? 6);
  setFormRating("pedestrians", ratings.pedestrians ?? 5);
  setFormRating("street", ratings.street ?? 4);
  setFormRating("sidewalk", ratings.sidewalk ?? report.score ?? 6);
  updateLightingVisibility();

  routePoints = Array.isArray(report.routePoints) ? report.routePoints.map(([latitude, longitude]) => [latitude, longitude]) : [];
  routeHazards = Array.isArray(report.hazards) ? report.hazards.map((hazard) => ({ ...hazard })) : [];
  activeHazardId = null;
  document.querySelector("#saveReportBtn").textContent = "Save changes";
  showView("add");
  initializeRouteBuilderMap();

  if (routeBuilderMap && routePoints.length >= 2) {
    routeBuilderMap.fitBounds(L.latLngBounds(routePoints), { padding: [32, 32], maxZoom: 15 });
  }
};

const resetRunForm = () => {
  document.querySelector("#runForm").reset();
  pendingReport = null;
  document.querySelector("#summaryPanel").classList.add("hidden");
  document.querySelector("#saveReportBtn").textContent = "Save report to profile";
  editingReportId = null;
  document.querySelectorAll('input[type="range"]').forEach(updateRangeOutput);
  updateLightingVisibility();
  resetRouteBuilder();
};

const fetchWeatherByCoords = async ({ latitude, longitude, label }) => {
  const params = new URLSearchParams({
    latitude,
    longitude,
    current: "temperature_2m,cloud_cover",
    hourly: "precipitation_probability",
    daily: "sunrise,sunset",
    temperature_unit: "fahrenheit",
    timezone: "auto",
    forecast_days: "1",
  });
  const response = await fetch(`https://api.open-meteo.com/v1/forecast?${params.toString()}`);
  if (!response.ok) throw new Error("Weather request failed");
  const data = await response.json();
  lastLocation = { latitude, longitude, label };
  renderWeather(data, label);
};

const nearestHourlyRain = (hourly) => {
  if (!hourly?.time?.length) return null;
  const now = Date.now();
  let nearestIndex = 0;
  let nearestDistance = Infinity;
  hourly.time.forEach((time, index) => {
    const distance = Math.abs(new Date(time).getTime() - now);
    if (distance < nearestDistance) {
      nearestDistance = distance;
      nearestIndex = index;
    }
  });
  return hourly.precipitation_probability?.[nearestIndex] ?? null;
};

const formatTwilightRange = (start, end) => (start && end ? `${formatCompactTime(start)}-${formatCompactTime(end)}` : "--");

const isBetween = (date, start, end) => start && end && date >= start && date <= end;

const updatePlanMessageForTwilight = ({
  nauticalMorningStart,
  civilMorningStart,
  astronomicalMorningStart,
  nauticalEveningEnd,
  astronomicalEveningEnd,
  civilEveningEnd,
}) => {
  const now = new Date();
  const isNauticalOrAstronomical =
    isBetween(now, astronomicalMorningStart, civilMorningStart) ||
    isBetween(now, civilEveningEnd, astronomicalEveningEnd);

  if (isNauticalOrAstronomical) {
    document.querySelector("#planMessage").textContent = darkTwilightMessage;
  }
};

const renderTwilightCards = () => {
  const periodRanges = twilightRanges?.[selectedTwilightPeriod];
  document.querySelector("#civilValue").textContent = periodRanges?.civil || "--";
  document.querySelector("#nauticalValue").textContent = periodRanges?.nautical || "--";
  document.querySelector("#astronomicalValue").textContent = periodRanges?.astronomical || "--";

  document.querySelectorAll("[data-period]").forEach((button) => {
    const isActive = button.dataset.period === selectedTwilightPeriod;
    button.classList.toggle("active", isActive);
    button.setAttribute("aria-pressed", String(isActive));
  });
};

const renderTwilightTimes = (sunrise, sunset) => {
  const civilMorningStart = sunrise ? addMinutes(sunrise, -30) : null;
  const nauticalMorningStart = sunrise ? addMinutes(sunrise, -60) : null;
  const astronomicalMorningStart = sunrise ? addMinutes(sunrise, -90) : null;
  const civilEveningEnd = sunset ? addMinutes(sunset, 30) : null;
  const nauticalEveningEnd = sunset ? addMinutes(sunset, 60) : null;
  const astronomicalEveningEnd = sunset ? addMinutes(sunset, 90) : null;

  twilightRanges =
    sunrise && sunset
      ? {
          AM: {
            civil: formatTwilightRange(civilMorningStart, sunrise),
            nautical: formatTwilightRange(nauticalMorningStart, civilMorningStart),
            astronomical: formatTwilightRange(astronomicalMorningStart, nauticalMorningStart),
          },
          PM: {
            civil: formatTwilightRange(sunset, civilEveningEnd),
            nautical: formatTwilightRange(civilEveningEnd, nauticalEveningEnd),
            astronomical: formatTwilightRange(nauticalEveningEnd, astronomicalEveningEnd),
          },
        }
      : null;

  renderTwilightCards();
  updatePlanMessageForTwilight({
    nauticalMorningStart,
    civilMorningStart,
    astronomicalMorningStart,
    nauticalEveningEnd,
    astronomicalEveningEnd,
    civilEveningEnd,
  });
};

const renderWeather = (data, label) => {
  const rain = nearestHourlyRain(data.hourly);
  const sunrise = data.daily?.sunrise?.[0] ? new Date(data.daily.sunrise[0]) : null;
  const sunset = data.daily?.sunset?.[0] ? new Date(data.daily.sunset[0]) : null;

  document.querySelector("#weatherStatus").textContent = label
    ? `Showing weather near ${label}.`
    : "Showing weather for your current location.";
  document.querySelector("#tempValue").textContent = `${Math.round(data.current.temperature_2m)} F`;
  document.querySelector("#cloudValue").textContent = `${Math.round(data.current.cloud_cover)}%`;
  document.querySelector("#rainValue").textContent = rain === null ? "--" : `${rain}%`;
  document.querySelector("#sunsetValue").textContent = sunset ? formatTime(sunset) : "--";
  renderTwilightTimes(sunrise, sunset);
};

const searchLocation = async (query) => {
  const candidates = [query, query.split(",")[0]].map((item) => item.trim()).filter(Boolean);
  let place = null;

  for (const candidate of [...new Set(candidates)]) {
    const params = new URLSearchParams({ name: candidate, count: "1", language: "en", format: "json" });
    const response = await fetch(`https://geocoding-api.open-meteo.com/v1/search?${params.toString()}`);
    if (!response.ok) throw new Error("Location search failed");
    const data = await response.json();
    place = data.results?.[0];
    if (place) break;
  }

  if (!place) throw new Error("No matching location found");
  const label = [place.name, place.admin1].filter(Boolean).join(", ");
  await fetchWeatherByCoords({ latitude: place.latitude, longitude: place.longitude, label });
};

const loadWeather = () => {
  const savedLocation = getSavedLocation();
  if (savedLocation) {
    document.querySelector("#locationInput").value = savedLocation;
    document.querySelector("#weatherStatus").textContent = `Loading weather for ${savedLocation}...`;
    searchLocation(savedLocation).catch(showWeatherFallback);
    return;
  }

  document.querySelector("#weatherStatus").textContent = "Loading local weather...";
  if (navigator.geolocation) {
    navigator.geolocation.getCurrentPosition(
      (position) =>
        fetchWeatherByCoords({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          label: "your current location",
        }).catch(showWeatherFallback),
      () => showWeatherFallback(),
      { timeout: 7000, maximumAge: 300000 },
    );
  } else {
    showWeatherFallback();
  }
};

const showWeatherFallback = () => {
  searchLocation("Austin").catch((error) => {
    document.querySelector("#weatherStatus").textContent = `${error.message}. Try searching for a city or campus.`;
  });
};

document.querySelector("#loginForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const user = {
    name: document.querySelector("#nameInput").value.trim(),
    email: document.querySelector("#emailInput").value.trim().toLowerCase(),
  };
  localStorage.setItem(storageKeys.user, JSON.stringify(user));
  renderReports();
  showView("dashboard");
});

document.querySelector("#logoutBtn").addEventListener("click", () => {
  localStorage.removeItem(storageKeys.user);
  showView("login");
});

document.querySelector("#addRunBtn").addEventListener("click", () => {
  resetRunForm();
  showView("add");
  initializeRouteBuilderMap();
});

document.querySelector("#planRunBtn").addEventListener("click", () => {
  showView("plan");
  showRandomPlanMessage();
  renderRouteSuggestions();
  loadWeather();
});

document.querySelectorAll("[data-back]").forEach((button) => {
  button.addEventListener("click", () => {
    resetRunForm();
    renderReports();
    showView("dashboard");
  });
});

document.querySelectorAll('input[type="range"]').forEach((input) => {
  updateRangeOutput(input);
  input.addEventListener("input", () => updateRangeOutput(input));
});

document.querySelector("#timeSelect").addEventListener("change", updateLightingVisibility);

document.querySelector("#reportsList").addEventListener("click", (event) => {
  const editButton = event.target.closest("[data-edit-report]");
  if (editButton) {
    editReport(editButton.dataset.editReport);
    return;
  }
  const deleteButton = event.target.closest("[data-delete-report]");
  if (!deleteButton) return;
  deleteReport(deleteButton.dataset.deleteReport);
});

document.querySelector("#undoRoutePointBtn").addEventListener("click", () => {
  routePoints.pop();
  updateRouteBuilderLine();
});

document.querySelector("#clearRouteBtn").addEventListener("click", resetRouteBuilder);

document.querySelector("#addHazardBtn").addEventListener("click", addRouteHazard);

document.querySelector("#removeHazardBtn").addEventListener("click", removeActiveRouteHazard);

document.querySelector("#hazardTypeSelect").addEventListener("change", (event) => {
  const activeHazard = routeHazards.find((hazard) => hazard.id === activeHazardId);
  if (!activeHazard) return;
  activeHazard.type = event.target.value;
  renderRouteHazards();
});

document.querySelector("#runForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const timeLabel = form.get("time");
  const values = {
    safe: Number(form.get("safe")),
    time: timeLabel,
    dark: isDarkTime(timeLabel),
    lighting: Number(form.get("lighting") || 8),
    pedestrians: Number(form.get("pedestrians")),
    street: Number(form.get("street")),
    sidewalk: Number(form.get("sidewalk")),
  };
  const score = calculateScore(values);
  const runName = document.querySelector("#runName").value.trim();
  const notes = document.querySelector("#notes").value.trim();
  const summary = buildSummarySentence(values, timeLabel, notes);

  pendingReport = {
    id: editingReportId || crypto.randomUUID(),
    email: getUser()?.email,
    name: runName,
    image: routeThumbnail(routePoints, routeHazards),
    score,
    summary,
    notes,
    date: getReports().find((report) => report.id === editingReportId)?.date || formatDate(),
    timeOfDay: timeLabel,
    ratings: values,
    routePoints: routePoints.map(([latitude, longitude]) => [latitude, longitude]),
    hazards: routeHazards.map((hazard) => ({ ...hazard })),
  };

  document.querySelector("#summaryTitle").textContent = runName;
  document.querySelector("#summaryText").textContent = summary;
  document.querySelector("#summaryScore").textContent = `${score}`;
  document.querySelector("#summaryPanel").classList.remove("hidden");
  document.querySelector("#summaryPanel").scrollIntoView({ behavior: "smooth", block: "center" });
});

document.querySelector("#saveReportBtn").addEventListener("click", () => {
  if (!pendingReport) return;
  const reports = getReports();
  const updatedReports = editingReportId
    ? reports.map((report) => (report.id === editingReportId ? pendingReport : report))
    : [pendingReport, ...reports];
  saveReports(updatedReports);
  pendingReport = null;
  editingReportId = null;
  document.querySelector("#saveReportBtn").textContent = "Save report to profile";
  renderReports();
  showView("dashboard");
});

document.querySelector("#refreshWeatherBtn").addEventListener("click", () => {
  if (lastLocation) {
    fetchWeatherByCoords(lastLocation).catch(showWeatherFallback);
  } else {
    loadWeather();
  }
});

document.querySelector("#locationForm").addEventListener("submit", (event) => {
  event.preventDefault();
  const query = document.querySelector("#locationInput").value.trim();
  if (!query) return;
  saveLocation(query);
  document.querySelector("#weatherStatus").textContent = "Searching...";
  searchLocation(query).catch((error) => {
    document.querySelector("#weatherStatus").textContent = `${error.message}. Try another location.`;
  });
});

document.querySelector("#twilightToggleBtn").addEventListener("click", () => {
  const definitions = document.querySelector("#twilightDefinitions");
  const isHidden = definitions.classList.toggle("hidden");
  document.querySelector("#twilightToggleBtn").setAttribute("aria-expanded", String(!isHidden));
});

document.querySelectorAll("[data-period]").forEach((button) => {
  button.addEventListener("click", () => {
    selectedTwilightPeriod = button.dataset.period;
    renderTwilightCards();
  });
});

const existingUser = getUser();
if (existingUser) {
  renderReports();
  showView("dashboard");
}
