// Tests du carnet — sans dépendance, sans navigateur : node tests/run-tests.mjs
// Les fonctions testées sont pures : elles ne touchent ni localStorage ni le DOM.
// Garde DOM dans les modules : importables depuis Node.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { classifyFinal } from "../js/voice.js";
import { filterMealsByDays, waterRowsByDays } from "../js/print.js";
import { drinkTypeOf, getDailyTotals } from "../js/water.js";
import { computeStats, critiqueLocale, formatCritiqueIA, FAMILLES } from "../js/trends.js";
import { extractPhotoVerdict, drinksContext, extractNegations, lineMentionsNegation, filterNegations, filterRepasNegations, filterInventedOxalates, filterGhostAlcohol, normalizeContent, isFalseNonExploitable } from "../js/ia-external.js";
import { isSatiety, satietyLabel, satietyEmoji, satietyContext } from "../js/satiety.js";
import { matchInteractions } from "../js/ia.js";
import { hasExternalWarning } from "../js/ia.js";
import { showInteractionBadge, leadingEmoji, mealEmojiPrefix, mealAlertText } from "../js/ui.js";
import { pickAnalysisPhoto } from "../js/camera.js";
import { getIAEndpoint, isProxyConfigured } from "../js/ia-settings.js";
import { normalizeQuickMeal, ciqualEnabledForMode } from "../js/meal-modes.js";
import { sortMealsByDatetimeDesc, updateMealInList, removeMealFromList, normalizeWaterGoal } from "../js/storage.js";
import { localDateISO, localDatetimeISO } from "../js/storage.js";
import { splitCandidates, evaluateCandidates, buildEntry, capJournal, journalStats } from "../js/journal.js";
import { splitItems, tokens, scoreMatch, matchFood, matchMealItems, flags, formatLine } from "../js/ciqual.js";

let pass = 0, fail = 0;
function test(name, fn) {
  try { fn(); pass++; console.log("  ok " + name); }
  catch (e) { fail++; console.error("  ÉCHEC " + name + " : " + e.message); }
}

const NOW = new Date("2026-11-03T12:00:00").getTime();

console.log("Dictée (régression bug Chrome Android) :");
test("fragment identique → ignoré", () => {
  assert.deepEqual(classifyFinal("salade", "salade"), { action: "ignore" });
});
test("fragment croissant → révision", () => {
  assert.deepEqual(classifyFinal("salade de", "salade"), { action: "revise", from: "salade", to: "salade de" });
});
test("énoncé indépendant → ajout", () => {
  assert.deepEqual(classifyFinal("et un yaourt", "salade de lentilles"), { action: "append", text: "et un yaourt" });
});
test("séquence réelle « salade de lentilles » → 1 ajout + 2 révisions, 0 doublon", () => {
  const seq = ["salade", "salade", "salade", "salade", "salade de", "salade de lentilles"];
  let last = "", appends = [], revisions = [];
  for (const t of seq) {
    const v = classifyFinal(t, last);
    if (v.action === "append") appends.push(v.text);
    if (v.action === "revise") revisions.push(v);
    last = t;
  }
  assert.equal(appends.length, 1);
  assert.equal(appends[0], "salade");
  assert.equal(revisions.length, 2);
  assert.equal(revisions[1].to, "salade de lentilles");
});

console.log("Impression :");
const meals = [
  { datetime: "2026-11-03T08:00", text: "petit-déjeuner" },
  { datetime: "2026-11-01T19:00", text: "souper" },
  { datetime: "2026-09-02T12:00", text: "vieux repas" }
];
test("filtre 7 jours", () => {
  const out = filterMealsByDays(meals, 7, NOW);
  assert.equal(out.length, 2);
  assert.equal(out[0].text, "petit-déjeuner");
});
test("filtre tout l'historique", () => {
  assert.equal(filterMealsByDays(meals, 0, NOW).length, 3);
});
const waterRaw = {
  "2026-11-02": [{ cl: 33 }, { cl: 50 }],
  "2026-11-03": [{ cl: 20 }],
  "2026-08-01": [{ cl: 100 }]
};
test("eau : somme par jour, format ancien (nombre) toléré", () => {
  const rows = waterRowsByDays({ "2026-11-02": 83, "2026-08-01": 10 }, 0, NOW);
  assert.equal(rows[0].eau, 83);
  assert.equal(rows[0].sucre, 0);
});
test("eau : filtre période", () => {
  const rows = waterRowsByDays(waterRaw, 7, NOW);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].eau, 20);
  assert.equal(rows[1].eau, 83);
});
test("boissons : répartition eau / sucré / alcool par jour", () => {
  const raw = {
    "2026-11-02": [{ cl: 33 }, { cl: 33, type: "sucre" }, { cl: 12, type: "alcool" }, { cl: 50, type: "inconnu" }]
  };
  const rows = waterRowsByDays(raw, 0, NOW);
  // sans type → eau ; type inconnu → eau (robustesse)
  assert.equal(rows[0].eau, 83);
  assert.equal(rows[0].sucre, 33);
  assert.equal(rows[0].alcool, 12);
});
test("drinkTypeOf : type manquant, inconnu ou null → eau", () => {
  assert.equal(drinkTypeOf({ cl: 33 }), "eau");
  assert.equal(drinkTypeOf({ cl: 33, type: "inconnu" }), "eau");
  assert.equal(drinkTypeOf(null), "eau");
  assert.equal(drinkTypeOf({ cl: 33, type: "alcool" }), "alcool");
});
test("getDailyTotals : entrées mixtes → totaux par type", () => {
  const t = getDailyTotals("2026-11-02", [
    { cl: 50 }, { cl: 33, type: "eau" }, { cl: 33, type: "sucre" }, { cl: 25, type: "alcool" }
  ]);
  assert.deepEqual(t, { eau: 83, sucre: 33, alcool: 25 });
});

