const rateInput = document.getElementById("rate");
const failureInput = document.getElementById("failure");
const scaleInput = document.getElementById("scale");
const policySelect = document.getElementById("policy");
const pauseBtn = document.getElementById("pause");
const chaosBtn = document.getElementById("chaos");
const resetBtn = document.getElementById("reset");
const metricsEl = document.getElementById("metrics");
const regionTable = document.getElementById("regionTable");

const mapCanvas = document.getElementById("map");
const mapCtx = mapCanvas.getContext("2d");
const timelineCanvas = document.getElementById("timeline");
const timelineCtx = timelineCanvas.getContext("2d");

const regionsTemplate = [
  { id: "us-west", x: 0.13, y: 0.45, baseLatency: 24 },
  { id: "us-east", x: 0.29, y: 0.38, baseLatency: 19 },
  { id: "eu-central", x: 0.52, y: 0.33, baseLatency: 27 },
  { id: "me-south", x: 0.60, y: 0.52, baseLatency: 42 },
  { id: "ap-south", x: 0.74, y: 0.58, baseLatency: 55 },
  { id: "ap-east", x: 0.82, y: 0.41, baseLatency: 48 }
];

let running = true;
let tick = 0;
let chaos = 0;
let regions = [];
let history = [];

let totalRequests = 0;
let totalDropped = 0;
let totalFailed = 0;
let latencySum = 0;
let latencyCount = 0;

function updateLabels() {
  document.getElementById("rateValue").textContent = `${rateInput.value} rps`;
  document.getElementById("failureValue").textContent = Number(failureInput.value).toFixed(3);
  document.getElementById("scaleValue").textContent = Number(scaleInput.value).toFixed(2);
}

