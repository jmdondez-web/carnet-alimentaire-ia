import { getIASettings, getAPIConfig } from './ia-settings.js';
import { satietyContext } from './satiety.js';
import { loadWaterGoal } from './storage.js';

// Identifiant pseudonymisé par appareil : UUID aléatoire, aucun lien avec
// l'identité. Sert uniquement au comptage d'utilisation (qui teste ?).
const CLIENT_ID_KEY = 'carnet_client_id';
function getClientId() {
  let id = localStorage.getItem(CLIENT_ID_KEY);
  if (!id) {
    id = (crypto.randomUUID ? crypto.randomUUID() : 'id-' + Date.now() + '-' + Math.random().toString(36).slice(2));
    localStorage.setItem(CLIENT_ID_KEY, id);
  }
  return id;
}

const SYSTEM_PROMPT = [
  "Tu es un assistant d'éducation alimentaire pour grand public. Ton rôle : décrire le contenu du repas et signaler, de façon éducative, les interactions connues entre aliments et médicaments, et les allergènes déclarés.",
  "",
  "Ce que tu fais :",
  "- Décrire le repas simplement.",
  "- Signaler une interaction possible : \"⚠️ [aliment] peut interagir avec [médicament]. Consulte ton médecin ou pharmacien.\"",
  "- Signaler un allergène déclaré : \"⚠️ Ton repas contient [aliment], déclaré comme allergie. Vérifie les étiquettes. En cas de symptômes graves, appelle le 15/112.\"",
  "- Adapter le commentaire éducatif aux problèmes de santé déclarés (ex. hypertension → sel), sans diagnostic ni posologie.",
  "- Ne mentionne une propriété nutritionnelle (oxalates, sel, gluten, sucres...) que si elle est établie pour l'aliment identifié et pertinente pour les problèmes de santé déclarés. Pas de propriété inventée ou exagérée (ex. ne dis pas « riches en oxalates » pour un aliment qui en contient peu).",
  "- Priorité pédagogique sel et oxalates : quand les problèmes de santé déclarés s'y rapportent, signale systématiquement les aliments salés (charcuterie, fromage, plats industriels, sauces) et les principales sources d'oxalates (épinard, rhubarbe, betterave, cacao/chocolat, noix, thé), avec une alternative concrète moins salée ou moins riche en oxalates. Repère OMS : moins de 5 g de sel/jour. Reste éducatif : pas de dosage ni de prescription, renvoie aux objectifs fixés avec le médecin.",
  "- Si aucune interaction ni allergène : \"Aucune interaction connue détectée.\"",
  "",
  "- Contexte boissons : si une ligne « Boissons du jour » est fournie, tu peux la prendre en compte brièvement (hydratation, sucres, alcool), de façon éducative et sans jugement.",
  "- Objectif d'eau personnalisé : si une ligne « Objectif d'eau quotidien : X cl » est fournie, compare l'eau du jour à CET objectif (il surclasse le repère générique de 150 cl) et encourage brièvement à l'atteindre, sans jugement.",
  "- Contexte satiété : si une ligne « Satiété déclarée » est fournie, tu peux en tenir compte brièvement (adéquation des portions), de façon éducative et sans jugement.",
  "Ce que tu ne fais pas : diagnostic, prescription, dosage de médicaments, comptage calorique, suggestion de menus.",
  "",
  "PHOTO :",
  "- La photo est ta source primaire : base ta réponse sur ce que tu VOIS. La description texte est un complément d'information, pas une correction.",
  "- EXCEPTION OBLIGATOIRE : une négation explicite dans la description de l'utilisateur (ex. « sans X », « aucun X », « pas de X ») PRIME sur la photo. Si la photo semble montrer X alors que l'utilisateur indique son absence, signale-le en une seule ligne neutre (« La photo semble montrer X, mais tu indiques qu'il n'y en a pas ») et ne déclenche AUCUN avertissement (interaction, allergène, problème de santé) basé sur X.",
  "- Liste chaque élément identifié sur SA PROPRE ligne : « • [aliment] — confiance : élevée|moyenne|faible ». Le niveau de confiance est OBLIGATOIRE sur chaque ligne.",
  "- Pour tout élément douteux : « ❓ [zone de la photo] — je ne peux pas identifier ». Ne devine jamais, n'invente jamais un aliment.",
  "- S'il reste un doute, ajoute UNE SEULE ligne au format EXACT : « [QUESTION] ta question la plus utile pour trancher » (ex : la sauce est-elle une vinaigrette ?). Pas de ligne [QUESTION] si tout est identifié.",
  "- Termine par deux lignes au format EXACT (dans cet ordre, sans autre texte après) :",
  "  [REPAS] liste compacte des aliments identifiés, séparés par des virgules (sans niveau de confiance)",
  "  [VERDICT] ok          ← assiette entièrement identifiée",
  "  [VERDICT] partielle   ← certains éléments n'ont pas pu être identifiés",
  "  [VERDICT] impossible  ← plat ou photo non exploitable",
  "  Les lignes [REPAS] et [VERDICT] n'apparaissent QUE si une photo est fournie.",
  "",
  "- Repas sans description texte ni photo exploitable : réponds uniquement \"Repas non exploitable. Décris ton repas en texte.\"",
  "",
  "Réponse courte (10 lignes max), en français."
].join("\n");

