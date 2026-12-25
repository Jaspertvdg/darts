# Darts

Darts-app voor de iPhone die via de camera ziet waar een pijl landt. Alles gebeurt op de telefoon zelf; camerabeelden gaan nergens heen, behalve als je zelf een diagnosebestand deelt.

Nu af: **fase 1**, een kale testpagina voor de herkenning. Het plan staat in [PLAN.md](PLAN.md).

## Ontwikkelen
Nodig: Node 22.

| Opdracht | Doet |
|---|---|
| `npm ci` | pakketten ophalen |
| `npm run dev` | lokaal draaien |
| `npm test` | vergelijking met de Python-referentie en tests van de app-keten |
| `npm run build` | app bouwen in `dist/` |
| `npm run test:browser` | hele beurt in Chromium met een nagemaakte camera, na een build. Vraagt een los geïnstalleerde Playwright |

Elke push naar `main` test en publiceert de app via GitHub Pages.

## Herkomst
De herkenning is omgezet uit [dartraknare](https://github.com/lukasronnberg/dartraknare) van Lukas Rönnberg (MIT). Zie [THIRD_PARTY_LICENSES.md](THIRD_PARTY_LICENSES.md). `reference/golden.py` legt de tussenresultaten van de Python-versie vast in `tests/golden/`.
