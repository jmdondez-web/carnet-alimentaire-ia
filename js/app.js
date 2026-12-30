import * as Storage from './storage.js';
import { localDatetimeISO } from './storage.js';
import * as Medications from './medications.js';
import * as Water from './water.js';
import * as IA from './ia.js';
import * as Voice from './voice.js';
import * as Camera from './camera.js';
import * as UI from './ui.js';
import * as PWA from './pwa.js';
import * as Navigation from './navigation.js';
import * as UISettings from './ui-settings.js';
import * as Dashboard from './dashboard.js';
import * as MealModes from './meal-modes.js';
import { isSatiety } from './satiety.js';
import { getIASettings } from './ia-settings.js';
import * as Journal from './journal.js';
import * as Ciqual from './ciqual.js';

let repasList = [];
let currentSatiety = null; // satiété déclarée pour le PROCHAIN repas (null = non renseignée)

// Chips satiété : re-taper le choix actif l'efface (retour à « non renseigné »)
function setSatietyUI(value) {
  currentSatiety = isSatiety(value) ? value : null;
  document.querySelectorAll(".satiety-chip").forEach(b => {
    b.classList.toggle("on", b.dataset.satiety === currentSatiety);
  });
}
function resetSatietyUI() { setSatietyUI(null); }

// Compteur affiché sur le bouton « Historique » de l'accueil (page dédiée désormais)
function updateHistCount() {
  const el = document.getElementById("histCount");
  if (el) el.textContent = repasList.length === 0 ? "aucun repas" : repasList.length + (repasList.length > 1 ? " repas" : " repas");
}

// Version déployée — version.txt (date + commit, généré par update.sh) prioritaire,
// manifest.json en repli. Distingue plusieurs déploiements le même jour.
// Réessayable : un échec initial (téléphone hors ligne au lancement) ne doit plus
// laisser le badge vide en permanence — on retente sur retour de connectivité
// et à chaque retour de l'appli au premier plan.
async function refreshVersionBadge() {
  const el = document.getElementById("appVersion");
  if (!el) return;
  let label = "";
  try {
    const r = await fetch("version.txt", { cache: "no-store" });
    if (r.ok) label = (await r.text()).trim();
  } catch (e) {}
  if (!label) {
    try {
      const manifest = await fetch("manifest.json", { cache: "no-store" }).then(r => r.json());
      if (manifest.version) label = "v" + manifest.version;
    } catch (e) {}
  }
  // Honnêteté : un échec réseau s'affiche comme tel au lieu d'un badge vide muet.
  el.textContent = label || "⚠️ hors ligne";
}