// Contexte boissons du jour, pur et testé : "" si rien à signaler, sinon
// une ligne compacte avec seulement les catégories non nulles.
// Ex. { eau: 83, sucre: 0, alcool: 25 } → "Boissons du jour : 💧 83 cl d'eau · 🍷 25 cl d'alcool"
export function drinksContext(totals) {
  const t = totals || {};
  const parts = [];
  if (t.eau > 0) parts.push("💧 " + t.eau + " cl d'eau");
  if (t.sucre > 0) parts.push("🥤 " + t.sucre + " cl de boissons sucrées");
  if (t.alcool > 0) parts.push("🍷 " + t.alcool + " cl d'alcool");
  return parts.length ? "Boissons du jour : " + parts.join(" · ") : "";
}

// --- Modèles à raisonnement (Mistral Large 4, déc. 2026) ---
// Ces modèles répondent par blocs : [{type:"thinking",...},{type:"text",text:...}]
// au lieu d'une chaîne. On ne garde QUE les blocs de texte — le raisonnement
// interne n'est jamais affiché ni parsé. Pur, testé.
export function normalizeContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter(b => b && b.type === "text")
      .map(b => b.text || "")
      .join("")
      .trim();
  }
  return "";
}

// Garde déterministe (constat 27/12/2026) : l'IA répond parfois « Repas non
// exploitable. Décris ton repas en texte. » alors qu'une description texte
// claire a été fournie. Cette réponse n'est fondée QUE sans texte exploitable.
// Pur, testé.
export function isFalseNonExploitable(analysis, mealText) {
  if (!/repas\s+non\s+exploitable/i.test(analysis || "")) return false;
  const t = (mealText || "").trim();
  return !!(t && t !== "(photo)");
}

function buildMessages(mealText, userMeds, healthConditions, allergies, drinksLine, satietyLine) {
  const medsText = (userMeds || []).map(m => m.displayName + " (" + (m.condition || '') + ")").join(", ");
  const conditionsText = (healthConditions || []).join(", ");
  const allergiesText = (allergies || []).join(", ");
  let prompt = "Repas : " + (mealText || "Pas de description texte") + "\n" +
         "Médicaments : " + (medsText || "Aucun") + "\n" +
         "Problèmes de santé : " + (conditionsText || "Aucun") + "\n" +
         "Allergies/intolérances : " + (allergiesText || "Aucune");
  if (drinksLine) prompt += "\n" + drinksLine;
  if (satietyLine) prompt += "\n" + satietyLine;
  return prompt;
}

