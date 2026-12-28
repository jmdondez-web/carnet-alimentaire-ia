import { getIASettings, hasValidAPIKey } from './ia-settings.js';
import { analyseRepas as analyseExterne } from './ia-external.js';

let connaissances = null;

export async function loadKnowledgeBase() {
  try {
    const response = await fetch('/connaissances.json');
    connaissances = await response.json();
    console.log("✅ Base IA locale chargée (" + (connaissances.interactions?.length || 0) + " interactions)");
    return true;
  } catch(e) {
    console.error("❌ Erreur IA locale", e);
    connaissances = { interactions: [], pnns_tips: [] };
    return false;
  }
}

// Normalise un texte : minuscules + suppression d'accents pour comparaison fiable
function normalize(str) {
  if (!str) return "";
  return str.toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
}

// Croisement repas ↔ base d'interactions — pur, testé dans tests/run-tests.mjs.
// Détecte les interactions aliment-médicament en croisant :
// - les médicaments de l'utilisateur (nom, DCI, marque),
// - l'indication associée à chaque médicament,
// - les problèmes de santé déclarés (ex: "hypertension" déclenche la règle sel).
// Retourne TOUTES les règles qui matchent, triées par gravité décroissante
// (urgence-relative > attention > info) puis par ordre de la base.
// Un repas réel mélange souvent plusieurs aliments déclencheurs
// (ex: charcuterie + fromage blanc salé = règles charcuterie ET calcium ET sel) :
// s'arrêter à la première (ancien return dans la boucle) masquait les autres.
const GRAVITE_ORDER = { "urgence-relative": 0, "attention": 1, "info": 2 };

export function matchInteractions(base, mealText, userMeds, healthConditions = []) {
  if (!base || !base.interactions) return [];
  if ((!userMeds || userMeds.length === 0) && (!healthConditions || healthConditions.length === 0)) return [];

  const mealNorm = normalize(mealText);
  const userMedNames = (userMeds || []).map(m => normalize(m.name)).filter(Boolean);
  const userConditions = [
    ...(userMeds || []).map(m => normalize(m.condition)).filter(c => c),
    ...(healthConditions || []).map(normalize).filter(c => c)
  ];

  const found = [];
  for (let interaction of base.interactions) {
    // Détection aliment : via synonymes (ou nom d'aliment par défaut)
    const synonymes = interaction.synonymes && interaction.synonymes.length > 0
      ? interaction.synonymes
      : [interaction.aliment];
    const alimentDetected = synonymes.some(s => mealNorm.includes(normalize(s)));
    if (!alimentDetected) continue;

    // Détection médicament : nom du med, DCI, marque ou condition/pathologie
    const medMatch = (interaction.medicaments || []).some(med => {
      const medNorm = normalize(med);
      return userMedNames.some(userMed => userMed.includes(medNorm) || medNorm.includes(userMed)) ||
             userConditions.some(cond => cond.includes(medNorm) || medNorm.includes(cond));
    });

    if (medMatch) {
      found.push({
        aliment: interaction.aliment,
        gravite: interaction.gravite || "attention",
        message: interaction.message,
        source: "local"
      });
    }
  }

  // Tri par gravité (ordre stable pour les égalités)
  return found.sort((a, b) =>
    (GRAVITE_ORDER[a.gravite] ?? 3) - (GRAVITE_ORDER[b.gravite] ?? 3)
  );
}

// Toutes les interactions locales détectées pour ce repas.
export function detectAllInteractionsLocal(mealText, userMeds, healthConditions = []) {
  return matchInteractions(connaissances, mealText, userMeds, healthConditions);
}

// Détecte les allergènes déclarés par l'utilisateur dans la description du repas.
// Strictement éducatif : rappel de vérifier les étiquettes et de contacter un médecin.
export function detectAllergensLocal(mealText, allergies = []) {
  if (!allergies || allergies.length === 0) return [];
  const mealNorm = normalize(mealText);

  const alerts = [];
  for (let allergie of allergies) {
    const allergieNorm = normalize(allergie);
    if (!allergieNorm) continue;
    if (mealNorm.includes(allergieNorm)) {
      alerts.push({
        aliment: allergie,
        gravite: "attention",
        message: "⚠️ Ton repas semble contenir « " + allergie + " », que tu as indiqué comme allergie ou intolérance. Vérifie la composition exacte (étiquettes) et, en cas de doute ou de réaction, contacte ton médecin ou pharmacien. En cas de symptômes graves (gonflement, difficulté à respirer), appelle le 15 ou le 112.",
        source: "local"
      });
    }
  }
  return alerts;
}