console.log("Tendances :");
const data30 = {
  meals: [
    { datetime: "2026-11-02T12:00", text: "salade de lentilles et une part de pizza" },
    { datetime: "2026-11-02T19:00", text: "steak frites, bière" },
    { datetime: "2026-10-25T12:00", text: "soupe de légumes, yaourt" },
    { datetime: "2026-10-20T12:00", text: "pâtes au fromage", interactionDetected: { message: "test" } },
    { datetime: "2026-08-01T12:00", text: "hors période : salade pizza frites" }
  ],
  water: {
    "2026-11-02": [{ cl: 150 }],
    "2026-10-25": [{ cl: 80 }]
  }
};
test("stats : périmètre 30 jours exclu le repas hors période", () => {
  const s = computeStats(30, data30, NOW);
  assert.equal(s.meals.length, 4);
  assert.equal(s.alertes, 1);
});
test("stats : portions standard par famille (salade → fruits & légumes)", () => {
  const s = computeStats(30, data30, NOW);
  const fl = s.famCounts.find(f => f.nom === "Fruits & légumes");
  const gras = s.famCounts.find(f => f.nom === "Plats gras ou sucrés");
  assert.equal(fl.portions, 2); // 2 repas avec fruits & légumes (salade de lentilles, soupe) ; le « salade » hors période n'est pas compté
  assert.equal(gras.portions, 2); // 2 repas avec plat gras/sucré (pizza, steak frites)
});
test("stats : jours d'utilisation = étendue réelle des données (pas la période)", () => {
  const s = computeStats(30, data30, NOW);
  // Données du 20/10 au 02/11 inclus = 14 jours ; eau 230 cl au total sur ces jours
  assert.equal(s.joursUtilisation, 14);
  assert.equal(Math.round(s.avgEau), Math.round(230 / 14));
  assert.equal(s.avgRepas.toFixed(1), (4 / 14).toFixed(1));
});
test("stats : 1 seul jour d'essai → moyennes NON diluées par la période de 30 jours", () => {
  const data1jour = {
    meals: [
      { datetime: "2026-11-02T08:00", text: "pain et beurre" },
      { datetime: "2026-11-02T12:00", text: "salade de riz" },
      { datetime: "2026-11-02T19:00", text: "soupe de légumes" }
    ],
    water: { "2026-11-02": [{ cl: 150 }] }
  };
  const s = computeStats(30, data1jour, NOW);
  assert.equal(s.joursUtilisation, 1);
  assert.equal(s.avgRepas, 3);        // 3 repas ce jour-là → 3/jour, pas 0,1
  assert.equal(s.avgEau, 150);        // 150 cl ce jour-là → 150 cl/jour, pas 5
});
test("stats : boisson alcool non comptée dans avgEau, alcoolJours correct", () => {
  const dataAlc = {
    meals: [{ datetime: "2026-11-02T12:00", text: "soupe de légumes" }],
    water: {
      "2026-11-02": [{ cl: 100 }, { cl: 125, type: "alcool" }],
      "2026-10-25": [{ cl: 80, type: "alcool" }]
    }
  };
  const s = computeStats(30, dataAlc, NOW);
  // 100 cl d'eau sur l'étendue 10/25 → 02/11 (9 jours) ; l'alcool (205 cl) n'est PAS compté comme hydratation
  assert.equal(Math.round(s.avgEau), Math.round(100 / 9));
  assert.equal(s.alcoolJours, 2);
});
test("critique locale : mentionne l'alcool si présent", () => {
  const dataAlc = {
    meals: [{ datetime: "2026-11-02T12:00", text: "soupe de légumes" }],
    water: { "2026-11-02": [{ cl: 100 }, { cl: 125, type: "alcool" }] }
  };
  const s = computeStats(30, dataAlc, NOW);
  const txt = critiqueLocale(s);
  assert.ok(txt.includes("Alcool relevé sur 1 jour(s)"));
});
test("critique locale : mentionne l'hypothèse portion standard", () => {
  const s = computeStats(30, data30, NOW);
  const txt = critiqueLocale(s);
  assert.ok(txt.includes("portion individuelle standard"));
});
test("critique locale : alerte PNNS 5 portions si fruits & légumes rares", () => {
  // 6 repas (seuil de déclenchement), fruits & légumes dans 1 repas sur 6 (< 1/2)
  const dataLowFl = {
    meals: [
      { datetime: "2026-11-03T08:00", text: "pain et beurre" },
      { datetime: "2026-11-03T12:00", text: "pâtes au fromage" },
      { datetime: "2026-11-02T12:00", text: "steak frites" },
      { datetime: "2026-11-02T19:00", text: "riz et poulet" },
      { datetime: "2026-11-01T12:00", text: "pizza" },
      { datetime: "2026-11-01T19:00", text: "salade verte" }
    ],
    water: {}
  };
  const s = computeStats(30, dataLowFl, NOW);
  const txt = critiqueLocale(s);
  assert.ok(txt.includes("5 portions par jour"));
  assert.ok(txt.includes("3 avec des données")); // période 30 jours, 3 jours d'utilisation
});

test("critique IA : balises converties en titres lisibles", () => {
  const txt = formatCritiqueIA("[POSITIF] Fruits régulièrement.\n[ATTENTION] Hydratation faible.\n[REPERE] Vise ~150 cl d'eau par jour.");
  assert.ok(txt.includes("Points positifs"));
  assert.ok(txt.includes("Points d'attention"));
  assert.ok(txt.includes("Repère PNNS"));
  assert.ok(!txt.includes("[POSITIF]"));
});
test("critique IA : texte sans balise inchangé, entrée vide tolérée", () => {
  assert.equal(formatCritiqueIA("Analyse simple"), "Analyse simple");
  assert.equal(formatCritiqueIA(""), "");
});
test("critique IA : balise en milieu de ligne reconnue (robustesse modèle)", () => {
  const txt = formatCritiqueIA("Observations [POSITIF] tendance favorable");
  assert.ok(!txt.includes("[POSITIF]"));
});

console.log("Paramètres IA (endpoint) :");
test("clé personnelle présente → appel direct Mistral", () => {
  assert.equal(getIAEndpoint({ apiKey: "mstrl_abcdef123456" }), "direct");
});
test("sans clé personnelle → proxy serveur", () => {
  assert.equal(getIAEndpoint({ apiKey: "" }), "proxy");
});
test("health du serveur configuré → proxy actif", () => {
  assert.equal(isProxyConfigured({ status: "ok", app: "carnet-alimentaire", version: "0.3.1", ia_proxy: true }), true);
});
test("health sans clé serveur (ia_proxy false) → proxy inactif", () => {
  assert.equal(isProxyConfigured({ status: "ok", app: "carnet-alimentaire", version: "0.3.1", ia_proxy: false }), false);
});
test("serveur injoignable (health null, usage hors LXC) → proxy inactif", () => {
  assert.equal(isProxyConfigured(null), false);
});

