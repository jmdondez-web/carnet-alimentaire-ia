// ========== JOURNAL DES RECONNAISSANCES PHOTO IA ==========
// Calibration du seuil de confiance : chaque analyse photo est journalisée
// (verdict, candidats proposés, question de clarification) puis confrontée
// au repas réellement enregistré → chaque candidat est validé, corrigé ou
// non utilisé. 100 % local (localStorage) : aucune photo, aucun texte de
// repas complet, aucune donnée de santé stockés — taille maîtrisée.
// Les fonctions pures sont testées dans tests/run-tests.mjs.

export const JOURNAL_KEY = "carnet_journal_analyses";
export const JOURNAL_MAX = 200;

// Normalisation identique à ia.js : minuscules + accents retirés, pour
// comparer « Brocolis vapeur » (candidat IA) et « brocolis » (saisi).
function normalize(str) {
  if (!str) return "";
  return String(str).toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim();
}

// Balise [REPAS] → liste des aliments candidats. Pur, testé.
// "pâtes, sauce tomate, parmesan" → ["pâtes", "sauce tomate", "parmesan"]
export function splitCandidates(repasLine) {
  return (repasLine || "")
    .split(",")
    .map(s => s.trim())
    .filter(Boolean);
}

// Confronte les candidats au texte réellement enregistré — pur, testé.
// Trois statuts possibles :
//   "valide"     : le candidat est dans le texte final (l'utilisateur l'a gardé),
//   "corrige"    : le texte final existe mais ne contient pas le candidat,
//   "non-utilise": pas de texte exploitable ("(photo)" seul) — l'utilisateur
//                  n'a rien validé, on ne peut rien en déduire (jamais compté
//                  comme correction : ce serait un faux signal de calibration).
export function evaluateCandidates(candidates, finalText) {
  const raw = (finalText || "").trim();
  if (!raw || raw === "(photo)") {
    return (candidates || []).map(aliment => ({ aliment, statut: "non-utilise" }));
  }
  const finalNorm = normalize(raw);
  return (candidates || []).map(aliment => ({
    aliment,
    statut: finalNorm.includes(normalize(aliment)) ? "valide" : "corrige"
  }));
}

// Entrée de journal complète — pur, testé. `nowIso` injectable pour les tests.
export function buildEntry(pending, finalText, nowIso) {
  const p = pending || {};
  return {
    ts: p.ts || nowIso || new Date().toISOString(),
    verdict: p.verdict || null,
    question: p.question || null,
    usedIADesc: !!p.usedIADesc,
    candidates: evaluateCandidates(splitCandidates(p.repas), finalText)
  };
}

// Plafonnement : les entrées les plus récentes d'abord, jamais plus de
// JOURNAL_MAX (quota localStorage). Pur, testé.
export function capJournal(entries, max = JOURNAL_MAX) {
  const m = Math.max(0, max || 0);
  return (entries || []).slice(0, m);
}

// === PERSISTANCE (localStorage, garde Node pour les tests) ===
export function loadJournal() {
  try {
    const stored = localStorage.getItem(JOURNAL_KEY);
    return stored ? JSON.parse(stored) : [];
  } catch (e) {
    return [];
  }
}

export function saveJournal(entries) {
  try {
    localStorage.setItem(JOURNAL_KEY, JSON.stringify(entries || []));
  } catch (e) {
    // Quota dépassé : on coupe la queue (moitié) et on réessaie une fois.
    const half = (entries || []).slice(0, Math.ceil((entries || []).length / 2));
    try { localStorage.setItem(JOURNAL_KEY, JSON.stringify(half)); } catch (e2) {}
  }
}

// Appelé à l'enregistrement du repas : fige le verdict réel de la reconnaissance
// (ce que l'IA a proposé vs ce que l'utilisateur a réellement gardé).
export function finalizePending(pending, finalText, nowIso) {
  if (!pending) return null;
  const entry = buildEntry(pending, finalText, nowIso);
  saveJournal(capJournal([entry, ...loadJournal()]));
  return entry;
}

// Stats de calibration — pur, testé. Le signal utile : quelle proportion des
// aliments proposés survit à la validation humaine, et quels aliments sont
// systématiquement corrigés (candidats à affiner dans le prompt).
export function journalStats(journal) {
  const entries = journal || [];
  const verdicts = { ok: 0, partielle: 0, impossible: 0 };
  let itemsValides = 0, itemsCorriges = 0, avecQuestion = 0, descUtilisee = 0;
  const compteCorriges = {};
  for (const e of entries) {
    if (e.verdict && verdicts[e.verdict] != null) verdicts[e.verdict]++;
    if (e.question) avecQuestion++;
    if (e.usedIADesc) descUtilisee++;
    for (const c of (e.candidates || [])) {
      if (c.statut === "valide") itemsValides++;
      else if (c.statut === "corrige") {
        itemsCorriges++;
        compteCorriges[c.aliment] = (compteCorriges[c.aliment] || 0) + 1;
      }
      // "non-utilise" : aucun signal, ignoré ici.
    }
  }
  const itemsJuges = itemsValides + itemsCorriges;
  return {
    total: entries.length,
    verdicts: verdicts,
    avecQuestion: avecQuestion,
    descUtilisee: descUtilisee,
    itemsValides: itemsValides,
    itemsCorriges: itemsCorriges,
    tauxValidationItems: itemsJuges ? Math.round(100 * itemsValides / itemsJuges) : null,
    topCorriges: Object.entries(compteCorriges)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([aliment, n]) => ({ aliment: aliment, n: n }))
  };
}
