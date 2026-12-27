// ========== MODES DE REPAS (sur le pouce / à table) ==========
import { saveRepasDraft, loadRepasDraft } from './storage.js';
import * as UI from './ui.js';

const DEFAULT_QUICK_MEALS = [
  { label: "☕ Petit-déj", text: "Petit-déjeuner : café, pain, beurre, confiture" },
  { label: "🥪 Sandwich bureau", text: "Sandwich au bureau" },
  { label: "🍲 Plat du jour", text: "Plat du jour" },
  { label: "🥗 Salade", text: "Salade composée" },
  { label: "🍝 Pâtes soir", text: "Assiette de pâtes" },
  // En-cas par défaut
  { label: "🍎 Fruit", text: "Un fruit (en-cas)" },
  { label: "🍬 Bonbons/sucres", text: "Bonbons, sucreries (en-cas)" },
  { label: "🥔 Chips", text: "Chips (en-cas)" }
];

const QUICK_MEALS_KEY = 'carnet_quick_meals';

let currentMode = null;
let chipsEditing = false;
let onQuickMealCallback = null;

// Normalise un raccourci « sur le pouce » (fonction pure, testée) :
// libellé tronqué à 30 caractères, contenu par défaut = libellé.
export function normalizeQuickMeal(label, text) {
  const l = (label || '').trim().slice(0, 30);
  const t = (text || '').trim();
  return { label: l, text: t || l };
}

// Le bouton « Info nutritionnelle (Ciqual) » vit dans le formulaire détaillé
// (#detailed-meal-section) : il n'a de sens qu'en mode « à table », où le champ
// de description existe. Pur, testé — le mode « sur le pouce » le grise.
export function ciqualEnabledForMode(mode) {
  return mode === 'lent';
}

function escapeHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Initialise les modes. onQuickMeal(mealText) est appelé quand une chip est tapée
// (le reste — enregistrement, analyse — reste géré par app.js, un seul flux).
export function initMealModes(onQuickMeal) {
  currentMode = loadMode();
  onQuickMealCallback = onQuickMeal;

  // Bascule des modes — le mode détermine la seule section d'encodage visible
  document.querySelectorAll('.mode-switch button').forEach(btn => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.mode;
      setMode(mode);
      saveMode(mode);
    });
  });

  // Mode sur le pouce : chips personnalisables (libellé + contenu détaillé)
  renderChips();

  const editBtn = document.getElementById('editChipsBtn');
  if (editBtn) editBtn.addEventListener('click', toggleChipsEditing);

  const addBtn = document.getElementById('addChipBtn');
  if (addBtn) addBtn.addEventListener('click', addChipFromInput);

  const newChipInput = document.getElementById('newChipInput');
  if (newChipInput) {
    newChipInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') addChipFromInput();
    });
  }

  // Mode à table : brouillon texte persistant (survit à la fermeture de l'appli)
  const textArea = document.getElementById('mealText');
  if (textArea) {
    textArea.addEventListener('input', () => {
      const draft = loadRepasDraft();
      draft.text = textArea.value;
      saveRepasDraft(draft);
    });
    const draft = loadRepasDraft();
    if (draft.text) {
      textArea.value = draft.text;
      if (currentMode === 'lent') UI.showToast && UI.showToast('Brouillon restauré 🍽️');
    }
  }

  setMode(currentMode || 'pouce');
}

// ---------- Chips sur le pouce (personnalisables) ----------

function getQuickMeals() {
  const stored = localStorage.getItem(QUICK_MEALS_KEY);
  if (stored) {
    try { return JSON.parse(stored); } catch(e) { return DEFAULT_QUICK_MEALS.slice(); }
  }
  return DEFAULT_QUICK_MEALS.slice();
}

function saveQuickMeals(meals) {
  localStorage.setItem(QUICK_MEALS_KEY, JSON.stringify(meals));
}

