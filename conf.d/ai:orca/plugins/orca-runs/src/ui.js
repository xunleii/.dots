"use strict";
/* Interface commune aux trois vues du plugin (Inbox, Tasks, page complète), reprise de la maquette.
   Les données viennent du worker (src/worker.ts), au format de src/protocol.ts. */
const MODE = document.body.dataset.mode;          // inbox | tasks | page
let DATA = { runs:[], tasks:[], messages:[] };
const NOW0 = Date.now();
/* Normalise les deux formats de date (avec ou sans fuseau) en timestamp ms */
function parseTs(s){
  if(s == null) return null; if(typeof s === "number") return s;
  return Date.parse(/(Z|[+-]\d\d:?\d\d)$/.test(s) && s.includes("T") ? s : s.replace(" ", "T") + "Z");
}

/* =====================================================================
   État de l’interface
   ===================================================================== */
const S = {
  format: MODE === "page" ? "page" : "panel",
  scenario:"loading", panel: MODE === "tasks" ? "tasks" : "inbox", tf:null, mf:null, item:null, group:"state",           // tf : filtre d’état du panneau Tasks
  filter:"actifs", selRun:null, selTask:null, tab:"report", pf:null, pview:"graph", insp:false, // page
  open:{}, out:{}, reply:{}, replyOpen:null, flash:null, updatedAt:NOW0, refreshing:false
};
const ORDER = ["failed","blocked","dispatched","ready","pending","completed"];
const RANK = { failed:0, blocked:1, dispatched:2, ready:3, pending:4, completed:5 };
const ST_ONE = { failed:"Échec", blocked:"Bloquée", dispatched:"En cours", ready:"Prête", pending:"En attente", completed:"Terminée" };
const ST_PLUR = { failed:"En échec", blocked:"Bloquées", dispatched:"En cours", ready:"Prêtes", pending:"En attente", completed:"Terminées" };

/* =====================================================================
   Utilitaires
   ===================================================================== */