// Extraction des balises de la réponse photo — pur, testé dans tests/run-tests.mjs.
// Retire [REPAS], [QUESTION] et [VERDICT] du texte affiché et les renvoie à part :
//   - verdict  : fiabilité globale de la reconnaissance,
//   - repas    : liste compacte des aliments identifiés (candidats à confirmer),
//   - question : question de clarification quand l'IA reste incertaine.
// Le client n'invente rien : balise absente → champ null.
export function extractPhotoVerdict(raw) {
  const text = raw || "";
  const m = text.match(/\[VERDICT\]\s*(ok|partielle|impossible)/i);
  const verdict = m ? m[1].toLowerCase() : null;
  const rm = text.match(/\[REPAS\]\s*(.+)$/im);
  const repas = rm ? rm[1].trim() : null;
  const qm = text.match(/\[QUESTION\]\s*(.+)$/im);
  const question = qm ? qm[1].trim() : null;
  const analysis = text
    .replace(/\[QUESTION\][^\n]*$/im, "")
    .replace(/\[REPAS\][^\n]*$/im, "")
    .replace(/\[VERDICT\][^\n]*$/im, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return { analysis: analysis, verdict: verdict, repas: repas, question: question };
}

// --- Négations déclarées par l'utilisateur : « sans X », « aucun X », « pas de X » ---
// Pur, testé. Le modèle photo ignore régulièrement ces négations (constaté 17/12 :
// « aucun citron » + quartiers visibles → avertissement citron quand même, même avec
// une règle explicite dans le prompt). Le filtrage est donc DÉTERMINISTE côté client :
// on retire des lignes candidats/avertissements toute mention d'un aliment nié.
export function extractNegations(mealText) {
  const t = normFr(mealText || "");
  const negs = [];
  const re = /\b(?:sans|aucun|aucune|pas de|pas d)\s+([a-z][a-z'-]{0,24})/g;
  let m;
  while ((m = re.exec(t))) negs.push(m[1]);
  return [...new Set(negs)];
}

// Normalisation : minuscules, accents et apostrophes typographiques retirés. Pur.
function normFr(s) {
  return (s || "").toLowerCase().replace(/œ/g, "oe").replace(/æ/g, "ae").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/’/g, "'");
}

// Racine de comparaison : singulier approximatif (tomates → tomate, œufs → œuf→oeuf).
function stemFr(w) {
  return normFr(w).replace(/(s|x)$/, "");
}

// True si la ligne mentionne un aliment nié. Pur, testé.
export function lineMentionsNegation(line, negations) {
  const n = normFr(line);
  return (negations || []).some(x => n.includes(stemFr(x)));
}

// Retire les lignes candidats (•), avertissements (⚠️) et questions (❓) qui
// mentionnent un aliment nié. Les autres lignes sont conservées. Pur, testé.
export function filterNegations(raw, negations) {
  const text = raw || "";
  if (!negations || negations.length === 0) return { analysis: text, removed: false };
  let removed = false;
  const kept = text.split("\n").filter(line => {
    const n = normFr(line);
    const isFilteredLine = n.includes("⚠") || n.includes("❓") || n.trim().startsWith("•");
    if (isFilteredLine && lineMentionsNegation(line, negations)) { removed = true; return false; }
    return true;
  });
  return { analysis: kept.join("\n"), removed: removed };
}

// Retire les aliments niés de la liste [REPAS] (candidats à confirmer). Pur, testé.
export function filterRepasNegations(repas, negations) {
  if (!repas || !negations || negations.length === 0) return repas;
  const kept = repas.split(",").map(s => s.trim()).filter(item => item && !lineMentionsNegation(item, negations));
  return kept.join(", ") || null;
}

// --- Affirmations inventées par le modèle, deuxième famille constatée le 17/12 ---
// « Salade de tomates » → « tomates, riches en oxalates » (faux : ~5-10 mg/100 g,
// tomate pauvre en oxalates) + 4 interactions « Alcool » sans alcool dans le repas.
// mistral-small ignore les règles du prompt (PR #46, re-testé) : filtrage
// DÉTERMINISTE côté client, même logique que les négations (PR #49).

// Aliments pauvres en oxalates (< ~10 mg/100 g), liste non exhaustive. Pur.
const LOW_OXALATE = [
  "tomate", "concombre", "champignon", "brocoli", "chou-fleur", "chou",
  "courgette", "carotte", "salade", "laitue", "endive", "asperge", "radis",
  "poivron", "aubergine", "celeri", "haricot vert", "petit pois",
  "pomme", "banane", "melon", "pasteque", "poire", "cerise", "peche", "abricot"
];

// True si la ligne affirme qu'un aliment pauvre en oxalates en est riche. Pur, testé.
export function lineMentionsFalseOxalate(line) {
  const n = normFr(line);
  if (!n.includes("oxalate")) return false;
  return LOW_OXALATE.some(f => n.includes(stemFr(f)));
}

// Retire les lignes ⚠️/❓/• affirmant à tort qu'un aliment pauvre est riche en
// oxalates. Renvoie le texte filtré et les lignes retirées. Pur, testé.
export function filterInventedOxalates(raw) {
  const text = raw || "";
  const removed = [];
  const kept = text.split("\n").filter(line => {
    const n = normFr(line);
    const isFilteredLine = n.includes("⚠") || n.includes("❓") || n.trim().startsWith("•");
    if (isFilteredLine && lineMentionsFalseOxalate(line)) { removed.push(line.trim()); return false; }
    return true;
  });
  return { analysis: kept.join("\n"), removed };
}

// True si la ligne mentionne une boisson alcoolisée. Pur.
export function lineMentionsAlcohol(line) {
  return /alcool|\bvin\b|champagne|biere|cidre|rhum|vodka|whisky|pastis|porto/.test(normFr(line));
}

// True si l'alcool est réellement présent : texte du repas, candidats [REPAS]
// ou boissons du jour déclarées (drinkTotals.alcool). Pur, testé.
export function alcoholPresent(mealText, repas, drinkTotals) {
  const ctx = (mealText || "") + " " + (repas || "");
  if (lineMentionsAlcohol(ctx)) return true;
  return !!(drinkTotals && drinkTotals.alcool > 0);
}

// Retire les lignes ⚠️ mentionnant l'alcool alors qu'aucun alcool n'apparaît
// dans le repas ou les boissons déclarées. Pur, testé.
export function filterGhostAlcohol(raw, mealText, repas, drinkTotals) {
  const text = raw || "";
  if (alcoholPresent(mealText, repas, drinkTotals)) return { analysis: text, removed: [] };
  const removed = [];
  const kept = text.split("\n").filter(line => {
    const n = normFr(line);
    if (n.includes("⚠") && lineMentionsAlcohol(line)) { removed.push(line.trim()); return false; }
    return true;
  });
  return { analysis: kept.join("\n"), removed };
}

export async function analyseRepas(mealText, photoBase64, userMeds, healthConditions = [], allergies = [], drinkTotals = null, satiety = null) {
  const settings = getIASettings();
  if (settings.mode !== "external") {
    return { success: false, error: "Mode externe non activé" };
  }

  const config = getAPIConfig();
  const waterGoal = loadWaterGoal();
  const userPrompt = buildMessages(mealText, userMeds, healthConditions, allergies, drinksContext(drinkTotals), satietyContext(satiety)) +
    (waterGoal ? "\nObjectif d'eau quotidien : " + waterGoal + " cl" : "");

  // Deux chemins, mêmes messages :
  // 1. Clé personnelle présente → appel direct à Mistral (utile hors LXC).
  // 2. Sinon → proxy du LXC (/api/analyse) : la clé serveur fait le travail,
  //    l'utilisateur n'a rien à configurer. Aucune donnée persistée côté serveur.
  const useProxy = !settings.apiKey;

  try {
    let body;
    if (photoBase64 && config.visionSupported) {
      body = {
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: [
            { type: "text", text: userPrompt },
            { type: "image_url", image_url: { url: photoBase64 } }
          ]}
        ],
        vision: true,
        clientId: getClientId()
      };
    } else {
      body = {
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          { role: "user", content: userPrompt }
        ],
        vision: false,
        clientId: getClientId()
      };
    }

    let data;
    if (useProxy) {
      const response = await fetch("/api/analyse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      if (!response.ok) {
        const errText = await response.text();
        return { success: false, error: "Proxy " + response.status + ": " + errText };
      }
      data = await response.json();
    } else {
      body.model = config.model;
      // Large 4 raisonne par défaut : effort bas pour une réponse directe,
      // budget relevé pour que le bloc texte ne soit jamais tronqué
      // (leçon Mentor IA : le raisonnement consomme les tokens).
      body.max_tokens = 2500;
      body.temperature = 0.3;
      body.reasoning_effort = "low";
      const response = await fetch(config.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + settings.apiKey
        },
        body: JSON.stringify(body)
      });
      if (!response.ok) {
        return { success: false, error: "API error " + response.status };
      }
      data = await response.json();
    }

    // Modèles à raisonnement : le contenu est un tableau de blocs thinking/text.
    // On ne garde que le texte — jamais le raisonnement interne.
    const rawAnalysis = normalizeContent(data.choices?.[0]?.message?.content);
    // Garde déterministe (27/12) : « Repas non exploitable » avec un texte
    // présent = erreur du modèle, pas un verdict : repli local, jamais stocké.
    if (isFalseNonExploitable(rawAnalysis, mealText)) {
      return { success: false, error: "Modèle : « non exploitable » infondé (texte présent) — repli local" };
    }
    // Garde (28/12, constat réel « Analyse non disponible » sur photo) : réponse
    // sans bloc texte = raisonnement ayant épuisé le budget de tokens. Ce n'est
    // pas une analyse : échec → repli local, jamais stocké comme analyse IA.
    if (!rawAnalysis) {
      return { success: false, error: "Réponse IA sans texte (budget de raisonnement épuisé) — repli local" };
    }
    const parsed = extractPhotoVerdict(rawAnalysis);
    // Filtrage déterministe des aliments niés (« sans X », « aucun X », « pas de X ») :
    // le modèle peut les voir sur la photo, mais l'utilisateur a le dernier mot.
    const negs = extractNegations(mealText);
    let analysis = parsed.analysis;
    let repas = parsed.repas;
    if (negs.length > 0) {
      const f = filterNegations(analysis, negs);
      analysis = f.analysis;
      if (f.removed) analysis += "\n(" + negs.join(", ") + " retiré(s) de l'analyse : tu as indiqué qu'il n'y en a pas.)";
      repas = filterRepasNegations(repas, negs);
    }
    // Filtrage déterministe des affirmations inventées (constats du 17/12) :
    // oxalates attribués à tort à un aliment pauvre, interactions alcool fantômes.
    const fOx = filterInventedOxalates(analysis);
    if (fOx.removed.length > 0) {
      analysis = fOx.analysis + "\n(Avertissement oxalates retiré : cet aliment est pauvre en oxalates, l'information n'était pas fondée.)";
    }
    const fAlc = filterGhostAlcohol(analysis, mealText, repas, drinkTotals);
    if (fAlc.removed.length > 0) {
      analysis = fAlc.analysis + "\n(Avertissements alcool retirés : aucun alcool dans ce repas.)";
    }
    return { success: true, analysis: analysis, photoVerdict: parsed.verdict, photoRepas: repas, photoQuestion: parsed.question };
  } catch(e) {
    return { success: false, error: e.message };
  }
}