function renderChips() {
  const chipsWrap = document.getElementById('quickChips');
  if (!chipsWrap) return;
  const meals = getQuickMeals();
  chipsWrap.innerHTML = meals.map((m, i) => {
    const desc = (m.text || '').trim() && m.text !== m.label
      ? '<span class="chip-desc">' + escapeHtml(m.text) + '</span>'
      : '';
    return chipsEditing
      ? '<span class="chip chip-edit"><button class="chip-label" data-i="' + i + '">' + escapeHtml(m.label) + desc + '</button><button class="chip-del" data-i="' + i + '" aria-label="Supprimer">✖️</button></span>'
      : '<button class="chip" data-i="' + i + '" title="' + escapeHtml(m.text || m.label) + '">' + escapeHtml(m.label) + '</button>';
  }).join('');

  chipsWrap.querySelectorAll('.chip').forEach(chip => {
    chip.addEventListener('click', () => {
      if (chipsEditing) return; // en édition, les chips ne sauvent pas de repas
      const meal = getQuickMeals()[parseInt(chip.dataset.i)];
      onQuickMealCallback(meal);
    });
  });

  if (chipsEditing) {
    chipsWrap.querySelectorAll('.chip-label').forEach(lbl => {
      lbl.addEventListener('click', () => {
        const i = parseInt(lbl.dataset.i);
        const meals = getQuickMeals();
        const meal = meals[i];
        const newLabel = prompt('Renommer (garde un emoji au début) :', meal.label);
        if (newLabel === null || !newLabel.trim()) return;
        const curText = meal.text && meal.text !== meal.label ? meal.text : '';
        const newText = prompt('Contenu enregistré quand tu tapes ce raccourci (vide = le libellé seul).\nEx : 2 tartines beurrées de pain gris, fromage blanc', curText);
        if (newText === null) return;
        meals[i] = normalizeQuickMeal(newLabel, newText);
        saveQuickMeals(meals);
        renderChips();
      });
    });
    chipsWrap.querySelectorAll('.chip-del').forEach(del => {
      del.addEventListener('click', () => {
        const meals = getQuickMeals();
        meals.splice(parseInt(del.dataset.i), 1);
        saveQuickMeals(meals);
        renderChips();
      });
    });
  }
}

function toggleChipsEditing() {
  chipsEditing = !chipsEditing;
  const editBtn = document.getElementById('editChipsBtn');
  const editRow = document.getElementById('chipsEditRow');
  if (editBtn) editBtn.textContent = chipsEditing ? '✓ Terminé' : '✏️ Modifier';
  if (editRow) editRow.style.display = chipsEditing ? 'flex' : 'none';
  if (!chipsEditing) {
    const input = document.getElementById('newChipInput');
    if (input) input.value = '';
  }
  renderChips();
}

function addChipFromInput() {
  const input = document.getElementById('newChipInput');
  if (!input || !input.value.trim()) return;
  const label = input.value.trim().slice(0, 30);
  const desc = prompt("Contenu du raccourci (facultatif, vide = libellé).\nEx : müesli avec lait d'amande", '');
  if (desc === null) return; // annulé : on n'ajoute pas la chip
  const meals = getQuickMeals();
  meals.push(normalizeQuickMeal(label, desc));
  saveQuickMeals(meals);
  input.value = '';
  renderChips();
  UI.showToast && UI.showToast('Raccourci ajouté ✓');
}

// ---------- Modes ----------

function loadMode() {
  return localStorage.getItem('carnet_meal_mode') || 'pouce';
}

function saveMode(mode) {
  localStorage.setItem('carnet_meal_mode', mode);
}

export function setMode(mode) {
  currentMode = mode;
  document.querySelectorAll('.mode-switch button').forEach(b =>
    b.classList.toggle('on', b.dataset.mode === mode)
  );
  // Une seule zone d'encodage visible : chips (pouce) OU formulaire détaillé (à table)
  const quick = document.getElementById('quick-zone');
  const detailed = document.getElementById('detailed-meal-section');
  if (quick) quick.style.display = mode === 'pouce' ? 'block' : 'none';
  if (detailed) detailed.style.display = mode === 'lent' ? 'block' : 'none';
  // Le bouton Ciqual vit dans le formulaire détaillé : grisé en mode sur le pouce
  // (il lit #mealText, absent de ce flux). Déterministe, même logique que la
  // visibilité de la section — aucun état incohérent possible.
  const ciqualBtn = document.getElementById('ciqualBtn');
  if (ciqualBtn) {
    const enabled = ciqualEnabledForMode(mode);
    ciqualBtn.disabled = !enabled;
    ciqualBtn.title = enabled
      ? ''
      : "Disponible en mode « À table » (ou via ✏️ Modifier un repas)";
  }
  if (mode === 'lent') {
    const ta = document.getElementById('mealText');
    if (ta) ta.focus();
  }
}
