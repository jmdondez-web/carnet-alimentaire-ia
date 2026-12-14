// Passage du benchmark photo — envoie chaque photo au proxy /api/analyse avec
// le MÊME prompt système que l'appli (SYSTEM_PROMPT exporté de js/ia-external.js,
// source de vérité unique) et une description vide (« Pas de description texte »).
// Enregistre dans results/ : réponse brute, verdict, [REPAS], [QUESTION],
// candidats avec confiance. Reprend là où il s'est arrêté (résultat déjà
// présent = photo ignorée). Usage :
//   node tests/bench-photo.mjs [--dir /opt/bench-photos] [--api http://127.0.0.1:8000]
// RGPD : photos, vérité terrain et résultats restent dans le dossier, hors dépôt.
import { readFileSync, writeFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { SYSTEM_PROMPT, extractPhotoVerdict } from "../js/ia-external.js";
import { parseCandidates } from "./bench-score.mjs";

const args = process.argv.slice(2);
function arg(name, def) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : def;
}
const DIR = arg("--dir", "/opt/bench-photos");
const API = arg("--api", "http://127.0.0.1:8000");
const RESULTS = join(DIR, "results");

if (!existsSync(DIR)) {
  console.error("Dossier introuvable : " + DIR + " — créez-le avec les photos et bench-truth.csv");
  process.exit(1);
}
mkdirSync(RESULTS, { recursive: true });

// Copie d'analyse identique à l'appli (camera.js) : plein cadre, côté max 1024,
// JPEG 85 %. ImageMagick requis ; sinon la photo originale est envoyée avec un
// avertissement (le benchmark reste exploitable mais moins comparable).
function analysisCopy(absPath) {
  for (const bin of ["magick", "convert"]) {
    try {
      const buf = execFileSync(bin, [absPath, "-auto-orient", "-resize", "1024x1024>", "-quality", "85", "jpg:-"], { maxBuffer: 64 * 1024 * 1024 });
      return { b64: buf.toString("base64"), mime: "image/jpeg", resized: true };
    } catch (e) { /* binaire absent ou erreur → essai suivant */ }
  }
  const buf = readFileSync(absPath);
  return { b64: buf.toString("base64"), mime: /\.(png)$/i.test(absPath) ? "image/png" : "image/jpeg", resized: false };
}

async function analysePhoto(copy) {
  const body = {
    messages: [
      { role: "system", content: SYSTEM_PROMPT },
      { role: "user", content: [
        { type: "text", text: "Repas : Pas de description texte" },
        { type: "image_url", image_url: { url: "data:" + copy.mime + ";base64," + copy.b64 } }
      ]}
    ],
    vision: true,
    clientId: "bench-photo"
  };
  const response = await fetch(API + "/api/analyse", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(60000)
  });
  if (!response.ok) throw new Error("Proxy " + response.status + " : " + await response.text());
  return await response.json();
}

const photos = readdirSync(DIR).filter(f => /\.(jpe?g|png)$/i.test(f)).sort();
if (!photos.length) {
  console.error("Aucune photo (.jpg/.png) dans " + DIR);
  process.exit(1);
}
let warned = false, done = 0, failed = 0;
for (const photo of photos) {
  const outPath = join(RESULTS, photo.replace(/\.[^.]+$/, "") + ".json");
  if (existsSync(outPath)) {
    console.log("  ok (déjà fait) " + photo);
    continue;
  }
  try {
    const copy = analysisCopy(join(DIR, photo));
    if (!copy.resized && !warned) {
      warned = true;
      console.log("  ⚠️ ImageMagick absent : photos envoyées en résolution originale (apt install imagemagick pour reproduire le pipeline de l'appli)");
    }
    const t0 = Date.now();
    const data = await analysePhoto(copy);
    const content = (data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content) || "";
    const parsed = extractPhotoVerdict(content);
    const cand = parseCandidates(content);
    writeFileSync(outPath, JSON.stringify({
      photo: photo,
      model: data.model || null,
      ms: Date.now() - t0,
      resized: copy.resized,
      verdict: parsed.verdict,
      repas: parsed.repas,
      question: parsed.question,
      candidates: cand.candidates,
      inconnues: cand.inconnues,
      raw: content
    }, null, 2));
    done++;
    console.log("  ok " + photo + " — verdict : " + (parsed.verdict || "absent") + " (" + cand.candidates.length + " candidats)");
  } catch (e) {
    failed++;
    console.error("  ÉCHEC " + photo + " : " + e.message);
  }
  await new Promise(r => setTimeout(r, 500));
}
console.log("");
console.log("Terminé : " + done + " analysée(s), " + failed + " en échec — résultats dans " + RESULTS);
