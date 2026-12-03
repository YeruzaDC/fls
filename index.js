(function(u,a,R,i,n,y,p){"use strict";
const React=a.React,ReactNative=a.ReactNative,FluxDispatcher=a.FluxDispatcher;
const findByProps=R.findByProps,findByName=R.findByName;
const patcher=n.patcher,logger=n.logger,storage=i.storage,vendetta=n;
const Forms=y.Forms,useProxy=p.useProxy;
// Quests Helper v2 - port of a Discord console Quests script, with a UI and retries.
// Ported tasks: WATCH_VIDEO, WATCH_VIDEO_ON_MOBILE, PLAY_ACTIVITY (API calls only).
// Shown but not runnable: PLAY_ON_DESKTOP, STREAM_ON_DESKTOP (need the desktop app).
// UNVERIFIED: module lookups via findByProps, and vendetta.ui.toasts.showToast.
if (storage.autoRun === undefined) storage.autoRun = false;
if (storage.parallel === undefined) storage.parallel = false;
if (!Array.isArray(storage.log)) storage.log = [];
storage.status = "Listo.";

const SUPPORTED = ["WATCH_VIDEO", "WATCH_VIDEO_ON_MOBILE", "PLAY_ACTIVITY"];
const DESKTOP = ["PLAY_ON_DESKTOP", "STREAM_ON_DESKTOP"];
const TASK_LABEL = {
  WATCH_VIDEO: "Video", WATCH_VIDEO_ON_MOBILE: "Video movil", PLAY_ACTIVITY: "Actividad",
  PLAY_ON_DESKTOP: "Jugar (PC)", STREAM_ON_DESKTOP: "Transmitir (PC)"
};
const STATE_LABEL = {
  pending: "Pendiente", running: "En curso", done: "Lista", error: "Error",
  stopped: "Detenida", pc: "Solo PC", notenrolled: "Sin aceptar"
};

let gen = 0;            // incrementing it stops every running job
let items = [];         // quest snapshot shown in the UI
let active = {};        // quest ids currently running
let listed = false;
let autoTimer = null;

function tick() { try { storage.tick = Date.now(); } catch (e) {} }
function say(msg) { try { storage.status = String(msg); } catch (e) {} tick(); }
function addLog(msg) {
  try {
    const d = new Date();
    const t = ("0" + d.getHours()).slice(-2) + ":" + ("0" + d.getMinutes()).slice(-2);
    storage.log = storage.log.concat([t + " " + msg]).slice(-40);
    logger.log("[Quests] " + msg);
  } catch (e) {}
  say(msg);
}
function toast(msg) {
  try { const t = vendetta.ui && vendetta.ui.toasts; if (t && t.showToast) t.showToast(msg); } catch (e) {}
}
function stopped(g) { return g !== gen; }
function wait(ms, g) {
  return new Promise(function (resolve) {
    let left = ms;
    (function step() {
      if (stopped(g) || left <= 0) return resolve();
      const s = Math.min(500, left); left -= s; setTimeout(step, s);
    })();
  });
}

function getModules() {
  const QuestsStore = findByProps("getQuest");
  const ChannelStore = findByProps("getSortedPrivateChannels");
  const GuildChannelStore = findByProps("getSFWDefaultChannel");
  const api = findByProps("getAPIBaseURL", "get", "post") || findByProps("get", "post", "patch");
  if (!QuestsStore || !QuestsStore.quests) throw new Error("No encontre QuestsStore");
  if (!api) throw new Error("No encontre el cliente de API");
  return { QuestsStore: QuestsStore, ChannelStore: ChannelStore, GuildChannelStore: GuildChannelStore, api: api };
}

// POST with retries: waits on 429, retries network/5xx errors, gives up on other 4xx.
async function post(m, req, g) {
  let delay = 2000;
  for (let t = 0; t < 4; t++) {
    if (stopped(g)) throw new Error("detenido");
    try { return await m.api.post(req); }
    catch (e) {
      const status = e && (e.status || (e.response && e.response.status));
      const ra = e && e.body && e.body.retry_after;
      if (t === 3 || (status >= 400 && status < 500 && status !== 429)) throw e;
      addLog(status === 429 ? "Limite de peticiones, reintentando..." : "Fallo de red, reintentando...");
      await wait(status === 429 && ra ? ra * 1000 + 500 : delay, g);
      delay *= 2;
    }
  }
}

function refreshList() {
  const m = getModules();
  const next = [];
  m.QuestsStore.quests.forEach(function (q) {
    try {
      const us = q.userStatus;
      if (us && us.completedAt) return;
      if (new Date(q.config.expiresAt).getTime() <= Date.now()) return;
      const cfg = q.config.taskConfig || q.config.taskConfigV2;
      const task = SUPPORTED.concat(DESKTOP).find(function (t) { return cfg.tasks[t] != null; });
      if (!task) return;
      const prev = items.find(function (x) { return x.id === q.id; });
      if (prev && active[q.id]) { next.push(prev); return; }
      const needed = cfg.tasks[task].target;
      const done = (us && us.progress && us.progress[task] && us.progress[task].value) || 0;
      let state = "pending";
      if (DESKTOP.indexOf(task) >= 0) state = "pc";
      else if (!us || !us.enrolledAt) state = "notenrolled";
      else if (prev && (prev.state === "error" || prev.state === "stopped")) state = prev.state;
      next.push({ id: q.id, name: q.config.messages.questName, task: task, needed: needed,
        done: Math.min(done, needed), state: state, quest: q, taskData: cfg.tasks[task] });
    } catch (e) {}
  });
  items = next; listed = true; tick();
  return m;
}

async function doVideo(m, item, g) {
  const speed = 7, needed = item.needed;
  let done = item.done, completed = false;
  while (!stopped(g)) {
    await wait(Math.min(speed, needed - done) * 1000, g);
    if (stopped(g)) break;
    const ts = done + speed;
    const res = await post(m, { url: "/quests/" + item.id + "/video-progress",
      body: { timestamp: Math.min(needed, ts + Math.random()) } }, g);
    completed = !!(res && res.body && res.body.completed_at != null);
    done = Math.min(needed, ts); item.done = done; tick();
    if (ts >= needed) break;
  }
  if (!stopped(g) && !completed) {
    await post(m, { url: "/quests/" + item.id + "/video-progress", body: { timestamp: needed } }, g);
  }
}

function findChannelId(m) {
  const pc = m.ChannelStore && m.ChannelStore.getSortedPrivateChannels();
  if (pc && pc[0]) return pc[0].id;
  try {
    const guilds = m.GuildChannelStore.getAllGuilds();
    const gx = Object.values(guilds).find(function (x) { return x != null && x.VOCAL && x.VOCAL.length > 0; });
    if (gx) return gx.VOCAL[0].channel.id;
  } catch (e) {}
  return null;
}

async function doActivity(m, item, g) {
  const chId = findChannelId(m);
  if (!chId) throw new Error("No encontre ningun canal para el heartbeat");
  const streamKey = "call:" + chId + ":1";
  while (!stopped(g)) {
    const res = await post(m, { url: "/quests/" + item.id + "/heartbeat",
      body: { stream_key: streamKey, terminal: false } }, g);
    const progress = res.body.progress.PLAY_ACTIVITY.value;
    item.done = Math.min(progress, item.needed); tick();
    if (progress >= item.needed) {
      await post(m, { url: "/quests/" + item.id + "/heartbeat", body: { stream_key: streamKey, terminal: true } }, g);
      return;
    }
    await wait(20000, g);
  }
  try { await m.api.post({ url: "/quests/" + item.id + "/heartbeat", body: { stream_key: streamKey, terminal: true } }); } catch (e) {}
}

async function runQuest(m, item) {
  if (active[item.id] || item.state === "pc" || item.state === "notenrolled") return;
  const g = gen;
  active[item.id] = true; item.state = "running"; item.err = null; tick();
  addLog("Iniciando: " + item.name);
  try {
    if (item.task === "PLAY_ACTIVITY") await doActivity(m, item, g); else await doVideo(m, item, g);
    if (stopped(g)) { item.state = "stopped"; addLog("Detenida: " + item.name); }
    else { item.state = "done"; item.done = item.needed; addLog("Completada: " + item.name); toast("Mision completada: " + item.name); }
  } catch (e) {
    if (stopped(g)) { item.state = "stopped"; }
    else { item.state = "error"; item.err = e && e.message ? e.message : String(e); addLog("Error en " + item.name + ": " + item.err); }
  } finally { delete active[item.id]; tick(); }
}

async function runAll() {
  try {
    const m = refreshList();
    const todo = items.filter(function (x) { return !active[x.id] && (x.state === "pending" || x.state === "error" || x.state === "stopped"); });
    if (!todo.length) return addLog("No hay misiones de video/actividad por completar.");
    addLog("Ejecutando " + todo.length + " mision(es)" + (storage.parallel ? " en paralelo" : "") + ".");
    if (storage.parallel) {
      const g = gen;
      await Promise.all(todo.map(function (it, i) {
        return wait(i * 1500, g).then(function () { return stopped(g) ? null : runQuest(m, it); });
      }));
    } else {
      const g = gen;
      for (const it of todo) { if (stopped(g)) break; await runQuest(m, it); }
    }
    if (!Object.keys(active).length) say("Terminado.");
  } catch (e) { addLog("Error: " + (e && e.message ? e.message : e)); }
}

function stopAll() { gen++; say("Detenido."); }

function bar(p) { const n = 10, f = Math.max(0, Math.min(n, Math.round(p * n))); return "▰".repeat(f) + "▱".repeat(n - f); }

function Settings() {
  useProxy(storage);
  if (!listed) { try { refreshList(); } catch (e) { storage.status = "Error: " + e.message; } }
  const h = React.createElement;
  const { FormSection, FormRow, FormSwitchRow, FormText } = Forms;
  const pad = { style: { marginLeft: 16, marginTop: 8, marginRight: 16 } };
  const busy = Object.keys(active).length > 0;

  const list = items.length ? items.map(function (it) {
    const pct = it.needed ? it.done / it.needed : 0;
    const sub = TASK_LABEL[it.task] + " · " + bar(pct) + " " + Math.round(pct * 100) + "% · " +
      Math.floor(it.done) + "/" + it.needed + "s" + (it.err ? " · " + it.err : "");
    const runnable = !busy && (it.state === "pending" || it.state === "error" || it.state === "stopped");
    return h(FormRow, { key: it.id, label: it.name, subLabel: sub,
      trailing: h(FormText, null, STATE_LABEL[it.state] || it.state),
      onPress: runnable ? function () { try { runQuest(refreshList(), it); } catch (e) { addLog("Error: " + e.message); } } : undefined });
  }) : [h(FormText, Object.assign({ key: "empty" }, pad), "No hay misiones. Acepta una en Discord y pulsa Actualizar lista.")];

  const logLines = storage.log.slice(-12).reverse().join("\n") || "(vacio)";
  return h(ReactNative.ScrollView, { style: { paddingBottom: 24 } },
    h(FormSection, { title: "Acciones" },
      h(FormRow, { label: "Completar todas", subLabel: "Video y actividad", onPress: runAll }),
      h(FormRow, { label: "Detener", onPress: stopAll }),
      h(FormRow, { label: "Actualizar lista", onPress: function () { try { refreshList(); say("Lista actualizada."); } catch (e) { say("Error: " + e.message); } } }),
      h(FormText, pad, storage.status)),
    h(FormSection, { title: "Misiones (toca una para ejecutarla)" }, list),
    h(FormSection, { title: "Opciones" },
      h(FormSwitchRow, { label: "Ejecutar al abrir Discord", value: !!storage.autoRun,
        onValueChange: function (v) { storage.autoRun = v; } }),
      h(FormSwitchRow, { label: "Varias a la vez (paralelo)", value: !!storage.parallel,
        onValueChange: function (v) { storage.parallel = v; } })),
    h(FormSection, { title: "Registro" },
      h(FormText, pad, logLines),
      h(FormRow, { label: "Limpiar registro", onPress: function () { storage.log = []; } })));
}

function onLoad() {
  gen++;
  if (storage.autoRun) { autoTimer = setTimeout(function () { runAll(); }, 4000); }
}
function onUnload() {
  gen++;
  if (autoTimer) { clearTimeout(autoTimer); autoTimer = null; }
  active = {}; items = []; listed = false;
}
var g={onLoad:typeof onLoad==="function"?onLoad:undefined,onUnload:typeof onUnload==="function"?onUnload:undefined,settings:typeof Settings==="function"?Settings:undefined};
return u.default=g,Object.defineProperty(u,"__esModule",{value:!0}),u
})({},vendetta.metro.common,vendetta.metro,vendetta.plugin,vendetta,vendetta.ui.components,vendetta.storage);