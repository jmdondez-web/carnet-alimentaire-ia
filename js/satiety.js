// ========== SATIÉTÉ (ressenti de la portion après le repas) ==========
// Trois niveaux déclarés par l'utilisateur : pas assez / correct / trop.
// Champ facultatif : absent = non renseigné (jamais « correct » par défaut,
// sinon les statistiques compteraient le silence comme un avis).
// Helpers purs, testés dans tests/run-tests.mjs.

export const SATIETY_LEVELS = ["insuffisant", "correct", "excessif"];

// Valeur valide ? (garde à l'enregistrement : toute valeur inconnue → non renseignée)
export function isSatiety(v) {
  return SATIETY_LEVELS.includes(v);
}

// Libellé court pour l'UI et le rapport imprimable, null si non renseigné.
export function satietyLabel(v) {
  if (v === "insuffisant") return "Pas assez";
  if (v === "correct") return "Correct";
  if (v === "excessif") return "Trop";
  return null;
}

// Emoji d'affichage (historique, rapport).
export function satietyEmoji(v) {
  if (v === "insuffisant") return "😕";
  if (v === "correct") return "🙂";
  if (v === "excessif") return "😖";
  return "";
}

// Ligne de contexte pour le prompt IA, "" si non renseigné.
export function satietyContext(v) {
  if (v === "insuffisant") return "Satiété déclarée : pas assez (encore faim après le repas)";
  if (v === "correct") return "Satiété déclarée : correct";
  if (v === "excessif") return "Satiété déclarée : trop (portions trop généreuses)";
  return "";
}