function resize(canvas, ctx) {
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.floor(rect.width * dpr);
  canvas.height = Math.floor(rect.height * dpr);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function resetState() {
  regions = regionsTemplate.map((r) => ({
    ...r,
    capacity: 160 + Math.random() * 180,
    instances: 2 + Math.floor(Math.random() * 3),
    load: 0,
    health: 1,
    inflight: 0,
    handled: 0,
    failed: 0,
    dropped: 0,
    autoscaled: 0
  }));

  tick = 0;
  chaos = 0;
  history = [];
  totalRequests = 0;
  totalDropped = 0;
  totalFailed = 0;
  latencySum = 0;
  latencyCount = 0;
}

function policyScore(region) {
  const loadRatio = region.inflight / Math.max(1, region.capacity * region.instances);
  const healthPenalty = (1 - region.health) * 200;

  if (policySelect.value === "latency") {
    return region.baseLatency + Math.random() * 4;
  }

  if (policySelect.value === "resilient") {
    return region.baseLatency * 0.8 + loadRatio * 35 + healthPenalty * 0.9;
  }

  return region.baseLatency + loadRatio * 42 + healthPenalty * 0.4;
}

function chooseRegion() {
  let best = regions[0];
  let bestScore = Infinity;
  regions.forEach((region) => {
    const s = policyScore(region);
    if (s < bestScore) {
      best = region;
      bestScore = s;
    }
  });
  return best;
}

function autoscale(region) {
  const aggression = Number(scaleInput.value);
  const loadRatio = region.inflight / Math.max(1, region.capacity * region.instances);

  if (loadRatio > 0.86 && Math.random() < 0.24 + aggression * 0.52) {
    region.instances += 1;
    region.autoscaled += 1;
  }

  if (loadRatio < 0.24 && region.instances > 1 && Math.random() < 0.1 + aggression * 0.2) {
    region.instances -= 1;
  }
}

function tickSim(dt) {
  tick += dt;
  const req = Number(rateInput.value) * dt;
  const requests = Math.max(1, Math.floor(req));

  const baseFailure = Number(failureInput.value) + chaos * 0.035;
  chaos *= 0.985;

  regions.forEach((r) => {
    r.inflight *= 0.88;
    r.load = r.inflight / Math.max(1, r.capacity * r.instances);

    if (Math.random() < baseFailure * 0.1) {
      r.health = Math.max(0.3, r.health - 0.07 - Math.random() * 0.06);
    } else {
      r.health = Math.min(1, r.health + 0.02);
    }

    autoscale(r);
  });

  let frameDropped = 0;
  let frameFailed = 0;
  let frameLatency = [];

  for (let i = 0; i < requests; i += 1) {
    totalRequests += 1;
    const region = chooseRegion();

    const maxCapacity = region.capacity * region.instances;
    const projected = region.inflight + 1;

    if (projected > maxCapacity * 1.2) {
      region.dropped += 1;
      totalDropped += 1;
      frameDropped += 1;
      continue;
    }

    region.inflight += 1;

    const failChance = baseFailure + (1 - region.health) * 0.18 + Math.max(0, region.load - 0.9) * 0.3;
    const failed = Math.random() < failChance;

    if (failed) {
      region.failed += 1;
      totalFailed += 1;
      frameFailed += 1;
    } else {
      region.handled += 1;
      const lat = region.baseLatency * (1 + region.load * 1.2 + (1 - region.health) * 0.6) + Math.random() * 7;
      latencySum += lat;
      latencyCount += 1;
      frameLatency.push(lat);
    }
  }

  frameLatency.sort((a, b) => a - b);
  const p95 = frameLatency.length ? frameLatency[Math.floor(frameLatency.length * 0.95)] : 0;
  const success = requests - frameDropped - frameFailed;
  history.push({
    successRate: (success / requests) * 100,
    p95,
    dropped: frameDropped,
    failed: frameFailed
  });

  if (history.length > 260) history.shift();
}

function drawMap() {
  resize(mapCanvas, mapCtx);
  const w = mapCanvas.clientWidth;
  const h = mapCanvas.clientHeight;

  mapCtx.fillStyle = "#09121b";
  mapCtx.fillRect(0, 0, w, h);

  mapCtx.fillStyle = "#1b2e43";
  mapCtx.beginPath();
  mapCtx.ellipse(w * 0.16, h * 0.45, 120, 70, -0.2, 0, Math.PI * 2);
  mapCtx.fill();
  mapCtx.beginPath();
  mapCtx.ellipse(w * 0.50, h * 0.40, 165, 90, 0.03, 0, Math.PI * 2);
  mapCtx.fill();
  mapCtx.beginPath();
  mapCtx.ellipse(w * 0.78, h * 0.52, 130, 80, 0.1, 0, Math.PI * 2);
  mapCtx.fill();

  regions.forEach((r) => {
    const x = r.x * w;
    const y = r.y * h;
    const load = r.load;
    const color = load > 0.9 ? "#ff7b7b" : load > 0.65 ? "#ffd37a" : "#84f0c6";

    mapCtx.fillStyle = color;
    mapCtx.beginPath();
    mapCtx.arc(x, y, 8 + r.instances * 1.2, 0, Math.PI * 2);
    mapCtx.fill();

    mapCtx.fillStyle = "#d5e5f8";
    mapCtx.font = "11px Sora, sans-serif";
    mapCtx.fillText(`${r.id}`, x + 10, y - 8);
    mapCtx.fillText(`i:${r.instances} h:${(r.health * 100).toFixed(0)}%`, x + 10, y + 6);
  });
}

function drawTimeline() {
  resize(timelineCanvas, timelineCtx);
  const w = timelineCanvas.clientWidth;
  const h = timelineCanvas.clientHeight;
  const pad = { t: 18, r: 20, b: 22, l: 42 };

  timelineCtx.fillStyle = "#09121b";
  timelineCtx.fillRect(0, 0, w, h);

  if (!history.length) return;

  function x(i) {
    return pad.l + (i / Math.max(1, history.length - 1)) * (w - pad.l - pad.r);
  }

  function ySuccess(v) {
    return h - pad.b - (v / 100) * (h - pad.t - pad.b);
  }

  function yLatency(v) {
    return h - pad.b - (v / 140) * (h - pad.t - pad.b);
  }

  timelineCtx.strokeStyle = "#213851";
  for (let i = 0; i <= 4; i += 1) {
    const yy = pad.t + (i / 4) * (h - pad.t - pad.b);
    timelineCtx.beginPath();
    timelineCtx.moveTo(pad.l, yy);
    timelineCtx.lineTo(w - pad.r, yy);
    timelineCtx.stroke();
  }

  timelineCtx.beginPath();
  history.forEach((row, i) => {
    const xx = x(i);
    const yy = ySuccess(row.successRate);
    if (i === 0) timelineCtx.moveTo(xx, yy);
    else timelineCtx.lineTo(xx, yy);
  });
  timelineCtx.strokeStyle = "#84f0c6";
  timelineCtx.lineWidth = 2;
  timelineCtx.stroke();

  timelineCtx.beginPath();
  history.forEach((row, i) => {
    const xx = x(i);
    const yy = yLatency(row.p95);
    if (i === 0) timelineCtx.moveTo(xx, yy);
    else timelineCtx.lineTo(xx, yy);
  });
  timelineCtx.strokeStyle = "#ffb17a";
  timelineCtx.lineWidth = 1.7;
  timelineCtx.stroke();

  timelineCtx.fillStyle = "#d6e5f8";
  timelineCtx.font = "11px Sora, sans-serif";
  timelineCtx.fillText("Success % (green) / p95 latency ms (orange)", 8, 13);
}

function renderTable() {
  let html = "<thead><tr><th>Region</th><th>Instances</th><th>Load</th><th>Health</th><th>Handled</th><th>Failed</th><th>Dropped</th></tr></thead><tbody>";
  regions.forEach((r) => {
    html += `<tr><td>${r.id}</td><td>${r.instances}</td><td>${(r.load * 100).toFixed(1)}%</td><td>${(r.health * 100).toFixed(1)}%</td><td>${r.handled}</td><td>${r.failed}</td><td>${r.dropped}</td></tr>`;
  });
  html += "</tbody>";
  regionTable.innerHTML = html;
}

function updateMetrics() {
  const successRate = totalRequests ? ((totalRequests - totalDropped - totalFailed) / totalRequests) * 100 : 0;
  const avgLatency = latencyCount ? latencySum / latencyCount : 0;

  metricsEl.innerHTML = [
    `<strong>Total Requests:</strong> ${totalRequests}`,
    `<strong>Success Rate:</strong> ${successRate.toFixed(2)}%`,
    `<strong>Avg Latency:</strong> ${avgLatency.toFixed(2)} ms`,
    `<strong>Dropped:</strong> ${totalDropped} | <strong>Failed:</strong> ${totalFailed}`,
    `<strong>Chaos Intensity:</strong> ${chaos.toFixed(2)}`
  ].join("<br>");
}

let last = performance.now();
function frame(ts) {
  const dt = Math.min(0.05, (ts - last) / 1000);
  last = ts;

  if (running) tickSim(dt);

  drawMap();
  drawTimeline();
  renderTable();
  updateMetrics();

  requestAnimationFrame(frame);
}

[rateInput, failureInput, scaleInput].forEach((el) => {
  el.addEventListener("input", updateLabels);
});

pauseBtn.addEventListener("click", () => {
  running = !running;
  pauseBtn.textContent = running ? "Pause" : "Resume";
});

chaosBtn.addEventListener("click", () => {
  chaos += 1.4;
});

resetBtn.addEventListener("click", resetState);
window.addEventListener("resize", () => {
  drawMap();
  drawTimeline();
});

updateLabels();
resetState();
requestAnimationFrame((ts) => {
  last = ts;
  requestAnimationFrame(frame);
});