const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c]));
const ic = (n, cls = "") => `<svg class="ic ${cls}" aria-hidden="true"><use href="#${n}"/></svg>`;
const isOpen = (k, d) => (k in S.open ? S.open[k] : d);
function dur(ms){ const m = Math.floor(ms/60000); if(m < 1) return "< 1 min"; if(m < 60) return m + " min"; const h = Math.floor(m/60); if(h < 24) return h + " h " + String(m%60).padStart(2,"0"); return Math.floor(h/24) + " j"; }
function rel(ts){ const m = Math.floor((Date.now()-ts)/60000); if(m < 1) return "à l’instant"; if(m < 60) return "il y a " + m + " min"; const h = Math.floor(m/60); if(h < 24) return "il y a " + h + " h"; const d = Math.floor(h/24); return d === 1 ? "hier" : "il y a " + d + " j"; }
const timeDur = ts => `<time data-m="dur" data-ts="${ts}">${dur(Date.now() - ts)}</time>`;
function shortAgo(ts){ const m = Math.floor((Date.now() - ts) / 60000); if(m < 1) return "< 1m"; if(m < 60) return m + "m"; const h = Math.floor(m / 60); return h < 24 ? h + "h" : Math.floor(h / 24) + "j"; }
const timeShort = ts => `<time data-m="short" data-ts="${ts}">${shortAgo(ts)}</time>`;
const timeRel = ts => ts > 0 ? `<time data-m="rel" data-ts="${ts}">${rel(ts)}</time>` : "";
const clock = ts => new Date(ts).toLocaleTimeString("fr-FR", { hour:"2-digit", minute:"2-digit", second:"2-digit" });
const fmtDT = ts => ts ? new Date(ts).toLocaleString("fr-FR", { day:"numeric", month:"short", hour:"2-digit", minute:"2-digit" }) : "—";
function md(src){
  const inline = s => esc(s).replace(/`([^`]+)`/g, "<code>$1</code>").replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  let out = "", list = null, code = false, buf = [];
  const close = () => { if(list){ out += `</${list}>`; list = null; } };
  for(const l of String(src).split("\n")){
    if(l.startsWith("```")){ if(code){ out += "<pre><code>" + esc(buf.join("\n")) + "</code></pre>"; buf = []; code = false; } else { close(); code = true; } continue; }
    if(code){ buf.push(l); continue; }
    let m;
    if((m = l.match(/^#{1,4}\s+(.*)/))){ close(); out += `<h4>${inline(m[1])}</h4>`; }
    else if((m = l.match(/^\s*[-*]\s+(.*)/))){ if(list !== "ul"){ close(); out += "<ul>"; list = "ul"; } out += `<li>${inline(m[1])}</li>`; }
    else if((m = l.match(/^\s*\d+\.\s+(.*)/))){ if(list !== "ol"){ close(); out += "<ol>"; list = "ol"; } out += `<li>${inline(m[1])}</li>`; }
    else if(!l.trim()) close();
    else { close(); out += `<p>${inline(l)}</p>`; }
  }
  close(); if(code) out += "<pre><code>" + esc(buf.join("\n")) + "</code></pre>";
  return out;
}

/* =====================================================================
   Sélecteurs
   ===================================================================== */
const taskById = id => DATA.tasks.find(t => t.id === id);
const runById = id => DATA.runs.find(r => r.id === id);
const runOf = t => runById(t.run_id);
const lastW = t => t.workers[t.workers.length - 1];
const wsShort = w => w.workspace.split("/").pop();
const titleOf = r => r.objective;
const runTasks = r => DATA.tasks.filter(t => t.run_id === r.id);
const visibleRun = id => !!runById(id);
const allRuns = () => DATA.runs.filter(r => visibleRun(r.id));
const allMsgs = () => DATA.messages.filter(m => visibleRun(m.run_id) && !m.deleted);
/* Messages */
const isAsk = m => m.type === "question" || m.type === "decision_gate";
const isReply = m => m.thread_id !== m.id;
const threadReplies = m => DATA.messages.filter(x => x.thread_id === m.thread_id && x.id !== m.id);
const isSnoozed = m => !!m.snoozeUntil && m.snoozeUntil > Date.now();
const isPending = m => isAsk(m) && !m.closed && !threadReplies(m).length;       // question en attente = ni fermée, ni répondue dans son thread
const msgTask = m => (m.payload && m.payload.taskId) ? taskById(m.payload.taskId) : null;
const isTodo = m => !isSnoozed(m) && (isPending(m) || (m.type === "escalation" && !m.read && !m.closed));
const mts = m => parseTs(m.created_at);
function inboxGroups(unfiltered){
  const ms = allMsgs().filter(m => !isReply(m) && (unfiltered || !S.mf || m.type === S.mf));
  const todo = ms.filter(isTodo).sort((a,b) => mts(a)-mts(b));        // l’agent qui attend depuis le plus longtemps d’abord
  const rest = ms.filter(m => !todo.includes(m));
  return { todo, toread: rest.filter(m => !m.read).sort((a,b) => mts(b)-mts(a)), done: rest.filter(m => m.read).sort((a,b) => mts(b)-mts(a)) };
}
/* Tâches */
const sortedTasks = r => runTasks(r).map((t,i) => [t,i]).sort((a,b) => RANK[a[0].status]-RANK[b[0].status] || a[1]-b[1]).map(x => x[0]);
const panelTasks = () => DATA.tasks.filter(t => visibleRun(t.run_id) && !runOf(t).special);
function counts(ts){ const c = { failed:0, blocked:0, dispatched:0, ready:0, pending:0, completed:0, total:0 }; ts.forEach(t => { c[t.status]++; c.total++; }); return c; }
const pendingFor = t => allMsgs().find(m => isTodo(m) && m.payload && m.payload.taskId === t.id);
function runUpdated(r){
  const xs = [];
  runTasks(r).forEach(t => { xs.push(parseTs(t.created_at), parseTs(t.completed_at)); t.workers.forEach(w => xs.push(parseTs(w.dispatchedAt), parseTs(w.completedAt))); });
  DATA.messages.filter(m => m.run_id === r.id).forEach(m => xs.push(mts(m)));
  return Math.max(0, ...xs.filter(Boolean));   // 0 : aucune date connue (run vide)
}
const runTodo = r => DATA.messages.filter(m => m.run_id === r.id && !isReply(m) && isTodo(m)).length;
const runActive = r => !r.legacy && !r.special && (runTasks(r).some(t => t.status !== "completed") || runTodo(r) > 0);
const dTitles = t => t.deps.map(taskById).filter(Boolean);

/* =====================================================================
   Briques
   ===================================================================== */
function stIcon(t){
  const w = lastW(t), lab = ST_ONE[t.status];
  if(t.status === "dispatched") return (w && w.liveness === "alive")
    ? `<span class="st live" title="${lab}, worker actif"><i></i><span class="sr">${lab}, worker actif</span></span>`
    : `<span class="st c-warn" title="Worker non vérifiable">${ic("i-alert")}<span class="sr">Worker non vérifiable</span></span>`;
  const m = { completed:["i-check-c","c-ok"], failed:["i-x-c","c-ko"], blocked:["i-pause-c","c-warn"], ready:["i-circle","c-muted"], pending:["i-circle-dash","c-muted"] }[t.status];
  return `<span class="st ${m[1]}" title="${lab}">${ic(m[0])}<span class="sr">${lab}</span></span>`;
}
const hostBadge = h => `<span class="host" data-h="${esc(h)}">${esc(h)}</span>`;
const wsSpan = w => `<span class="ws mono ellip" title="${esc(w.workspace)}">${esc(wsShort(w))}</span>`;
function stGlyph(s){
  if(s === "dispatched") return `<span class="st live"><i></i></span>`;
  const m = { completed:["i-check-c","c-ok"], failed:["i-x-c","c-ko"], blocked:["i-pause-c","c-warn"], ready:["i-circle","c-muted"], pending:["i-circle-dash","c-muted"] }[s];
  return `<span class="st ${m[1]}">${ic(m[0])}</span>`;
}
function bar(c){
  if(!c.total) return "";
  const label = ORDER.filter(s => c[s]).map(s => `${c[s]} ${ST_PLUR[s].toLowerCase()}`).join(", ");
  return `<div class="bar" role="img" aria-label="${esc(label)}" title="${esc(label)}">${ORDER.filter(s => c[s]).map(s => `<i class="s-${s}" style="flex:${c[s]}"></i>`).join("")}</div>`;
}
const dots = c => ORDER.filter(s => c[s]).map(s => `<span class="cnt" title="${c[s]} ${ST_PLUR[s].toLowerCase()}"><i class="dot s-${s}"></i>${c[s]}</span>`).join("");
function chips(c, sel, act){
  return `<div class="chips" role="group" aria-label="Filtrer par état"><button class="chip6" data-act="${act}" data-v="" aria-pressed="${!sel}" title="Toutes les tâches">Tout</button>${ORDER.filter(s => c[s] || sel === s).map(s =>
    `<button class="chip6" data-act="${act}" data-v="${s}" data-n="${c[s]}" aria-pressed="${sel === s}" aria-label="${c[s]} ${ST_PLUR[s].toLowerCase()}" title="${ST_PLUR[s]}">${stGlyph(s)}<b>${c[s]}</b></button>`).join("")}</div>`;
}
/* Contexte d’une tâche (2e ligne), propre à chaque état */
function ctxOf(t){
  const w = lastW(t), p = pendingFor(t);
  const ask = p ? `<span class="tag warn">${ic(p.type === "escalation" ? "i-alert" : "i-question")}${p.type === "decision_gate" ? "Décision attendue" : p.type === "escalation" ? "Escalade" : "Question"}</span>` : "";
  switch(t.status){
    case "dispatched": return `${w ? timeDur(parseTs(w.dispatchedAt)) : ""}${ask}`;
    case "blocked": return `${ask}${p ? `<span class="ellip" title="${esc(p.subject)}">${esc(p.subject)}</span>` : `<span class="ellip">Bloquée par : ${esc(dTitles(t).map(d => d.task_title).join(", "))}</span>`}`;
    case "failed": return `<span class="ellip" title="${esc(w ? w.lastFailure : "")}">${w ? `${w.failureCount} échec${w.failureCount > 1 ? "s" : ""} · ${esc(w.lastFailure || "")}` : "Échec"}</span>${ask}`;
    case "ready": return `<span>Prête à être lancée</span>`;
    case "pending": return `<span class="ellip">Attend : ${esc(dTitles(t).map(d => d.task_title).join(", ") || "une dépendance")}</span>`;
    default: return `<span class="ellip" title="${esc(t.result ? t.result.subject : "")}">${esc(t.result ? t.result.subject : "Terminée")}</span>${t.completed_at ? timeRel(parseTs(t.completed_at)) : ""}`;
  }
}
function quickAction(t){
  if(runOf(t).legacy) return "";
  const p = pendingFor(t), ans = p && isPending(p) ? `<button class="btn ico pri" data-act="answer" data-id="${p.id}" aria-label="Répondre" title="Répondre">${ic("i-reply")}</button>` : "";
  if(t.status === "failed") return `<button class="btn ico ko" data-act="retry" data-id="${t.id}" aria-label="Relancer" title="Relancer">${ic("i-retry")}</button>`;
  if(t.status === "dispatched" && lastW(t) && lastW(t).state === "running") return ans + `<button class="btn ico ko" data-act="stop" data-id="${t.id}" aria-label="Arrêter" title="Arrêter">${ic("i-stop")}</button>`;
  return ans;
}

/* --- message d’inbox --- */
function kindMeta(m){
  if(m.type === "question") return ["i-question","c-warn","Question"];
  if(m.type === "decision_gate") return ["i-question","c-warn","Décision à prendre"];
  if(m.type === "escalation") return ["i-alert","c-ko", m.payload.stopReason === "lost" ? "Worker perdu" : "Escalade"];
  if(m.type === "worker_done") return m.payload.outcome === "failed" ? ["i-x-c","c-ko","Terminé en échec"] : ["i-check-c","c-ok","Terminé"];
  return ["i-bot","c-muted","Statut"];
}
function imItem(m, where){
  const [i, cls, lab] = kindMeta(m), r = runById(m.run_id), t = msgTask(m), todo = isTodo(m);
  const files = (m.payload && m.payload.filesModified) || [], fk = "files:" + m.id, fo = isOpen(fk, false);
  const rep = threadReplies(m)[0];
  const dispatch = m.payload && m.payload.dispatchId;
  let act = "";
  if(isPending(m)){
    act = askActions(m);
  } else if(m.type === "escalation" && t && t.status === "failed") act = quickAction(t);
  if(t && where === "inbox") act += `<button class="btn" data-act="go-task" data-id="${t.id}" data-v="${m.type === "worker_done" ? "report" : "spec"}" title="${esc(t.task_title)}">${ic("i-open")}${m.type === "worker_done" ? "Voir le rapport" : "Voir la tâche"}</button>`;
  if(!m.read && !isPending(m) && m.type !== "escalation") act += `<button class="btn ico" data-act="mark-read" data-id="${m.id}" aria-label="Marquer lu" title="Marquer lu">${ic("i-check")}</button>`;
  const reply = "";
  return `<article class="im ${S.flash === m.id ? "flash" : ""}" data-kind="${m.type}" data-todo="${todo ? 1 : 0}" data-fl="${m.id}">
    <div class="im-top"><span class="${cls}">${ic(i)}</span><b title="Run : ${esc(titleOf(r))}">${lab}</b>${r.special === "unbound" && where === "inbox" ? `<span class="tag mu">Hors run</span>` : ""}<span class="grow"></span>${timeRel(mts(m))}</div>
    <div class="im-s">${esc(m.subject)}</div>
    <div class="im-b ${todo ? "" : "clamp"}">${esc(m.body)}</div>
    
    ${files.length ? `<div><button class="lnk" data-act="toggle" data-key="${fk}" aria-expanded="${fo}">${files.length} fichier${files.length > 1 ? "s" : ""} modifié${files.length > 1 ? "s" : ""}</button></div>${fo ? `<div class="files">${files.map(f => `<span>${esc(f)}</span>`).join("")}</div>` : ""}` : ""}
    ${rep ? `<div class="quote"><b>Ta réponse</b> · ${timeRel(mts(rep))}<br>${esc(rep.body)}</div>` : ""}
    ${act ? `<div class="im-a">${act}</div>` : ""}${reply}</article>`;
}
/* --- helpers : messages d’agent rattachés aux tâches --- */
const taskMsgs = t => DATA.messages.filter(m => m.payload && m.payload.taskId === t.id && !isReply(m));
const askOf = t => taskMsgs(t).find(m => isPending(m)) || null;
const latestStatus = t => taskMsgs(t).filter(m => m.type === "status").sort((a, b) => mts(b) - mts(a))[0] || null;
function markTaskRead(t){ DATA.messages.forEach(m => { if(m.payload && m.payload.taskId === t.id && !isPending(m)) m.read = 1; }); }
const isInboxMsg = m => !isReply(m) && (isAsk(m) || m.type === "escalation");   // ask-user ou erreur
const inboxKind = m => isAsk(m) ? "ask" : "error";

/* =====================================================================
   Inbox : ce que les agents ont à me dire (ask-user ou erreur)
   ===================================================================== */
/* Réponse : dans le chat de l’agent. Boutons directs seulement si chaque option tient en 1 ou 2 mots. */
const simpleOptions = m => { const o = m.payload && m.payload.options; return Array.isArray(o) && o.length && o.every(x => x.trim().split(/\s+/).length <= 2) ? o : null; };
function askActions(m){
  const o = simpleOptions(m), d = m.payload && m.payload.dispatchId;
  return (o ? o.map((x, i) => `<button class="pill ${i === m.payload.recommended ? "rec" : ""}" data-act="answer-opt" data-id="${m.id}" data-v="${i}">${i === m.payload.recommended ? ic("i-star", "fill") : ""}${esc(x)}</button>`).join("") : "")
    + "";
}
const ibStatus = m => isTodo(m) ? "needs" : isSnoozed(m) ? "snoozed" : "closed";
const hhmm = ts => new Date(ts).toLocaleTimeString("fr-FR", { hour:"2-digit", minute:"2-digit" });
const doneMeans = m => m.done_means || (isAsk(m) ? "Tu as répondu à la question" : "Tu as relancé la tâche ou écarté l’erreur");
function ibRow(m){
  const st = ibStatus(m), err = m.type === "escalation", n = m.sequence;
  const lead = st === "closed" ? `<span class="st c-ok">${ic("i-check-c")}</span>` : st === "snoozed" ? `<span class="st c-muted">${ic("i-clock")}</span>` : `<span class="st ${err ? "c-ko" : "c-needs"}">${ic(err ? "i-alert" : "i-question")}</span>`;
  const o = st === "needs" && !err ? simpleOptions(m) : null;      // réponse rapide en ligne : seulement 1 ou 2 mots par option
  const hx = `<div class="ag-x">${st === "needs" ? `<button class="ib" data-act="item-close" data-id="${m.id}" aria-label="Marquer comme traité" title="Marquer comme traité">${ic("i-check")}</button><button class="ib" data-act="item-snooze" data-id="${m.id}" aria-label="Reporter d’une heure" title="Reporter d’une heure">${ic("i-clock")}</button>` : ""}<button class="ib" data-act="item-delete" data-id="${m.id}" aria-label="Supprimer de l’Inbox" title="Supprimer de l’Inbox">${ic("i-trash")}</button></div>`;
  const x = "";   // la ligne est cliquable : pas de réponse rapide ici, les options sont dans le détail
  return `<div class="ag ${S.flash === m.id ? "flash" : ""}" data-ib="${st}" data-fl="${m.id}" style="--xw:${(st === "needs" ? 3 : 1) * 28 + 12}px">
    <button class="ag-main" data-act="open-item" data-id="${m.id}" title="${esc(m.subject)}">${lead}<span style="min-width:0"><span class="ag-t ellip" style="display:block"><span class="num">#${n}</span>${esc(m.subject)}</span></span><span class="ag-r">${timeShort(mts(m))}</span></button>${hx}${x}</div>`;
}
/* Actions qui changent l’état d’un élément (le statut n’est plus un menu) */
function itemActions(m, st){
  const b = (act, icon, label, cls = "") => `<button class="btn ico ${cls}" data-act="${act}" data-id="${m.id}" aria-label="${label}" title="${label}">${ic(icon)}</button>`;
  return (st === "needs" ? b("item-close", "i-check", "Marquer comme traité") + b("item-snooze", "i-clock", "Reporter d’une heure") : b("item-reopen", "i-retry", "Rouvrir"))
    + b("item-delete", "i-trash", "Supprimer de l’Inbox", "ko");
}
function itemView(m){
  const t = msgTask(m), st = ibStatus(m), err = m.type === "escalation", n = m.sequence;
  const dispatch = m.payload && m.payload.dispatchId, rep = threadReplies(m)[0];
  const opts = !err && m.payload && Array.isArray(m.payload.options) ? m.payload.options : [], rec = m.payload ? m.payload.recommended : undefined;
  const stLabel = { needs:"Needs you", closed:"Closed", snoozed:"Reporté" }[st];
  const dotCls = st === "needs" ? (err ? "s-failed" : "needs") : st === "closed" ? "s-completed" : "s-pending";
  const props = [
    t ? ["Tâche", `<button class="lnk2" data-act="go-task" data-id="${t.id}" data-v="spec"><span class="ellip" title="${esc(t.task_title)}">${esc(t.task_title)}</span>${ic("i-open")}</button>`] : null,
  ].filter(Boolean);
  const name = dispatch ? "Agent " + dispatch.slice(4, 10) : "Orchestrateur";
  let q = "";
  if(st === "needs" && !err){
    q = `<div class="card-q"><div class="pills">${opts.map((o, i) => `<button class="pill ${i === rec ? "rec" : ""}" data-act="answer-opt" data-id="${m.id}" data-v="${i}">${i === rec ? ic("i-star", "fill") : ""}${esc(o)}</button>`).join("")}<button class="pill" data-act="reply-open" data-id="${m.id}">${ic("i-pencil")}Type your answer</button></div>${replyBox(m)}</div>`;
  } else if(err){
    q = `<div class="card-q"><div class="ag-a">${t && t.status === "failed" && !runOf(t).legacy ? `<button class="btn ico ko" data-act="retry" data-id="${t.id}" aria-label="Relancer" title="Relancer">${ic("i-retry")}</button>` : ""}${st === "needs" ? `<button class="btn ico" data-act="item-close" data-id="${m.id}" aria-label="Marquer traité" title="Marquer traité">${ic("i-check")}</button>` : ""}</div></div>`;
  }
  return `<div class="item">
    <button class="back" data-act="item-back">${ic("i-back")}Inbox</button>
    <h2 class="item-t"><span class="num">#${n}</span>${esc(m.subject)}</h2>
    <div class="item-m"><span class="stsel"><i class="dot ${dotCls}"></i>${stLabel}</span><span class="muted">${fmtDT(mts(m))}</span><span class="grow"></span>${itemActions(m, st)}</div>
    <dl class="props">${props.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>
    <h3 class="act-h">Activity</h3>
    <div class="act first"><span class="act-i">${ic("i-plus")}</span><span><b>${name}</b> a ajouté cet élément</span><span class="grow"></span><span class="muted">${hhmm(mts(m))}</span></div>
    <div class="card"><div class="card-h"><span class="av">${ic(err ? "i-alert" : "i-bot")}</span><b>${name}</b><span class="grow"></span><span class="muted">${hhmm(mts(m))}</span></div>
      <div class="card-b">${esc(m.body)}</div>${q}</div>
    ${rep ? `<div class="act" style="margin-top:10px"><span class="act-i">${ic("i-reply")}</span><span><b>Réponse</b> : ${esc(rep.body)}</span><span class="grow"></span><span class="muted">${hhmm(mts(rep))}</span></div>` : ""}
  </div>`;
}
function inboxBody(){
  if(S.item){ const m = DATA.messages.find(x => x.id === S.item); if(m) return itemView(m); S.item = null; }
  const all = allMsgs().filter(isInboxMsg), list = all.filter(m => !S.mf || inboxKind(m) === S.mf);
  const needs = list.filter(isTodo).sort((a, b) => mts(a) - mts(b));
  const snz = list.filter(m => !isTodo(m) && isSnoozed(m)).sort((a, b) => mts(b) - mts(a));
  const closed = list.filter(m => !isTodo(m) && !isSnoozed(m)).sort((a, b) => mts(b) - mts(a));
  let h = "";
  if(!needs.length) h += `<div class="calm">${ic("i-check-c","c-ok")}<div><b>${S.mf ? "Rien dans cette catégorie" : "Rien à traiter"}</b>${S.mf ? "Aucun élément en attente de ce type." : "Aucun agent n’attend de toi."}</div></div>`;
  const grp = (k, label, items) => { if(!items.length) return ""; const o = isOpen("ib:" + k, k !== "closed");
    return `<button class="sh ib-sh" data-act="toggle" data-key="ib:${k}" aria-expanded="${o}">${ic("i-chev","chev")}${label}</button>${o ? items.map(ibRow).join("") : ""}`; };
  return h + grp("needs", "Needs you", needs) + grp("snz", "Reportés", snz) + grp("closed", "Closed", closed);
}
function inboxChips(){
  const todo = allMsgs().filter(m => isInboxMsg(m) && isTodo(m)), n = k => todo.filter(m => inboxKind(m) === k).length;
  return `<div class="chips" role="group" aria-label="Filtrer l’Inbox"><button class="chip6" data-act="mf" data-v="" aria-pressed="${!S.mf}" title="Tout">Tout</button>${[["ask","i-question","Questions","c-warn"],["error","i-alert","Erreurs","c-ko"]].map(([k, i, lab, c]) =>
    `<button class="chip6" data-act="mf" data-v="${k}" data-n="${n(k)}" aria-pressed="${S.mf === k}" aria-label="${n(k)} ${lab.toLowerCase()}" title="${lab}"><span class="${c}">${ic(i)}</span><b>${n(k)}</b><span class="l">${lab.toLowerCase()}</span></button>`).join("")}</div>`;
}

/* =====================================================================
   Tasks : ce qui est prévu et ce qui tourne (6 états)
   ===================================================================== */
function agSub(t){
  const w = lastW(t), a = askOf(t);
  if(a) return `<span class="c-warn">${ic("i-question")}</span><span class="ellip" title="${esc(a.subject)}">${esc(a.subject)}</span>`;
  switch(t.status){
    case "failed": { const why = (w && w.lastFailure) || (t.result && t.result.subject) || "Échec"; return `<span class="ellip" title="${esc(why)}">${w && w.failureCount > 1 ? w.failureCount + " échecs · " : ""}${esc(why)}</span>`; }
    case "dispatched": { const m = latestStatus(t); return m ? `<span class="ellip" title="${esc(m.subject)}">${esc(m.subject)}</span>` : ""; }
    case "blocked": { const ds = dTitles(t); return `<span class="ellip">${ds.length ? "Bloquée par : " + esc(ds.map(d => d.task_title).join(", ")) : esc((w && w.lastFailure) || "Bloquée")}</span>`; }
    case "ready": return `<span>Prête à être lancée</span>`;
    case "pending": return `<span class="ellip">Attend : ${esc(dTitles(t).map(d => d.task_title).join(", ") || "une dépendance")}</span>`;
    default: return `<span class="ellip" title="${esc(t.result ? t.result.subject : "")}">${esc(t.result ? t.result.subject : "Terminée")}</span>`;
  }
}
function agMeta(t){
  const w = lastW(t); let time = "";
  if(t.status === "dispatched" && w) time = timeDur(parseTs(w.dispatchedAt));
  else if(t.status === "failed" && w && w.completedAt) time = timeRel(parseTs(w.completedAt));
  else if(t.status === "completed" && t.completed_at) time = timeRel(parseTs(t.completed_at));
  return `<span class="ag-r">${time}</span>`;
}
function agRow(t){
  const w = lastW(t), live = w && w.terminalState !== "released", a = askOf(t), ro = runOf(t).legacy;
  const need = t.status === "failed" ? "failed" : t.status === "blocked" ? "blocked" : "";
  const tip = [t.task_title, "Run : " + titleOf(runOf(t)), w ? "Workspace : " + w.workspace + " (" + w.host + ")" : "", live ? "Clic : ouvrir l’agent " + w.dispatchId : "Clic : ouvrir la page"].filter(Boolean).join("\n");
  const hx = `<div class="ag-x">${!ro && t.status === "failed" ? `<button class="ib ko" data-act="retry" data-id="${t.id}" aria-label="Relancer" title="Relancer">${ic("i-retry")}</button>` : ""}${a ? `<button class="ib" data-act="go-inbox" data-id="${a.id}" aria-label="Répondre dans l’Inbox" title="Répondre dans l’Inbox">${ic("i-reply")}</button>` : ""}<button class="ib" data-act="open-task" data-id="${t.id}" aria-label="Ouvrir dans la page" title="Ouvrir dans la page">${ic("i-open")}</button>${!ro && t.status === "dispatched" && w && w.state === "running" ? `<button class="ib ko" data-act="stop" data-id="${t.id}" aria-label="Arrêter" title="Arrêter">${ic("i-stop")}</button>` : ""}</div>`;
  let x = "";
  
  
  return `<div class="ag ${S.flash === t.id ? "flash" : ""}" data-need="${need}" data-unread="0" data-st="${t.status}" data-fl="${t.id}" style="--xw:${(1 + (!ro && t.status === "failed" ? 1 : 0) + (a ? 1 : 0) + (!ro && t.status === "dispatched" && w && w.state === "running" ? 1 : 0)) * 28 + 12}px">
    <button class="ag-main" data-act="select-task" data-id="${t.id}" title="${esc(tip)}">${stIcon(t)}<span style="min-width:0"><span class="ag-t ellip" style="display:block">${esc(t.task_title)}</span><span class="ag-s">${agSub(t)}</span></span>${agMeta(t)}</button>${hx}${x}</div>`;
}

/* --- en-tête / états --- */
function panelHeader(){
  const live = S.scenario === "ok" || S.scenario === "empty" || S.scenario === "stale";
  let todo = 0, bad = 0;
  if(live){ todo = allMsgs().filter(m => isInboxMsg(m) && isTodo(m)).length; const c = counts(panelTasks()); bad = c.failed + c.blocked; }
  const unreadErr = live && allMsgs().some(m => m.type === "escalation" && !m.read);
  const row2 = S.panel === "inbox" ? `${inboxChips()}<span class="grow"></span>` : `<b class="hd-t">Runs</b>`;
  const rf = `<button class="ib" data-act="refresh" aria-label="Rafraîchir" title="Rafraîchir · dernière mise à jour ${clock(S.updatedAt)}">${ic("i-refresh", S.refreshing ? "spin" : "")}</button>`;
  if(S.panel === "inbox" && S.item) return "";
  return `<div class="hd"><div class="hd-r2">${live ? row2 : S.scenario === "loading" ? skChips() + `<span class="grow"></span>` : `<span class="grow"></span>`}${rf}</div></div>`;
}
function skeleton(){
  const row = w => `<div class="sk-i"><div class="sk" style="width:35%;height:10px"></div><div class="sk" style="width:${w}%"></div><div class="sk" style="width:90%;height:10px"></div></div>`;
  return `<div aria-busy="true" aria-label="Chargement">${row(80)}${row(65)}${row(75)}${row(55)}</div>`;
}
function errorState(){
  const cmd = S.format === "panel" && S.panel === "inbox" ? "orca orchestration inbox --full --json" : "orca orchestration run list --json";
  const o = isOpen("err:details", false);
  return `<div class="errbox" role="alert"><span class="erri">${ic("i-plug")}</span><h2>Collecte impossible</h2><p>${esc(S.lastError || "Aucune réponse.")}</p>
    <div class="err-a"><button class="btn" data-act="refresh">${ic("i-refresh", S.refreshing ? "spin" : "")}Réessayer</button></div>
    <button class="sh wk-t" data-act="toggle" data-key="err:details" aria-expanded="${o}">${ic("i-chev","chev")}Détails</button>
    ${o ? `<div class="err-d"><div class="err-cmd"><code>${cmd}</code></div><p>Vérifie qu’Orca est lancé et que la CLI est dans le PATH.</p></div>` : ""}</div>`;
}
/* Erreur après un premier chargement réussi : on garde les dernières données, estompées, sous un bandeau */
function errBar(){
  return `<div class="errbar" role="alert"><span class="c-ko">${ic("i-alert")}</span><span class="errbar-t"><b title="${esc(S.lastError || "")}">Collecte impossible</b><span class="muted">Données de ${clock(S.updatedAt)}</span></span><button class="btn ico" data-act="refresh" aria-label="Réessayer" title="Réessayer">${ic("i-refresh", S.refreshing ? "spin" : "")}</button></div>`;
}
/* Chargement : placeholders animés qui reprennent la forme de chaque vue */
const sk = (w, h = 12, cls = "") => `<i class="sk ${cls}" style="width:${w};height:${h}px"></i>`;
function skInbox(){
  const row = w => `<div class="sk-row">${sk("16px", 16, "c")}${sk(w)}<span class="grow"></span>${sk("26px", 10)}</div>`;
  return `<div aria-busy="true" aria-label="Chargement de l’Inbox">${sk("74px", 12, "sk-lab")}${["62%","54%","70%","48%","58%"].map(row).join("")}${sk("52px", 12, "sk-lab")}${["52%","60%"].map(row).join("")}</div>`;
}
const skRow2 = (w, w2) => `<div class="sk-row two">${sk("16px", 16, "c")}<span class="sk-col">${sk(w)}${sk(w2, 10)}</span><span class="grow"></span>${sk("30px", 10)}</div>`;
function skTasks(){
  return `<div aria-busy="true" aria-label="Chargement des tâches">${sk("86px", 12, "sk-lab")}${skRow2("72%","48%")}${skRow2("64%","40%")}${sk("70px", 12, "sk-lab")}${skRow2("78%","36%")}${skRow2("60%","44%")}${skRow2("68%","30%")}${sk("84px", 12, "sk-lab")}${skRow2("58%","42%")}</div>`;
}
const skChips = () => (S.panel === "inbox" ? [66, 66] : [46, 46, 46, 46, 46, 46]).map(w => sk(w + "px", 26, "r")).join("");
function skPage(head){
  const left = ["88%","76%","84%","70%"].map(w => `<div class="sk-ri">${sk(w)}${sk("52%")}${sk("100%", 6)}${sk("60%", 10)}</div>`).join("");
  let mid;
  if(S.pview === "list") mid = `<div class="scroll">${[["70%","40%"],["62%","34%"],["76%","44%"],["58%","30%"],["66%","38%"]].map(([a, b]) => skRow2(a, b)).join("")}</div>`;
  else if(S.pview === "graph") mid = `<div class="gr"><div class="gr-c"><div class="gr-h">${sk("200px", 14)}${sk("90px", 6)}</div><div class="gr-in" style="width:640px;height:152px">
      <svg width="640" height="152" viewBox="0 0 640 152" aria-hidden="true"><path d="M224 76 C260 76 260 28 296 28"/><path d="M224 76 C260 76 260 124 296 124"/><path d="M520 28 C552 28 552 76 584 76" style="opacity:.4"/></svg>
      <div class="sk-node" style="left:0;top:45px;width:224px;height:62px">${sk("18px", 18, "c")}<span class="sk-col">${sk("80%")}${sk("46%", 10)}</span></div>
      <div class="sk-node" style="left:296px;top:0;width:224px;height:62px">${sk("18px", 18, "c")}<span class="sk-col">${sk("76%")}${sk("40%", 10)}</span></div>
      <div class="sk-node" style="left:296px;top:90px;width:224px;height:62px">${sk("18px", 18, "c")}<span class="sk-col">${sk("84%")}${sk("36%", 10)}</span></div>
      <div class="sk-node" style="left:584px;top:45px;width:56px;height:62px;opacity:.5"></div></div></div></div>`;
  else mid = `<div class="kb">${[[3, 22], [2, 26], [1, 18]].map(([n, lw]) => `<section class="kb-col"><h3 class="kb-h">${sk("16px", 16, "c")}${sk(lw * 4 + "px", 12)}</h3><div class="kb-l">${Array.from({ length: n }, () => `<div class="sk-card">${sk("88%")}${sk("64%")}${sk("38%", 10)}</div>`).join("")}</div></section>`).join("")}</div>`;
  return `<div class="pg no-insp" aria-busy="true" aria-label="Chargement des listes de tâches"><nav class="pg-l">${head}<div class="scroll">${left}</div></nav><section class="pg-m"><div class="pr-h">${sk("46%", 18)}${sk("22%", 12)}<div class="pr-f"><span class="grow"></span>${sk("96px", 26, "r")}</div></div>${mid}</section></div>`;
}

/* =====================================================================
   Panneau Tasks (6 états)
   ===================================================================== */
function tkRow(t, mode){
  const q = quickAction(t), cur = mode === "page" && S.selTask === t.id;
  const run = runOf(t), w = lastW(t), live = w && w.terminalState !== "released";
  return `<div class="${mode === "page" ? "tr" : "tk"} ${S.flash === t.id ? "flash" : ""}" data-st="${t.status}" data-fl="${t.id}" ${cur ? 'aria-current="true"' : ""}>
    <button class="tk-main" data-act="${mode === "page" ? "select-task" : live ? "open-worker" : "open-task"}" data-id="${t.id}" title="${esc(t.task_title)}\nRun : ${esc(titleOf(run))}${mode !== "page" && live ? "\nClic : ouvrir l’agent " + w.dispatchId : ""}">${stIcon(t)}
      <span style="min-width:0"><span class="tk-t" style="display:block">${esc(t.task_title)}</span><span class="tk-c">${ctxOf(t)}</span></span></button>${mode === "page" ? "" : `<button class="ib" data-act="open-task" data-id="${t.id}" aria-label="Ouvrir dans la page" title="Ouvrir dans la page">${ic("i-open")}</button>`}${q ? (mode === "page" ? q : `<div class="tk-q">${q}</div>`) : ""}</div>`;
}
/* Panneau Runs : cartes au style de l'historique des sessions d'agent d'Orca */
// un échec reste en cours (badge rouge) : un run archivé avec une tâche en échec masquerait le problème
// archivage auto : run terminé depuis 7 j (dernière activité) ; le choix manuel reste prioritaire
const ARCHIVE_AFTER_MS = 7 * 864e5;
const runDone = r => runTasks(r).every(t => t.status === "completed") && !runTodo(r);
const runArchived = r => r.archived ?? (runDone(r) && Date.now() - runUpdated(r) >= ARCHIVE_AFTER_MS);
function runCard(r){
  const ts = runTasks(r), c = counts(ts), n = runTodo(r), title = runTitle(r);
  // dernier message d'un agent (pas les transmissions de l'Inbox au coordinateur, envoyées depuis un terminal term_…)
  const last = DATA.messages.filter(m => m.run_id === r.id && !isReply(m) && !String(m.from_handle || "").startsWith("term_")).sort((a, b) => mts(b) - mts(a))[0];
  const ws = ts.flatMap(t => t.workers), models = [...new Set(ws.map(w => w.model).filter(Boolean))];
  const meta = [
    n ? `<span class="c-warn">${ic("i-question")}${n} à traiter</span>` : "",
    c.failed ? `<span class="c-ko">${c.failed} en échec</span>` : "",
    `${c.completed}/${c.total} tâche${c.total > 1 ? "s" : ""}`,
    ws.length ? `${ws.length} worker${ws.length > 1 ? "s" : ""}` : "",
    models.join(", ")
  ].filter(Boolean).join(`<i class="sep">·</i>`);
  const arch = runArchived(r);
  return `<div class="rc ${arch ? "arch" : ""}">
    <button class="rc-main" data-act="open-run" data-id="${r.id}" title="${esc(title)}">
      <span class="rc-t ellip">${esc(title)}</span>
      ${last ? `<span class="rc-d"><b>Agent</b>: ${esc(last.subject)}${last.body && last.body !== last.subject ? " — " + esc(last.body) : ""}</span>` : ""}
      <span class="ri-bar">${bar(c)}<span class="muted">${timeRel(runUpdated(r))}</span></span>
      <span class="rc-m">${meta}</span>
    </button>
    <span class="rc-x"><button class="ib" data-act="open-run" data-id="${r.id}" aria-label="Ouvrir la page du run" title="Ouvrir la page du run">${ic("i-open")}</button><button class="ib" data-act="archive" data-id="${r.id}" data-v="${arch ? "" : "1"}" aria-label="${arch ? "Sortir des archives" : "Archiver"}" title="${arch ? "Sortir des archives" : "Archiver"}">${ic(arch ? "i-unarchive" : "i-archive")}</button></span>
  </div>`;
}
function tasksBody(){
  const score = r => runTodo(r) ? 3 : counts(runTasks(r)).dispatched ? 2 : runActive(r) ? 1 : 0;
  const rs = allRuns().filter(r => !r.special).sort((a, b) => score(b) - score(a) || runUpdated(b) - runUpdated(a));
  if(!rs.length) return `<div class="calm">${ic("i-check-c","c-ok")}<div><b>Aucun run</b>Les runs lancés par tes agents apparaissent ici.</div></div>`;
  const grp = (k, label, items) => { if(!items.length) return ""; const o = isOpen("rg:" + k, k !== "done");   // Terminés replié par défaut
    return `<button class="sh rc-sh" data-act="toggle" data-key="rg:${k}" aria-expanded="${o}">${ic("i-chev","chev")}${label}<span class="n">${items.length}</span></button>${o ? items.map(runCard).join("") : ""}`; };
  return grp("active", "En cours", rs.filter(r => !runArchived(r))) + grp("done", "Archivés", rs.filter(runArchived));
}
function viewPanel(){
  let body;
  const real = () => S.panel === "inbox" ? inboxBody() : tasksBody();
  if(S.scenario === "loading") body = S.panel === "inbox" ? skInbox() : skTasks();
  else if(S.scenario === "error") body = errorState();
  else if(S.scenario === "stale") body = errBar() + `<div class="stale">${real()}</div>`;
  else body = real();
  const dt = S.panel === "tasks" && S.detail && taskById(S.detail);
  if(dt) return `<div class="pg-d panel-d" data-scroll="insp">${inspector(dt)}</div>`;
  if(S.detail) S.detail = null;
  return panelHeader() + `<div class="scroll" data-scroll="${S.panel}">${body}</div>`;
}

/* =====================================================================
   Page complète : liste des runs | liste des tasks | détail
   ===================================================================== */
const runTitle = r => { const t = titleOf(r).replace(/^(Tache|Tâche|Task)\s*:\s*/i, ""); return t.charAt(0).toUpperCase() + t.slice(1); };
function runItem(r, act = "select-run"){
  const c = counts(runTasks(r)), n = runTodo(r), title = runTitle(r);
  const msgs = DATA.messages.filter(m => m.run_id === r.id).length;
  return `<button class="ri" data-act="${act}" data-id="${r.id}" ${act === "select-run" && S.selRun === r.id ? 'aria-current="true"' : ""}>
    <span class="ri-t"><span class="t2" title="${esc(title)}">${esc(title)}</span>${n ? `<span class="tag warn" title="${n} à traiter">${ic("i-alert")}${n}</span>` : ""}${r.legacy ? `<span class="c-muted" title="Lecture seule">${ic("i-lock")}</span>` : ""}</span>
    ${act === "open-run" ? `<span class="ri-bar">${bar(c)}<span class="muted">${timeRel(runUpdated(r))}</span></span>`   /* panneau : barre + date, sans compteurs */
      : `${bar(c)}<span class="run-c">${c.total ? dots(c) : `<span class="cnt">${msgs} message${msgs > 1 ? "s" : ""}</span>`}<span class="grow"></span>${timeRel(runUpdated(r))}</span>`}</button>`;
}
/* Message d’un agent dans le détail : même carte et mêmes boutons que le détail de l’Inbox */
function msgCard(m){
  const t = msgTask(m), st = ibStatus(m), err = m.type === "escalation", dispatch = m.payload && m.payload.dispatchId, rep = threadReplies(m)[0];
  const [i, cls, lab] = kindMeta(m);
  const opts = !err && m.payload && Array.isArray(m.payload.options) ? m.payload.options : [], rec = m.payload ? m.payload.recommended : undefined;
  let q = "";
  if(st === "needs" && !err) q = `<div class="pills">${opts.map((o, k) => `<button class="pill ${k === rec ? "rec" : ""}" data-act="answer-opt" data-id="${m.id}" data-v="${k}">${k === rec ? ic("i-star", "fill") : ""}${esc(o)}</button>`).join("")}<button class="pill" data-act="reply-open" data-id="${m.id}">${ic("i-pencil")}Type your answer</button></div>${replyBox(m)}`;
  else if(err && st === "needs") q = `<div class="ag-a">${t && t.status === "failed" && !runOf(t).legacy ? `<button class="btn ico ko" data-act="retry" data-id="${t.id}" aria-label="Relancer" title="Relancer">${ic("i-retry")}</button>` : ""}<button class="btn ico" data-act="item-close" data-id="${m.id}" aria-label="Marquer traité" title="Marquer traité">${ic("i-check")}</button></div>`;
  return `<article class="mc"><div class="mc-h"><span class="${cls}">${ic(i)}</span><b>${lab}</b><span class="grow"></span><span class="muted">${timeRel(mts(m))}</span></div>
    <div class="mc-t">${esc(m.subject)}</div><div class="mc-b">${esc(m.body)}</div>
    ${rep ? `<div class="quote"><b>Toi</b> · ${timeRel(mts(rep))}<br>${esc(rep.body)}</div>` : ""}${q ? `<div class="mc-q">${q}</div>` : ""}</article>`;
}
/* Timeline : tout ce qui s'est passé pour des tâches (création, tentatives, messages, réponses), du plus ancien au plus récent.
   Sert au détail d'une tâche (une tâche) et à la vue Timeline de la page (tout le run, withTask = nom de la tâche affiché). */
function timelineEvents(ts, msgs){
  const ev = [];
  ts.forEach(t => {
    const c = parseTs(t.created_at); if(c) ev.push({ ts:c, t, icon:"i-plus", cls:"c-muted", lab:"Tâche créée" });
    t.workers.forEach((w, k) => {
      const d = parseTs(w.dispatchedAt), e = parseTs(w.completedAt), n = k + 1;
      if(d) ev.push({ ts:d, t, icon:"i-bot", cls:"c-muted", lab:`Tentative ${n} lancée`, body: w.model ? "Agent " + w.model : "" });
      const reported = msgs.some(m => m.type === "worker_done" && m.payload && m.payload.dispatchId === w.dispatchId);
      if(e && !reported) ev.push({ ts:e, t, icon: w.state === "failed" ? "i-x-c" : "i-check-c", cls: w.state === "failed" ? "c-ko" : "c-ok",
        lab: w.state === "failed" ? `Tentative ${n} en échec` : `Tentative ${n} terminée`, body: w.state === "failed" ? (w.lastFailure || "") : "", dur: d ? dur(e - d) : "" });
    });
  });
  msgs.flatMap(m => [m, ...threadReplies(m)]).forEach(m => ev.push({ ts:mts(m), t: msgTask(m) || (isReply(m) ? msgTask(DATA.messages.find(x => x.id === m.thread_id) || {}) : null), m }));
  ev.sort((a, b) => a.ts - b.ts);
  // événements identiques à la même minute (ex. 7 tâches créées d'un coup) : une seule ligne
  return ev.reduce((out, x) => {
    const p = out[out.length - 1];
    if(p && !p.m && !x.m && p.lab === x.lab && !p.body && !x.body && Math.floor(p.ts / 60000) === Math.floor(x.ts / 60000)){ (p.ts2 ||= [p.t]).push(x.t); return out; }
    out.push(x); return out;
  }, []);
}
function timeline(ts, msgs, withTask){
  const ev = timelineEvents(ts, msgs);
  if(!ev.length) return `<p class="muted" style="margin:0">Rien ne s’est encore passé.</p>`;
  return `<ol class="tl">${ev.map(x => {
    const m = x.m, mine = m && isReply(m);
    const [i, cls, lab] = m ? (mine ? ["i-reply", "c-muted", "Réponse"] : kindMeta(m)) : [x.icon, x.cls, x.lab];
    const st = m && !mine ? ibStatus(m) : "";
    const opts = m && Array.isArray(m.payload && m.payload.options) ? m.payload.options : [];
    const actions = m && !mine && isAsk(m) && st === "needs" ? `<div class="pills">${opts.map((o, k) => `<button class="pill" data-act="answer-opt" data-id="${m.id}" data-v="${k}">${esc(o)}</button>`).join("")}<button class="pill" data-act="reply-open" data-id="${m.id}">${ic("i-pencil")}Type your answer</button></div>${replyBox(m)}` : "";
    const tb = t => `<button class="lnk tl-task" data-act="select-task" data-id="${t.id}" title="${esc(t.task_title)}">${esc(t.task_title)}</button>`;
    const task = withTask && x.t && !x.ts2 ? tb(x.t) : "";
    const many = x.ts2 ? `<div class="tl-many">${x.ts2.length} tâches${withTask ? " : " + x.ts2.map(tb).join("") : ""}</div>` : "";
    const body = m ? m.body : x.body;
    return `<li class="tl-i${mine ? " mine" : ""}${m ? "" : " sys"}"><span class="tl-dot ${cls}">${ic(i)}</span><div class="tl-c">
      <div class="tl-h"><b>${lab}</b>${task}<span class="grow"></span><span class="muted">${x.dur ? x.dur + " · " : ""}${hhmm(x.ts)} · ${timeRel(x.ts)}</span></div>
      ${m && !mine ? `<div class="tl-t">${esc(m.subject)}</div>` : ""}${body ? `<div class="tl-b">${esc(body)}</div>` : ""}${many}${actions}</div></li>`; }).join("")}</ol>`;
}
const DETAIL = {};   // détail des tâches (spec, rapport), chargé à la demande : le storage n'en garde pas
function detailOf(t){
  if(!t.lite) return t;
  const d = DETAIL[t.id];
  if(d === undefined){ DETAIL[t.id] = null; orca.plugin.request("task.detail", { id: t.id }).then(r => { DETAIL[t.id] = r || false; render(); }).catch(() => { DETAIL[t.id] = false; render(); }); }
  return d ? { ...t, ...d } : t;
}
const num = n => new Intl.NumberFormat("fr-FR", { notation:"compact", maximumFractionDigits:1 }).format(n);
/* Fiche d'un worker : seulement les lignes connues */
function wkInfo(w, d, e, hb){
  const tk = id => { const o = DATA.tasks.find(t => t.workers.some(x => x.dispatchId === id)); return o ? esc(o.task_title) : `<code>${esc(id)}</code>`; };
  const rows = [
    ["Agent", [w.agent, w.model || w.tokens?.model || (w.agent ? "modèle par défaut" : ""), w.effort && "effort " + w.effort].filter(Boolean).map(esc).join(" · ")],
    ["Hôte", esc(w.host === "local" ? "Cette machine" : w.host || "")],
    ["Lancé depuis", esc(w.launchedFrom || "")],
    ["Lancé par", w.creatorDispatchId ? "le worker de " + tk(w.creatorDispatchId) : ""],
    ["Suite de", w.followUpOf ? tk(w.followUpOf) : ""],
    ["Relance de", w.retryOfDispatchId ? `<code>${esc(w.retryOfDispatchId)}</code>` : ""],
    ["Tokens", w.tokens ? `${num(w.tokens.input + w.tokens.cacheWrite + w.tokens.cacheRead)} entrée <span class="muted">(cache lu ${num(w.tokens.cacheRead)} · écrit ${num(w.tokens.cacheWrite)})</span> · ${num(w.tokens.output)} sortie` : ""],
    ["Début", d ? fmtDT(d) : ""],
    ["Fin", e ? fmtDT(e) : ""],
    ["Durée", d ? (e ? dur(e - d) : "depuis " + dur(Date.now() - d)) : ""],
    ["Signe de vie", !e && hb ? rel(hb) : ""],
    ["Arrêt", esc(w.terminationReason || "")],
    ["Dossier", w.path || w.workspace ? `<code>${esc(w.path || w.workspace)}</code>` : ""],
    ["Session", esc(w.mode === "structured" ? "Chat" : w.mode === "terminal" ? "Terminal" : w.mode || "")],
    ["Dispatch", `<code>${esc(w.dispatchId)}</code>`]
  ].filter(([, v]) => v);
  return `<dl class="wk-dl">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
}
function inspector(t){
  if(!t) return `<div class="insp-empty">Sélectionne une tâche pour voir son rapport, sa spec, ses workers et ses messages.</div>`;
  const r = runOf(t); if(S.tab === "spec" || S.tab === "report") t = detailOf(t);
  const loading = DETAIL[t.id] === null;   // null = requête en cours ; le détail fusionné garde lite:true, d'où l'ancien chargement infini
  const ms = DATA.messages.filter(m => !isReply(m) && m.payload && m.payload.taskId === t.id).sort((a,b) => mts(b)-mts(a));
  const tabs = [["spec","Consigne"],["report","Résultat"],["workers","Workers" + (t.workers.length ? ` (${t.workers.length})` : "")],["messages","Timeline"]];
  let body = "";
  if(loading && (S.tab === "spec" || S.tab === "report")) body = `<div class="sk-doc" aria-busy="true" aria-label="Chargement">${S.tab === "report" ? `<span class="sk-h">${sk("16px", 16, "c")}${sk("60%", 14)}</span>` : ""}${["92%","84%","88%","40%",0,"90%","76%","82%","56%"].map(w => w ? sk(w) : "<i></i>").join("")}</div>`;
  else if(S.tab === "report") body = t.result
    ? `<div class="doc-h">${t.result.outcome === "succeeded" ? ic("i-check-c","c-ok") : ic("i-x-c","c-ko")}<span>${esc(t.result.subject)}</span></div><div class="md">${md(t.result.body)}</div>`
    : `<p class="muted" style="margin:0">${t.status === "dispatched" || t.status === "blocked" ? "Le worker n’a pas encore rendu de rapport." : "Pas de rapport : la tâche n’a pas démarré."}</p>`;
  else if(S.tab === "spec") body = `<div class="md">${md(t.spec)}</div>`;
  else if(S.tab === "workers") body = t.workers.length ? t.workers.slice().reverse().map((w, i) => {
      const d = parseTs(w.dispatchedAt), e = parseTs(w.completedAt), hb = parseTs(w.lastHeartbeatAt), n = t.workers.length - i;
      const stt = w.state === "failed" ? "Échec" : w.state === "succeeded" ? "Terminé" : w.state === "waiting" ? "Attend une réponse" : "En cours";
      const g = w.state === "failed" ? "failed" : w.state === "succeeded" ? "completed" : "dispatched";
      const out = S.out[w.dispatchId], open = out !== undefined;
      return `<div class="wk"><button class="wk-main" data-act="output" data-id="${w.dispatchId}" aria-expanded="${open}" title="${open ? "Masquer" : "Voir"} ce que le worker a fait">
          <span class="wk-h">${stGlyph(g)}<b>Tentative ${n}</b><span class="grow"></span><span class="muted">${d ? (e ? dur(e - d) : "depuis " + dur(Date.now() - d)) : ""}</span>${ic("i-chev", "chev")}</span>
          <span class="wk-s">${stt}${w.lastFailure && w.state === "failed" ? " · " + esc(w.lastFailure) : ""}</span></button>
        ${wkInfo(w, d, e, hb)}
        ${open ? `<div class="wk-out">${out === null ? `<p class="muted">Chargement…</p>` : out.length ? `<ol class="tl">${out.map(x => { const [icon, lab] = x.role === "assistant" ? ["i-bot", "Agent"] : x.role === "tool" ? ["i-term", "Outil"] : ["i-file", "Consigne"];
          return `<li class="tl-i ${x.role === "tool" ? "sys" : ""}"><span class="tl-dot c-muted">${ic(icon)}</span><div class="tl-c"><div class="tl-h"><b>${lab}</b><span class="grow"></span>${x.ts ? `<span class="muted">${hhmm(x.ts)}</span>` : ""}</div><div class="tl-b wk-tb">${esc(x.text)}</div></div></li>`; }).join("")}</ol>` : `<p class="muted">Rien à afficher.</p>`}</div>` : ""}</div>`; }).join("")
    : `<p class="muted" style="margin:0">Aucun worker n’a encore été lancé.</p>`;
  else body = timeline([t], ms, false);
  const dt = dTitles(t);
  return `<div class="insp-h"><div class="insp-t">${stIcon(t)}<span style="flex:1;min-width:0;word-break:break-word">${esc(t.task_title)}</span><button class="ib" data-act="insp-close" aria-label="Fermer le détail" title="Fermer le détail">${ic("i-x")}</button></div>
      ${r.legacy ? `<span class="tag mu" style="justify-self:start">${ic("i-lock")}Lecture seule</span>` : `<div class="tx-a">${quickAction(t)}</div>`}</div>
    <div class="tabs" role="tablist">${tabs.map(([k,l]) => `<button role="tab" data-act="tab" data-v="${k}" aria-selected="${S.tab === k}">${l}</button>`).join("")}</div>
    <div class="insp-b" role="tabpanel">${body}</div>`;
}
/* --- Page : vues Kanban et Graphe des tâches d’un run --- */
const viewSeg = () => `<div class="seg" role="group" aria-label="Vue des tâches">${[["list","i-rows","Liste"],["kanban","i-kanban","Kanban"],["graph","i-graph","Graphe des dépendances"],["timeline","i-clock","Timeline du run"]].map(([v, i, l]) =>
  `<button data-act="pview" data-v="${v}" aria-pressed="${S.pview === v}" aria-label="${l}" title="${l}">${ic(i)}</button>`).join("")}</div>`;
function kbCard(t){
  const dt = dTitles(t), sub = (t.status === "pending" || (t.status === "blocked" && !askOf(t)) || (t.status === "dispatched" && !askOf(t) && !latestStatus(t))) ? "" : agSub(t);
  return `<button class="kb-c" data-act="select-task" data-id="${t.id}" data-st="${t.status}" ${S.selTask === t.id ? 'aria-current="true"' : ""} title="${esc(t.task_title)}">
    <span class="kb-t">${esc(t.task_title)}</span>
    ${sub ? `<span class="kb-s">${sub}</span>` : ""}
    <span class="kb-f">${agMeta(t)}</span></button>`;
}
function kanbanHtml(all){
  const KB_FLOW = ["pending","ready","dispatched","blocked","failed","completed"];   // flux : pas fait → fait
  const cols = KB_FLOW.filter(st => all.some(t => t.status === st));
  return `<div class="kb" data-scroll="tasks">${cols.map(st => { const items = all.filter(t => t.status === st);
    return `<section class="kb-col" aria-label="${ST_PLUR[st]}"><h3 class="kb-h">${stGlyph(st)}${ST_PLUR[st]}<span class="n">${items.length}</span></h3><div class="kb-l">${items.map(kbCard).join("")}</div></section>`; }).join("")}</div>`;
}
/* --- Graphe : un graphe par ensemble de tâches liées, couches ordonnées, chemin mis en évidence --- */
function graphComponents(all){
  const byId = new Map(all.map(t => [t.id, t])), adj = new Map(all.map(t => [t.id, new Set()]));
  all.forEach(t => t.deps.forEach(d => { if(byId.has(d)){ adj.get(t.id).add(d); adj.get(d).add(t.id); } }));
  const seen = new Set(), out = [];
  all.forEach(t => {
    if(seen.has(t.id)) return;
    const comp = [], stack = [t.id]; seen.add(t.id);
    while(stack.length){ const x = stack.pop(); comp.push(byId.get(x)); adj.get(x).forEach(y => { if(!seen.has(y)){ seen.add(y); stack.push(y); } }); }
    out.push(comp);
  });
  return out;
}
function graphNode(t, style){
  const rel = S.relTask && !S.relTask.has(t.id);
  return `<button class="gn ${rel ? "dim" : ""}" ${style ? `style="${style}"` : ""} data-act="select-task" data-id="${t.id}" data-st="${t.status}" ${S.selTask === t.id ? 'aria-current="true"' : ""} title="${esc(t.task_title)}">${stGlyph(t.status)}
    <span class="gn-b"><span class="gn-t">${esc(t.task_title)}</span><span class="gn-s"><span>${ST_ONE[t.status]}</span>${agMeta(t)}</span></span></button>`;
}
/* --- Graphe : Cytoscape.js dessine les liens, le zoom et le déplacement ; les tâches sont en HTML par-dessus,
   avec le même markup que les tâches indépendantes (même rendu, même thème). --- */
const GR = { NW:224, NH:62 };                   // taille des nœuds (px, avant zoom)
const ELK_LAYOUT = { "elk.algorithm":"layered", "elk.direction":"RIGHT", "elk.spacing.nodeNode":"14", "elk.layered.spacing.nodeNodeBetweenLayers":"70", "elk.layered.nodePlacement.bk.fixedAlignment":"BALANCED" };   // BALANCED : un parent se centre entre ses enfants
const LAYOUTS = new Map();   // forme de graphe -> { pos, H } : ELK ne repasse que si les dépendances changent
const graphHeight = H => Math.min(Math.max(H, 160) + 48, 480);
/* Forme d’un graphe : identifiants et dépendances internes (le statut ne change pas le placement) */
function graphSig(comp){
  const ids = new Set(comp.map(t => t.id));
  return comp.map(t => t.id + "<" + t.deps.filter(d => ids.has(d)).sort().join(",")).sort().join("|");
}
/* Placement ELK (elkjs, layered, de gauche à droite), calculé une fois par forme de graphe. Asynchrone : à l’arrivée,
   on redessine la page. elkjs est appelé directement, sans cytoscape-elk : son calcul serait lié à une instance
   Cytoscape qu’on refait à chaque rendu. */
let ELK_ENGINE = null;
const LAYOUT_JOBS = new Set();
function ensureLayout(sig, comp){
  if(LAYOUTS.has(sig) || LAYOUT_JOBS.has(sig)) return;
  LAYOUT_JOBS.add(sig);
  const ids = new Set(comp.map(t => t.id));
  ELK_ENGINE ||= new ELK();
  ELK_ENGINE.layout({
    id:"root", layoutOptions:ELK_LAYOUT,
    children: comp.map(t => ({ id:t.id, width:GR.NW, height:GR.NH })),
    edges: comp.flatMap(t => t.deps.filter(d => ids.has(d)).map(d => ({ id:d + ">" + t.id, sources:[d], targets:[t.id] })))
  }).then(g => {
    LAYOUTS.set(sig, { pos: Object.fromEntries(g.children.map(c => [c.id, { x:c.x + GR.NW / 2, y:c.y + GR.NH / 2 }])), H: g.height });
    LAYOUT_JOBS.delete(sig);
    render();
  }, err => { LAYOUT_JOBS.delete(sig); console.error("ELK : placement impossible", err); });   // pas de redessin : évite une boucle
}
const CY = new Map();    // clé de graphe -> { cy }
let GRAPHS = {};         // graphes du rendu courant : clé -> { comp, sig }
const cssv = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const colorCtx = document.createElement("canvas").getContext("2d");
const colorOf = n => { colorCtx.fillStyle = "#000"; colorCtx.fillStyle = cssv(n) || "#000"; return colorCtx.fillStyle; };   // valeur que Cytoscape sait lire
function cyStyle(){
  const C = colorOf;
  return [
    // nœuds invisibles : ils ancrent les liens et reçoivent les clics ; la tâche elle-même est dessinée en HTML
    { selector:"node", style:{ shape:"round-rectangle", width:GR.NW, height:GR.NH, opacity:0 } },
    { selector:"edge", style:{ width:1.4, "curve-style":"round-taxi", "taxi-direction":"horizontal", "taxi-turn":"-35px","line-color":C("--muted"), "target-arrow-color":C("--muted"), "target-arrow-shape":"triangle", "arrow-scale":.9,
      "source-endpoint":"50% 0%", "target-endpoint":"-50% 0%", opacity:.55, events:"no" } },
    { selector:"edge[?done]", style:{ "line-color":C("--ok"), "target-arrow-color":C("--ok"), opacity:.75 } },
    { selector:"edge.hl", style:{ "line-color":C("--focus"), "target-arrow-color":C("--focus"), width:1.9, opacity:1 } },
    { selector:"edge.dim", style:{ opacity:.18 } }
  ];
}
function cyElements(comp, pos){
  const ids = new Set(comp.map(t => t.id));
  return [
    ...comp.map(t => ({ group:"nodes", data:{ id:t.id }, position: pos[t.id] })),
    ...comp.flatMap(t => t.deps.filter(d => ids.has(d)).map(d => ({ group:"edges", data:{ id:d + ">" + t.id, source:d, target:t.id, done:taskById(d).status === "completed" ? 1 : 0 } })))
  ];
}
/* Chemin du nœud sélectionné : liens surlignés, le reste estompé (les tâches estompées sont marquées dans graphNode) */
function applySel(cy){
  cy.batch(() => {
    cy.edges().removeClass("dim hl");
    if(S.relTask) cy.edges().forEach(e => e.addClass(S.relTask.has(e.source().id()) && S.relTask.has(e.target().id()) ? "hl" : "dim"));
  });
}
/* Pose chaque graphe dans son bloc (voir graphHtml). La page est reconstruite à chaque rendu : on refait donc l’instance
   et on lui rend zoom et déplacement. Ne pas déplacer le conteneur : Cytoscape coupe ses écouteurs souris dès qu’il
   quitte le DOM. Le calque des tâches suit Cytoscape à chaque changement de vue (événement viewport). */
function mountGraphs(app){
  const next = new Map();
  app.querySelectorAll(".gr-cy[data-cy]").forEach(el => {
    const key = el.dataset.cy, { comp, sig } = GRAPHS[key], prev = CY.get(key), known = LAYOUTS.get(sig);
    if(!known) return;                           // placement ELK en cours : le bloc reste vide jusqu’au rendu suivant
    const view = prev ? { zoom: prev.cy.zoom(), pan: prev.cy.pan() } : null;
    if(prev) prev.cy.destroy();
    const ov = el.parentElement.querySelector(".gr-ov");
    const cy = cytoscape({ container:el, elements:cyElements(comp, known.pos), style:cyStyle(), layout:{ name:"preset" },
      minZoom:.25, maxZoom:2.5, wheelSensitivity:.3, boxSelectionEnabled:false, autoungrabify:true });
    const sync = () => { const p = cy.pan(); ov.style.transform = `translate(${p.x}px,${p.y}px) scale(${cy.zoom()})`; };
    cy.on("viewport", sync);
    if(view){ cy.zoom(view.zoom); cy.pan(view.pan); }
    else { // taille réelle : la box la plus à gauche est sur le bord gauche, comme les tâches indépendantes
      // calé sur les positions ELK (celles du HTML), pas sur la boîte Cytoscape qui déborde de 1 px
      const xs = Object.values(known.pos), left = Math.min(...xs.map(p => p.x - GR.NW / 2)), top = Math.min(...xs.map(p => p.y - GR.NH / 2)),
        h = Math.max(...xs.map(p => p.y + GR.NH / 2)) - top, y = h + 48 <= cy.height() ? (cy.height() - h) / 2 : 24;
      cy.zoom(1); cy.pan({ x: -left, y: y - top }); }
    sync();
    cy.on("tap", "node", e => showDetail(e.target.id(), "report"));
    cy.on("tap", e => { if(e.target === cy && S.selTask){ S.selTask = null; render(); } });   // clic dans le vide : on ignore la sélection (le zoom et le déplacement sont gardés)
    cy.on("mouseover", "node", () => { el.style.cursor = "pointer"; });
    cy.on("mouseout", "node", () => { el.style.cursor = ""; });
    applySel(cy);
    next.set(key, { cy });
  });
  CY.forEach((g, k) => { if(!next.has(k)) g.cy.destroy(); });   // graphes disparus (autre vue, autre run, placement en cours)
  CY.clear();
  next.forEach((g, k) => CY.set(k, g));
}
function graphHtml(all){
  const { NW, NH } = GR;
  GRAPHS = {};
  const comps = graphComponents(all), linked = comps.filter(c => c.length > 1), solo = comps.filter(c => c.length === 1).map(c => c[0]);
  // chemin du nœud sélectionné : ses prérequis et ses suites
  S.relTask = null;
  if(S.selTask && all.some(t => t.id === S.selTask)){
    const rel = new Set([S.selTask]), up = id => taskById(id).deps.forEach(d => { if(!rel.has(d) && taskById(d)){ rel.add(d); up(d); } }), down = id => all.forEach(t => { if(t.deps.includes(id) && !rel.has(t.id)){ rel.add(t.id); down(t.id); } });
    up(S.selTask); down(S.selTask); if(rel.size > 1) S.relTask = rel;
  }
  const blocks = linked.map((comp, ci) => {
    const sig = graphSig(comp), ids = new Set(comp.map(t => t.id)), c = counts(comp), roots = comp.filter(t => !t.deps.some(d => ids.has(d)));
    const key = S.selRun + "#" + ci, known = LAYOUTS.get(sig);
    GRAPHS[key] = { comp, sig };
    ensureLayout(sig, comp);
    // ELK donne le centre des nœuds ; le HTML se pose au coin haut-gauche
    const nodes = known ? comp.map(t => graphNode(t, `left:${known.pos[t.id].x - NW / 2}px;top:${known.pos[t.id].y - NH / 2}px;width:${NW}px;height:${NH}px`)).join("") : "";
    return `<section class="gr-c" aria-label="Graphe ${ci + 1}"><div class="gr-h"><b class="ellip" title="${esc(roots.map(r => r.task_title).join(" + "))}">${esc(roots[0].task_title)}${roots.length > 1 ? " + " + (roots.length - 1) : ""}</b><span>${c.completed}/${c.total}</span>${bar(c)}${known ? `<div class="seg gr-tools" role="group" aria-label="Cadrage du graphe"><button data-act="gr-100" data-key="${esc(key)}" aria-label="Zoom 100 %" title="Taille réelle : les boîtes ont la taille de la page">${ic("i-zoom-100")}</button><button data-act="gr-fit" data-key="${esc(key)}" aria-label="Tout voir" title="Cadrer tout le graphe">${ic("i-fit")}</button></div>` : ""}</div>
      <div class="gr-box" style="height:${graphHeight(known ? known.H : 200)}px"><div class="gr-cy" data-cy="${esc(key)}"></div><div class="gr-ov">${nodes}</div></div></section>`;
  }).join("");
  const soloHtml = solo.length ? `<section class="gr-c" aria-label="Tâches indépendantes"><div class="gr-h"><b>Tâches indépendantes</b><span>${solo.length}</span></div><div class="gr-solo">${solo.map(t => graphNode(t, `width:${NW}px;height:${NH}px`)).join("")}</div></section>` : "";
  const none = !linked.length;
  return `<div class="gr" data-scroll="tasks">${none ? `<div class="calm" style="margin:-20px -20px 20px"><div><b>Pas de dépendances</b>Les tâches de ce run sont indépendantes : rien à relier.</div></div>` : ""}${blocks}${soloHtml}</div>`;
}
function viewPage(){
  const head = `<div class="hd"><div class="hd-r1"><h1>Listes de tâches</h1><span class="grow"></span><button class="ib" data-act="refresh" aria-label="Rafraîchir" title="Rafraîchir">${ic("i-refresh", S.refreshing ? "spin" : "")}</button></div>
    <div class="hd-r2"><div class="seg" role="group" aria-label="Filtre des listes"><button data-act="filter" data-v="actifs" aria-pressed="${S.filter === "actifs"}">Actifs</button><button data-act="filter" data-v="tous" aria-pressed="${S.filter === "tous"}">Tous</button></div><span class="upd">Dernière mise à jour <time>${clock(S.updatedAt)}</time></span></div></div>`;
  if(S.scenario === "loading") return skPage(head);
  if(S.scenario === "error") return `<div class="scroll"><div style="max-width:420px;margin:40px auto">${errorState()}</div></div>`;
  const rs = allRuns();
  const score = r => runTodo(r) ? 3 : counts(runTasks(r)).dispatched ? 2 : runActive(r) ? 1 : 0;
  rs.sort((a,b) => score(b)-score(a) || runUpdated(b)-runUpdated(a));
  if(!rs.length) return `<div class="scroll"><div class="state">${ic("i-check-c")}<h2>Aucune liste active</h2><p>Les listes de tâches lancées par tes agents apparaissent ici dès que leur première tâche est créée.</p><button class="btn" data-act="filter" data-v="tous">Afficher toutes les listes (${allRuns().length})</button></div></div>`;
  if(!S.selRun || !rs.some(r => r.id === S.selRun)) { S.selRun = rs[0].id; S.selTask = null; }
  const rf = `<button class="ib" data-act="refresh" aria-label="Rafraîchir" title="Rafraîchir · dernière mise à jour ${clock(S.updatedAt)}">${ic("i-refresh", S.refreshing ? "spin" : "")}</button>`;


  const r = runById(S.selRun), all = sortedTasks(r), c = counts(all);
  const shown = S.pf ? all.filter(t => t.status === S.pf) : all;
  if(S.selTask && !all.some(t => t.id === S.selTask)) S.selTask = null;
  const sel = S.selTask ? taskById(S.selTask) : null;
  let mid;
  if(!all.length){
    const ms = DATA.messages.filter(m => m.run_id === r.id && !isReply(m));
    mid = `<div class="scroll" data-scroll="tasks"><div class="calm"><div><b>Pas de tâche</b>Ce run ne contient que du courrier.</div></div>${ms.map(msgCard).join("")}</div>`;
  } else if(S.pview === "kanban") mid = kanbanHtml(all);
  else if(S.pview === "graph") mid = graphHtml(all);
  else if(S.pview === "timeline") mid = `<div class="scroll tl-run" data-scroll="tasks">${timeline(all, DATA.messages.filter(m => m.run_id === r.id && !isReply(m)), true)}</div>`;
  else mid = `<div class="scroll" data-scroll="tasks">${shown.length ? shown.map(t => tkRow(t, "page")).join("") : `<div class="calm"><div>Aucune tâche ${ST_PLUR[S.pf].toLowerCase()} dans ce run.</div></div>`}</div>`;
  return (S.scenario === "stale" ? errBar() : "") + `<div class="pg no-insp single ${S.scenario === "stale" ? "stale" : ""}">
    <section class="pg-m"><div class="pr-h"><div class="pr-t"><h2 title="${r.id}">${esc(runTitle(r))}</h2>${r.legacy ? `<span class="tag mu">${ic("i-lock")}Lecture seule</span>` : ""}<span class="grow"></span>${rf}</div>
      <div class="pr-s"><span>Dernière activité ${timeRel(runUpdated(r))}</span></div>
      ${c.total ? `<div class="pr-f">${S.pview === "list" ? chips(c, S.pf, "pf") : ""}${viewSeg()}</div>` : ""}</div>${mid}</section>
</div>`;
}

/* =====================================================================
   Rendu
   ===================================================================== */
let kbd = false;
addEventListener("keydown", () => { kbd = true; }, true);
addEventListener("pointerdown", () => { kbd = false; }, true);
function sig(el){ return el ? (el.dataset.act || "") + "|" + (el.dataset.key || el.dataset.id || el.dataset.v || "") + "|" + (el.dataset.reply || "") : ""; }
function render(opts = {}){
  const frame = $("#frame"), app = $("#app");
  frame.className = "frame frame-" + S.format;
  const scrolls = {}; app.querySelectorAll("[data-scroll]").forEach(e => scrolls[e.dataset.scroll] = [e.scrollTop, e.scrollLeft]);
  const pathOf = e => { const p = []; for(; e && e !== app; e = e.parentElement) p.unshift([...e.parentElement.children].indexOf(e)); return p.join("."); };
  const inner = [...app.querySelectorAll("*")].filter(e => !e.dataset.scroll && (e.scrollTop || e.scrollLeft)).map(e => [pathOf(e), e.scrollTop, e.scrollLeft]);
  const fs = app.contains(document.activeElement) ? sig(document.activeElement) : "";
  const draft = $("[data-reply]", app); if(draft) S.reply[draft.dataset.reply] = draft.value;
  app.innerHTML = S.format === "panel" ? viewPanel() : viewPage();
  mountGraphs(app);
  app.querySelectorAll("[data-scroll]").forEach(e => { if(!(opts.reset || []).includes(e.dataset.scroll)){ const [t, l] = scrolls[e.dataset.scroll] || [0, 0]; e.scrollTop = t; e.scrollLeft = l; } });
  if(!(opts.reset || []).length) inner.forEach(([p, t, l]) => { let e = app; for(const i of p.split(".")) e = e && e.children[+i]; if(e){ e.scrollTop = t; e.scrollLeft = l; } });
  if(opts.focusReply){ const ta = $("[data-reply]", app); if(ta) ta.focus(); }
  else if(kbd && fs && fs !== "||"){ const el = [...app.querySelectorAll("[data-act],[data-reply]")].find(e => sig(e) === fs); if(el) el.focus(); }
  if(S.flash){ const f = app.querySelector(`[data-fl="${S.flash}"]`); if(f){ f.scrollIntoView({ block:"center" }); const id = S.flash; setTimeout(() => { if(S.flash === id){ S.flash = null; f.classList.remove("flash"); } }, 1800); } else S.flash = null; }
}
let toastT;
function toast(msg){ const t = $("#toast"); t.textContent = msg; t.classList.add("on"); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove("on"), 2600); }

/* Réponse libre : zone de saisie sous la question (remplace « ouvrir le chat » de la maquette) */
function replyBox(m){
  if(S.replyOpen !== m.id) return "";
  return `<div class="reply"><textarea data-reply="${m.id}" aria-label="Ta réponse" placeholder="Ta réponse à l’agent">${esc(S.reply[m.id] || "")}</textarea>
    <div class="reply-a"><button class="btn pri" data-act="reply-send" data-id="${m.id}">${ic("i-send")}Envoyer</button><button class="btn" data-act="reply-cancel" data-id="${m.id}">Annuler</button><span>⌘↵ pour envoyer</span></div></div>`;
}

/* =====================================================================
   Données et actions : tout passe par le worker du plugin
   ===================================================================== */
async function loadOutput(id){
  S.out[id] = null; render();
  try { S.out[id] = (await orca.plugin.request("action", { kind:"output", id }, { timeoutMs: 30000 })).output || []; }
  catch(err){ S.out[id] = [{ role:"tool", text:"Lecture impossible : " + (err && err.message || err) }]; }
  render();
}
let lastSig = "", lastFocus = "";
function setData(d, fresh){
  if(!d) return;
  // rafraîchissement toutes les 5 s : rien n'a changé, on ne redessine pas (scroll, survol et saisie restent intacts)
  const sig = JSON.stringify({ ...d, updatedAt: 0 });
  if(sig === lastSig && S.scenario === "ok"){ S.updatedAt = d.updatedAt || Date.now(); return; }
  lastSig = sig;
  DATA = d; S.updatedAt = d.updatedAt || Date.now();
  if(fresh || S.scenario === "loading") S.scenario = "ok";
  render();
}
async function refresh(){
  if(S.refreshing) return; S.refreshing = true; render();
  try { const d = await orca.plugin.request("data.refresh", undefined, { timeoutMs: 120000 }); if(MODE !== "page" || !DATA.runs.length) setData(d, true); }
  catch(err){ S.scenario = DATA.runs.length ? "stale" : "error"; S.lastError = String(err && err.message || err); }
  finally { S.refreshing = false; render(); }
}
async function act(a, opts = {}){
  try { const r = await orca.plugin.request("action", a, { timeoutMs: opts.timeout || 60000 }); if(r && r.message && !opts.quiet) toast(r.message); return true; }
  catch(err){ toast("Échec : " + (err && err.message || err)); return false; }
}
function openPage(focus){
  if(S.format === "page"){ Object.assign(S, focusState(focus)); render({ reset:["tasks","insp","runs"] }); return; }
  act({ kind:"page", focus }, { quiet:true });
}
const focusState = f => !f ? {} : { selRun: f.runId || S.selRun, selTask: f.taskId || null, pf: null };
/* Détail d'une tâche : dans le panneau Tasks ; depuis la page, on sélectionne la tâche et le worker ouvre le panneau */
function showDetail(id, tab){
  S.selTask = id; S.tab = tab || "report";
  if(MODE === "tasks"){ S.detail = id; render({ reset:["insp"] }); return; }
  render();
  act({ kind:"panel", panel:"tasks", task:id, detail:true, tab:S.tab }, { quiet:true });
}

document.addEventListener("click", e => {
  const el = e.target.closest("[data-act]"); if(!el || el.disabled) return;
  const a = el.dataset.act, id = el.dataset.id, key = el.dataset.key, v = el.dataset.v;
  const t = id && id.startsWith("task_") ? taskById(id) : null;
  switch(a){
    case "toggle": S.open[key] = el.getAttribute("aria-expanded") !== "true"; render(); break;
    case "panel": S.panel = v; render({ reset:["inbox","tasks"] }); break;
    case "tf": S.tf = v || null; render({ reset:["tasks"] }); break;
    case "mf": S.mf = v || null; render({ reset:["inbox"] }); break;
    case "pview": S.pview = v; render({ reset:["tasks"] }); break;
    case "pf": S.pf = v || null; render({ reset:["tasks"] }); break;
    case "filter": S.filter = v; render({ reset:["runs"] }); break;
    case "refresh": refresh(); break;
    case "select-run": S.selRun = id; S.selTask = null; S.pf = null; S.tab = "report"; render({ reset:["tasks","insp"] }); break;
    case "insp-close": S.detail = null; render({ reset:["tasks"] }); break;
    case "select-task": showDetail(id, "report"); break;
    case "gr-100": { const g = CY.get(key); if(g) g.cy.zoom({ level:1, renderedPosition:{ x:g.cy.width() / 2, y:g.cy.height() / 2 } }); break; }
    case "gr-fit": { const g = CY.get(key); if(g) g.cy.fit(undefined, 24); break; }
    case "tab": S.tab = v; render({ reset:["insp"] }); break;
    case "open-task": markTaskRead(t); openPage({ runId: t.run_id, taskId: id, tab: "report" }); break;
    case "open-run": openPage({ runId: id }); break;
    case "open-page": openPage(null); break;
    case "archive": { const r = runById(id); r.archived = !!v; render(); act({ kind:"archive", id, value: !!v }); break; }
    case "go-task":
      if(S.format === "panel") openPage({ runId: t.run_id, taskId: id, tab: v || "report" });
      else { S.selRun = t.run_id; showDetail(id, v); }
      break;
    case "answer": {
      const q = DATA.messages.find(x => x.id === id); S.replyOpen = id;
      if(S.format === "page"){ S.selRun = q.run_id; showDetail(q.payload.taskId, "messages"); }
      else if(MODE === "inbox"){ S.mf = null; S.item = id; render({ reset:["inbox"], focusReply:true }); }
      else { S.replyOpen = id; showDetail(q.payload.taskId, "messages"); }   // plugin Runs : la question se répond dans la timeline de la tâche
      break; }
    case "open-worker": markTaskRead(t); showDetail(id, "workers"); break;
    case "group": S.group = S.group === "run" ? "state" : "run"; render({ reset:["tasks"] }); break;
    case "open-item": S.item = id; render({ reset:["inbox"] }); break;
    case "item-back": S.item = null; render({ reset:["inbox"] }); break;
    case "item-close": { const m = DATA.messages.find(x => x.id === id); m.closed = true; m.read = 1; render(); act({ kind:"close", id }); break; }
    case "item-snooze": { const m = DATA.messages.find(x => x.id === id); m.snoozeUntil = Date.now() + 3600000; S.item = null; render(); act({ kind:"snooze", id }); break; }
    case "item-reopen": { const m = DATA.messages.find(x => x.id === id); m.closed = false; m.snoozeUntil = 0; if(m.type === "escalation") m.read = 0; render(); act({ kind:"reopen", id }, { quiet:true }); break; }
    case "item-delete": { const m = DATA.messages.find(x => x.id === id); m.deleted = true; if(S.item === id) S.item = null; render({ reset:["inbox"] }); act({ kind:"delete", id }); break; }
    case "answer-opt": { const q = DATA.messages.find(x => x.id === id); postReply(q, q.payload.options[+v]); break; }
    case "reply-open": S.replyOpen = id; render({ focusReply:true }); break;
    case "reply-cancel": S.replyOpen = null; delete S.reply[id]; render(); break;
    case "reply-send": { const ta = $(`[data-reply="${id}"]`), text = ta ? ta.value.trim() : ""; if(!text){ ta && ta.focus(); break; } postReply(DATA.messages.find(x => x.id === id), text); break; }
    case "mark-read": DATA.messages.find(x => x.id === id).read = 1; render(); break;
    case "output": if(S.out[id] !== undefined){ delete S.out[id]; render(); } else loadOutput(id); break;
    case "retry": act({ kind:"retry", id }, { timeout: 120000 }); break;
    case "stop": act({ kind:"stop", id }); break;
  }
});
document.addEventListener("keydown", e => {
  const ta = e.target.closest && e.target.closest("[data-reply]");
  if(ta && e.key === "Enter" && (e.metaKey || e.ctrlKey)){ e.preventDefault(); $(`[data-act="reply-send"][data-id="${ta.dataset.reply}"]`).click(); }
});

async function postReply(q, text){
  if(!await act({ kind:"reply", id:q.id, text })) return;
  q.read = 1; S.replyOpen = null; delete S.reply[q.id];
  // affichage immédiat ; la prochaine collecte apporte la vraie réponse
  DATA.messages.push({ id:"local_" + Date.now(), run_id:q.run_id, type:"status", thread_id:q.id, read:1, sequence:0, payload:{}, created_at:new Date().toISOString(), subject:"Re: " + q.subject, body:text });
  render();
}
setInterval(() => document.querySelectorAll("time[data-ts]").forEach(el => { const ts = +el.dataset.ts; el.textContent = el.dataset.m === "dur" ? dur(Date.now() - ts) : el.dataset.m === "short" ? shortAgo(ts) : rel(ts); }), 15000);

if(MODE !== "page") orca.plugin.on("data.updated", () => orca.plugin.request("data.get").then(d => setData(d, true)).catch(() => {}));
/* Navigation entre les deux panneaux : le worker ouvre l’autre panneau et lui dit quoi montrer */
orca.plugin.on("panel.focus", f => {
  if(!f || f.panel !== MODE) return;
  if(MODE === "inbox" && f.item){ S.mf = null; S.item = f.item; if(f.reply) S.replyOpen = f.item; render({ reset:["inbox"], focusReply:!!f.reply }); }
  if(MODE === "tasks" && f.task && f.detail){ S.detail = f.task; S.tab = f.tab || "report"; render({ reset:["insp"] }); return; }
  if(MODE === "tasks" && f.task){ const t = taskById(f.task); S.tf = null; if(t) S.open["g:" + t.status] = true; S.flash = f.task; render({ reset:["tasks"] }); }
});
if(MODE === "page"){
  // La page affiche le dump de son document (.orca-runs : JSON compressé en gzip) ; le worker le réécrit à chaque collecte
  if(orca.document) orca.document.onDidChange(async doc => {
    const bytes = doc.content && doc.content.kind === "bytes" ? doc.content.bytes : null;
    if(!bytes || !bytes.byteLength) return;
    try {
      const d = JSON.parse(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"))).text());
      setData(d, true);
      const f = d.focus, fs = f && JSON.stringify(f);
      if(f && f.taskId && fs !== lastFocus){ lastFocus = fs; showDetail(f.taskId, f.tab); }
    }
    catch { S.scenario = DATA.runs.length ? "stale" : "error"; render(); }
  });
  orca.on("theme", () => CY.forEach(g => g.cy && g.cy.style(cyStyle())));   // couleurs relues au changement de thème
  orca.plugin.on("focus", f => { Object.assign(S, focusState(f)); render({ reset:["tasks","insp","runs"] }); });
  orca.plugin.request("focus.get").then(f => { if(f){ Object.assign(S, focusState(f)); render(); } }).catch(() => {});
}
render();
if(MODE === "page") refresh();
else orca.plugin.request("data.get").then(d => setData(d, false)).catch(() => {}).finally(refresh);