async function init() {
  // Charger les données
  repasList = Storage.loadRepas();
  UI.setRepasList(repasList);
  Medications.initMeds();
  Water.initWater();
  await IA.loadKnowledgeBase();

  // Rendu initial
  UI.renderMeals('mealsList');
  updateHistCount();
  Dashboard.renderDashboard('pnnsDashboard', repasList);
  Water.updateWaterUI('waterTotal', 'waterProgress', null, 'waterExtras');
  UI.updateTip(IA.getRandomTip(), 'pnnsTip');
  UISettings.showIAModeIndicator('iaModeIndicator');

  // Modes de repas : chips (sur le pouce) → même flux d'enregistrement que le formulaire
  MealModes.initMealModes((quickMeal) => saveQuickMeal(quickMeal));

  // PWA + mode sombre
  PWA.registerServiceWorker();
  PWA.initDarkMode();

  // Date par défaut (champ replié dans « Date & heure »)
  const now = new Date();
  const localNow = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const dtInput = document.getElementById("mealDatetime");
  if (dtInput) dtInput.value = localNow;

  // Raccourcis PWA (appui long sur l'icône) : ?action=add / ?action=water
  const action = new URLSearchParams(window.location.search).get('action');
  if (action === 'add') {
    setTimeout(() => document.getElementById('detailed-meal-section').scrollIntoView({ behavior: 'smooth', block: 'start' }), 300);
  } else if (action === 'water') {
    Water.addWater(33);
    Water.updateWaterUI('waterTotal', 'waterProgress', null, 'waterExtras');
    UI.showToast('33 cl ajoutés 💧');
  }

  // Initialiser la voix (dictée native du navigateur — Chrome/Edge Android, Safari iOS 14.1+)
  const persistDraft = () => {
    const ta = document.getElementById("mealText");
    const draft = Storage.loadRepasDraft ? Storage.loadRepasDraft() : {};
    draft.text = ta.value;
    if (Storage.saveRepasDraft) Storage.saveRepasDraft(draft);
  };
  const voiceReady = Voice.initVoice(
    (text) => {
      const ta = document.getElementById("mealText");
      let current = ta.value;
      if (current && !current.endsWith(" ")) current += " ";
      ta.value = current + text;
      persistDraft();
    },
    (error) => {
      const status = document.getElementById("voiceStatus");
      if (status) status.innerText = error === "not-allowed"
        ? "⚠️ Micro refusé — autorise le micro dans ton navigateur"
        : "⚠️ " + error;
    },
    () => {
      const startBtn = document.getElementById("startVoiceBtn");
      const stopBtn = document.getElementById("stopVoiceBtn");
      const status = document.getElementById("voiceStatus");
      if (startBtn) startBtn.disabled = false;
      if (stopBtn) stopBtn.disabled = true;
      if (status) status.innerText = "Dictée terminée";
    },
    (corrections) => {
      // Chrome Android re-livre l'énoncé en fragments croissants :
      // remplacer la DERNIÈRE occurrence du fragment par la version complète
      // (le fragment peut aussi exister plus tôt, saisi manuellement).
      const ta = document.getElementById("mealText");
      const replaceLast = (str, from, to) => {
        const i = str.lastIndexOf(from);
        return i === -1 ? str : str.slice(0, i) + to + str.slice(i + from.length);
      };
      for (const c of corrections) {
        ta.value = replaceLast(ta.value, c.from, c.to);
      }
      persistDraft();
    }
  );
  if (!voiceReady) {
    const startBtn = document.getElementById("startVoiceBtn");
    const stopBtn = document.getElementById("stopVoiceBtn");
    const status = document.getElementById("voiceStatus");
    if (startBtn) startBtn.disabled = true;
    if (stopBtn) stopBtn.disabled = true;
    if (status) status.innerText = "Dictée non supportée par ce navigateur (essaie Chrome)";
  }

  // Badge de version : tentative immédiate + re-tentative au retour du réseau / du premier plan
  refreshVersionBadge();
  window.addEventListener("online", refreshVersionBadge);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      refreshVersionBadge();
      // Reprise des analyses tuées en arrière-plan (écran éteint, app switch).
      retryPendingAnalyses();
    }
  });

  bindEvents();
  Navigation.initNavigation();

  // Reprise des analyses interrompues (app tuée pendant une analyse en cours).
  retryPendingAnalyses();

  // Édition demandée depuis la page historique : ✏️ y renvoie vers index.html?edit=ID
  const editParam = new URLSearchParams(window.location.search).get('edit');
  if (editParam) {
    const editId = Number(editParam);
    if (repasList.some(m => m.id === editId)) startEditMeal(editId);
  }
}

