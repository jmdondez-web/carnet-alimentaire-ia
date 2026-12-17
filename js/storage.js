// ========== STORAGE MODULE - VERSION COMPLÈTE ==========

export const KEYS = {
  REPAS: "carnet_repas",
  MEDS: "carnet_medicaments",
  WATER: "carnet_eau_historique",
  WATER_GOAL: "carnet_water_goal",
  DARK_MODE: "carnet_dark_mode",
  HEALTH: "carnet_health_conditions",
  ALLERGIES: "carnet_allergies",
  REPAS_DRAFT: "carnet_repas_draft"
};

// === CLÉS DE DATE LOCALES (testées : tests/run-tests.mjs) ===
// toISOString() donne l'heure UTC : en Belgique, un repas « sur le pouce »
// enregistré à 00h30 local portait l'heure (ou la date) de la veille UTC.
// Ces helpers rendent la date et l'heure LOCALES du téléphone.
export function localDateISO(date) {
  const d = date || new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}

export function localDatetimeISO(date) {
  const d = date || new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

// === REPAS ===
export function loadRepas() {
  const stored = localStorage.getItem(KEYS.REPAS);
  return stored ? JSON.parse(stored) : [];
}

export function saveRepas(repas) {
  localStorage.setItem(KEYS.REPAS, JSON.stringify(repas));
}

// === BROUILLON REPAS EN COURS (mode à table) ===
export function loadRepasDraft() {
  const stored = localStorage.getItem(KEYS.REPAS_DRAFT);
  return stored ? JSON.parse(stored) : { items: [] };
}

export function saveRepasDraft(draft) {
  localStorage.setItem(KEYS.REPAS_DRAFT, JSON.stringify(draft));
}

export function clearRepasDraft() {
  localStorage.removeItem(KEYS.REPAS_DRAFT);
}

// === AIDES PURES (testées : tests/run-tests.mjs) ===
// Tri d'affichage de l'historique : chronologie inverse (récent d'abord),
// indépendamment de l'ordre de saisie — un repas encodé tardivement avec
// l'heure du matin doit s'afficher à sa vraie place. Les repas sans date
// valide partent en fin de liste. Aucune mutation de la liste d'origine.
export function sortMealsByDatetimeDesc(repas) {
  return [...(repas || [])].sort(function(a, b) {
    const ta = new Date(a.datetime).getTime();
    const tb = new Date(b.datetime).getTime();
    if (isNaN(ta) && isNaN(tb)) return 0;
    if (isNaN(ta)) return 1;
    if (isNaN(tb)) return -1;
    return tb - ta;
  });
}

// Remplace le repas portant cet id, position conservée (le tri se fait à
// l'affichage). Fusionne les champs du repas mis à jour sur l'existant.
// Id introuvable → liste inchangée (copie). Aucune mutation.
export function updateMealInList(repas, updatedMeal) {
  if (!updatedMeal || updatedMeal.id == null) return [...(repas || [])];
  return (repas || []).map(function(m) {
    return m.id === updatedMeal.id ? { ...m, ...updatedMeal } : m;
  });
}

// Suppression d'un repas de la liste (ne touche ni l'eau ni les listes de santé)
export function removeMealFromList(repas, id) {
  return (repas || []).filter(m => m.id !== id);
}

// === MÉDICAMENTS ===
export function loadMeds() {
  const stored = localStorage.getItem(KEYS.MEDS);
  return stored ? JSON.parse(stored) : [];
}

export function saveMeds(meds) {
  localStorage.setItem(KEYS.MEDS, JSON.stringify(meds));
}

// === EAU ===
export function loadWaterHistory() {
  const stored = localStorage.getItem(KEYS.WATER);
  return stored ? JSON.parse(stored) : {};
}

export function saveWaterHistory(history) {
  localStorage.setItem(KEYS.WATER, JSON.stringify(history));
}

// === OBJECTIF D'EAU QUOTIDIEN (cl) — réglable dans les Paramètres ===
// Pur, testé : 150 par défaut (repère PNNS ~1,5 l/jour), borné 50–500 cl,
// valeur non numérique, vide ou négative → 150.
export function normalizeWaterGoal(v) {
  const n = Math.round(Number(v));
  if (!isFinite(n) || n <= 0) return 150;
  return Math.min(500, Math.max(50, n));
}

export function loadWaterGoal() {
  try {
    return normalizeWaterGoal(localStorage.getItem(KEYS.WATER_GOAL));
  } catch (e) {
    return 150; // hors navigateur (tests Node) : défaut PNNS
  }
}

export function saveWaterGoal(cl) {
  localStorage.setItem(KEYS.WATER_GOAL, String(normalizeWaterGoal(cl)));
}

// === MODE SOMBRE ===
export function loadDarkMode() {
  return localStorage.getItem(KEYS.DARK_MODE) === "true";
}

export function saveDarkMode(isDark) {
  localStorage.setItem(KEYS.DARK_MODE, isDark);
}

// === PROBLÈMES DE SANTÉ ===
export function loadHealthConditions() {
  const stored = localStorage.getItem(KEYS.HEALTH);
  return stored ? JSON.parse(stored) : [];
}

export function saveHealthConditions(conditions) {
  localStorage.setItem(KEYS.HEALTH, JSON.stringify(conditions));
}

// === ALLERGIES & INTOLÉRANCES ===
export function loadAllergies() {
  const stored = localStorage.getItem(KEYS.ALLERGIES);
  return stored ? JSON.parse(stored) : [];
}

export function saveAllergies(allergies) {
  localStorage.setItem(KEYS.ALLERGIES, JSON.stringify(allergies));
}