export function getRandomTip() {
  if (!connaissances || !connaissances.pnns_tips) return "Mange équilibré, bouge chaque jour !";
  const tips = connaissances.pnns_tips;
  return tips[Math.floor(Math.random() * tips.length)];
}

// Message honnête quand aucune interaction n'est trouvée dans la base locale
export function noInteractionMessage() {
  const nb = connaissances?.interactions?.length || 0;
  return "Aucune interaction trouvée dans la base locale (limitée à " + nb + " interactions). " +
         "Cette base ne couvre pas toutes les interactions connues — si tu as un doute, montre ton carnet à ton médecin ou pharmacien.";
}

// Analyse locale complète : TOUTES les interactions (plus seulement la première)
// + allergènes. Le texte concatène chaque message ; la bannière garde la plus grave.
function analyseLocal(mealText, userMeds, healthConditions, allergies, sourceLabel) {
  const interactions = detectAllInteractionsLocal(mealText, userMeds, healthConditions);
  const allergens = detectAllergensLocal(mealText, allergies);

  const messages = interactions.map(i => i.message);
  if (messages.length === 0) messages.push(noInteractionMessage());
  allergens.forEach(a => messages.push(a.message));

  return {
    success: true,
    analysis: messages.join("\n\n"),
    interaction: interactions[0] || (allergens.length > 0 ? allergens[0] : null),
    allergens,
    source: sourceLabel
  };
}

// L'IA externe a-t-elle relevé une alerte ? Pur, testé dans tests/run-tests.mjs.
// L'ancienne heuristique testait le mot « interaction »... que contient aussi
// la phrase négative « Aucune interaction connue détectée » : toute analyse
// sans alerte était marquée comme alerte (bannière + compteur tendances faux).
export function hasExternalWarning(analysis) {
  const t = analysis || "";
  if (/aucune\s+interaction/i.test(t)) return false;
  return t.includes("⚠️") || /interaction/i.test(t) || /allerg/i.test(t) || /attention/i.test(t);
}

export async function analyseRepas(mealText, photoBase64, userMeds, healthConditions = [], allergies = [], drinkTotals = null, satiety = null) {
  const settings = getIASettings();

  if (settings.mode === "local" || !hasValidAPIKey()) {
    return analyseLocal(mealText, userMeds, healthConditions, allergies, "local");
  }

  try {
    const externalResult = await analyseExterne(mealText, photoBase64, userMeds, healthConditions, allergies, drinkTotals, satiety);

    // (28/12) « succès » avec analyse vide après extraction des balises
    // [REPAS]/[VERDICT]/[QUESTION] = rien à afficher : repli local, pas un
    // succès muet (c'est le seul chemin qui ne produisait NI badge NI toast).
    if (externalResult.success && externalResult.analysis) {
      return {
        success: true,
        analysis: externalResult.analysis,
        interaction: hasExternalWarning(externalResult.analysis) ? { message: externalResult.analysis, gravite: "attention", source: "external" } : null,
        source: "external",
        provider: settings.provider,
        photoVerdict: externalResult.photoVerdict || null,
        photoRepas: externalResult.photoRepas || null,
        photoQuestion: externalResult.photoQuestion || null
      };
    } else {
      const localResult = analyseLocal(mealText, userMeds, healthConditions, allergies, "local (fallback)");
      localResult.fallbackReason = externalResult.error || "réponse IA sans analyse exploitable (blocs vides après extraction)";
      return localResult;
    }
  } catch(e) {
    console.error("Erreur analyse externe:", e);
    const localResult = analyseLocal(mealText, userMeds, healthConditions, allergies, "local (erreur API)");
    localResult.fallbackReason = e.message;
    return localResult;
  }
}