async function saveCurrentMeal() {
  const datetime = document.getElementById("mealDatetime").value || localDatetimeISO();
  const text = document.getElementById("mealText").value.trim();
  const photo = Camera.getCurrentPhoto();
  // Copie HD de la photo en cours (plein cadre, pour l'IA) — capturée AVANT
  // les clearCurrentPhoto() qui suivent l'enregistrement.
  const photoForAnalysis = Camera.getAnalysisPhoto();

  if (!text && !photo) {
    UI.showToast("Décris ton repas ou prends une photo");
    return;
  }

  // Journal des reconnaissances : la pré-analyse photo (si présente) est
  // confrontée au texte réellement enregistré → validé/corrigé par aliment.
  Journal.finalizePending(pendingPhotoAnalysis, text);
  pendingPhotoAnalysis = null;

  // Modification d'un repas existant (bouton ✏️ de l'historique)
  if (editingMealId != null) {
    const list = Storage.loadRepas();
    const old = list.find(m => m.id === editingMealId);
    if (old) {
      const updated = {
        ...old,
        datetime,
        text: text || "(photo)",
        satiety: currentSatiety || undefined,
        photo: photo || null,
        editedAt: new Date().toISOString()
      };
      // Contenu changé → l'analyse enregistrée est potentiellement périmée :
      // on la retire et on relance l'analyse (jamais d'analyse obsolète affichée).
      const contentChanged =
        updated.text !== old.text ||
        !!updated.photo !== !!old.photo ||
        (updated.photo && updated.photo !== old.photo) ||
        (updated.satiety || null) !== (old.satiety || null);
      if (updated.satiety === undefined) delete updated.satiety;
      if (contentChanged) {
        delete updated.interactionDetected;
        delete updated.analysis; // jamais d'analyse obsolète affichée
        updated.iaSource = 'local';
      }
      const newList = Storage.updateMealInList(list, updated);
      Storage.saveRepas(newList);
      repasList = newList;
      UI.setRepasList(newList);
      UI.renderMeals('mealsList');
      Dashboard.renderDashboard('pnnsDashboard', newList);
      UI.showToast(contentChanged ? "Repas modifié ✓ — analyse relancée" : "Repas modifié ✓");

      document.getElementById("mealText").value = "";
      document.getElementById("mealDatetime").value = "";
      Storage.clearRepasDraft();
      Camera.clearCurrentPhoto();
      Camera.hidePreview('photoPreview');
      const note = document.getElementById("photoModeNote");
      if (note) note.style.display = "none";
      hidePreAnalysis();
      resetEditUI();
      resetSatietyUI();
      if (contentChanged) analyseInBackground(updated, photoForAnalysis);
    } else {
      // Repas introuvable (données changées entre-temps) : retour en mode création
      resetEditUI();
      UI.showToast("Repas introuvable — enregistre-le à nouveau");
    }
    return;
  }

  // 1. Enregistrer immédiatement — l'utilisateur n'attend pas l'analyse
  const newMeal = {
    id: Date.now(),
    datetime,
    text: text || "(photo)",
    satiety: currentSatiety || undefined,
    photo,
    createdAt: new Date().toISOString(),
    iaSource: 'local'
  };

  repasList.unshift(newMeal);
  Storage.saveRepas(repasList);
  UI.setRepasList(repasList);
  UI.renderMeals('mealsList');
  updateHistCount();
  Dashboard.renderDashboard('pnnsDashboard', repasList);
  UI.showToast('Repas ajouté ✓');
  UI.updateTip(IA.getRandomTip(), 'pnnsTip');

  document.getElementById("mealText").value = "";
  Storage.clearRepasDraft(); // le brouillon à table est consommé
  resetSatietyUI(); // la satiété s'applique au repas enregistré, pas au suivant
  Camera.clearCurrentPhoto();
  Camera.hidePreview('photoPreview');
  hidePreAnalysis(); // la pré-analyse a fait son office : le résultat suit le repas

  // 2. Analyser en arrière-plan — l'alerte s'affiche quand elle arrive
  analyseInBackground(newMeal, photoForAnalysis);
}

// Chip « sur le pouce » : même flux, sans photo ni formulaire
function saveQuickMeal(meal) {
  const newMeal = {
    id: Date.now(),
    datetime: localDatetimeISO(),
    text: meal.text,
    emoji: UI.leadingEmoji(meal.label),
    satiety: currentSatiety || undefined,
    photo: null,
    createdAt: new Date().toISOString(),
    iaSource: 'local'
  };
  repasList.unshift(newMeal);
  Storage.saveRepas(repasList);
  UI.setRepasList(repasList);
  UI.renderMeals('mealsList');
  updateHistCount();
  Dashboard.renderDashboard('pnnsDashboard', repasList);
  UI.showToast(`Repas ajouté ✓ ${meal.label}`);
  UI.updateTip(IA.getRandomTip(), 'pnnsTip');
  resetSatietyUI(); // la satiété s'applique au repas enregistré, pas au suivant
  analyseInBackground(newMeal);
}

// Fenêtre flottante : photo non ou partiellement reconnue (mode IA externe).
// Honnêteté du produit : l'incertitude est AFFICHÉE, jamais masquée ni inventée.
function showPhotoNotice(verdict) {
  let el = document.getElementById("photoNotice");
  if (!el) {
    el = document.createElement("div");
    el.id = "photoNotice";
    el.className = "photo-notice";
    document.body.appendChild(el);
  }
  const msg = verdict === "impossible"
    ? "📷 Photo non exploitable : le plat n'a pas pu être reconnu. Aucune invention — décris ton repas en texte, ou reprends la photo de plus près."
    : "🔍 Photo : certains aliments n'ont pas pu être identifiés avec certitude. Aucune invention — complète la description pour une analyse fiable.";
  el.innerHTML = "<span>" + msg + "</span><button aria-label='Fermer'>✖️</button>";
  el.querySelector("button").onclick = () => { el.style.display = "none"; };
  el.style.display = "flex";
  clearTimeout(showPhotoNotice._t);
  showPhotoNotice._t = setTimeout(() => { el.style.display = "none"; }, 12000);
}

