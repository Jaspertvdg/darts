# PLAN: darts-app met automatische score

Status: fase 1 in uitvoering.

**Jouw situatie:** iPhone 14 met de nieuwste iOS, openbare repository, geen surround, wisselend licht met donkere plekken, en vrijheid in waar de camera staat.

## 1. Wat ik heb uitgezocht

### De referentie (dartraknare, MIT)
Klonen lukte. Ik heb de Python-versie hier gedraaid op de 24 worpen, met OpenCV 5.1.0 (de versie van de maker) en 4.12.0.

| Controle | Uitkomst |
|---|---|
| Zelfde vak als `guess` in de JSON | 24 van 24, in beide OpenCV-versies |
| Afstand tot de opgeslagen pijlpunt | hooguit 0,36 mm |
| Rekentijd per worp op deze machine | 0,2 tot 0,33 s |
| Bestaande tests voor bord, score en toestandsmachine | 31 van 32 slagen |

- **De falende test** (`test_ring_knocked_by_a_bouncing_dart…`) faalt hier in beide OpenCV-versies. Hij gaat over een stuiter die de cijferring verschuift. Mijn norm wordt daarom wat de Python-code hier werkelijk doet, niet wat die test verwacht.
- **Beeldmaat:** 12 van de 24 worpen komen uit een beeld van 1920x1440, de andere 12 uit 1920x1080. Ik volg het veld `size` per worp.
- **Kalibreren moet op een leeg bord.** Op de voorfoto's zitten soms al pijlen; daar mislukte het kalibreren bij 3 van de 24.

### Wat "24 van 24" wel en niet bewijst
- Het bewijst dat de omzetting klopt. Het zegt weinig over jouw bord: alle foto's tonen dezelfde opstelling, met één Winmau-bord, dezelfde pijlen en steeds een kijkhoek van 33 graden.
- De maker meldt zelf 96% goed op 1.683 worpen op zijn eigen bord. Reken dus op ongeveer 1 correctie per 8 beurten, en in het begin mogelijk meer.
- 5 van de 24 worpen zouden als "onzeker" gemarkeerd worden, meestal omdat ze vlak bij een draad zitten. Dat is normaal gedrag.

### iPhone: gecontroleerd in de bronnen

| Punt | Bevinding | Gevolg |
|---|---|---|
| Scherm aanhouden | Werkt in beginscherm-apps pas vanaf iOS 18.4 (release notes van Apple) | iOS 18.4 is het minimum |
| Cameratoestemming | Volgens WebKit-melding 327237 onthoudt een beginscherm-app die maar tot je hem afsluit | De app legt uit dat iOS dit bij elke start vraagt |
| Spraak | WebKit negeert spraak tot er één keer vanuit een tik is gesproken (broncode) | De knop "Start" zet meteen de stem aan |
| Zoom en lamp | Zoom, lamp en witbalans zijn instelbaar; scherpstelling en belichting niet (broncode) | De herkenning vangt belichtingswissels op, zoals de referentie al doet |
| Lenskeuze | Meldingen dat iOS zelf van lens wisselt | Lens zelf kiezen, vastzetten en controleren |
| Gedraaid beeld | Forummelding: beeld 90 graden gedraaid in beginscherm-apps op iOS 26 | Live tonen waar de 20 ligt, met een draaiknop |
| Na vergrendelen | Meldingen dat de camera stil, zwart of beëindigd terugkomt | Bij terugkeer controleren, camera opnieuw starten en verschuiving controleren |
| Opslag | Safari wist gegevens na 7 dagen zonder gebruik; beginscherm-apps hebben een eigen teller | Installeren op het beginscherm, permanente opslag aanvragen, plus export |

De pagina's van WebKit en Apple's forum zijn vanuit mijn omgeving geblokkeerd. Punten met "melding" ken ik alleen uit zoekresultaten; die controleren we op jouw toestel. wero-wallet.eu is hier ook onbereikbaar, dus ik volg jouw stijlbeschrijving.

### Vrijheid in camerapositie en licht: gemeten
**Correctie:** eerder meldde ik dat half licht en een schaduwverloop geen probleem waren (24 van de 24). Dat klopte niet. De willekeurige ruis die ik toen toevoegde, hielp de herkenning toevallig. Zonder die ruis zakt de Python-versie flink weg. De app heldert het beeld daarom eerst op, per plek op het bord, met de witte vakken van het lege bord als maat.

| Bewerking (geen of weinig ruis) | Python | Met ophelderen vooraf |
|---|---|---|
| Origineel | 24/24 | 24/24 |
| Half licht | 15/24 | 24/24 |
| 30% licht | 2/24 | 24/24 |
| Schaduwverloop | 17/24 | 23/24 |
| Schaduwverloop en half licht | 7/24 | 24/24 |
| 30% licht met veel ruis | 5/24 | 19/24, en 24/24 als de ruis door middelen halveert |
| Gespiegeld (camera aan de andere kant) | 23/24 | |
| 75% van de pixels | 20/24 | |
| 60% van de pixels | 22/24 | |

