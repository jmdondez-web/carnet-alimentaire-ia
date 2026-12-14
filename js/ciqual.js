// ========== INFO NUTRITIONNELLE — TABLE CIQUAL 2025 (ANSES) ==========
// Source : Anses. 2025. Ciqual French food composition table 2025.
// doi:10.5281/zenodo.17550133 — licence ouverte Etalab 2.0.
// Usage ÉDUCATIF uniquement : valeurs pour 100 g, pas de comptage calorique,
// pas de prescription de régime. La mention « Source : Anses/Ciqual 2025 »
// est obligatoire partout où ces données s'affichent (condition Etalab).
// Fonctions pures testées dans tests/run-tests.mjs.

let ciqualData = null; // cache mémoire du fichier data/ciqual.json (chargé une fois)

export const CIQUAL_SOURCE = "Source : Anses, table Ciqual 2025 (licence ouverte Etalab 2.0) — valeurs pour 100 g";

function normalize(str) {
  if (!str) return "";
  return String(str).toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[''']/g, " ")
    .trim();
}

// Mots sans valeur de recherche (prépositions/articles) — pur, testé.
const STOPWORDS = new Set(["de", "du", "la", "le", "les", "un", "une", "des", "avec", "et", "au", "aux", "a", "d", "l", "en", "pour"]);

export function tokens(str) {
  return normalize(str).split(/[^a-z0-9]+/).filter(w => w && !STOPWORDS.has(w));
}

// Découpe du texte du repas en aliments cherchés — pur, testé.
// "salade de lentilles, pain complet et tomates" → 3 items.
export function splitItems(text) {
  return (text || "")
    .split(/[,;+\n]|\bet\b/gi)
    .map(s => s.trim())
    .filter(s => s.length >= 2 && s !== "(photo)");
}

// Score d'un item contre un nom d'aliment Ciqual — pur, testé.
// Priorité : égalité exacte > item inclus dans le nom > nom inclus dans
// l'item > recouvrement de mots. On pénalise l'écart de longueur pour
// préférer « Riz, cuit » à « Riz aromatisé, préemballé, réchauffé ».
export function scoreMatch(itemNorm, itemTokens, foodNameNorm) {
  if (!itemNorm || !foodNameNorm) return 0;
  if (itemNorm === foodNameNorm) return 100;
  const foodTokens = tokens(foodNameNorm);
  if (foodNameNorm.includes(itemNorm)) return 80 - (foodNameNorm.length - itemNorm.length);
  if (itemNorm.includes(foodNameNorm)) return 60 - (itemNorm.length - foodNameNorm.length);
  let common = 0;
  for (const t of itemTokens) if (foodTokens.includes(t)) common++;
  if (common === 0) return 0;
  return Math.round(40 * common / itemTokens.length);
}

// Recherche du meilleur aliment Ciqual pour un item — pur, testé.
// Score < 30 → aucun match (jamais de valeur inventée à la place de l'utilisateur).
export function matchFood(item, foods, minScore = 30) {
  const itemNorm = normalize(item);
  if (!itemNorm) return null;
  const itemTokens = tokens(item);
  let best = null;
  let bestScore = 0;
  for (const f of (foods || [])) {
    const s = scoreMatch(itemNorm, itemTokens, normalize(f.n));
    if (s > bestScore) { bestScore = s; best = f; }
  }
  return (bestScore >= minScore) ? { aliment: best, score: bestScore } : null;
}

// Repères éducatifs (seuils du règlement UE n° 1169/2011, pour 100 g) — pur, testé.
export function flags(a) {
  const f = [];
  if (!a) return f;
  if ((a.su ?? 0) > 15) f.push("riche en sucres");
  if ((a.sel ?? 0) > 1.5) f.push("riche en sel");
  if ((a.fib ?? 0) >= 6) f.push("riche en fibres");
  else if ((a.fib ?? 0) >= 3) f.push("source de fibres");
  if ((a.sat ?? 0) > 5) f.push("riche en graisses saturées");
  return f;
}

// Confronte le texte du repas à la table — pur, testé.
// Chaque item donne : { item, match: aliment|null, score }.
export function matchMealItems(text, foods) {
  return splitItems(text).map(item => {
    const m = matchFood(item, foods);
    return { item: item, match: m ? m.aliment : null, score: m ? m.score : 0 };
  });
}

// === Chargement (fetch, cache mémoire ; fichier servi en statique) ===
export async function loadCiqual() {
  if (ciqualData) return ciqualData;
  try {
    const response = await fetch('/data/ciqual.json');
    if (!response.ok) return null;
    ciqualData = await response.json();
    return ciqualData;
  } catch (e) {
    return null;
  }
}

// Ligne éducative pour un item reconnu — pur, testé.
export function formatLine(res) {
  if (!res.match) return "❓ " + res.item + " — non trouvé dans la table Ciqual";
  const a = res.match;
  const kcal = (a.kcal != null) ? Math.round(a.kcal) + " kcal/100 g" : "énergie n.c.";
  const fl = flags(a);
  const flText = fl.length ? " · " + fl.join(" · ") : "";
  return "✅ " + a.n + " — " + (a.sg || a.g || "groupe n.c.") + " · " + kcal + flText;
}