console.log("Historique : tri et édition :");
test("tri chronologique inverse — un repas encodé tardivement remonte à sa vraie place", () => {
  const list = [
    { id: 3, text: "dîner", datetime: "2026-11-09T19:00" },
    { id: 1, text: "petit-déj", datetime: "2026-11-09T07:00" },
    { id: 2, text: "midi", datetime: "2026-11-09T12:00" }
  ];
  const sorted = sortMealsByDatetimeDesc(list);
  assert.deepEqual(sorted.map(m => m.id), [3, 2, 1]);
  // pas de mutation de la liste d'origine
  assert.equal(list[1].id, 1);
});
test("repas sans date valide → en fin de liste, sans crash", () => {
  const list = [
    { id: 1, text: "sans date", datetime: "" },
    { id: 2, text: "daté", datetime: "2026-11-09T12:00" }
  ];
  const sorted = sortMealsByDatetimeDesc(list);
  assert.deepEqual(sorted.map(m => m.id), [2, 1]);
});
test("updateMealInList remplace par id, conserve les autres et la position", () => {
  const list = [
    { id: 1, text: "ancien", datetime: "2026-11-09T07:00" },
    { id: 2, text: "milieu", datetime: "2026-11-09T12:00" },
    { id: 3, text: "fin", datetime: "2026-11-09T19:00" }
  ];
  const out = updateMealInList(list, { id: 2, text: "corrigé", datetime: "2026-11-09T12:30" });
  assert.equal(out.length, 3);
  assert.equal(out[1].text, "corrigé");
  assert.equal(out[1].datetime, "2026-11-09T12:30");
  assert.equal(list[1].text, "milieu"); // pas de mutation de la liste d'origine
});
test("updateMealInList : id inconnu → liste inchangée (copie)", () => {
  const list = [{ id: 1, text: "a" }];
  const out = updateMealInList(list, { id: 99, text: "x" });
  assert.equal(out.length, 1);
  assert.equal(out[0].text, "a");
  assert.notEqual(out, list);
});

console.log("Reconnaissance photo (verdict) :");
test("verdict ok extrait et retiré du texte affiché", () => {
  const r = extractPhotoVerdict("Salade et poulet identifiés. Aucune interaction.\n[VERDICT] ok");
  assert.equal(r.verdict, "ok");
  assert.ok(!r.analysis.includes("[VERDICT]"));
  assert.ok(r.analysis.includes("Salade"));
});
test("verdict partielle détecté", () => {
  const r = extractPhotoVerdict("Je ne peux pas identifier l'élément brun à gauche.\n[VERDICT] partielle");
  assert.equal(r.verdict, "partielle");
});
test("verdict impossible détecté", () => {
  const r = extractPhotoVerdict("Photo non exploitable.\n[VERDICT] impossible");
  assert.equal(r.verdict, "impossible");
});
test("absence de tag → verdict null, texte intact (aucune invention côté client)", () => {
  const r = extractPhotoVerdict("Analyse simple sans tag");
  assert.equal(r.verdict, null);
  assert.equal(r.analysis, "Analyse simple sans tag");
});

console.log("Reconnaissance photo (candidats + question) :");
test("[REPAS] et [QUESTION] extraits et retirés du texte affiché", () => {
  const r = extractPhotoVerdict("• Salade — confiance : élevée\n❓ sauce brune — je ne peux pas identifier\n[QUESTION] La sauce est-elle une vinaigrette ?\n[REPAS] salade, poulet\n[VERDICT] partielle");
  assert.equal(r.verdict, "partielle");
  assert.equal(r.repas, "salade, poulet");
  assert.equal(r.question, "La sauce est-elle une vinaigrette ?");
  assert.ok(!r.analysis.includes("[REPAS]"));
  assert.ok(!r.analysis.includes("[QUESTION]"));
  assert.ok(r.analysis.includes("Salade"));
});
test("photo sans doute → repas extrait, question null", () => {
  const r = extractPhotoVerdict("• Poulet — confiance : élevée\n[REPAS] poulet, riz\n[VERDICT] ok");
  assert.equal(r.repas, "poulet, riz");
  assert.equal(r.question, null);
  assert.equal(r.verdict, "ok");
});
test("absence de balises → repas et question null (aucune invention)", () => {
  const r = extractPhotoVerdict("Analyse simple sans tag");
  assert.equal(r.repas, null);
  assert.equal(r.question, null);
});

// Contexte boissons du jour envoyé à l'IA avec l'analyse du repas — pur, testé.
test("drinksContext : rien à signaler → chaîne vide (aucune ligne ajoutée au prompt)", () => {
  assert.equal(drinksContext(null), "");
  assert.equal(drinksContext({}), "");
  assert.equal(drinksContext({ eau: 0, sucre: 0, alcool: 0 }), "");
});
test("drinksContext : catégories non nulles seulement, format compact", () => {
  assert.equal(drinksContext({ eau: 83, sucre: 0, alcool: 0 }), "Boissons du jour : 💧 83 cl d'eau");
  assert.equal(drinksContext({ eau: 83, sucre: 33, alcool: 25 }), "Boissons du jour : 💧 83 cl d'eau · 🥤 33 cl de boissons sucrées · 🍷 25 cl d'alcool");
  assert.ok(!drinksContext({ eau: 0, sucre: 50, alcool: 0 }).includes("💧"));
});

// Emoji du libellé d'une chip « sur le pouce » — le repas enregistré
// garde l'emoji de la chip (historique + impression), sans en polluer le texte.
console.log("");
console.log("Emoji de chip sur le pouce (leadingEmoji) :");
test("libellé avec emoji → premier emoji extrait", () => {
  assert.equal(leadingEmoji("☕ Petit-déj"), "☕");
  assert.equal(leadingEmoji("🥪 Sandwich bureau"), "🥪");
  assert.equal(leadingEmoji("ajout : 🍎 Fruit"), "🍎");
});

test("libellé sans emoji → chaîne vide, jamais undefined", () => {
  assert.equal(leadingEmoji("Sandwich bureau"), "");
  assert.equal(leadingEmoji(""), "");
  assert.equal(leadingEmoji(null), "");
});

