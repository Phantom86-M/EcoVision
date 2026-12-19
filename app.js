const STORAGE_KEY = "ecovision_state_v1";
const now = () => new Date();

const defaultState = () => ({
  rooms: [],
  temperatureHistory: [],
  occupancyHistory: [],
  acHistory: [],
  wastageHistory: [],
  notifications: [],
  vacancyMinutes: 15,
  tickMinutes: 5,
  simulatedTime: now().toISOString(),
  dailyEnergy: {},
  alerts: {}
});

let state = loadState();
let editingRoomId = null;
let autoTimer = null;
let occupancySimulationTimer = null;
let charts = {};
let cameraStream = null;
let cameraSession = 0;
let cameraStarting = false;
let cameraActive = false;
let detectionModelPromise = null;
let simulationRoomId = null;

function loadState() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    const restored = saved ? { ...defaultState(), ...saved } : defaultState();
    restored.rooms = Array.isArray(restored.rooms) ? restored.rooms.map(room => ({
      ...room,
      occupantCount: Number.isInteger(room.occupantCount) && room.occupantCount >= 0
        ? room.occupantCount
        : (room.occupancy === "occupied" ? 1 : 0)
    })) : [];
    return restored;
  } catch (_) {
    return defaultState();
  }
}

function saveState() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
}

