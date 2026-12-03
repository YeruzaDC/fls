(function(u,a,R,i,n,y,p){"use strict";
const React=a.React,ReactNative=a.ReactNative,FluxDispatcher=a.FluxDispatcher;
const findByProps=R.findByProps,findByName=R.findByName;
const patcher=n.patcher,logger=n.logger,storage=i.storage,vendetta=n;
const Forms=y.Forms,useProxy=p.useProxy;
// Port of a Discord console script that completes Quests (video / activity tasks).
// Ported: WATCH_VIDEO, WATCH_VIDEO_ON_MOBILE, PLAY_ACTIVITY (pure API calls).
// Dropped: PLAY_ON_DESKTOP, STREAM_ON_DESKTOP (need the desktop app's RunningGameStore/streaming spoof).
// UNVERIFIED: store/API lookups via findByProps (names may differ per client build).
if (storage.status === undefined) storage.status = "Listo. Pulsa 'Completar misiones'.";

const SUPPORTED = ["WATCH_VIDEO", "WATCH_VIDEO_ON_MOBILE", "PLAY_ACTIVITY"];
let cancelled = false;
let running = false;

function say(msg) {
  try { storage.status = String(msg); logger.log("[Quests] " + msg); } catch (e) {}
}
function sleep(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

function getModules() {
  const QuestsStore = findByProps("getQuest");
  const ChannelStore = findByProps("getSortedPrivateChannels");
  const api = findByProps("getAPIBaseURL", "get", "post") || findByProps("get", "post", "patch");
  if (!QuestsStore || !QuestsStore.quests) throw new Error("No encontre QuestsStore");
  if (!api) throw new Error("No encontre el cliente de API");
  return { QuestsStore: QuestsStore, ChannelStore: ChannelStore, api: api };
}

function pendingQuests(QuestsStore) {
  const out = [];
  QuestsStore.quests.forEach(function (x) {
    try {
      const us = x.userStatus;
      if (!us || !us.enrolledAt || us.completedAt) return;
      if (new Date(x.config.expiresAt).getTime() <= Date.now()) return;
      const tasks = (x.config.taskConfig || x.config.taskConfigV2).tasks;
      if (SUPPORTED.some(function (t) { return tasks[t] != null; })) out.push(x);
    } catch (e) {}
  });
  return out;
}

async function doVideo(m, quest, taskName, taskData, secondsDone) {
  const needed = taskData.target, speed = 7;
  const name = quest.config.messages.questName;
  let completed = false;
  say("Simulando video: " + name);
  while (!cancelled) {
    const remaining = Math.min(speed, needed - secondsDone);
    await sleep(remaining * 1000);
    const ts = secondsDone + speed;
    const res = await m.api.post({ url: "/quests/" + quest.id + "/video-progress",
      body: { timestamp: Math.min(needed, ts + Math.random()) } });
    completed = !!(res && res.body && res.body.completed_at != null);
    secondsDone = Math.min(needed, ts);
    say(name + ": " + Math.floor(secondsDone) + "/" + needed + "s");
    if (ts >= needed) break;
  }
  if (!cancelled && !completed) {
    await m.api.post({ url: "/quests/" + quest.id + "/video-progress", body: { timestamp: needed } });
  }
}

async function doActivity(m, quest, taskData) {
  const needed = taskData.target;
  const name = quest.config.messages.questName;
  const ch = m.ChannelStore && m.ChannelStore.getSortedPrivateChannels()[0];
  if (!ch) throw new Error("No hay canal privado para el heartbeat");
  const streamKey = "call:" + ch.id + ":1";
  while (!cancelled) {
    const res = await m.api.post({ url: "/quests/" + quest.id + "/heartbeat",
      body: { stream_key: streamKey, terminal: false } });
    const progress = res.body.progress.PLAY_ACTIVITY.value;
    say(name + ": " + progress + "/" + needed + "s");
    await sleep(20000);
    if (progress >= needed) {
      await m.api.post({ url: "/quests/" + quest.id + "/heartbeat",
        body: { stream_key: streamKey, terminal: true } });
      break;
    }
  }
}

async function runAll() {
  if (running) return say("Ya se esta ejecutando.");
  running = true; cancelled = false;
  try {
    const m = getModules();
    const quests = pendingQuests(m.QuestsStore);
    if (!quests.length) { say("No tienes misiones incompletas (de video/actividad)."); return; }
    for (const quest of quests) {
      if (cancelled) break;
      const cfg = quest.config.taskConfig || quest.config.taskConfigV2;
      const taskName = SUPPORTED.find(function (t) { return cfg.tasks[t] != null; });
      const taskData = cfg.tasks[taskName];
      const done = (quest.userStatus && quest.userStatus.progress && quest.userStatus.progress[taskName]
        && quest.userStatus.progress[taskName].value) || 0;
      if (taskName === "PLAY_ACTIVITY") await doActivity(m, quest, taskData);
      else await doVideo(m, quest, taskName, taskData, done);
      if (!cancelled) say("Mision completada: " + quest.config.messages.questName);
    }
    if (!cancelled) say("Terminado.");
  } catch (e) {
    say("Error: " + (e && e.message ? e.message : e));
  } finally { running = false; }
}

function Settings() {
  useProxy(storage);
  const h = React.createElement;
  const { FormSection, FormRow, FormText } = Forms;
  return h(ReactNative.ScrollView, { style: { paddingBottom: 24 } },
    h(FormSection, { title: "Misiones" },
      h(FormRow, { label: "Completar misiones", subLabel: "Video y actividad", onPress: runAll }),
      h(FormRow, { label: "Detener", onPress: function () { cancelled = true; say("Detenido."); } }),
      h(FormText, { style: { marginLeft: 16, marginTop: 8, marginRight: 16 } }, storage.status)));
}

function onLoad() { cancelled = false; }
function onUnload() { cancelled = true; }
var g={onLoad:typeof onLoad==="function"?onLoad:undefined,onUnload:typeof onUnload==="function"?onUnload:undefined,settings:typeof Settings==="function"?Settings:undefined};
return u.default=g,Object.defineProperty(u,"__esModule",{value:!0}),u
})({},vendetta.metro.common,vendetta.metro,vendetta.plugin,vendetta,vendetta.ui.components,vendetta.storage);