**Kleur in videobeeld.** Video bewaart kleur op minder pixels dan een foto. Daardoor plakte het rode merklogo aan de dubbelring vast en mislukte de kalibratie op één van de voorbeeldborden, ook met de aanpak van het origineel. De app zoekt de ring in dat geval opnieuw zonder de uitschieters. Alle 8 borden slagen nu, ook met zes keer zo grove kleur.

**Zacht beeld in het donker (na de eerste test op de iPhone).** Het bord werd goed gezien, pijlen vaak niet. Nagebootst: als de telefoon ruis gladstrijkt, verdwijnen eerst de dunne schacht en punt, terwijl het bord nog prima te vinden is. De app meet nu de onscherpte op het bord en haalt die terug, en zoekt bij een onduidelijke pijl nog eens met versterkt verschil. In nagebootst zacht beeld klopt het vak bij 21 van de 24 worpen, tegen 3 van de 9 (licht zacht) en 0 van de 9 (flink zacht) daarvoor. Of dit ook op de iPhone de oorzaak was, moet het diagnosebestand laten zien.

Los daarvan heb ik de 8 foto's van het lege bord omgerekend naar andere kijkhoeken. Kalibreren lukte van -52 tot +60 graden in 79 van de 80 pogingen, met een fout van hooguit 0,62 mm. Bij -60 graden lukte het 6 van de 8 keer.

Gevolgen voor het plan:
- **Links of rechts van het bord mag allebei**, en de precieze plek is vrij. De app keurt een plek goed op kijkhoek, pixels per mm en licht.
- **Richtlijn:** kijkhoek 20 tot 45 graden. Daarbuiten waarschuwt de app, maar blokkeert niet. Hoe goed de *pijlpunt* buiten ongeveer 33 graden gevonden wordt weet ik niet: daar zijn geen foto's van. Dat meten we op jouw bord.
- **Donkere plekken vangt de app op** door op te helderen en een paar stilstaande beelden te middelen. Hij waarschuwt als het toch te donker is.
- **Pixels tellen meer dan de plek.** Verder weg mag, zolang het bord groot genoeg in beeld blijft.
- **De iPhone 14 heeft een hoofdcamera van 12 megapixel**, dus 2x zoom levert waarschijnlijk weinig echt detail op. Ik vraag daarom eerst een 4K-beeld aan en verwerk alleen het stuk met het bord. Of Safari 4K geeft, zien we op de testpagina.

De bewerkte foto's zijn een benadering: echte ruis en scherpte in het donker kunnen slechter uitvallen.

## 2. Architectuur

```
Hoofdscherm: camera, bediening, stem, spel
   | beeld (doorgegeven, niet gekopieerd)
   v
Web Worker: bord -> kalibratie -> toestandsmachine -> pijlpunt -> vak + zekerheid
   | gebeurtenis: pijl, onbekend, bord leeg, opnieuw kalibreren
   v
Spelmodule: lijst met gebeurtenissen -> stand, bust, legs, statistieken
```

- **Herkenning** (`src/vision/`): dezelfde opdeling als de Python-bestanden, zodat ze naast elkaar te leggen zijn.
- **OpenCV.js 4.12**, vastgezet op versie. Van de 24 gecontroleerde functies ontbreekt alleen `phaseCorrelate`; die schrijf ik zelf, net als het beetje lineaire algebra dat in Python uit numpy komt. Vervagen ging hier ongeveer 4 keer zo snel als in mijn eenvoudige TypeScript-versie. Nadeel: 3,5 MB extra downloaden (eenmalig) en 134 MB werkgeheugen.
- **Eén tussenlaag voor alle OpenCV-aanroepen**, met hergebruikte buffers. Blijkt het geheugen op jouw iPhone een probleem, dan vervang ik functies één voor één zonder de rest te raken.
- **Netwerk**: `tip_net.npz` wordt een klein binair bestand; de inferentie is gewone TypeScript. Geen onnxruntime-web.
- **Spel** (`src/game/`): losse module zonder scherm of camera. De stand volgt altijd uit de lijst met gebeurtenissen, dus een correctie rekent alles opnieuw door.
- **Opslag**: IndexedDB. Foto's per worp optioneel, standaard uit, met een limiet van 500 MB; de oudste gaan eerst weg.
- **Interface**: TypeScript met Vite, zonder UI-framework. Service worker voor offline gebruik.

### Afwijkingen van de referentie
1. **Vaste werkschaal.** Het netwerk en veel drempels zijn afgestemd op een bord van ongeveer 660 tot 800 pixels hoog. Ik schaal jouw beeld naar die maat.
2. **Tijd in plaats van beeldtellingen.** De referentie telt beelden, bijvoorbeeld "6 beelden stil". De iPhone verwerkt er waarschijnlijk minder per seconde, dus reken ik in tijd.
3. **Verschuiving opmerken.** De referentie vraagt nooit om opnieuw te kalibreren. Ik controleer na elke lege-bordmeting of de draden nog op hun plek liggen. De grens wordt ongeveer 1,5 mm; ik stel hem af met kunstmatig verschoven foto's.

## 3. Grootste risico's