// Upsert d'un repas dans le stockage (par id) — utilisé par le cycle d'analyse.
function persistMeal(meal) {
  const list = Storage.loadRepas();
  const idx = list.findIndex(m => m.id === meal.id);
  if (idx !== -1) {
    list[idx] = meal;
    Storage.saveRepas(list);
    return list;
  }
  return null;
}

// Android (constat 28-30/12) : une analyse IA externe prend 30 à 60 s avec
// Mistral Large 4 ; si l'écran s'éteint ou l'appli passe en arrière-plan pendant
// ce délai, Chrome tue la requête : le serveur a répondu (200 dans ses logs)
// mais le téléphone ne reçoit jamais la réponse → repas sans badge ni toast.
// Parade : marquer le repas « en attente » AVANT l'appel, tenir l'écran allumé
// pendant l'analyse (wake lock), et relancer les analyses en attente au retour
// au premier plan (init + visibilitychange), plafonné à 3 essais par repas.
function retryPendingAnalyses() {
  const now = Date.now();
  const pending = Storage.loadRepas().filter(m =>
    m.analysisPending && !m.iaDebug && (m.retries || 0) < 3 && now - m.id < 24 * 3600 * 1000
  ).slice(-3);
  pending.forEach(m => {
    m.retries = (m.retries || 0) + 1;
    persistMeal(m);
    analyseInBackground(m);
  });
  if (pending.length > 0) {
    UI.showToast(pending.length === 1
      ? "🔄 Reprise de l'analyse en attente…"
      : "🔄 Reprise de " + pending.length + " analyses en attente…");
  }
}

async function analyseInBackground(meal, photoForAnalysis) {
  const userMeds = Medications.getMeds();
  const healthConditions = Storage.loadHealthConditions ? Storage.loadHealthConditions() : [];
  const allergies = Storage.loadAllergies ? Storage.loadAllergies() : [];

  // Marquer AVANT l'appel : si la requête est tuée en arrière-plan, le repas
  // reste « en attente » et l'analyse sera relancée au retour au premier plan.
  meal.analysisPending = true;
  persistMeal(meal);

  // Garder l'écran allumé pendant l'analyse (best effort, pas sur tous les nav).
  let wakeLock = null;
  try { if (navigator.wakeLock) wakeLock = await navigator.wakeLock.request("screen"); } catch(e) {}

  try {
    // L'IA reçoit la copie HD si elle correspond à la photo du repas, sinon la copie stockée.
    const photoForIA = Camera.pickAnalysisPhoto(photoForAnalysis, meal.photo);
    // Boissons du jour du repas (pas forcément aujourd'hui si re-analyse d'un ancien repas).
    const mealDate = (meal.datetime || "").slice(0, 10) || null;
    const drinkTotals = Water.getDailyTotals(mealDate);
    const iaResult = await IA.analyseRepas(meal.text, photoForIA, userMeds, healthConditions, allergies, drinkTotals, meal.satiety || null);
    meal.analysisPending = false;
    // Diagnostic (28/12) : le repli local masquait la raison exacte de l'échec
    // IA. On l'affiche et on la stocke sur le repas (visible dans l'export JSON).
    if (iaResult.fallbackReason) {
      meal.fallbackReason = iaResult.fallbackReason;
      UI.showToast("⚠️ IA externe échouée : " + iaResult.fallbackReason + " — analyse locale utilisée");
    }
    // Diagnostic (28/12) : trace du résultat IA sur le repas, quel qu'il soit.
    // Un « sans badge ni toast » ne doit plus jamais être possible à diagnostiquer.
    meal.iaDebug = {
      at: new Date().toISOString(),
      success: !!iaResult.success,
      source: iaResult.source || null,
      fallbackReason: iaResult.fallbackReason || null,
      analysisLen: (iaResult.analysis || "").length,
      error: iaResult.error || null
    };
    if (iaResult.success && meal.photo && iaResult.photoVerdict && iaResult.photoVerdict !== "ok") {
      showPhotoNotice(iaResult.photoVerdict);
    }
    // Le résultat va jusqu'au bout : stocké sur le repas, visible dans l'historique.
    // (Avant : seul un résultat avec interaction était conservé — les analyses sans
    // interaction, la majorité, s'exécutaient puis étaient jetées, sans trace.)
    if (iaResult.success && iaResult.analysis) {
      meal.analysis = iaResult.analysis;
      meal.iaSource = iaResult.source;
      if (iaResult.interaction) meal.interactionDetected = iaResult.interaction;
      const list = persistMeal(meal);
      if (list) {
        UI.setRepasList(list);
        UI.renderMeals('mealsList');
      }
      if (iaResult.interaction) UI.showAlert(iaResult.analysis, 'alertBanner');
    } else {
      // Pas d'analyse exploitable : persister quand même iaDebug (export JSON),
      // sinon l'échec reste invisible une fois la page fermée.
      persistMeal(meal);
    }
  } catch(e) {
    console.error("Analyse arrière-plan:", e);
  } finally {
    try { if (wakeLock) await wakeLock.release(); } catch(e) {}
  }
}