// Préfixe d'emoji du repas : jamais de doublon quand le texte commence
// déjà par un emoji (chips créées via le champ d'ajout : text = libellé).
test("mealEmojiPrefix : emoji ajouté seulement si le texte n'en a pas", () => {
  assert.equal(mealEmojiPrefix({ emoji: "🌭", text: "Saucisse sèche" }), "🌭 ");
  assert.equal(mealEmojiPrefix({ emoji: "🍕", text: "🍕 Pizza" }), "");
  assert.equal(mealEmojiPrefix({ text: "Pizza" }), "");
  assert.equal(mealEmojiPrefix(null), "");
});

test("mealEmojiPrefix : repas sans texte (photo seule)", () => {
  assert.equal(mealEmojiPrefix({ emoji: "📷", text: "(photo)" }), "📷 ");
  assert.equal(mealEmojiPrefix({ emoji: "📷", text: "" }), "📷 ");
});

// Colonne « Alertes » du rapport imprimable — l'analyse IA ne doit plus y
// apparaître (colonne « Analyse » dédiée), l'alerte locale y reste.
test("mealAlertText : alerte locale (règles) → texte de l'alerte", () => {
  assert.equal(mealAlertText({ iaSource: "local", interactionDetected: { message: "⚠️ sel + hypertension" } }), "⚠️ sel + hypertension");
  assert.equal(mealAlertText({ iaSource: "local (fallback)", interactionDetected: { message: "x" } }), "x");
});

test("mealAlertText : mode IA externe → vide (l'analyse a sa colonne), sans interaction → vide", () => {
  assert.equal(mealAlertText({ iaSource: "external", analysis: "Texte long de l'analyse", interactionDetected: { message: "Texte long de l'analyse" } }), "");
  assert.equal(mealAlertText({ iaSource: "local", analysis: "analyse" }), "");
  assert.equal(mealAlertText(null), "");
});

// Photo : l'IA doit recevoir la copie plein cadre (analyse) quand elle existe,
// sinon la copie stockée 300×300 (repas édité, re-analyse d'un ancien repas).
console.log("");
console.log("Copie photo envoyée à l'IA (pickAnalysisPhoto) :");
test("pickAnalysisPhoto : copie HD prioritaire, repli sur la copie stockée", () => {
  assert.equal(pickAnalysisPhoto("hd", "petite"), "hd");
  assert.equal(pickAnalysisPhoto(null, "petite"), "petite");
  assert.equal(pickAnalysisPhoto("", "petite"), "petite");
  assert.equal(pickAnalysisPhoto(undefined, "petite"), "petite");
  assert.equal(pickAnalysisPhoto("hd", null), "hd");
  assert.equal(pickAnalysisPhoto(null, null), null);
});

// Non-régression (13/11) : ui.js appelait Storage.sortMealsByDatetimeDesc alors
// que « Storage » est une interface native du navigateur (localStorage) — TypeError
// au premier rendu d'une liste NON vide (liste vide = retour anticipé, donc badge OK
// à l'init puis crash au premier enregistrement). Un module qui utilise Storage.*
// doit importer le namespace ; sinon l'identifiant résout vers l'interface native.
test("collision interface native : Storage.* exige « import * as Storage »", () => {
  const dir = join(dirname(fileURLToPath(import.meta.url)), "..", "js");
  for (const f of readdirSync(dir).filter(f => f.endsWith(".js"))) {
    const src = readFileSync(join(dir, f), "utf8");
    if (/\bStorage\.[a-zA-Z]/.test(src)) {
      assert.ok(
        src.includes("import * as Storage"),
        f + " : Storage.* utilisé sans « import * as Storage » — l'identifiant résout vers l'interface native du navigateur (bug du 13/11)"
      );
    }
  }
});

// Interactions locales multiples (régression bug 15/11 : un repas multi-aliments
// ne rapportait que la PREMIÈRE interaction détectée, les autres étaient masquées).
console.log("");
console.log("Interactions locales (repas multi-aliments) :");
{
  const base = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "connaissances.json"), "utf8"));
  const repas = "1 saucisse sèche, 4 surimis et une tartine de fromage blanc salé";

  test("aucun med/condition → aucune interaction", () => {
    assert.equal(matchInteractions(base, repas, [], []).length, 0);
  });

  test("lévothyroxine + hypertension → 2 interactions (calcium ET sel), pas une seule", () => {
    const meds = [{ name: "levothyrox", condition: "" }];
    const found = matchInteractions(base, repas, meds, ["hypertension"]);
    const aliments = found.map(i => i.aliment);
    assert.ok(aliments.includes("calcium (lait, produits laitiers)"), "règle calcium absente : " + aliments);
    assert.ok(aliments.includes("sel"), "règle sel absente : " + aliments);
    assert.equal(found.length, 2);
  });

  test("IMAO + hypertension → la plus grave d'abord (charcuterie urgence-relative avant sel)", () => {
    const meds = [{ name: "moclobémide", condition: "" }];
    const found = matchInteractions(base, repas, meds, ["hypertension"]);
    assert.ok(found.length >= 2, "attendu ≥ 2 interactions, obtenu " + found.length);
    assert.equal(found[0].aliment, "charcuterie");
    assert.equal(found[0].gravite, "urgence-relative");
  });

  test("base vide ou nulle → liste vide, pas de crash", () => {
    assert.deepEqual(matchInteractions(null, repas, [{ name: "levothyrox" }], []), []);
    assert.deepEqual(matchInteractions({ interactions: [] }, repas, [{ name: "levothyrox" }], []), []);
  });
}

// Heuristique d'alerte IA externe — « Aucune interaction connue détectée »
// ne doit PAS être comptée comme alerte (l'ancien test sur le mot
// « interaction » déclenchait la bannière pour une absence d'alerte).
console.log("");
console.log("Alerte IA externe (heuristique hasExternalWarning) :");
test("absence d'interaction explicite → pas d'alerte", () => {
  assert.equal(hasExternalWarning("Aucune interaction connue détectée."), false);
  assert.equal(hasExternalWarning("Repas équilibré : salade et poulet."), false);
  assert.equal(hasExternalWarning(""), false);
});

