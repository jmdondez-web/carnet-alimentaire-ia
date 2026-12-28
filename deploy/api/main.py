"""API Carnet Alimentaire — LXC unique
Sert la base de connaissances (interactions, PNNS), un endpoint santé
et un PROXY IA Mistral : la clé API reste côté serveur, les utilisateurs
n'ont rien à configurer.
RGPD : AUCUNE donnée de santé n'est stockée ici — l'API ne persiste rien,
ne loggue jamais le corps des requêtes, et transmet à Mistral uniquement
le temps de la requête d'analyse.
"""
from fastapi import FastAPI, Request, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
import json
import os
import time
import uuid
import urllib.request
from pathlib import Path

APP_DIR = Path(__file__).resolve().parent.parent
USAGE_FILE = Path(__file__).resolve().parent / "usage_stats.json"

# Comptage d'utilisation PSEUDONYMISÉ (RGPD) : on ne stocke JAMAIS le contenu
# des analyses ni des données de santé. Pour chaque appareil (client_id = UUID
# aléatoire généré par l'appli, sans lien avec l'identité), on garde uniquement :
#   - nombre d'analyses (texte / vision),
#   - date de première et dernière utilisation.
# But : savoir QUI teste (combien d'appareils actifs) sans savoir ce qui est analysé.
def _load_usage():
    if USAGE_FILE.exists():
        try:
            with open(USAGE_FILE, encoding="utf-8") as f:
                return json.load(f)
        except Exception:
            pass
    return {"clients": {}}

def _save_usage(usage):
    with open(USAGE_FILE, "w", encoding="utf-8") as f:
        json.dump(usage, f, indent=2)

def _record_usage(client_id, vision):
    if not client_id or not isinstance(client_id, str) or len(client_id) > 64:
        client_id = "anonyme"
    usage = _load_usage()
    now = int(time.time())
    entry = usage["clients"].setdefault(client_id, {
        "first_seen": now, "last_seen": now, "analyses_text": 0, "analyses_vision": 0
    })
    entry["last_seen"] = now
    if vision:
        entry["analyses_vision"] += 1
    else:
        entry["analyses_text"] += 1
    _save_usage(usage)

app = FastAPI(title="Carnet Alimentaire API", version="0.3.3")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # usage perso via Tailscale ; restreindre au domaine en production
    allow_methods=["GET", "POST"],
    allow_headers=["*"],
)

MISTRAL_API_URL = "https://api.mistral.ai/v1/chat/completions"
# Passage à Mistral Large 4 (déc. 2026) : mistral-small-latest (Small 4) ignorait
# régulièrement les règles du prompt (négations ignorées, propriétés inventées,
# « Repas non exploitable » sur un repas pourtant décrit — constats 17/12 et
# 27/12/2026, re-testés contre l'API). Large 4 est MULTIMODAL (texte + image),
# raisonne par défaut : reasoning_effort "low" pour une réponse directe, et
# max_tokens 2500 (28/12) : 800 laissaient le raisonnement photo épuiser le budget
# avant tout bloc texte → « Analyse non disponible ». 2500 couvre texte + marge.
MISTRAL_MODELS = {"text": "mistral-large-4-0", "vision": "mistral-large-4-0"}

def mistral_key():
    key = os.environ.get("MISTRAL_API_KEY", "")
    if not key:
        raise HTTPException(status_code=503, detail="Proxy IA non configuré (MISTRAL_API_KEY absente)")
    return key

def load_knowledge():
    with open(APP_DIR / "connaissances.json", encoding="utf-8") as f:
        return json.load(f)

@app.get("/api/health")
def health():
    configured = bool(os.environ.get("MISTRAL_API_KEY", ""))
    return {"status": "ok", "app": "carnet-alimentaire", "version": app.version, "ia_proxy": configured}

@app.get("/api/knowledge")
def knowledge():
    """Base de connaissances publique (interactions + PNNS). Aucune donnée perso."""
    return load_knowledge()

@app.post("/api/analyse")
async def analyse(request: Request):
    """Proxy vers Mistral AI.
    Reçoit {messages: [...], vision: bool} — jamais stocké, jamais loggué.
    Retourne la réponse Mistral telle quelle. En cas d'échec, le front
    retombe automatiquement sur l'analyse locale.
    """
    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Corps JSON invalide")

    messages = body.get("messages")
    if not messages or not isinstance(messages, list):
        raise HTTPException(status_code=400, detail="Champ messages manquant")

    vision = bool(body.get("vision"))
    client_id = body.get("clientId")
    _record_usage(client_id, vision)

    model = MISTRAL_MODELS["vision"] if vision else MISTRAL_MODELS["text"]
    payload = json.dumps({
        "model": model,
        "messages": messages,
        "max_tokens": 2500,
        "temperature": 0.3,
        "reasoning_effort": "low",
    }).encode("utf-8")

    req = urllib.request.Request(
        MISTRAL_API_URL,
        data=payload,
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + mistral_key(),
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as resp:
            data = json.loads(resp.read().decode("utf-8"))
            return data
    except urllib.error.HTTPError as e:
        raise HTTPException(status_code=502, detail=f"Mistral HTTP {e.code}")
    except Exception as e:
        raise HTTPException(status_code=502, detail=f"Erreur proxy IA: {e}")

@app.get("/api/usage")
def usage():
    """Statistiques d'utilisation pseudonymisées (phase testeurs).
    Retourne le nombre d'appareils actifs et, par appareil (UUID aléatoire),
    uniquement des compteurs et des dates. Aucune donnée de santé.
    PROTÉGER cet endpoint (Tailscale / token) avant l'ouverture au-delà du cercle de test.
    """
    usage = _load_usage()
    clients = usage["clients"]
    now = int(time.time())
    day = 86400
    return {
        "total_appareils": len(clients),
        "actifs_7j": sum(1 for c in clients.values() if now - c["last_seen"] < 7 * day),
        "actifs_24h": sum(1 for c in clients.values() if now - c["last_seen"] < day),
        "total_analyses": sum(c["analyses_text"] + c["analyses_vision"] for c in clients.values()),
        "clients": [
            {
                "id": cid[:8] + "…",
                "first_seen": c["first_seen"],
                "last_seen": c["last_seen"],
                "analyses_text": c["analyses_text"],
                "analyses_vision": c["analyses_vision"],
                "actif_7j": now - c["last_seen"] < 7 * day
            }
            for cid, c in clients.items()
        ]
    }

# Frontend PWA servi par Nginx ; fallback statique si accès direct :8000
app.mount("/", StaticFiles(directory=str(APP_DIR), html=True), name="static")