// Photo — note honnête en mode local : la photo n'est PAS analysée
function updatePhotoModeNote() {
  const note = document.getElementById("photoModeNote");
  if (!note) return;
  const settings = getIASettings();
  if (settings.mode !== "external") {
    note.textContent = "📷 Votre photo n'est pas analysée en mode local (analyse par texte uniquement).";
    note.style.display = "block";
  } else {
    note.style.display = "none";
  }
}

function escapeHtmlApp(str) {
  if (!str) return "";
  return String(str).replace(/[&<>]/g, function(m) {
    if (m === "&") return "&amp;";
    if (m === "<") return "&lt;";
    return "&gt;";
  });
}

// ===== ÉDITION D'UN REPAS DE L'HISTORIQUE =====
// Le formulaire sert à la fois à la création et à la modification : le bouton
// ✏️ de l'historique y charge le repas (texte, date/heure, photo).
let editingMealId = null;

function resetEditUI() {
  editingMealId = null;
  const btn = document.getElementById("saveMealBtn");
  if (btn) btn.innerHTML = "<span class=\"btn-emoji\">💾</span> Enregistrer";
  const cancel = document.getElementById("cancelEditBtn");
  if (cancel) cancel.style.display = "none";
}

function startEditMeal(id) {
  const meal = repasList.find(m => m.id === id);
  if (!meal) return;
  editingMealId = id;
  // Déplier le formulaire « à table » : masqué en mode « sur le pouce », il se
  // remplissait hors écran et l'édition semblait ne rien faire.
  MealModes.setMode('lent');
  document.getElementById("mealText").value = meal.text === "(photo)" ? "" : (meal.text || "");
  document.getElementById("mealDatetime").value = meal.datetime || "";
  setSatietyUI(meal.satiety || null);
  if (meal.photo) {
    Camera.setCurrentPhoto(meal.photo);
    Camera.showPreview("photoPreview", "previewImg", meal.photo);
  } else {
    Camera.clearCurrentPhoto();
    Camera.hidePreview("photoPreview");
  }
  updatePhotoModeNote();
  const btn = document.getElementById("saveMealBtn");
  if (btn) btn.innerHTML = "<span class=\"btn-emoji\">💾</span> Mettre à jour";
  const cancel = document.getElementById("cancelEditBtn");
  if (cancel) cancel.style.display = "block";
  document.getElementById("mealText").scrollIntoView({ behavior: "smooth", block: "center" });
  UI.showToast("Modification du repas — corrige puis mets à jour");
}

function cancelEdit() {
  document.getElementById("mealText").value = "";
  document.getElementById("mealDatetime").value = "";
  resetSatietyUI();
  Camera.clearCurrentPhoto();
  Camera.hidePreview("photoPreview");
  const note = document.getElementById("photoModeNote");
  if (note) note.style.display = "none";
  hidePreAnalysis();
  resetEditUI();
}

// ===== PRÉ-ANALYSE DE LA PHOTO (dès la prise, AVANT enregistrement) =====
// L'utilisateur voit ce que l'IA reconnaît et peut corriger la description
// avant de sauver. Un résultat obsolète est ignoré si la photo change
// entre-temps (jeton). Mode local : aucune pré-analyse — la photo n'y est
// jamais analysée (honnêteté).
let preAnalysisToken = 0;

// Pré-analyse en attente de validation : ce que l'IA a proposé (verdict,
// candidats, question). Figé dans le journal à l'enregistrement du repas —
// journalisation = confronté à ce que l'utilisateur a réellement gardé.
let pendingPhotoAnalysis = null;