test("alerte réelle → alerte", () => {
  assert.equal(hasExternalWarning("⚠️ Attention : le pamplemousse peut interagir avec la simvastatine. Consulte ton médecin."), true);
  assert.equal(hasExternalWarning("Ton repas contient des fruits à coque, déclarés comme allergie. Vérifie les étiquettes."), true);
  assert.equal(hasExternalWarning("Attention au sel avec ton hypertension."), true);
});

// Dates locales : toISOString() renvoie l'heure UTC — un repas enregistré
// à 00h30 local (Belgique) portait la date/heure de la veille en UTC.
console.log("");
console.log("Clés de date locales (localDateISO / localDatetimeISO) :");
test("composants locaux restitués, quel que soit le fuseau d'exécution", () => {
  const d = new Date(2026, 10, 16, 9, 5); // composants LOCAUX par construction
  assert.equal(localDatetimeISO(d), "2026-11-16T09:05");
  assert.equal(localDateISO(d), "2026-11-16");
});

test("fin de mois et minuit locaux", () => {
  const d = new Date(2026, 11, 31, 0, 0);
  assert.equal(localDateISO(d), "2026-12-31");
  assert.equal(localDatetimeISO(d), "2026-12-31T00:00");
  const e = new Date(2027, 0, 1, 23, 59);
  assert.equal(localDateISO(e), "2027-01-01");
});

// Historique : l'alerte rouge ne doublonne plus l'analyse en mode IA externe
// (bug 16/11 : interactionDetected.message = analyse entière → 2 affichages).
console.log("");
console.log("Historique — badge d'interaction (mode local vs IA externe) :");
{
  const withAlert = { iaSource: "local", interactionDetected: { message: "⚠️ calcium + lévothyroxine" } };

  test("mode local : l'alerte rouge reste affichée (structure inchangée)", () => {
    assert.equal(showInteractionBadge(withAlert), true);
  });

  test("mode IA externe : seule l'étiquette verte, pas de doublon", () => {
    assert.equal(showInteractionBadge({ iaSource: "external", interactionDetected: { message: "analyse" } }), false);
  });

  test("fallback local (erreur API) : l'alerte reste affichée", () => {
    assert.equal(showInteractionBadge({ iaSource: "local (fallback)", interactionDetected: { message: "x" } }), true);
  });

  test("sans interaction détectée : rien à afficher, quel que soit le mode", () => {
    assert.equal(showInteractionBadge({ iaSource: "external" }), false);
    assert.equal(showInteractionBadge({ iaSource: "local" }), false);
    assert.equal(showInteractionBadge({}), false);
  });
}

// Non-régression : la suppression d'un repas ne retire QUE ce repas,
// tolère les listes vides/nulles et préserve l'ordre des autres.
test("removeMealFromList : retire le repas ciblé, rien d'autre", () => {
  const list = [
    { id: 1, text: "petit-déj" },
    { id: 2, text: "salade" },
    { id: 3, text: "dîner" }
  ];
  assert.deepEqual(removeMealFromList(list, 2), [
    { id: 1, text: "petit-déj" },
    { id: 3, text: "dîner" }
  ]);
  assert.deepEqual(removeMealFromList(list, 99), list, "id introuvable → liste intacte");
  assert.deepEqual(removeMealFromList([], 1), []);
  assert.deepEqual(removeMealFromList(null, 1), []);
});

// Satiété déclarée — helpers purs (garde, libellés, ligne de contexte IA).
test("satiété : validation et libellés des trois niveaux, non renseigné = null", () => {
  assert.equal(isSatiety("insuffisant"), true);
  assert.equal(isSatiety("correct"), true);
  assert.equal(isSatiety("excessif"), true);
  assert.equal(isSatiety("beaucoup"), false);
  assert.equal(isSatiety(null), false);
  assert.equal(satietyLabel("insuffisant"), "Pas assez");
  assert.equal(satietyLabel("correct"), "Correct");
  assert.equal(satietyLabel("excessif"), "Trop");
  assert.equal(satietyLabel(undefined), null);
  assert.equal(satietyEmoji("excessif"), "😖");
  assert.equal(satietyEmoji("inconnu"), "");
});

test("satietyContext : ligne de prompt IA seulement si renseignée et valide", () => {
  assert.equal(satietyContext(null), "");
  assert.equal(satietyContext(undefined), "");
  assert.equal(satietyContext("nimporte"), "");
  assert.ok(satietyContext("insuffisant").startsWith("Satiété déclarée : pas assez"));
  assert.ok(satietyContext("correct").startsWith("Satiété déclarée : correct"));
  assert.ok(satietyContext("excessif").startsWith("Satiété déclarée : trop"));
});

test("computeStats : comptage satiété sur les repas de la période", () => {
  const meals = [
    { text: "salade", datetime: "2026-12-11T12:00", satiety: "correct" },
    { text: "pâtes", datetime: "2026-12-11T19:00", satiety: "excessif" },
    { text: "fruit", datetime: "2026-12-11T16:00" },
    { text: "ancien", datetime: "2025-01-01T12:00", satiety: "insuffisant" }
  ];
  const stats = computeStats(7, { meals: meals, water: {} }, new Date("2026-12-11T20:00").getTime());
  assert.equal(stats.satiete.insuffisant, 0);
  assert.equal(stats.satiete.correct, 1);
  assert.equal(stats.satiete.excessif, 1);
});

// Journal des reconnaissances photo IA — confrontation IA proposé vs validé
// par l'utilisateur. C'est le signal de calibration du seuil de confiance.
console.log("Journal des reconnaissances IA :");
test("splitCandidates : balise [REPAS] → liste compacte, vide si rien", () => {
  assert.deepEqual(splitCandidates("pâtes, sauce tomate, parmesan"), ["pâtes", "sauce tomate", "parmesan"]);
  assert.deepEqual(splitCandidates("  yaourt  "), ["yaourt"]);
  assert.deepEqual(splitCandidates(""), []);
  assert.deepEqual(splitCandidates(null), []);
  assert.deepEqual(splitCandidates("a,,b,"), ["a", "b"]);
});

