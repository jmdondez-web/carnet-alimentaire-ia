// Tendances alimentaires : stats locales + critique locale OU IA externe.
// Transparence obligatoire : le badge signale TOUJOURS quel type d'analyse a produit la critique.
// Fonctions pures exportées (tests : tests/run-tests.mjs) — pas de DOM ni localStorage dedans.
import * as Storage from './storage.js';
import { localDateISO } from './storage.js';
import { getIASettings, hasValidAPIKey } from './ia-settings.js';
import { analyseTendances } from './ia-external.js';
import { drinkTypeOf } from './water.js';

// HYPOTHÈSE PORTEUR DU PRODUIT : sans grammage indiqué, chaque aliment mentionné
// compte pour UNE portion individuelle standard (ex. 1 part de fruit, 1 tranche de pain).
// Les quantités explicites ne sont pas encore parsées (limite assumée, documentée).
export const FAMILLES = [
  { nom: "Fruits & légumes", mots: ["fruit", "legume", "salade", "tomate", "pomme", "banane", "orange", "poire", "carotte", "brocoli", "epinard", "courgette", "haricot", "lentille", "chou", "soupe", "crudite", "potiron", "radis", "concombre", "fraise", "framboise", "citron", "pamplemousse", "avocat"] },
  { nom: "Féculents & céréales", mots: ["pain", "riz", "pate", "pomme de terre", "patate", "semoule", "ble", "boulgour", "quinoa", "avoine", "cereal", "bagel", "tartine", "croissant", "brioche", "polenta", "gnocchi"] },
  { nom: "Produits laitiers", mots: ["yaourt", "lait", "fromage", "beurre", "creme", "kefir", "faisselle"] },
  { nom: "Viande, poisson, œufs", mots: ["viande", "poulet", "boeuf", "porc", "agneau", "poisson", "saumon", "thon", "cabillaud", "jambon", "steak", "escalope", "oeuf", "crevette", "moule"] },
  { nom: "Plats gras ou sucrés", mots: ["frite", "pizza", "burger", "hamburger", "kebab", "snack", "chips", "chocolat", "cookie", "gateau", "patisserie", "bonbon", "sucre", "soda", "coca", "biere", "vin", "alcool", "aperitif", "charcuterie"] }
];