function hidePreAnalysis() {
  preAnalysisToken++;
  pendingPhotoAnalysis = null; // photo changée/retirée ou repas enregistré : la proposition expire
  const box = document.getElementById("photoPreAnalysis");
  if (box) box.style.display = "none";
}

async function preAnalysePhoto(base64) {
  const box = document.getElementById("photoPreAnalysis");
  if (!box) return;
  const settings = getIASettings();
  if (settings.mode !== "external") { box.style.display = "none"; return; }
  const token = ++preAnalysisToken;
  pendingPhotoAnalysis = null; // nouvelle photo = nouvelle analyse, l'ancienne proposition expire
  box.style.display = "block";
  box.innerHTML = "<div class='pre-analysis-head'>🤖 Analyse de la photo en cours…</div>";
  try {
    const iaResult = await IA.analyseRepas("(photo)", Camera.pickAnalysisPhoto(Camera.getAnalysisPhoto(), base64), Medications.getMeds(), Storage.loadHealthConditions(), Storage.loadAllergies(), Water.getDailyTotals());
    if (token !== preAnalysisToken) return; // photo changée ou retirée entre-temps
    if (!iaResult.success) {
      box.innerHTML = "<div class='pre-analysis-head'>⚠️ Analyse indisponible (" + escapeHtmlApp(iaResult.error || "erreur") + ") — décris ton repas en texte.</div>";
      return;
    }
    const badge = iaResult.source === "external" ? "🤖 IA externe — Mistral" : "🔍 Analyse locale";
    // Confirmation (human-in-the-loop) : l'IA propose des candidats avec confiance ;
    // si un doute reste, sa question s'affiche ; l'utilisateur confirme ou corrige
    // AVANT l'enregistrement — jamais de prédiction enregistrée sans validation.
    let html = "<div class='pre-analysis-head'>" + badge + " — confirme ou corrige, puis enregistre :</div>" +
      "<div class='pre-analysis-text'>" + escapeHtmlApp(iaResult.analysis) + "</div>";
    if (iaResult.photoQuestion) {
      html += "<div class='pre-analysis-question'>❓ " + escapeHtmlApp(iaResult.photoQuestion) + "</div>";
    }
    if (iaResult.photoRepas) {
      html += "<div class='pre-analysis-actions'><button type='button' id='useIADescBtn'>✅ Utiliser la description IA</button></div>";
    }
    box.innerHTML = html;
    // Journalisation : ce que l'IA propose est mis de côté ; il sera figé dans
    // le journal à l'enregistrement (finalisation), avec le verdict réel.
    pendingPhotoAnalysis = {
      ts: new Date().toISOString(),
      verdict: iaResult.photoVerdict || null,
      repas: iaResult.photoRepas || null,
      question: iaResult.photoQuestion || null,
      usedIADesc: false
    };
    const useBtn = document.getElementById("useIADescBtn");
    if (useBtn) {
      useBtn.onclick = () => {
        if (pendingPhotoAnalysis) pendingPhotoAnalysis.usedIADesc = true;
        const ta = document.getElementById("mealText");
        const current = ta.value.trim();
        ta.value = current ? current + ", " + iaResult.photoRepas : iaResult.photoRepas;
        UI.showToast("Description IA ajoutée — vérifie-la puis enregistre");
        ta.scrollIntoView({ behavior: "smooth", block: "center" });
      };
    }
    if (iaResult.photoVerdict && iaResult.photoVerdict !== "ok") showPhotoNotice(iaResult.photoVerdict);
  } catch(e) {
    if (token === preAnalysisToken) {
      box.innerHTML = "<div class='pre-analysis-head'>⚠️ Analyse indisponible — décris ton repas en texte.</div>";
    }
  }
}

let currentDrinkType = "eau";