test("evaluateCandidates : validé / corrigé / non-utilisé, insensible aux accents", () => {
  const res = evaluateCandidates(["Brocolis vapeur", "riz", "gruyère"], "riz, brocolis vapeur et jambon");
  assert.equal(res[0].statut, "valide");   // accents et casse ignorés
  assert.equal(res[1].statut, "valide");
  assert.equal(res[2].statut, "corrige");   // absent du texte final
  // Repas photo seul : l'utilisateur n'a rien validé → aucun signal, jamais « corrigé »
  const res2 = evaluateCandidates(["pâtes"], "(photo)");
  assert.equal(res2[0].statut, "non-utilise");
  const res3 = evaluateCandidates(["pâtes"], "");
  assert.equal(res3[0].statut, "non-utilise");
});

test("buildEntry : entrée complète depuis la pré-analyse en attente", () => {
  const e = buildEntry(
    { ts: "2026-12-13T12:00:00.000Z", verdict: "partielle", repas: "soupe, pain", question: "végétarienne ?", usedIADesc: true },
    "soupe de légumes, pain",
    "2026-12-13T12:00:00.000Z"
  );
  assert.equal(e.verdict, "partielle");
  assert.equal(e.question, "végétarienne ?");
  assert.equal(e.usedIADesc, true);
  assert.equal(e.candidates.length, 2);
  assert.equal(e.candidates[0].statut, "valide");
  assert.equal(e.candidates[1].statut, "valide");
});

test("capJournal : plafonnement, entrées les plus récentes conservées", () => {
  const entries = Array.from({ length: 250 }, (_, i) => ({ ts: String(i) }));
  const capped = capJournal(entries, 200);
  assert.equal(capped.length, 200);
  assert.equal(capped[0].ts, "0");       // ordre conservé (récent d'abord)
  assert.equal(capped[199].ts, "199");
  assert.deepEqual(capJournal(entries, 0).length, 0);
  assert.deepEqual(capJournal(null).length, 0);
});

test("journalStats : taux de validation et top des aliments corrigés", () => {
  const journal = [
    buildEntry({ verdict: "ok", repas: "pâtes, parmesan", usedIADesc: true }, "pâtes bolognese, parmesan"),
    buildEntry({ verdict: "partielle", repas: "pâtes, courgettes", question: "quelle sauce ?" }, "pâtes, salade"),
    buildEntry({ verdict: "impossible", repas: null }, "(photo)")
  ];
  const s = journalStats(journal);
  assert.equal(s.total, 3);
  assert.equal(s.verdicts.ok, 1);
  assert.equal(s.verdicts.partielle, 1);
  assert.equal(s.verdicts.impossible, 1);
  assert.equal(s.avecQuestion, 1);
  assert.equal(s.descUtilisee, 1);
  assert.equal(s.itemsValides, 3);  // pâtes, parmesan, pâtes
  assert.equal(s.itemsCorriges, 1); // courgettes
  assert.equal(s.tauxValidationItems, 75);
  assert.equal(s.topCorriges[0].aliment, "courgettes");
  assert.equal(s.topCorriges[0].n, 1);
  // Journal vide ou sans aliments jugés → taux null, pas de division par zéro
  const s0 = journalStats([]);
  assert.equal(s0.tauxValidationItems, null);
  const sPhoto = journalStats([buildEntry({ verdict: "ok", repas: "soupe" }, "(photo)")]);
  assert.equal(sPhoto.tauxValidationItems, null);
});


// Info nutritionnelle Ciqual (Anses 2025) — confrontation texte du repas →
// table. Échantillon de 4 aliments réels tirés de data/ciqual.json.
console.log("Info nutritionnelle Ciqual :");
const CIQUAL_SAMPLE = [
  { c: 7000, n: "Pain (aliment moyen)", g: "céréales et dérivés", sg: "pains et assimilés", kcal: 276, prot: 9.0, glu: 55.5, su: 2.38, lip: 1.6, sat: 0.34, fib: 3.86, sel: 1.25, k: 150 },
  { c: 20217, n: "Roquette, crue", g: "fruits, légumes, légumineuses et oléagineux", sg: "légumes", kcal: 27.9, prot: 2.58, glu: 2.1, su: 2.05, lip: 0.66, sat: 0.086, fib: 1.6, sel: 0.068, k: 369 },
  { c: 31004, n: "Chocolat au lait, tablette", g: "produits sucrés et assimilés", sg: "chocolats et produits à base de chocolat", kcal: 550, prot: 7.6, glu: 58.5, su: 56.3, lip: 31, sat: 18.7, fib: 2.9, sel: 0.2, k: 420 },
  { c: 4003, n: "Pomme de terre, bouillie/cuite à l'eau", g: "fruits, légumes, légumineuses et oléagineux", sg: "pommes de terre et autres tubercules", kcal: 81, prot: 1.7, glu: 18.4, su: 0.86, lip: 0.28, sat: 0.094, fib: 1.8, sel: 0.051, k: 320 }
];

test("splitItems : virgules, « et », sauts de ligne ; « (photo) » ignoré", () => {
  assert.deepEqual(splitItems("salade de lentilles, pain complet et tomates"), ["salade de lentilles", "pain complet", "tomates"]);
  assert.deepEqual(splitItems("riz\nharicots verts"), ["riz", "haricots verts"]);
  assert.deepEqual(splitItems("(photo)"), []);
  assert.deepEqual(splitItems("  "), []);
});

test("tokens : minuscules sans accents, mots vides retirés", () => {
  assert.deepEqual(tokens("Salade dÉ LÉNTILLES"), ["salade", "lentilles"]);
  assert.deepEqual(tokens("Pâtes à la carbonara"), ["pates", "carbonara"]);
});

test("matchFood : égalité exacte > inclusion ; insensible aux accents", () => {
  const exact = matchFood("roquette, crue", CIQUAL_SAMPLE);
  assert.ok(exact && exact.aliment.c === 20217);
  // « pâtes » (accent) doit matcher un nom contenant « pâtes » ; ici aucun :
  // pas de match forcé — c'est le comportement attendu sur un échantillon.
  const none = matchFood("pâtes", CIQUAL_SAMPLE);
  assert.equal(none, null);
  const partial = matchFood("pain", CIQUAL_SAMPLE);
  assert.ok(partial && partial.aliment.c === 7000);
  assert.equal(matchFood("", CIQUAL_SAMPLE), null);
});