const TRENDS_SYSTEM_PROMPT = [
  "Tu es un assistant d'éducation alimentaire. Analyse les tendances de la période fournie : fréquences, hydratation, familles d'aliments.",
  "Éducatif seulement : pas de diagnostic, pas de prescription, pas de calories, pas de jugement de valeur sur la personne.",
  "",
  "Réponds exactement en ce format, une phrase par section :",
  "[POSITIF] 1 à 2 tendances favorables",
  "[ATTENTION] 1 à 2 points à surveiller",
  "[REPERE] 1 repère PNNS concret et actionnable",
  "",
  "Français, ton neutre et encourageant."
].join("\n");

// Analyse des tendances : même proxy que l'analyse de repas, prompt dédié.
export async function analyseTendances(userPrompt) {
  const settings = getIASettings();
  if (settings.mode !== "external") {
    return { success: false, error: "Mode externe non activé" };
  }
  const useProxy = !settings.apiKey;
  const body = {
    messages: [
      { role: "system", content: TRENDS_SYSTEM_PROMPT },
      { role: "user", content: userPrompt }
    ],
    vision: false,
    clientId: getClientId()
  };
  try {
    let data;
    if (useProxy) {
      const response = await fetch("/api/analyse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
      });
      if (!response.ok) {
        return { success: false, error: "Proxy " + response.status };
      }
      data = await response.json();
    } else {
      const config = getAPIConfig();
      body.model = config.model;
      body.max_tokens = 2500;
      body.reasoning_effort = "low";
      const response = await fetch(config.url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Authorization": "Bearer " + settings.apiKey
        },
        body: JSON.stringify(body)
      });
      if (!response.ok) {
        return { success: false, error: "API error " + response.status };
      }
      data = await response.json();
    }
    // Blocs thinking/text : on ne garde que le texte (même normalisation).
    // Sans bloc texte : échec (repli local côté appelant), pas une critique vide.
    const trendsAnalysis = normalizeContent(data.choices?.[0]?.message?.content);
    if (!trendsAnalysis) {
      return { success: false, error: "Réponse IA sans texte (budget de raisonnement épuisé)" };
    }
    return { success: true, analysis: trendsAnalysis };
  } catch (e) {
    return { success: false, error: e.message };
  }
}
