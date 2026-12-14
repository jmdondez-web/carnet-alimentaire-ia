// Scoring du benchmark photo — helpers purs (testés dans run-tests.mjs) + CLI.
// Usage : node tests/bench-score.mjs [--dir /opt/bench-photos]
// Lit bench-truth.csv + results/ (écrits par bench-photo.mjs), calcule
// rappel / précision / fausses identifications à haute confiance, et écrit
// bench-report.json dans le dossier. Photos et vérité terrain restent hors dépôt.
import { readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// — Helpers purs (aucune dépendance, aucun accès disque) —

// Normalisation : minuscules, sans accent, sans ponctuation, espaces uniques.
export function normalizeFood(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[.,;:!?()'«»…]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// Lignes « • aliment — confiance : élevée|moyenne|faible » → candidats.
// Lignes « ❓ zone — je ne peux pas identifier » → zones inconnues.
// Lignes sans bullet ni ❓ → ignorées (aucune invention côté client).
export function parseCandidates(raw) {
  const out = { candidates: [], inconnues: [] };
  for (const line of String(raw || "").split("\n")) {
    const t = line.trim();
    if (/^[•\-]\s+/.test(t)) {
      const body = t.replace(/^[•\-]\s+/, "");
      const m = body.match(/confiance\s*:\s*([^—\n]+)/i);
      const conf = m ? m[1].trim().toLowerCase() : "";
      const confidence =
        conf.startsWith("élevée") || conf.startsWith("elev") ? "élevée" :
        conf.startsWith("moyenne") ? "moyenne" :
        conf.startsWith("faible") ? "faible" : "non renseignée";
      out.candidates.push({
        name: body.replace(/\s*[—-]+\s*confiance\s*:.*$/i, "").trim(),
        confidence: confidence
      });
    } else if (t.startsWith("❓")) {
      out.inconnues.push(t.replace(/^❓\s*/, "").trim());
    }
  }
  return out;
}

// Correspondance candidat ↔ vérité terrain : égalité normalisée, ou tous les
// mots du plus court présents dans l'autre (« salade de tomates » ≈ « tomates »).
// Piège visé : « lait » ne matche PAS « laitue » (comparaison mot à mot).
export function matchFood(a, b) {
  const na = normalizeFood(a), nb = normalizeFood(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const wa = na.split(" "), wb = nb.split(" ");
  const short = wa.length <= wb.length ? wa : wb;
  const long = short === wa ? wb : wa;
  return short.every(w => long.includes(w));
}

// CSV « photo,aliment,note » → { "IMG_001.jpg": ["pain complet", ...] }.
// En-tête et lignes vides ignorées ; colonnes au-delà de la 2e ignorées.
export function parseTruth(csvText) {
  const out = {};
  for (const line of String(csvText || "").split(/\r?\n/)) {
    const t = line.trim();
    if (!t || /^photo\s*,/i.test(t)) continue;
    const cols = t.split(",");
    if (cols.length < 2 || !cols[1].trim()) continue;
    const photo = cols[0].trim();
    (out[photo] = out[photo] || []).push(cols[1].trim());
  }
  return out;
}

// Métriques globales. results = [{ photo, verdict, repas, candidates: [{name, confidence}], inconnues }]
// Sans candidats parsés, repli sur la liste [REPAS] (confiance « non renseignée »).
export function computeBenchMetrics(truthByPhoto, results) {
  const truth = truthByPhoto || {};
  const res = results || [];
  let totalTruth = 0, truthFound = 0, totalCand = 0, candOk = 0;
  const faussesElevee = [], faussesMoyenne = [];
  const verdicts = {};
  const perPhoto = [];
  const photos = Array.from(new Set(Object.keys(truth).concat(res.map(r => r.photo))));
  for (const photo of photos) {
    const tItems = truth[photo] || [];
    const r = res.find(x => x.photo === photo);
    totalTruth += tItems.length;
    if (r) {
      const v = r.verdict || "absent";
      verdicts[v] = (verdicts[v] || 0) + 1;
    }
    let cands = r && Array.isArray(r.candidates) ? r.candidates.slice() : [];
    if (!cands.length && r && r.repas) {
      cands = r.repas.split(",").map(s => s.trim()).filter(Boolean)
        .map(name => ({ name: name, confidence: "non renseignée" }));
    }
    totalCand += cands.length;
    const found = tItems.map(t => cands.some(c => matchFood(c.name, t)));
    const ok = cands.map(c => tItems.some(t => matchFood(c.name, t)));
    truthFound += found.filter(Boolean).length;
    candOk += ok.filter(Boolean).length;
    cands.forEach((c, i) => {
      if (!ok[i] && c.confidence === "élevée") faussesElevee.push({ photo: photo, name: c.name });
      if (!ok[i] && c.confidence === "moyenne") faussesMoyenne.push({ photo: photo, name: c.name });
    });
    perPhoto.push({
      photo: photo,
      verdict: r ? (r.verdict || null) : null,
      truth: tItems.length,
      truthFound: found.filter(Boolean).length,
      candidates: cands.length,
      candidatesOk: ok.filter(Boolean).length
    });
  }
  return {
    rappel: totalTruth ? truthFound / totalTruth : 0,
    precision: totalCand ? candOk / totalCand : 0,
    totalTruth: totalTruth,
    truthFound: truthFound,
    totalCand: totalCand,
    candOk: candOk,
    faussesElevee: faussesElevee,
    faussesMoyenne: faussesMoyenne,
    verdicts: verdicts,
    perPhoto: perPhoto
  };
}

// — CLI (exécutée seulement si le script est appelé directement) —

function cli() {
  const args = process.argv.slice(2);
  const i = args.indexOf("--dir");
  const DIR = i >= 0 && args[i + 1] ? args[i + 1] : "/opt/bench-photos";
  const truthFile = join(DIR, "bench-truth.csv");
  const resultsDir = join(DIR, "results");
  if (!existsSync(truthFile)) {
    console.error("Introuvable : " + truthFile);
    process.exit(1);
  }
  if (!existsSync(resultsDir)) {
    console.error("Introuvable : " + resultsDir + " — lance d'abord bench-photo.mjs");
    process.exit(1);
  }
  const truth = parseTruth(readFileSync(truthFile, "utf8"));
  const results = readdirSync(resultsDir).filter(f => f.endsWith(".json"))
    .map(f => JSON.parse(readFileSync(join(resultsDir, f), "utf8")));
  const m = computeBenchMetrics(truth, results);
  console.log("Photos évaluées : " + m.perPhoto.length);
  console.log("Rappel (aliments réels trouvés)           : " + (m.rappel * 100).toFixed(1) + " %  (" + m.truthFound + "/" + m.totalTruth + ")");
  console.log("Précision (propositions correctes)       : " + (m.precision * 100).toFixed(1) + " %  (" + m.candOk + "/" + m.totalCand + ")");
  console.log("Fausses identifications à confiance élevée : " + m.faussesElevee.length);
  m.faussesElevee.forEach(f => console.log("   " + f.photo + " : " + f.name));
  console.log("Fausses identifications à confiance moyenne : " + m.faussesMoyenne.length);
  console.log("Verdicts : " + JSON.stringify(m.verdicts));
  writeFileSync(join(DIR, "bench-report.json"), JSON.stringify(m, null, 2));
  console.log("Rapport écrit : " + join(DIR, "bench-report.json"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) cli();
