import { loadWaterHistory, saveWaterHistory, localDateISO, loadWaterGoal } from './storage.js';

// history : { "YYYY-MM-DD": [ {cl: 33, time: "14:32", type: "eau"}, ... ] }
// Types de boissons : "eau" (hydratation, comptée dans l'objectif), "sucre" (sucrées), "alcool".
// Migration : ancien format { "YYYY-MM-DD": 153 } → [{cl:153, time:"12:00"}], et entrées
// sans champ `type` (versions antérieures) sont traitées comme de l'eau.
export const DRINK_TYPES = {
  eau: { emoji: "💧", label: "Eau", color: "var(--green)" },
  sucre: { emoji: "🥤", label: "Boisson sucrée", color: "var(--amber)" },
  alcool: { emoji: "🍷", label: "Alcool", color: "var(--red)" }
};

// Pur, testé : type de boisson connu sinon "eau" (compatibilité anciennes entrées).
export function drinkTypeOf(entry) {
  return (entry && DRINK_TYPES[entry.type]) ? entry.type : "eau";
}

let history = {};

// Objectif d'eau quotidien personnalisé (cl) — réglable dans les Paramètres,
// défaut 150 (repère PNNS). La normalisation (borne 50-500) vit dans storage.js.
export function getWaterGoal() {
  return loadWaterGoal();
}

function migrateOld(entry) {
  if (Array.isArray(entry)) return entry;
  if (typeof entry === "number") return [{ cl: entry, time: "12:00", migrated: true }];
  return [];
}

export function initWater() {
  const raw = loadWaterHistory();
  history = {};
  let changed = false;
  for (const [date, entry] of Object.entries(raw)) {
    const migrated = migrateOld(entry);
    history[date] = migrated;
    if (migrated !== entry) changed = true;
  }
  if (changed) saveWaterHistory(history);
}

// Pur, testé : totaux {eau, sucre, alcool} pour une date. `entries` injectable pour les tests.
export function getDailyTotals(date = null, entries = null) {
  const targetDate = date || localDateISO();
  const list = entries !== null ? (entries || []) : (history[targetDate] || []);
  const totals = { eau: 0, sucre: 0, alcool: 0 };
  for (const e of list) totals[drinkTypeOf(e)] += (e.cl || 0);
  return totals;
}

export function getWaterTotal(date = null) {
  return getDailyTotals(date).eau;
}

export function addWater(cl, date = null, time = null, type = "eau") {
  const targetDate = date || localDateISO();
  const targetTime = time || new Date().toTimeString().slice(0, 5);
  if (!Array.isArray(history[targetDate])) history[targetDate] = migrateOld(history[targetDate]);
  history[targetDate].push({ cl, time: targetTime, type: drinkTypeOf({ type }) });
  saveWaterHistory(history);
  return getWaterTotal(targetDate);
}

export function resetWater(date = null) {
  const targetDate = date || localDateISO();
  history[targetDate] = [];
  saveWaterHistory(history);
  return 0;
}

export function getWaterHistory(lastDays = 7) {
  const sortedDates = Object.keys(history).sort().reverse();
  return sortedDates.slice(0, lastDays).map(date => ({
    date,
    total: (history[date] || []).reduce((s, e) => s + (e.cl || 0), 0)
  }));
}

export function getWaterEntries(date = null) {
  const targetDate = date || localDateISO();
  return history[targetDate] || [];
}

export function updateWaterUI(totalElemId, progressElemId, date = null, extrasElemId = null) {
  const totals = getDailyTotals(date);
  const totalElem = document.getElementById(totalElemId);
  const progressElem = document.getElementById(progressElemId);
  const extrasElem = extrasElemId ? document.getElementById(extrasElemId) : null;

  const goal = getWaterGoal();
  const goalLabel = document.getElementById("waterGoalLabel");
  if (goalLabel) goalLabel.innerText = "/ " + goal + " cl";
  if (totalElem) totalElem.innerText = totals.eau;
  if (progressElem) {
    progressElem.max = goal;
    progressElem.value = Math.min(totals.eau, goal);
  }
  if (extrasElem) {
    const parts = [];
    if (totals.sucre > 0) parts.push("🥤 " + totals.sucre + " cl");
    if (totals.alcool > 0) parts.push("🍷 " + totals.alcool + " cl");
    extrasElem.innerText = parts.join(" · ");
  }
}

// Histogramme intra-journalier : une barre par prise, couleur selon le type, heure dessous.
export function renderWaterHistory(containerId) {
  const container = document.getElementById(containerId);
  if (!container) return;

  const entries = getWaterEntries();
  const totals = getDailyTotals(null, entries);

  if (entries.length === 0) {
    container.innerHTML = "<p class='water-hist-empty'>Aucune boisson enregistrée aujourd'hui</p>";
    return;
  }

  const extras = [];
  if (totals.sucre > 0) extras.push("🥤 " + totals.sucre + " cl sucré");
  if (totals.alcool > 0) extras.push("🍷 " + totals.alcool + " cl alcool");
  const extrasText = extras.length ? " · " + extras.join(" · ") : "";

  const maxCl = Math.max(...entries.map(e => e.cl || 0));
  const bars = entries.map(e => {
    const h = Math.max(8, Math.round((e.cl / maxCl) * 100));
    const t = DRINK_TYPES[drinkTypeOf(e)];
    return `<div class="water-hist-bar" title="${e.cl} cl · ${t.label} · ${e.time}">
      <div class="water-hist-col" style="height:${h}%;background:${t.color}"><span>${e.cl}</span></div>
      <span class="water-hist-time">${e.time}</span>
    </div>`;
  }).join("");

  container.innerHTML =
    `<h3>📊 Boissons du jour <span class="water-hist-total">— ${totals.eau} cl d'eau${extrasText}</span></h3>
     <div class="water-hist">${bars}</div>
     <p class="water-hist-scale">Hauteur ∝ quantité · couleur : eau 💧, sucré 🥤, alcool 🍷 · heure de la prise dessous</p>`;
}
