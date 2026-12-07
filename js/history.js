// ========== PAGE HISTORIQUE ==========
// Liste des repas + export, impression, tendances, effacement.
// L'édition reste sur l'accueil (formulaire de saisie) : le bouton ✏️
// renvoie vers index.html?edit=ID, qui y charge le repas à modifier.
import * as Storage from './storage.js';
import * as UI from './ui.js';
import * as Export from './export.js';
import * as PWA from './pwa.js';

let repasList = [];

function updateSummary() {
  const el = document.getElementById('histSummary');
  if (!el) return;
  el.textContent = repasList.length === 0
    ? "Aucun repas enregistré — ajoute ton premier repas depuis l'accueil"
    : repasList.length + (repasList.length > 1 ? " repas au total" : " repas");
}

function deleteMeal(id) {
  const meal = repasList.find(m => m.id === id);
  if (!meal) return;
  const label = meal.text === "(photo)"
    ? "ce repas"
    : "« " + (meal.text || "").slice(0, 40) + ((meal.text || "").length > 40 ? "…" : "") + " »";
  if (!window.confirm("Supprimer " + label + " ?")) return;
  const newList = Storage.removeMealFromList(repasList, id);
  Storage.saveRepas(newList);
  repasList = newList;
  UI.setRepasList(newList);
  UI.renderMeals('mealsList');
  updateSummary();
  UI.showToast("Repas supprimé ✓");
}

function bindEvents() {
  const back = document.getElementById('backToHomeBtn');
  if (back) back.onclick = () => { window.location.href = 'index.html'; };

  const ex = document.getElementById('exportBtn');
  if (ex) ex.onclick = () => Export.exportJSON(repasList);
  const exr = document.getElementById('exportReadableBtn');
  if (exr) exr.onclick = () => Export.exportReadable(repasList);
  const pr = document.getElementById('printNavBtn');
  if (pr) pr.onclick = () => { window.location.href = 'print.html'; };
  const tr = document.getElementById('trendsNavBtn');
  if (tr) tr.onclick = () => { window.location.href = 'tendances.html'; };

  const cl = document.getElementById('clearAllBtn');
  if (cl) cl.onclick = () => {
    if (confirm("Effacer tout l'historique des repas ?")) {
      repasList = [];
      Storage.saveRepas(repasList);
      UI.setRepasList(repasList);
      UI.renderMeals('mealsList');
      updateSummary();
      UI.showToast("Historique effacé ✓");
    }
  };
}

function init() {
  repasList = Storage.loadRepas();
  UI.setRepasList(repasList);
  // Édition : le formulaire vit sur l'accueil → navigation avec l'ID en paramètre
  UI.setMealEditHandler(id => { window.location.href = 'index.html?edit=' + id; });
  UI.setMealDeleteHandler(deleteMeal);
  UI.renderMeals('mealsList');
  updateSummary();
  PWA.registerServiceWorker();
  PWA.initDarkMode();
  bindEvents();
}

init();