export function normalize(t) {
  return (t || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

// Jours réellement couverts par les données (premier → dernier enregistrement
// de la période, inclusifs). Les moyennes divisent par CE nombre et non par la
// période entière : 3 repas et 100 cl saisis hier ne doivent pas s'afficher
// comme 0,1 repas/jour et 3 cl/jour sur une période de 30 jours.
function joursUtilisation(mealDates, waterDates, days) {
  const all = (mealDates || []).concat(waterDates || []).filter(Boolean);
  if (all.length === 0) return 1;
  const min = all.reduce(function(a, b) { return a < b ? a : b; });
  const max = all.reduce(function(a, b) { return a > b ? a : b; });
  let j = Math.round((new Date(max).getTime() - new Date(min).getTime()) / 86400000) + 1;
  if (j < 1) j = 1;
  if (days && j > days) j = days;
  return j;
}

export function computeStats(days, data, now) {
  const meals = (data && data.meals) || [];
  const waterRaw = (data && data.water) || {};
  // Paramètre now injectable pour les tests (déterminisme) ; Date.now() en production.
  const ref = now || Date.now();
  const limit = days ? ref - days * 86400000 : 0;
  const filtered = meals.filter(function(m) {
    return new Date(m.datetime).getTime() >= limit;
  });

  // Portions standard : 1 portion par famille mentionnée par repas.
  const famCounts = FAMILLES.map(function(f) {
    return {
      nom: f.nom,
      portions: filtered.filter(function(m) {
        const t = normalize(m.text);
        return f.mots.some(function(w) { return t.includes(normalize(w)); });
      }).length
    };
  });

  let waterSum = 0;
  let alcoolJours = 0;
  const waterDates = [];
  for (const entry of Object.entries(waterRaw)) {
    if (days) {
      const lim = localDateISO(new Date(ref - days * 86400000));
      if (entry[0] < lim) continue;
    }
    let jourEau = 0;
    let jourAlcool = 0;
    if (Array.isArray(entry[1])) {
      for (const e of entry[1]) {
        const t = drinkTypeOf(e);
        if (t === "eau") jourEau += (e.cl || 0);
        else if (t === "alcool") jourAlcool += (e.cl || 0);
      }
    } else if (typeof entry[1] === "number") {
      jourEau = entry[1]; // ancien format : total du jour traité comme eau
    }
    if (jourEau + jourAlcool <= 0 && !Array.isArray(entry[1])) continue;
    waterSum += jourEau;
    if (jourAlcool > 0) alcoolJours += 1;
    waterDates.push(entry[0]);
  }

  // Étendue réelle des données : repas + eau de la période.
  const mealDates = filtered.map(function(m) { return (m.datetime || "").slice(0, 10); });
  const nbJours = joursUtilisation(mealDates, waterDates, days);

  let span = days;
  if (!span) {
    const dates = mealDates.concat(waterDates);
    if (dates.length) {
      const min = Math.min.apply(null, dates.map(function(d) { return new Date(d).getTime(); }));
      span = Math.max(1, Math.ceil((ref - min) / 86400000));
    } else span = 1;
  }

  return {
    days: days || span,              // période analysée (étiquette)
    joursUtilisation: nbJours,        // jours avec des données dans la période
    meals: filtered,
    famCounts: famCounts,
    avgRepas: filtered.length / nbJours,
    avgEau: waterSum / nbJours,
    alcoolJours: alcoolJours,
    satiete: {
      insuffisant: filtered.filter(m => m.satiety === "insuffisant").length,
      correct: filtered.filter(m => m.satiety === "correct").length,
      excessif: filtered.filter(m => m.satiety === "excessif").length
    },
    alertes: filtered.filter(function(m) { return !!m.interactionDetected; }).length
  };
}

export function critiqueLocale(stats, waterGoal = 150) {
  const L = [];
  L.push("Points observés sur la période (" + stats.days + " jours, dont " + stats.joursUtilisation + " avec des données) :");
  L.push("Hypothèse : sans grammage, chaque aliment vaut une portion individuelle standard.");
  const nb = stats.meals.length;
  if (nb === 0) {
    L.push("- Aucun repas enregistré sur la période : impossible de dégager une tendance.");
  } else {
    L.push("- " + nb + " repas enregistrés, soit " + stats.avgRepas.toFixed(1) + "/jour sur tes " + stats.joursUtilisation + " jour(s) d'utilisation.");
    const fl = stats.famCounts.filter(function(f) { return f.nom === "Fruits & légumes"; })[0];
    if (nb >= 5 && fl && fl.portions / nb < 0.5) {
      L.push("- Fruits & légumes présents dans moins d'un repas sur deux : le repère PNNS est de 5 portions par jour.");
    }
    const gras = stats.famCounts.filter(function(f) { return f.nom === "Plats gras ou sucrés"; })[0];
    if (nb >= 5 && gras && gras.portions / nb > 0.4) {
      L.push("- Aliments gras ou sucrés fréquents (plus de 4 repas sur 10) : le PNNS recommande d'en limiter la fréquence.");
    }
    if (stats.avgEau > 0 && stats.avgEau < Math.round(waterGoal * 2 / 3)) {
      L.push("- Hydratation moyenne de " + Math.round(stats.avgEau) + " cl/jour sur tes jours d'utilisation, en dessous de ton objectif (" + waterGoal + " cl/jour).");
    } else if (stats.avgEau >= waterGoal) {
      L.push("- Hydratation moyenne conforme à ton objectif (" + waterGoal + " cl/jour).");
    }
    if (stats.alcoolJours > 0) {
      L.push("- Alcool relevé sur " + stats.alcoolJours + " jour(s) de la période (suivi éducatif, sans jugement).");
    }
    const sat = stats.satiete || {};
    const nbSat = (sat.insuffisant || 0) + (sat.correct || 0) + (sat.excessif || 0);
    if (nbSat > 0) {
      L.push("- Satiété déclarée sur " + nbSat + " repas : " + (sat.insuffisant || 0) + " « pas assez », " + (sat.correct || 0) + " « correct », " + (sat.excessif || 0) + " « trop ».");
      if (sat.excessif >= 3 && sat.excessif > sat.correct) {
        L.push("- Satiété « trop » fréquente : les portions sont peut-être systématiquement trop généreuses.");
      } else if (sat.insuffisant >= 3 && sat.insuffisant > sat.correct) {
        L.push("- Satiété « pas assez » fréquente : les portions sont peut-être insuffisantes ou les repas trop espacés.");
      }
    }
    if (stats.alertes > 0) {
      L.push("- " + stats.alertes + " alerte(s) d'interaction ou allergène relevée(s) dans l'historique.");
    }
  }
  L.push("");
  L.push("Analyse purement éducative, sans valeur médicale.");
  return L.join("\n");
}

// Critique IA externe : le prompt demande un format balisé. Pur, testé dans tests/run-tests.mjs.
// Convertit les balises en titres lisibles, tolère une balise en milieu de ligne (robustesse modèle).
export function formatCritiqueIA(raw) {
  return (raw || "").trim()
    .replace(/\[POSITIF\]/g, "✅ Points positifs :")
    .replace(/\[ATTENTION\]/g, "⚠️ Points d'attention :")
    .replace(/\[REPERE\]/g, "🎯 Repère PNNS :");
}

export function buildExternalPrompt(stats, waterGoal = 150) {
  const famText = stats.famCounts.map(function(f) { return f.nom + " : " + f.portions + " portions (standard)"; }).join("\n");
  const mealsText = stats.meals.slice(0, 80).map(function(m) {
    return "- " + m.text;
  }).join("\n");
  return "Période analysée : " + stats.days + " jours (jours avec données : " + stats.joursUtilisation + ")\n" +
    "Repas enregistrés : " + stats.meals.length + " (" + stats.avgRepas.toFixed(1) + "/jour d'utilisation)\n" +
    "Eau moyenne : " + Math.round(stats.avgEau) + " cl/jour d'utilisation (objectif personnalisé : " + waterGoal + " cl/jour)\n" +
    (stats.alcoolJours > 0 ? "Alcool relevé sur " + stats.alcoolJours + " jour(s) de la période\n" : "") +
    (stats.satiete && (stats.satiete.insuffisant + stats.satiete.correct + stats.satiete.excessif) > 0
      ? "Satiété déclarée : " + stats.satiete.insuffisant + " « pas assez », " + stats.satiete.correct + " « correct », " + stats.satiete.excessif + " « trop »\n"
      : "") +
    "Alertes d'interactions relevées : " + stats.alertes + "\n" +
    "HYPOTHÈSE : en l'absence de grammage indiqué, considère chaque aliment comme une portion individuelle standard.\n" +
    "Familles d'aliments détectées :\n" + famText + "\n\n" +
    "Descriptions des repas (les plus récents d'abord, max 80) :\n" + (mealsText || "Aucun");
}

function escapeHtml(str) {
  if (!str) return "";
  return String(str).replace(/[&<>]/g, function(m) {
    if (m === "&") return "&amp;";
    if (m === "<") return "&lt;";
    return "&gt;";
  });
}

function renderStats(stats) {
  const el = document.getElementById("trendsStats");
  if (!el) return;
  const cards = [
    { label: "Repas enregistrés", value: String(stats.meals.length) },
    { label: "Repas/jour (moy. utilisation)", value: stats.avgRepas.toFixed(1) },
    { label: "Eau/jour en cl (moy. utilisation)", value: String(Math.round(stats.avgEau)) },
    { label: "Alertes relevées", value: String(stats.alertes) }
  ];
  el.innerHTML = cards.map(function(c) {
    return "<div class='stat-card'><div class='stat-value'>" + c.value + "</div><div class='stat-label'>" + escapeHtml(c.label) + "</div></div>";
  }).join("") +
  "<p class='fam-note'>Moyennes calculées sur tes " + stats.joursUtilisation + " jour(s) avec des données, pas sur les " + stats.days + " jours de la période — les jours sans enregistrement ne sont pas comptés.</p>";

  const famEl = document.getElementById("trendsFamilies");
  if (famEl) {
    const max = Math.max.apply(null, stats.famCounts.map(function(f) { return f.portions; }).concat([1]));
    famEl.innerHTML = stats.famCounts.map(function(f) {
      const pct = Math.round(100 * f.portions / max);
      return "<div class='fam-row'><span class='fam-name'>" + escapeHtml(f.nom) + "</span>" +
        "<div class='fam-bar'><div class='fam-fill' style='width:" + pct + "%'></div></div>" +
        "<span class='fam-count'>≈ " + f.portions + " portions</span></div>";
    }).join("") +
    "<p class='fam-note'>Estimation : 1 portion individuelle standard par famille mentionnée (grammages non analysés).</p>";
  }
}

function setBadge(kind, detail) {
  const badge = document.getElementById("trendsIABadge");
  if (!badge) return;
  badge.classList.remove("local", "external");
  if (kind === "external") {
    badge.classList.add("external");
    badge.textContent = "🤖 Critique générée par IA externe — Mistral (mistral-small-latest)" + (detail ? " — " + detail : "");
  } else {
    badge.classList.add("local");
    badge.textContent = "🔍 Analyse locale — règles prédéfinies, aucune IA" + (detail ? " — " + detail : "");
  }
}

async function runCritique(stats) {
  const critiqueEl = document.getElementById("trendsCritique");
  const settings = getIASettings();
  const externalWanted = settings.mode === "external" && hasValidAPIKey();

  if (externalWanted) {
    critiqueEl.textContent = "⏳ Analyse IA en cours…";
    const res = await analyseTendances(buildExternalPrompt(stats, Storage.loadWaterGoal()));
    if (res.success && res.analysis) {
      setBadge("external", "données transmises le temps de l'analyse, rien de stocké");
      critiqueEl.textContent = formatCritiqueIA(res.analysis);
      return;
    }
    setBadge("local", "repli : IA externe indisponible (" + (res.error || "erreur") + ")");
    critiqueEl.textContent = critiqueLocale(stats, Storage.loadWaterGoal());
    return;
  }

  setBadge("local", settings.mode !== "external" ? "mode local actif" : "clé absente");
  critiqueEl.textContent = critiqueLocale(stats, Storage.loadWaterGoal());
}

function currentPeriodDays() {
  const sel = document.getElementById("trendsPeriod");
  if (!sel) return 30;
  const n = parseInt(sel.value);
  return [7, 30, 90, 0].includes(n) ? n : 30;
}

async function refresh() {
  const stats = computeStats(currentPeriodDays(), {
    meals: Storage.loadRepas(),
    water: Storage.loadWaterHistory()
  });
  renderStats(stats);
  await runCritique(stats);
}

// Garde DOM : module importable dans Node pour les tests
if (typeof document !== "undefined") {
  document.getElementById("trendsRefreshBtn").onclick = refresh;
  const periodSel = document.getElementById("trendsPeriod");
  if (periodSel) periodSel.onchange = refresh;
  refresh();
}