function uid() {
  return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function roomById(id) {
  return state.rooms.find(room => room.id === id);
}

function timeLabel(dateValue = state.simulatedTime) {
  return new Date(dateValue).toLocaleString([], { dateStyle: "short", timeStyle: "short" });
}

function addNotification(message) {
  state.notifications.unshift({ id: uid(), message, time: state.simulatedTime });
  state.notifications = state.notifications.slice(0, 30);
}

function toast(message) {
  const wrap = document.getElementById("toasts");
  const item = document.createElement("div");
  item.className = "toast";
  item.textContent = message;
  wrap.appendChild(item);
  setTimeout(() => item.remove(), 3000);
}

function advanceTime(minutes) {
  state.simulatedTime = new Date(new Date(state.simulatedTime).getTime() + minutes * 60000).toISOString();
  saveState();
}

function destroyChart(id) {
  if (charts[id]) {
    charts[id].destroy();
    delete charts[id];
  }
}

function chart(id, config) {
  destroyChart(id);
  const canvas = document.getElementById(id);
  if (canvas && window.Chart) charts[id] = new Chart(canvas, config);
}

function getRoomOptions() {
  return state.rooms.map(room => `<option value="${room.id}">${escapeHtml(room.name)}</option>`).join("");
}

function refreshRoomSelects() {
  const ids = ["tempRoom", "simRoom", "occRoom", "simOccRoom", "autoOccRoom", "cameraRoom", "calcRoom"];
  ids.forEach(id => {
    const select = document.getElementById(id);
    if (!select) return;
    const previous = select.value;
    select.innerHTML = getRoomOptions();
    if (roomById(previous)) select.value = previous;
  });
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
}

function money(value) {
  return value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function setupNavigation() {
  document.querySelectorAll(".nav-btn").forEach(button => {
    button.addEventListener("click", () => {
      document.querySelectorAll(".nav-btn").forEach(item => item.classList.toggle("active", item === button));
      document.querySelectorAll(".content").forEach(view => view.classList.remove("active"));
      document.getElementById(`view-${button.dataset.view}`).classList.add("active");
      document.getElementById("pageTitle").textContent = button.textContent.trim().replace(/^[^\w]+/, "");
      document.getElementById("sidebar").classList.remove("open");
      renderAll();
    });
  });
  document.getElementById("menuToggle").addEventListener("click", () => document.getElementById("sidebar").classList.toggle("open"));
}

function renderRooms() {
  const tbody = document.getElementById("roomTable");
  tbody.innerHTML = state.rooms.map(room => `
    <tr>
      <td><b>${escapeHtml(room.name)}</b><br><small>${escapeHtml(room.type)}</small></td>
      <td>${room.acAvailable ? "Installed" : "None"}</td>
      <td>${room.acAvailable ? "Yes" : "No"}</td>
      <td>${Number(room.temperature).toFixed(1)}</td>
      <td><span class="status-pill ${room.occupancy}">${room.occupantCount} ${room.occupantCount === 1 ? "person" : "people"}</span></td>
      <td>${room.acAvailable ? `<span class="status-pill ${room.acOn ? "on" : "off"}">${room.acOn ? "ON" : "OFF"}</span>` : "Disabled"}</td>
      <td><button class="btn btn-ghost btn-sm" data-edit-room="${room.id}">Edit</button><button class="btn btn-danger btn-sm" data-delete-room="${room.id}">Delete</button></td>
    </tr>`).join("");
  document.getElementById("roomEmpty").style.display = state.rooms.length ? "none" : "block";
  document.querySelectorAll("[data-edit-room]").forEach(button => button.addEventListener("click", () => openRoomModal(button.dataset.editRoom)));
  document.querySelectorAll("[data-delete-room]").forEach(button => button.addEventListener("click", () => deleteRoom(button.dataset.deleteRoom)));
}

function openRoomModal(roomId = null) {
  editingRoomId = roomId;
  const room = roomId ? roomById(roomId) : null;
  document.getElementById("roomModalTitle").textContent = room ? "Edit Room" : "Add Room";
  document.getElementById("rName").value = room?.name || "";
  document.getElementById("rType").value = room?.type || "Classroom";
  document.getElementById("rAC").value = room ? (room.acAvailable ? "yes" : "no") : "yes";
  document.getElementById("rTemp").value = room?.temperature ?? 26;
  document.getElementById("rOcc").value = room?.occupancy || "unoccupied";
  document.getElementById("rPower").value = room?.power ?? 1.5;
  document.getElementById("rHours").value = room?.hours ?? 8;
  document.getElementById("roomModal").classList.add("open");
}

function closeRoomModal() {
  document.getElementById("roomModal").classList.remove("open");
  editingRoomId = null;
}

function saveRoom() {
  const name = document.getElementById("rName").value.trim();
  if (!name) return toast("Enter a room name.");
  const isEditing = Boolean(editingRoomId);
  const data = {
    name,
    type: document.getElementById("rType").value,
    acAvailable: document.getElementById("rAC").value === "yes",
    temperature: Number(document.getElementById("rTemp").value),
    occupancy: document.getElementById("rOcc").value,
    power: Number(document.getElementById("rPower").value),
    hours: Number(document.getElementById("rHours").value),
    acOn: document.getElementById("rAC").value === "yes"
  };
  if (!Number.isFinite(data.temperature) || data.power < 0 || data.hours < 0 || data.hours > 24) return toast("Check the entered room values.");

  if (editingRoomId) {
    const room = roomById(editingRoomId);
    const occupantCount = room.occupancy === data.occupancy
      ? room.occupantCount
      : (data.occupancy === "occupied" ? 1 : 0);
    Object.assign(room, data, { occupantCount });
    if (!room.acAvailable) room.acOn = false;
    addNotification(`${room.name} room settings updated`);
  } else {
    const room = { id: uid(), ...data, occupantCount: data.occupancy === "occupied" ? 1 : 0, vacantSince: null };
    state.rooms.push(room);
    addNotification(`${room.name} room added`);
  }
  saveState();
  closeRoomModal();
  renderAll();
  toast(isEditing ? "Room updated." : "Room added.");
}

function deleteRoom(roomId) {
  const room = roomById(roomId);
  if (!room || !confirm(`Delete ${room.name}?`)) return;
  state.rooms = state.rooms.filter(item => item.id !== roomId);
  state.alerts && delete state.alerts[roomId];
  addNotification(`${room.name} removed`);
  saveState();
  renderAll();
  toast("Room deleted.");
}

function recordTemperature(roomId, value, source) {
  const room = roomById(roomId);
  if (!room || !Number.isFinite(value) || value < -10 || value > 60) return toast("Select a room and enter a valid temperature.");
  room.temperature = value;
  state.temperatureHistory.unshift({ roomId, roomName: room.name, value, source, time: state.simulatedTime });
  state.temperatureHistory = state.temperatureHistory.slice(0, 500);
  addNotification(`${room.name}: temperature ${value.toFixed(1)} °C (${source})`);
  saveState();
  renderAll();
  toast("Temperature reading recorded.");
}

function setOccupantCount(roomId, count, source) {
  const room = roomById(roomId);
  if (!room || !Number.isInteger(count) || count < 0) return;
  const previousCount = room.occupantCount || 0;
  if (previousCount === count) return;
  room.occupantCount = count;
  room.occupancy = count > 0 ? "occupied" : "unoccupied";
  room.vacantSince = count === 0 && room.acOn ? state.simulatedTime : null;
  const delta = count - previousCount;
  const event = `${delta > 0 ? `${delta} entered` : `${Math.abs(delta)} exited`} · ${count} inside`;
  state.occupancyHistory.unshift({ roomId, roomName: room.name, event, count, source, time: state.simulatedTime });
  state.occupancyHistory = state.occupancyHistory.slice(0, 500);
  addNotification(`${room.name}: ${event} (${source})`);
  saveState();
  checkWastage();
  renderAll();
}

function setOccupancy(roomId, status, source) {
  setOccupantCount(roomId, status === "occupied" ? 1 : 0, source);
}

function toggleAC(roomId) {
  const room = roomById(roomId);
  if (!room || !room.acAvailable) return;
  room.acOn = !room.acOn;
  room.vacantSince = room.acOn && room.occupantCount === 0 ? state.simulatedTime : null;
  state.acHistory.unshift({ roomId, roomName: room.name, action: room.acOn ? "ON" : "OFF", source: "User-entered", time: state.simulatedTime });
  state.acHistory = state.acHistory.slice(0, 500);
  addNotification(`${room.name} AC switched ${room.acOn ? "ON" : "OFF"}`);
  saveState();
  checkWastage();
  renderAll();
  toast(`AC switched ${room.acOn ? "ON" : "OFF"}.`);
}

function checkWastage() {
  state.alerts = state.alerts || {};
  state.rooms.forEach(room => {
    if (!room.acAvailable) {
      delete state.alerts[room.id];
      return;
    }
    const unoccupiedMs = room.occupantCount === 0 && room.acOn && room.vacantSince
      ? new Date(state.simulatedTime) - new Date(room.vacantSince)
      : 0;
    if (unoccupiedMs >= state.vacancyMinutes * 60000) {
      const waste = room.power * (unoccupiedMs / 3600000);
      const alertId = room.id;
      if (!state.alerts[alertId]) {
        state.alerts[alertId] = { roomId: room.id, roomName: room.name, started: state.simulatedTime };
        state.wastageHistory.unshift({ roomId: room.id, roomName: room.name, event: "Wastage threshold exceeded", waste, time: state.simulatedTime });
        addNotification(`Wastage alert: ${room.name} AC is ON while unoccupied`);
      }
    } else {
      delete state.alerts[room.id];
    }
  });
  saveState();
}

function renderAC() {
  document.getElementById("acGrid").innerHTML = state.rooms.map(room => {
    if (!room.acAvailable) return `<div class="room-card off"><h4>${escapeHtml(room.name)}</h4><p>No AC installed</p><button class="btn btn-ghost btn-sm" disabled>Disabled</button></div>`;
    return `<div class="room-card ${room.acOn ? "on" : "off"} ${state.alerts?.[room.id] ? "alert" : ""}"><h4>${escapeHtml(room.name)}</h4><p>Temperature: ${Number(room.temperature).toFixed(1)} °C</p><p>Occupants: ${room.occupantCount}</p><p>Power: ${room.power} kW · Hours: ${room.hours}</p><button class="btn ${room.acOn ? "btn-danger" : ""}" data-toggle-ac="${room.id}">Switch ${room.acOn ? "OFF" : "ON"}</button></div>`;
  }).join("") || `<div class="empty">No rooms configured.</div>`;
  document.querySelectorAll("[data-toggle-ac]").forEach(button => button.addEventListener("click", () => toggleAC(button.dataset.toggleAc)));
  document.getElementById("acHistory").innerHTML = state.acHistory.slice(0, 100).map(item => `<tr><td>${timeLabel(item.time)}</td><td>${escapeHtml(item.roomName)}</td><td>${item.action}</td><td>${item.source}</td></tr>`).join("") || `<tr><td colspan="4" class="empty">No AC activity yet.</td></tr>`;
}

function renderWastage() {
  const alerts = Object.values(state.alerts || {});
  document.getElementById("wasteCount").textContent = alerts.length;
  document.getElementById("dashAlertCount").textContent = alerts.length;
  document.getElementById("wasteAlerts").innerHTML = alerts.length ? alerts.map(alert => {
    const room = roomById(alert.roomId);
    return `<div class="alert"><b>${escapeHtml(alert.roomName)}</b><br>AC ON while room is unoccupied for more than ${state.vacancyMinutes} minutes.<br><b>Recommendation:</b> Switch OFF and save approximately ${room ? (room.power * state.vacancyMinutes / 60).toFixed(2) : "0"} kWh per matching interval.</div>`;
  }).join("") : `<div class="alert-empty">No active wastage alerts.</div>`;
  document.getElementById("dashAlerts").innerHTML = document.getElementById("wasteAlerts").innerHTML;
  document.getElementById("wasteHistory").innerHTML = state.wastageHistory.slice(0, 100).map(item => `<tr><td>${timeLabel(item.time)}</td><td>${escapeHtml(item.roomName)}</td><td>${escapeHtml(item.event)}</td><td>${Number(item.waste).toFixed(2)}</td></tr>`).join("") || `<tr><td colspan="4" class="empty">No wastage events yet.</td></tr>`;
}

function renderHistory() {
  document.getElementById("tempHistCount").textContent = `${state.temperatureHistory.length} readings`;
  document.getElementById("occHistory").innerHTML = state.occupancyHistory.slice(0, 100).map(item => `<tr><td>${timeLabel(item.time)}</td><td>${escapeHtml(item.roomName)}</td><td>${escapeHtml(item.event)}</td><td>${item.source}</td></tr>`).join("") || `<tr><td colspan="4" class="empty">No occupancy events yet.</td></tr>`;
  document.getElementById("occupancyCounts").innerHTML = state.rooms.map(room => `<div class="card stat"><div class="stat-label">${escapeHtml(room.name)}</div><div class="stat-value person-count">${room.occupantCount}</div><div class="stat-note">${room.occupantCount === 1 ? "person" : "people"} currently inside</div></div>`).join("") || `<div class="empty">Add a room to start occupancy monitoring.</div>`;
  renderCameraState();
}

function roomMetrics(room) {
  const consumption = room.power * room.hours;
  const wasted = room.acAvailable ? state.wastageHistory.filter(item => item.roomId === room.id).reduce((sum, item) => sum + Number(item.waste), 0) : 0;
  const savings = Math.max(wasted, 0);
  return { consumption, wasted, savings };
}

function renderDashboard() {
  const activeRooms = state.rooms.filter(room => room.acAvailable);
  const acOn = activeRooms.filter(room => room.acOn).length;
  const occupied = state.rooms.reduce((sum, room) => sum + room.occupantCount, 0);
  const todayKwh = state.rooms.reduce((sum, room) => sum + roomMetrics(room).consumption, 0);
  document.getElementById("dashStats").innerHTML = [
    ["Total Rooms", state.rooms.length, "Configured in platform"],
    ["AC Units ON", acOn, "Out of " + activeRooms.length + " AC rooms"],
    ["People Inside", occupied, "Across " + state.rooms.length + " rooms"],
    ["Est. Consumption", `${todayKwh.toFixed(1)} kWh`, "Today"]
  ].map(([label, value, note]) => `<div class="card stat"><div class="stat-label">${label}</div><div class="stat-value">${value}</div><div class="stat-note">${note}</div></div>`).join("");

  document.getElementById("dashNotif").innerHTML = state.notifications.slice(0, 12).map(item => `<div class="notif">${escapeHtml(item.message)}<span>${timeLabel(item.time)}</span></div>`).join("") || `<div class="empty">No notifications yet.</div>`;
  chart("chartStatus", {
    type: "doughnut",
    data: { labels: ["AC ON", "AC OFF", "No AC"], datasets: [{ data: [acOn, activeRooms.length - acOn, state.rooms.length - activeRooms.length], backgroundColor: ["#27a36a","#9aa9a2","#d9e3de"] }] },
    options: { maintainAspectRatio:false, plugins:{legend:{position:"bottom"}} }
  });
  chart("chartRoomKwh", {
    type: "bar",
    data: { labels: state.rooms.map(room => room.name), datasets: [{ label:"kWh", data: state.rooms.map(room => Number(roomMetrics(room).consumption.toFixed(2))), backgroundColor:"#27a36a", borderRadius:5 }] },
    options: { maintainAspectRatio:false, plugins:{legend:{display:false}}, scales:{y:{beginAtZero:true}} }
  });
}

function renderTemperatureChart() {
  const history = state.temperatureHistory.slice(0, 24).reverse();
  chart("chartTemp", {
    type:"line",
    data:{ labels:history.map(item => timeLabel(item.time)), datasets:[{label:"Temperature °C",data:history.map(item=>item.value),borderColor:"#27a36a",backgroundColor:"rgba(39,163,106,.12)",fill:true,tension:.3}] },
    options:{maintainAspectRatio:false,plugins:{legend:{position:"bottom"}},scales:{y:{beginAtZero:false}}}
  });
}

function renderEnergy() {
  const factor = 0.71;
  let totalConsumption = 0, totalWaste = 0, totalSavings = 0;
  state.rooms.forEach(room => {
    const metrics = roomMetrics(room);
    totalConsumption += metrics.consumption;
    totalWaste += metrics.wasted;
    totalSavings += metrics.savings;
  });
  document.getElementById("carbonStats").innerHTML = [
    ["Consumption", `${totalConsumption.toFixed(2)} kWh`],
    ["Wasted", `${totalWaste.toFixed(2)} kWh`],
    ["Potential Savings", `${totalSavings.toFixed(2)} kWh`],
    ["CO₂e avoided", `${(totalSavings * factor).toFixed(2)} kg`]
  ].map(([label,value]) => `<div class="card stat"><div class="stat-label">${label}</div><div class="stat-value">${value}</div></div>`).join("");
  if (document.getElementById("calcRoom").value) loadCalcRoom(false);
  renderReport();
}

function loadCalcRoom(showToast = true) {
  const room = roomById(document.getElementById("calcRoom").value);
  if (!room) return;
  document.getElementById("calcPower").value = room.power;
  document.getElementById("calcHours").value = room.hours;
  if (showToast) toast("Room settings loaded.");
}

function calculateEnergy() {
  const power = Number(document.getElementById("calcPower").value);
  const hours = Number(document.getElementById("calcHours").value);
  const waste = Number(document.getElementById("calcWaste").value);
  const tariff = Number(document.getElementById("calcTariff").value);
  const factor = Number(document.getElementById("calcFactor").value);
  if (![power,hours,waste,tariff,factor].every(Number.isFinite) || power < 0 || hours < 0 || hours > 24 || waste < 0 || waste > 24) return toast("Check all calculator values.");
  const consumption = power * hours;
  const wasted = power * waste;
  const savings = wasted;
  const cost = wasted * tariff;
  const carbon = wasted * factor;
  document.getElementById("calcResults").innerHTML = `
    <div class="grid grid-2">
      <div class="stat card"><div class="stat-label">Daily consumption</div><div class="stat-value">${consumption.toFixed(2)} kWh</div></div>
      <div class="stat card"><div class="stat-label">Unnecessary energy</div><div class="stat-value">${wasted.toFixed(2)} kWh</div></div>
      <div class="stat card"><div class="stat-label">Potential savings</div><div class="stat-value">${money(cost)}</div></div>
      <div class="stat card"><div class="stat-label">CO₂e avoided</div><div class="stat-value">${carbon.toFixed(2)} kg</div></div>
    </div>`;
}

function renderAnalytics() {
  const labels = ["Mon","Tue","Wed","Thu","Fri","Sat","Sun"];
  const totals = labels.map((_, index) => state.rooms.reduce((sum, room) => sum + roomMetrics(room).consumption * (0.82 + ((index * 7 + room.name.length) % 20) / 100), 0));
  chart("chartDaily",{type:"bar",data:{labels,datasets:[{label:"kWh",data:totals.map(value=>Number(value.toFixed(2))),backgroundColor:"#27a36a",borderRadius:5}]},options:{maintainAspectRatio:false,plugins:{legend:{display:false}},scales:{y:{beginAtZero:true}}}});

  const week = document.getElementById("trendMode").value === "week";
  const trendLabels = week ? ["Week 1","Week 2","Week 3","Week 4"] : ["Jan","Feb","Mar","Apr","May","Jun"];
  const trendData = trendLabels.map((_, index) => state.rooms.reduce((sum, room) => sum + roomMetrics(room).consumption, 0) * (week ? 0.75 + index * .08 : .65 + index * .07));
  chart("chartTrend",{type:"line",data:{labels:trendLabels,datasets:[{label:"kWh",data:trendData.map(value=>Number(value.toFixed(2))),borderColor:"#7c6fe8",backgroundColor:"rgba(124,111,232,.12)",fill:true,tension:.3}]},options:{maintainAspectRatio:false,scales:{y:{beginAtZero:true}}}});
  chart("chartHours",{type:"bar",data:{labels:state.rooms.map(room=>room.name),datasets:[{label:"Hours",data:state.rooms.map(room=>room.hours),backgroundColor:"#27a36a",borderRadius:5}]},options:{maintainAspectRatio:false,plugins:{legend:{display:false}},scales:{y:{beginAtZero:true,max:24}}}});
  chart("chartSavings",{type:"bar",data:{labels:state.rooms.map(room=>room.name),datasets:[{label:"Consumption",data:state.rooms.map(room=>roomMetrics(room).consumption),backgroundColor:"#9aa9a2"},{label:"Savings",data:state.rooms.map(room=>roomMetrics(room).savings),backgroundColor:"#27a36a"}]},options:{maintainAspectRatio:false,scales:{y:{beginAtZero:true}}}});
}

function renderReport() {
  document.getElementById("reportBody").innerHTML = state.rooms.map(room => {
    const metrics = roomMetrics(room);
    return `<tr><td>${escapeHtml(room.name)}</td><td>${metrics.consumption.toFixed(2)}</td><td>${metrics.wasted.toFixed(2)}</td><td>${metrics.savings.toFixed(2)}</td><td>${(metrics.savings * 0.71).toFixed(2)}</td><td>—</td></tr>`;
  }).join("") || `<tr><td colspan="6" class="empty">No room data available.</td></tr>`;
}

function exportCSV() {
  const rows = [["Room","Consumption kWh","Wasted kWh","Savings kWh","CO2e avoided kg","Cost savings"]];
  state.rooms.forEach(room => {
    const metrics = roomMetrics(room);
    rows.push([room.name,metrics.consumption.toFixed(2),metrics.wasted.toFixed(2),metrics.savings.toFixed(2),(metrics.savings*.71).toFixed(2),""]);
  });
  const csv = rows.map(row => row.map(value => `"${String(value).replace(/"/g,'""')}"`).join(",")).join("\n");
  const url = URL.createObjectURL(new Blob([csv], { type:"text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "ecovision-summary.csv";
  link.click();
  URL.revokeObjectURL(url);
  toast("CSV report exported.");
}

function generateTemperature(roomId, scenario) {
  const room = roomById(roomId);
  if (!room) return toast("Select a room.");
  const scenarios = { coolMorning:[21,24], normal:[24,29], hotAfternoon:[30,36], acCooling:[20,24] };
  const [min,max] = scenarios[scenario] || scenarios.normal;
  let value = min + Math.random() * (max-min);
  if (scenario === "acCooling" && !room.acOn) value += 3;
  return Math.round(value * 10) / 10;
}

function run24hSimulation() {
  const roomId = document.getElementById("simRoom").value;
  const room = roomById(roomId);
  if (!room) return toast("Select a room.");
  for (let hour = 0; hour < 24; hour++) {
    const scenario = hour < 7 ? "coolMorning" : hour < 17 ? "normal" : "hotAfternoon";
    const value = generateTemperature(roomId, scenario);
    state.temperatureHistory.unshift({ roomId, roomName:room.name, value, source:"Simulated", time:new Date(new Date(state.simulatedTime).getTime()+hour*3600000).toISOString() });
  }
  state.temperatureHistory = state.temperatureHistory.slice(0,500);
  addNotification(`24-hour temperature simulation completed for ${room.name}`);
  saveState();
  renderAll();
  toast("24-hour simulation completed.");
}

function simulateOccupancy() {
  const roomId = document.getElementById("simOccRoom").value;
  const room = roomById(roomId);
  if (!room) return toast("Select a room.");
  const event = document.getElementById("simOccEvent").value;
  const entering = event === "enter" || (event === "random" && (room.occupantCount === 0 || Math.random() > .45));
  setOccupantCount(roomId, Math.max(0, room.occupantCount + (entering ? 1 : -1)), "Simulated");
}

function setCameraStatus(message, live = false) {
  const status = document.getElementById("cameraStatus");
  status.textContent = message;
  status.classList.toggle("live", live);
}

function renderCameraState() {
  const isBusy = cameraStarting || cameraActive;
  document.getElementById("cameraRoom").disabled = isBusy;
  document.getElementById("btnStartCamera").disabled = isBusy;
  document.getElementById("btnStopCamera").disabled = !isBusy;
  document.getElementById("occupancyVideo").classList.toggle("live", Boolean(cameraStream));
}

const scriptPromises = new Map();

function loadScriptOnce(key, src, globalName) {
  if (window[globalName]) return Promise.resolve();
  if (scriptPromises.has(key)) return scriptPromises.get(key);
  const promise = new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.onload = () => window[globalName] ? resolve() : reject(new Error(`${globalName} did not initialize`));
    script.onerror = () => {
      scriptPromises.delete(key);
      script.remove();
      reject(new Error(`Could not load ${globalName} from its CDN`));
    };
    document.head.appendChild(script);
  });
  scriptPromises.set(key, promise);
  return promise;
}

async function loadPersonDetectionModel() {
  if (!detectionModelPromise) {
    detectionModelPromise = (async () => {
      await loadScriptOnce("tensorflow", "https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js", "tf");
      await loadScriptOnce("coco-ssd", "https://cdn.jsdelivr.net/npm/@tensorflow-models/coco-ssd@2.2.3/dist/coco-ssd.min.js", "cocoSsd");
      await window.tf.ready();
      return window.cocoSsd.load({ base: "mobilenet_v2" });
    })().catch(error => {
      detectionModelPromise = null;
      throw error;
    });
  }
  return detectionModelPromise;
}

function stopCameraMonitoring() {
  cameraSession += 1;
  cameraStarting = false;
  cameraActive = false;
  if (cameraStream) cameraStream.getTracks().forEach(track => track.stop());
  cameraStream = null;
  const video = document.getElementById("occupancyVideo");
  video.pause();
  video.srcObject = null;
  setCameraStatus("Camera stopped");
  renderCameraState();
}

async function startCameraMonitoring() {
  if (!navigator.mediaDevices?.getUserMedia) {
    toast("Camera access requires a supported browser and HTTPS or localhost.");
    return;
  }
  const roomId = document.getElementById("cameraRoom").value;
  if (!roomById(roomId)) {
    toast("Add or select a room before starting camera monitoring.");
    return;
  }
  stopCameraMonitoring();
  const session = ++cameraSession;
  cameraStarting = true;
  setCameraStatus("Requesting camera permission…");
  renderCameraState();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
    if (session !== cameraSession) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    cameraStream = stream;
    const video = document.getElementById("occupancyVideo");
    video.srcObject = stream;
    await video.play();
    renderCameraState();
    setCameraStatus("Loading person detection model…");
    const model = await loadPersonDetectionModel();
    if (session !== cameraSession) return;
    cameraStarting = false;
    cameraActive = true;
    setCameraStatus("Live · detecting people", true);
    renderCameraState();

    let candidateCount = null;
    let stableFrames = 0;
    while (session === cameraSession) {
      const predictions = await model.detect(video);
      if (session !== cameraSession) break;
      const detectedCount = predictions.filter(item => item.class === "person" && item.score >= 0.55).length;
      if (detectedCount === candidateCount) {
        stableFrames += 1;
      } else {
        candidateCount = detectedCount;
        stableFrames = 1;
      }
      if (stableFrames >= 3) setOccupantCount(roomId, detectedCount, "Camera (live)");
      await new Promise(resolve => setTimeout(resolve, 600));
    }
  } catch (error) {
    if (stream) stream.getTracks().forEach(track => track.stop());
    if (session === cameraSession) {
      cameraStream = null;
      cameraStarting = false;
      cameraActive = false;
      const video = document.getElementById("occupancyVideo");
      video.srcObject = null;
      setCameraStatus("Camera stopped");
      renderCameraState();
      const detail = error.name === "NotAllowedError"
        ? "Camera permission was denied."
        : error.name === "NotFoundError"
          ? "No camera was found."
          : `Camera monitoring failed: ${error.message}`;
      toast(detail);
    }
  }
}

function toggleAutomaticOccupancySimulation() {
  if (occupancySimulationTimer) {
    clearInterval(occupancySimulationTimer);
    occupancySimulationTimer = null;
    simulationRoomId = null;
    document.getElementById("btnAutoOcc").textContent = "Start Automatic Simulation";
    toast("Automatic occupancy simulation stopped.");
    return;
  }
  simulationRoomId = document.getElementById("autoOccRoom").value;
  if (!roomById(simulationRoomId)) return toast("Select a room to simulate.");
  document.getElementById("btnAutoOcc").textContent = "Stop Automatic Simulation";
  occupancySimulationTimer = setInterval(() => {
    const room = roomById(simulationRoomId);
    if (!room) return toggleAutomaticOccupancySimulation();
    const entering = room.occupantCount === 0 || Math.random() > 0.45;
    setOccupantCount(room.id, Math.max(0, room.occupantCount + (entering ? 1 : -1)), "Auto-simulated");
  }, 3000);
  toast("Automatic occupancy simulation started.");
}

function advanceSimulation() {
  const minutes = Number(document.getElementById("tickMin").value) || state.tickMinutes;
  state.tickMinutes = minutes;
  advanceTime(minutes);
  state.rooms.forEach(room => {
    if (room.acAvailable) {
      const delta = (Math.random()-.5)*.8 + (room.acOn ? -.25 : .15);
      room.temperature = Math.max(-10, Math.min(60, room.temperature + delta));
    }
  });
  if (Math.random() > .7) {
    const room = state.rooms[Math.floor(Math.random()*state.rooms.length)];
    if (room) {
      const entering = room.occupantCount === 0 || Math.random() > .55;
      setOccupantCount(room.id, Math.max(0, room.occupantCount + (entering ? 1 : -1)), "Auto-simulated");
    }
  }
  checkWastage();
  saveState();
  renderAll();
  toast(`Simulation advanced by ${minutes} minutes.`);
}

function loadDemoData() {
  state.rooms = [
    {id:uid(),name:"Lab 201",type:"Laboratory",acAvailable:true,temperature:28.4,occupancy:"unoccupied",occupantCount:0,power:1.8,hours:8,acOn:true,vacantSince:state.simulatedTime},
    {id:uid(),name:"Classroom A",type:"Classroom",acAvailable:true,temperature:26.1,occupancy:"occupied",occupantCount:24,power:1.5,hours:7,acOn:true,vacantSince:null},
    {id:uid(),name:"Library",type:"Library",acAvailable:true,temperature:24.8,occupancy:"occupied",occupantCount:8,power:2.2,hours:10,acOn:true,vacantSince:null},
    {id:uid(),name:"Staff Room",type:"Office",acAvailable:true,temperature:29.2,occupancy:"unoccupied",occupantCount:0,power:1.2,hours:6,acOn:false,vacantSince:null},
    {id:uid(),name:"Server Corner",type:"Laboratory",acAvailable:false,temperature:31.0,occupancy:"occupied",occupantCount:1,power:0,hours:0,acOn:false,vacantSince:null},
    {id:uid(),name:"Conference Hall",type:"Conference Room",acAvailable:true,temperature:27.5,occupancy:"unoccupied",occupantCount:0,power:3,hours:5,acOn:true,vacantSince:state.simulatedTime}
  ];
  state.temperatureHistory = state.rooms.slice(0,4).map((room,index)=>({roomId:room.id,roomName:room.name,value:room.temperature,source:index%2?"User-entered":"Simulated",time:state.simulatedTime}));
  state.occupancyHistory = [];
  state.acHistory = [];
  state.wastageHistory = [];
  state.notifications = [];
  addNotification("Demo data loaded");
  saveState();
  checkWastage();
  renderAll();
  toast("Demo data loaded.");
}

function resetData() {
  if (!confirm("Reset all EcoVision data in this browser?")) return;
  stopCameraMonitoring();
  if (occupancySimulationTimer) {
    clearInterval(occupancySimulationTimer);
    occupancySimulationTimer = null;
    document.getElementById("btnAutoOcc").textContent = "Start Automatic Simulation";
  }
  state = defaultState();
  localStorage.removeItem(STORAGE_KEY);
  saveState();
  renderAll();
  toast("All data reset.");
}

function setupEvents() {
  document.getElementById("btnAddRoom").addEventListener("click",()=>openRoomModal());
  document.getElementById("rCancel").addEventListener("click",closeRoomModal);
  document.getElementById("rSave").addEventListener("click",saveRoom);
  document.getElementById("roomModal").addEventListener("click",event=>{if(event.target.id==="roomModal")closeRoomModal();});
  document.getElementById("btnManualTemp").addEventListener("click",()=>recordTemperature(document.getElementById("tempRoom").value,Number(document.getElementById("tempValue").value),"User-entered"));
  document.getElementById("btnSimOne").addEventListener("click",()=>{const roomId=document.getElementById("simRoom").value;const value=generateTemperature(roomId,document.getElementById("simScenario").value);recordTemperature(roomId,value,"Simulated");});
  document.getElementById("btnSimRun").addEventListener("click",run24hSimulation);
  document.getElementById("btnClearTemp").addEventListener("click",()=>{state.temperatureHistory=[];saveState();renderAll();toast("Temperature history cleared.");});
  document.getElementById("btnSetOcc").addEventListener("click",()=>setOccupancy(document.getElementById("occRoom").value,document.getElementById("occStatus").value,"User-entered"));
  document.getElementById("btnSimOcc").addEventListener("click",simulateOccupancy);
  document.getElementById("btnAutoOcc").addEventListener("click",toggleAutomaticOccupancySimulation);
  document.getElementById("btnStartCamera").addEventListener("click",startCameraMonitoring);
  document.getElementById("btnStopCamera").addEventListener("click",stopCameraMonitoring);
  document.getElementById("btnSaveVacancy").addEventListener("click",()=>{const value=Number(document.getElementById("vacancyMin").value);if(value<1||value>240)return toast("Enter 1–240 minutes.");state.vacancyMinutes=value;saveState();checkWastage();renderAll();toast("Vacancy threshold saved.");});
  document.getElementById("btnCalc").addEventListener("click",calculateEnergy);
  document.getElementById("btnUseRoom").addEventListener("click",()=>loadCalcRoom(true));
  document.getElementById("trendMode").addEventListener("change",renderAnalytics);
  document.getElementById("btnExport").addEventListener("click",exportCSV);
  document.getElementById("btnTick").addEventListener("click",advanceSimulation);
  document.getElementById("btnAutoSim").addEventListener("click",()=>{
    if(autoTimer){clearInterval(autoTimer);autoTimer=null;document.getElementById("btnAutoSim").textContent="Start Auto-Simulation";toast("Auto-simulation stopped.");return;}
    autoTimer=setInterval(advanceSimulation,3000);
    document.getElementById("btnAutoSim").textContent="Stop Auto-Simulation";
    toast("Auto-simulation started.");
  });
  document.getElementById("btnLoadDemo").addEventListener("click",loadDemoData);
  document.getElementById("btnReset").addEventListener("click",resetData);
}

function renderAll() {
  refreshRoomSelects();
  document.getElementById("vacancyMin").value = state.vacancyMinutes;
  document.getElementById("tickMin").value = state.tickMinutes;
  checkWastage();
  renderRooms();
  renderAC();
  renderWastage();
  renderHistory();
  renderDashboard();
  renderTemperatureChart();
  renderEnergy();
  renderAnalytics();
  renderReport();
}

document.addEventListener("DOMContentLoaded",()=>{
  setupNavigation();
  setupEvents();
  renderAll();
});

window.addEventListener("beforeunload", stopCameraMonitoring);