test("scoreMatch : l'exactitude bat l'inclusion, l'inclusion bat le recouvrement", () => {
  assert.ok(scoreMatch("roquette, crue", tokens("roquette, crue"), "roquette, crue") === 100);
  const incl = scoreMatch("pain", tokens("pain"), "pain (aliment moyen)");
  const recouvre = scoreMatch("chocolat chaud", tokens("chocolat chaud"), "chocolat au lait, tablette");
  assert.ok(incl > 0 && incl < 100);
  assert.ok(recouvre > 0 && recouvre < incl);
  assert.equal(scoreMatch("pizza", tokens("pizza"), "pain (aliment moyen)"), 0);
});

test("matchMealItems : texte complet → un résultat par item, introuvables signalés", () => {
  const res = matchMealItems("chocolat au lait, roquette, pizza quatrequatre", CIQUAL_SAMPLE);
  assert.equal(res.length, 3);
  assert.equal(res[0].match.c, 31004);
  assert.equal(res[1].match.c, 20217);
  assert.equal(res[2].match, null);
});

test("flags : seuils règlement UE 1169/2011 (pour 100 g)", () => {
  assert.deepEqual(flags(CIQUAL_SAMPLE[2]), ["riche en sucres", "riche en graisses saturées"]); // chocolat : su 56,3, sat 18,7
  assert.deepEqual(flags(CIQUAL_SAMPLE[0]), ["source de fibres"]);  // pain : fib 3,86, sel 1,25
  assert.deepEqual(flags(CIQUAL_SAMPLE[1]), []);                     // roquette : rien
  assert.deepEqual(flags(null), []);
});

test("formatLine : trouvé avec kcal/100 g, introuvable honnête", () => {
  const line = formatLine({ match: CIQUAL_SAMPLE[3], score: 60 });
  assert.ok(line.includes("Pomme de terre"));
  assert.ok(line.includes("81 kcal/100 g"));
  assert.ok(line.includes("pommes de terre"));
  const nf = formatLine({ match: null, score: 0 });
  assert.ok(nf.includes("non trouvé"));
});

// Objectif d'eau quotidien — helpers purs (réglage Paramètres, défaut PNNS 150).
console.log("");
console.log("Objectif d'eau quotidien :");
test("normalizeWaterGoal : défaut 150, borné 50–500, arrondi", () => {
  assert.equal(normalizeWaterGoal(undefined), 150);
  assert.equal(normalizeWaterGoal("abc"), 150);
  assert.equal(normalizeWaterGoal(0), 150);
  assert.equal(normalizeWaterGoal(-20), 150);
  assert.equal(normalizeWaterGoal("300"), 300);
  assert.equal(normalizeWaterGoal(297.4), 297);
  assert.equal(normalizeWaterGoal(9999), 500);
  assert.equal(normalizeWaterGoal(10), 50);
});
test("critiqueLocale : objectif personnalisé 300 cl (sous l'objectif / conforme)", () => {
  const s = computeStats(30, { meals: [{ datetime: "2026-11-02T12:00", text: "soupe" }], water: { "2026-11-02": [{ cl: 150 }] } }, NOW);
  assert.ok(critiqueLocale(s, 300).includes("en dessous de ton objectif (300 cl/jour)"));
  const s2 = computeStats(30, { meals: [{ datetime: "2026-11-02T12:00", text: "soupe" }], water: { "2026-11-02": [{ cl: 310 }] } }, NOW);
  assert.ok(critiqueLocale(s2, 300).includes("conforme à ton objectif (300 cl/jour)"));
});
test("critiqueLocale : sans objectif fourni → repère 150 inchangé (non-régression)", () => {
  const s = computeStats(30, { meals: [{ datetime: "2026-11-02T12:00", text: "soupe" }], water: { "2026-11-02": [{ cl: 90 }] } }, NOW);
  assert.ok(critiqueLocale(s).includes("en dessous de ton objectif (150 cl/jour)"));
});

console.log("");
// Négations déclarées (« sans X », « aucun X ») — filtrage déterministe côté client :
// le modèle photo les ignore régulièrement, l'utilisateur a le dernier mot.
console.log("Négations déclarées (sans X / aucun X) :");
test("extractNegations : aucun citron / sans œufs / pas de gluten, pluriels et accents", () => {
  assert.deepEqual(extractNegations("Petite Frites, sauce, boulette cuite et aucun citron"), ["citron"]);
  assert.deepEqual(extractNegations("Salade chou chinois et tomates sans œufs"), ["oeufs"]);
  assert.deepEqual(extractNegations("soupe sans gluten et pas de sel"), ["gluten", "sel"]);
  assert.deepEqual(extractNegations("aucun citron, sans citron"), ["citron"]);
  assert.deepEqual(extractNegations(""), []);
  assert.deepEqual(extractNegations(null), []);
  assert.deepEqual(extractNegations("salade de lentilles"), []);
});
test("lineMentionsNegation : insensible aux accents et au pluriel", () => {
  assert.equal(lineMentionsNegation("Ton repas contient des tomates, riches en oxalates.", ["tomate"]), true);
  assert.equal(lineMentionsNegation("• Quartiers de citron (non pressés) — confiance : élevée", ["citron"]), true);
  assert.equal(lineMentionsNegation("• Frites — confiance : élevée", ["citron"]), false);
});
test("filterNegations : avertissement et candidat niés retirés, le reste conservé", () => {
  const raw = "• Frites — confiance : élevée\n• Quartiers de citron (non pressés) — confiance : élevée\n⚠️ Ton repas contient du citron, qui peut favoriser les calculs rénaux.\n⚠️ La sauce pourrait contenir du sel.\nAucune interaction connue détectée.";
  const f = filterNegations(raw, ["citron"]);
  assert.equal(f.removed, true);
  assert.ok(!f.analysis.includes("citron"));
  assert.ok(f.analysis.includes("Frites"));
  assert.ok(f.analysis.includes("La sauce pourrait contenir du sel"));
  assert.ok(f.analysis.includes("Aucune interaction"));
  // sans négation : texte intact
  const f0 = filterNegations(raw, []);
  assert.equal(f0.analysis, raw);
  assert.equal(f0.removed, false);
});
test("filterRepasNegations : aliment nié retiré de la liste [REPAS]", () => {
  assert.equal(filterRepasNegations("frites, sauce, boulette, citron", ["citron"]), "frites, sauce, boulette");
  assert.equal(filterRepasNegations("frites, sauce", ["citron"]), "frites, sauce");
  assert.equal(filterRepasNegations(null, ["citron"]), null);
  assert.equal(filterRepasNegations("citron", ["citron"]), null);
});

