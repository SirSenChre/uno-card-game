# UNO multiplayer

Przeglądarkowa gra UNO dla 2–10 osób, każda na swoim telefonie. Projekt powstaje etapami.

## Uruchomienie

Wymagany Node.js 22 lub nowszy.

```
npm install
npm start
```

Gra działa pod adresem http://localhost:3000, a podgląd wszystkich kart pod http://localhost:3000/preview.html. Inny port ustawia zmienna środowiskowa `PORT`.

Testy: `npm test`

## Struktura

- `server.js` – serwer HTTP
- `game.js` – zasady gry, bez sieci
- `public/` – pliki dla przeglądarki
- `public/cards.js` – nazwy plików i polskie etykiety kart
- `public/cards/` – grafiki kart i rewers
- `test/` – testy

## Etapy

- [x] 1. Szkielet projektu, grafiki, podgląd kart
- [x] 2. Zasady gry (`game.js`) z testami
- [ ] 3. Serwer: pokoje, tury, powrót do gry
- [ ] 4. Prosty interfejs
- [ ] 5. Dopracowany wygląd
- [ ] 6. Animacje podstawowe
- [ ] 7. Efekty specjalne
- [ ] 8. Test całości

## Decyzje

- **Typy grafik:** wszystkie cztery zera (nie tylko czerwone) były w paczce plikami PNG z rozszerzeniem `.jpg`, dlatego mają teraz rozszerzenie `.png`. Pozostałe 50 kart to JPEG. Obrazów nie konwertowano, zmieniły się tylko nazwy.
- **Nazwy plików:** `kolor_wartość`, np. `red_reverse.jpg`, `blue_draw_2.jpg`, oraz `wild.jpg` i `wild_draw_4.jpg`.
- **Marginesy:** grafiki mają nierówne białe marginesy, a zera przezroczyste tło. Wyrównuje to kadrowanie w CSS (klasa `.card`).
- **Rewers:** własny plik SVG o tych samych proporcjach co karty.
- **Moduły:** projekt używa modułów ES, więc serwer, testy i przeglądarka mogą korzystać z tych samych plików.
- **Paczka źródłowa:** `archive.zip` nie trafia do repozytorium. Gotowe grafiki są w `public/cards/`.

### Zasady gry

- **Początek:** zaczyna losowy gracz. Jeśli na wierzchu talii nie ma cyfry, odkrywana jest pierwsza cyfra od góry, a reszta talii zostaje bez zmian.
- **Joker:** kolor wybiera się razem z zagraniem karty, w jednym ruchu.
- **Dobieranie:** wolno dobrać także wtedy, gdy ma się pasującą kartę. Po dobraniu można zagrać tylko dobraną kartę. Jeśli nie pasuje, tura przechodzi dalej sama.
- **UNO:** złapać można do pierwszego ruchu w następnej turze (zagrania lub dobrania). Potem nie można już ani złapać, ani zgłosić UNO. Złapanie nie zmienia kolejki, a nieudana próba nic nie kosztuje.
- **Dwóch graczy:** po Stop i zmianie kierunku ta sama osoba gra jeszcze raz.
- **Ostatnia karta:** zagranie jej od razu kończy grę, więc po +2 lub +4 nikt już nie dobiera.
- **Za mało kart:** gracz dobiera tyle, ile zostało w obu stosach. Jeśli nie ma nic do dobrania, tura przechodzi dalej.
- **Blokada:** gdy w pełnej rundzie nikt nie zagra i nie ma czego dobrać, gra się kończy. Wygrywa osoba z najmniejszą liczbą kart, możliwy jest remis.

### Zdarzenia

Każdy ruch w `game.js` zwraca listę zdarzeń w kolejności, w jakiej zaszły: `game_started`, `first_card`, `card_played`, `color_chosen`, `uno_declared`, `uno_caught`, `pile_reshuffled`, `cards_drawn`, `direction_changed`, `turn_skipped`, `player_passed`, `turn_changed`, `game_over`. Do graczy wolno wysyłać tylko wynik `viewFor()` i `eventsFor()`, bo usuwają one cudze karty.