function bindEvents() {
  // Satiété déclarée (facultative, commune aux deux modes)
  document.querySelectorAll(".satiety-chip").forEach(btn => {
    btn.onclick = () => {
      setSatietyUI(btn.dataset.satiety === currentSatiety ? null : btn.dataset.satiety);
    };
  });

  // Voix
  document.getElementById("startVoiceBtn").onclick = () => {
    if (Voice.startVoice()) {
      document.getElementById("startVoiceBtn").disabled = true;
      document.getElementById("stopVoiceBtn").disabled = false;
      document.getElementById("voiceStatus").innerText = "🎤 Écoute...";
    }
  };
  document.getElementById("stopVoiceBtn").onclick = () => {
    Voice.stopVoice();
    document.getElementById("startVoiceBtn").disabled = false;
    document.getElementById("stopVoiceBtn").disabled = true;
  };

  // Sauvegarde repas
  document.getElementById("saveMealBtn").onclick = saveCurrentMeal;
  // Édition d'un repas de l'historique (bouton ✏️)
  UI.setMealEditHandler(startEditMeal);
  document.getElementById("cancelEditBtn").onclick = cancelEdit;

  // Historique : page dédiée (export, impression, tendances, effacement y vivent)
  const historyNavBtn = document.getElementById("historyNavBtn");
  if (historyNavBtn) historyNavBtn.onclick = () => { window.location.href = "history.html"; };

  // Boissons : type sélectionné (eau par défaut), boutons 20/33/50 cl
  document.querySelectorAll(".water-type").forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll(".water-type").forEach(b => b.classList.remove("on"));
      btn.classList.add("on");
      currentDrinkType = btn.dataset.type;
    };
  });
  document.querySelectorAll(".water-btn").forEach(btn => {
    btn.onclick = () => {
      Water.addWater(parseInt(btn.dataset.cl), null, null, currentDrinkType);

      Water.updateWaterUI('waterTotal', 'waterProgress', null, 'waterExtras');
    };
  });
  document.getElementById("resetWaterBtn").onclick = () => {
    Water.resetWater();
    Water.updateWaterUI('waterTotal', 'waterProgress', null, 'waterExtras');
  };
  document.getElementById("waterHistoryBtn").onclick = () => {
    const panel = document.getElementById("waterHistoryPanel");
    if (panel.style.display === "none") {
      Water.renderWaterHistory('waterHistoryPanel');
      panel.style.display = "block";
    } else {
      panel.style.display = "none";
    }
  };

  // Photo — note honnête en mode local : la photo n'est PAS analysée
  document.getElementById("takePhotoBtn").onclick = async () => {
    const base64 = await Camera.takePhoto();
    if (base64) { Camera.showPreview('photoPreview', 'previewImg', base64); updatePhotoModeNote(); preAnalysePhoto(base64); }
  };
  document.getElementById("uploadPhotoBtn").onclick = async () => {
    const base64 = await Camera.uploadPhoto();
    if (base64) { Camera.showPreview('photoPreview', 'previewImg', base64); updatePhotoModeNote(); preAnalysePhoto(base64); }
  };
  document.getElementById("removePhotoBtn").onclick = () => {
    Camera.clearCurrentPhoto();
    Camera.hidePreview('photoPreview');
    const note = document.getElementById("photoModeNote");
    if (note) note.style.display = "none";
    hidePreAnalysis();
  };

  // Info nutritionnelle Ciqual (éducatif, 100 % local, aucune valeur inventée)
  document.getElementById("ciqualBtn").onclick = async () => {
    const box = document.getElementById("ciqualInfo");
    if (!box) return;
    const text = document.getElementById("mealText").value.trim();
    if (!text) {
      UI.showToast("Décris ton repas en texte pour l'info nutritionnelle");
      return;
    }
    box.style.display = "block";
    box.innerHTML = "<div class='pre-analysis-head'>🥗 Recherche Ciqual en cours…</div>";
    const data = await Ciqual.loadCiqual();
    if (!data || !data.aliments) {
      box.innerHTML = "<div class='pre-analysis-head'>⚠️ Table Ciqual indisponible (hors ligne ou fichier absent).</div>";
      return;
    }
    const results = Ciqual.matchMealItems(text, data.aliments);
    const lines = results.map(r => "<div class='pre-analysis-text'>" + escapeHtmlApp(Ciqual.formatLine(r)) + "</div>");
    const notFound = results.filter(r => !r.match).length;
    box.innerHTML =
      "<div class='pre-analysis-head'>🥗 Info nutritionnelle — éducatif, pour 100 g" +
      (notFound ? " · " + notFound + " non trouvé(s)" : "") + " :</div>" +
      lines.join("") +
      "<div class='pre-analysis-question'>Indicatif : la table ne connaît ni tes quantités ni ta cuisson. " + escapeHtmlApp(Ciqual.CIQUAL_SOURCE) + "</div>";
  };

  // Fermeture alerte
  document.getElementById("closeAlertBtn").onclick = () => {
    document.getElementById("alertBanner").style.display = "none";
  };
}

init();