test("filterInventedOxalates : « tomates riches en oxalates » retiré, épinards conservés", () => {
  const raw = "- Salade de tomates – confiance : élevée\n⚠️ Ton repas contient des tomates, riches en oxalates. Consulte ton médecin.\n⚠️ Les épinards sont riches en oxalates, limite ta consommation.\nAucune interaction connue détectée.";
  const f = filterInventedOxalates(raw);
  assert.equal(f.removed.length, 1);
  assert.ok(f.removed[0].includes("tomates"));
  assert.ok(!f.analysis.includes("tomates, riches"));
  assert.ok(f.analysis.includes("épinards"));
  // sans mention d'oxalate : texte intact
  const f0 = filterInventedOxalates("⚠️ Le sel est présent en quantité élevée.");
  assert.equal(f0.removed.length, 0);
});

test("filterGhostAlcohol : interactions alcool retirées sans alcool, conservées avec", () => {
  const raw = "⚠️ [Alcool] peut interagir avec [Bisoprolol]. Consulte ton médecin.\n⚠️ [Alcool] peut aggraver l'hypertension. Limite ta consommation.\n⚠️ [Tomate] peut interagir avec [Bisoprolol].\nAucune interaction connue détectée.";
  // salade de tomates : aucun alcool -> lignes alcool retirées, tomate conservée
  const f = filterGhostAlcohol(raw, "Salade de tomates", "salade de tomates", null);
  assert.equal(f.removed.length, 2);
  assert.ok(!f.analysis.includes("[Alcool]"));
  assert.ok(f.analysis.includes("[Tomate]"));
  // alcool déclaré dans le texte -> tout conservé
  const f2 = filterGhostAlcohol(raw, "verre de vin rouge", "vin", null);
  assert.equal(f2.removed.length, 0);
  assert.equal(f2.analysis, raw);
  // alcool dans les boissons du jour -> tout conservé
  const f3 = filterGhostAlcohol(raw, "Salade de tomates", "salade de tomates", { alcool: 12 });
  assert.equal(f3.removed.length, 0);
  assert.equal(f3.analysis, raw);
});


// Raccourcis « sur le pouce » : chaque chip a un libellé ET un contenu détaillé
console.log("");
console.log("Raccourcis sur le pouce (normalizeQuickMeal) :");
test("normalizeQuickMeal : contenu par défaut = libellé, libellé tronqué à 30", () => {
  const q = normalizeQuickMeal("☕ Petit-déj", "");
  assert.equal(q.label, "☕ Petit-déj");
  assert.equal(q.text, "☕ Petit-déj");
  const d = normalizeQuickMeal("🥣 Müesli", "Müesli avec lait d'amande");
  assert.equal(d.label, "🥣 Müesli");
  assert.equal(d.text, "Müesli avec lait d'amande");
  const long = normalizeQuickMeal("a".repeat(40), "du texte");
  assert.equal(long.label.length, 30);
  const vide = normalizeQuickMeal("  ", "   ");
  assert.equal(vide.label, "");
  assert.equal(vide.text, "");
});

// Bouton Ciqual : il vit dans le formulaire détaillé (#detailed-meal-section),
// grisé en mode « sur le pouce » (PR du 27/12/2026).
console.log("");
console.log("Mode sur le pouce — bouton Ciqual (ciqualEnabledForMode) :");
test("ciqualEnabledForMode : actif en mode à table, grisé sur le pouce", () => {
  assert.equal(ciqualEnabledForMode("lent"), true);
  assert.equal(ciqualEnabledForMode("pouce"), false);
  assert.equal(ciqualEnabledForMode(""), false);
  assert.equal(ciqualEnabledForMode(null), false);
});

// Modèles à raisonnement (Mistral Large 4, déc. 2026) : la réponse arrive en
// blocs {type:"thinking"} / {type:"text"} — on ne garde QUE le texte.
console.log("");
console.log("Normalisation du contenu IA (normalizeContent) :");
test("normalizeContent : chaîne inchangée (compatibilité mistral-small)", () => {
  assert.equal(normalizeContent("Aucune interaction connue détectée."), "Aucune interaction connue détectée.");
  assert.equal(normalizeContent(""), "");
  assert.equal(normalizeContent(null), "");
});
test("normalizeContent : blocs thinking ignorés, blocs texte concaténés", () => {
  const blocks = [
    { type: "thinking", thinking: [{ type: "text", text: "raisonnement interne, jamais affiché" }] },
    { type: "text", text: "Aucune interaction connue détectée." }
  ];
  assert.equal(normalizeContent(blocks), "Aucune interaction connue détectée.");
  const multi = [
    { type: "text", text: "Ligne 1. " },
    { type: "text", text: "Ligne 2." }
  ];
  assert.equal(normalizeContent(multi), "Ligne 1. Ligne 2.");
});

// « Repas non exploitable » infondé (constat 27/12/2026 : sandwich décrit, l'IA
// répond quand même « non exploitable ») — garde déterministe, repli local.
console.log("");
console.log("« Repas non exploitable » infondé (isFalseNonExploitable) :");
test("texte présent + non exploitable → erreur du modèle détectée", () => {
  assert.equal(isFalseNonExploitable("Repas non exploitable. Décris ton repas en texte.", "Sandwich au jambon et fromage, salade et mayonnaise"), true);
});
test("sans texte (photo seule) ou réponse normale → pas d'erreur", () => {
  assert.equal(isFalseNonExploitable("Repas non exploitable. Décris ton repas en texte.", "(photo)"), false);
  assert.equal(isFalseNonExploitable("Repas non exploitable. Décris ton repas en texte.", ""), false);
  assert.equal(isFalseNonExploitable("Aucune interaction connue détectée.", "Salade de tomates"), false);
  assert.equal(isFalseNonExploitable(null, "Salade"), false);
});

console.log("");
if (fail > 0) { console.error(fail + " test(s) en échec sur " + (pass + fail)); process.exit(1); }
console.log("✅ " + pass + " tests OK");