| Risico | Aanpak |
|---|---|
| **Te weinig pixels op het bord.** De referentiecamera stond ongeveer 60 cm opzij en 92 cm voor het bord. Ik schat dat de gewone lens in Safari op die plek maar de helft van de pixels geeft. | Een 4K-beeld aanvragen en alleen het bord verwerken; zoom als tweede keus. De testpagina toont het aantal pixels per mm en keurt goed of af. Dit is het eerste wat jij test. |
| **Worpen vlak bij een draad.** Enkele voorbeelden zitten 0,2 mm van de grens, dus kleine rekenverschillen kunnen het vak veranderen. | Tussenresultaten per stap vergelijken, niet alleen de einduitslag. |
| **Geheugen en warmte bij 30 minuten.** | Vaste buffers, begrensd aantal beelden per seconde, geheugenteller op de testpagina. Leg de telefoon aan de lader. |
| **Jouw bord, surround of licht wijkt af.** Rood of groen rond het bord kan het zoeken op kleur storen. | Live controle bij het instellen, en een diagnosebestand waarmee ik jouw situatie kan naspelen. |
| **Pijl achter een andere pijl.** Met één camera niet altijd op te lossen. | Markeren als onzeker, met één tik te corrigeren. |

## 4. Spelregels die ik aanneem
Zeg het als iets anders moet.
- "Aantal legs" betekent: wie het eerst N legs wint. De beginner wisselt per leg.
- Beginnen mag met elk vak; alleen uitgooien moet met een dubbel.
- Een bustbeurt telt in het gemiddelde als 0 punten met 3 pijlen. In de winnende beurt tellen alleen de gegooide pijlen.
- Voor het checkoutpercentage tellen alleen pijlen die echt gegooid zijn, bij een reststand van 50 of een even getal van 2 tot en met 40.
- Een pijl in de muur of de cijferring telt als 0. Een pijl die op de grond valt ziet de camera meestal niet; die telt als 0 zodra de beurt eindigt.
- Beurten blijven bij de speler die gooide. Verandert een correctie wie de leg won, dan laat de app eerst zien wat er verandert. Latere worpen blijven bewaard, zodat je het kunt terugdraaien.

## 5. Fasen
Na elke fase stop ik en meld ik wat werkt, wat ik niet kon testen en wat jij moet doen.

### Fase 1: herkenning
- Python-tussenresultaten van alle 24 worpen vastleggen: scherptebeeld, assen, netwerkuitvoer, punt in pixels en mm, vak.
- Omzetten naar TypeScript, stap voor stap vergeleken.
- Ook de kalibratie en de toestandsmachine vergelijken, met de twee volledige beurten uit de tests van de referentie.
- Kale testpagina op GitHub Pages: camera, kalibratielijnen, herkende worp, zekerheid, verwerkingstijd, pixels per mm, geheugen, knop voor een diagnosebestand.

**Klaar als:** 24 van 24 hetzelfde vak, elke punt binnen 1 mm van Python, de bewerkte foto's hierboven scoren niet slechter dan in Python, en jij keurt de testpagina goed op je iPhone.

### Fase 2: spelregels en handmatig scoren
**Klaar als:** tests slagen voor elke vorm van bust, uitgooien op bull, een correctie in een eerdere beurt en alle statistiekformules. Een hele wedstrijd is zonder camera te spelen.

### Fase 3: camera en spel samen
Beurtwissel, correctie, onzekere pijlen, stem, herstel na vergrendelen, melding bij verschuiven.

**Klaar als:** een browsertest met een nagemaakte camerastream van de voorbeeldfoto's een volledige beurt speelt, en jij een echte leg hebt gespeeld.

### Fase 4: vormgeving, statistieken en offline
**Klaar als:** ik schermafbeeldingen staand en liggend heb bekeken en verbeterd, de app zonder netwerk start, export en import kloppen, en hij bij jou 30 minuten draait zonder crash.

## 6. Wat ik niet kan testen
Mijn browsertests draaien in Chromium, niet in Safari. Camera, lenskeuze, spraak, scherm aanhouden, vergrendelen, warmte en geheugen op de iPhone kan alleen jij controleren.

## 7. Bronnen
- Referentie: https://github.com/lukasronnberg/dartraknare
- Safari 18.4: https://developer.apple.com/documentation/safari-release-notes/safari-18_4-release-notes
- Cameratoestemming: https://bugs.webkit.org/show_bug.cgi?id=327237
- Gedraaid beeld: https://developer.apple.com/forums/thread/801146
- Lenswissel: https://developer.apple.com/forums/thread/776460
- Opslag: https://webkit.org/blog/14403/updates-to-storage-policy/ en https://developer.mozilla.org/docs/Web/API/Storage_API/Storage_quotas_and_eviction_criteria
- Broncode voor spraak en camera-instellingen: https://github.com/WebKit/WebKit (`SpeechSynthesis.cpp`, `MediaTrackSupportedConstraints.idl`)
- GitHub Pages: https://docs.github.com/en/pages/getting-started-with-github-pages/creating-a-github-pages-site
