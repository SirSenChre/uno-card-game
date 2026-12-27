# UNO multiplayer

Przeglądarkowa gra UNO dla 2–10 osób. Każdy gra na swoim telefonie, także w innej sieci. Serwer działa na jednym komputerze, a gracze nie zakładają kont i niczego nie instalują.

## Uruchomienie

Wymagany Node.js 22 lub nowszy.

```
npm install
npm start
```

Gra działa pod adresem http://localhost:3000. Inny port ustawia zmienna środowiskowa `PORT`. Podgląd wszystkich kart jest pod http://localhost:3000/preview.html.

## Gra ze znajomymi przez internet

Dostęp z zewnątrz daje tunel cloudflared. Nie wymaga konta Cloudflare ani ustawień routera.

1. Zainstaluj cloudflared, w Windows na przykład tak, a potem otwórz nowy terminal:

   ```
   winget install --id Cloudflare.cloudflared
   ```

2. Uruchom grę (`npm start`), a w drugim terminalu tunel:

   ```
   cloudflared tunnel --url http://localhost:3000
   ```

3. Cloudflared wypisze adres podobny do `https://losowe-slowa.trycloudflare.com`. **Otwórz grę pod tym adresem, także na swoim urządzeniu**, i utwórz pokój. Link utworzony pod `localhost` nie zadziała u innych.
4. Skopiuj link do pokoju z poczekalni i wyślij go znajomym. Gdy wszyscy dołączą, host rozpoczyna grę.

O czym pamiętać:

- Oba terminale muszą być otwarte, a komputer nie może się uśpić.
- Po ponownym uruchomieniu tunelu adres jest inny, więc trzeba wysłać nowy link.
- Każdy, kto zna adres, może otworzyć grę. Po zabawie zatrzymaj tunel i serwer skrótem Ctrl+C.

## Kilku graczy na jednym komputerze

Karty tej samej przeglądarki dzielą jedno miejsce w grze. Żeby grać samemu ze sobą, otwórz grę pod http://localhost:3000, http://127.0.0.1:3000 i w oknie prywatnym. Każde z nich to osobny gracz.

## Testy

```
npm test
```

Testy sprawdzają zasady gry, losowe partie dla 2–10 graczy, pokoje i powrót do gry oraz pełne partie czterech klientów Socket.IO z rozłączeniami. Wygląd i animacje sprawdza się ręcznie w przeglądarce.

## Struktura

- `server.js` – serwer HTTP i Socket.IO
- `rooms.js` – pokoje, tokeny, host i limity czasu
- `game.js` – zasady gry, bez sieci
- `public/` – pliki dla przeglądarki
- `public/index.html`, `public/app.js` – ekrany gry
- `public/connection.js` – połączenie z serwerem i powrót do gry
- `public/update-queue.js` – kolejka aktualizacji i pomijanie animacji
- `public/animations.js` – kolejność animacji dla zdarzeń z serwera
- `public/stage.js` – uruchamianie i przerywanie animacji
- `public/flights.js` – loty kart
- `public/effects.js` – efekty kart akcji, UNO i wygranej
- `public/board.js` – miejsca na stole używane przez animacje
- `public/messages.js` – polskie opisy zdarzeń
- `public/cards.js` – nazwy plików i polskie etykiety kart
- `public/cards/` – grafiki kart i rewers
- `test/` – testy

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

Każdy ruch w `game.js` zwraca listę zdarzeń w kolejności, w jakiej zaszły: `game_started`, `first_card`, `card_played`, `color_chosen`, `uno_declared`, `uno_caught`, `pile_reshuffled`, `cards_drawn`, `direction_changed`, `turn_skipped`, `player_passed`, `cards_returned`, `turn_changed`, `game_over`. Do graczy wolno wysyłać tylko wynik `viewFor()` i `eventsFor()`, bo usuwają one cudze karty.

### Pokoje i powrót do gry

- **Kod pokoju:** 4 znaki bez łatwych do pomylenia (0/O, 1/I/L). Wielkość liter nie ma znaczenia.
- **Nick:** bez znaków niewidocznych, skracany do 16 znaków, w pokoju nie może się powtarzać.
- **Rozłączenie w trakcie partii:** miejsce i karty czekają do końca partii. Gdy przychodzi tura takiej osoby, po 30 s serwer dobiera kartę i pasuje, także wtedy, gdy dobrana karta pasuje.
- **Wykrycie rozłączenia:** zamknięcie strony widać od razu. Nagła utrata zasięgu wychodzi na jaw po najwyżej ok. 20 s i dopiero wtedy rusza 30 s.
- **Rozłączenie poza partią:** po 2 minutach miejsce przepada, jeśli w pokoju jest ktoś inny. Dzięki temu nieobecne osoby nie blokują następnej partii.
- **Nikogo w pokoju:** partia stoi i czeka. Po 30 minutach pokój znika.
- **Wyjście w trakcie partii:** jest ostateczne. Karty gracza trafiają na spód talii, a ostatnia pozostała osoba wygrywa.
- **Host:** rola przechodzi dalej, gdy host wyjdzie albo straci miejsce, w pierwszej kolejności na kogoś obecnego. Samo rozłączenie jej nie odbiera.
- **Dołączanie:** tylko poza trwającą partią. Nowa osoba po zakończonej partii przenosi wszystkich do poczekalni.
- **Jedno połączenie na miejsce:** otwarcie gry z tym samym tokenem w drugim miejscu rozłącza pierwsze.
- **Restart serwera:** usuwa wszystkie pokoje, bo stan jest tylko w pamięci.

### Protokół Socket.IO

Każde żądanie dostaje odpowiedź `{ ok: true, ... }` albo `{ ok: false, code, message }`.

| Żądanie | Dane |
| --- | --- |
| `room:create` | `nick` |
| `room:join` | `code`, `nick` |
| `room:resume` | `code`, `token` |
| `room:leave`, `game:start`, `game:draw`, `game:pass`, `game:uno` | – |
| `game:play` | `cardId`, `color` (joker), `uno` |
| `game:catch` | `targetId` |

Tworzenie, dołączanie i powrót zwracają `code`, `playerId` i `token`. `game:start` służy też do „Jeszcze raz”.

Po każdej zmianie serwer wysyła do każdego `update` z polami `version`, `state` (pełny stan) i `events` (co się właśnie stało). Pokój dodaje zdarzenia `player_joined`, `player_left`, `player_disconnected`, `player_reconnected`, `host_changed` i `turn_timed_out`. `session_replaced` oznacza, że miejsce przejęło inne połączenie.

### Interfejs

- **Link do pokoju:** ma postać `/?pokoj=KOD`. Link do innego pokoju jest ważniejszy niż zapisane miejsce.
- **UNO:** przycisk można wcisnąć przed zagraniem przedostatniej karty (zostaje podświetlony) albo tuż po nim.
- **Złapanie:** przycisk z nickiem pojawia się tylko wtedy, gdy jest kogo złapać.
- **Ręka:** karty są posortowane według koloru i wartości. W swojej turze te, które można zagrać, są uniesione i mają żółtą ramkę, a reszta jest przyciemniona. Karty nachodzą na siebie, a gdy jest ich dużo, układają się w kilku rzędach, bez przewijania w bok.
- **Rywale:** są ułożeni w kolejności gry, od następnej osoby. Od lewej do prawej to kierunek zgodny ze strzałkami na stole.
- **Komunikaty:** pod stołem widać dwa ostatnie zdarzenia, a 50 ostatnich jest pod przyciskiem „Przebieg”.
- **Ekran:** gra mieści się na ekranie telefonu bez przewijania strony. Główny układ jest pionowy, ale w poziomie też da się grać.
- **Kopiowanie linku:** wymaga HTTPS (tunel) lub localhost. Gdzie indziej link zostaje zaznaczony do ręcznego skopiowania.

### Animacje

- **Najpierw stan, potem ruch:** ekran od razu pokazuje nowy stan, a animacja leci w osobnej warstwie. Przerwana w dowolnej chwili zostawia poprawny ekran.
- **Kolejka:** zmiany z serwera są pokazywane po kolei. Gdy czekają więcej niż dwie, animacje są pomijane.
- **Bez animacji:** gdy karta przeglądarki jest ukryta, połączenie się zerwie albo system ma włączone ograniczenie ruchu.
- **Własny ruch:** przerywa trwającą animację, żeby gra nie czekała.
- **Czasy:** zagranie 320 ms, dobranie jednej karty 300 ms, każda następna karta zaczyna 90 ms później. Rozdanie trwa najwyżej ok. 1,5 s razem z pierwszą kartą, niezależnie od liczby graczy.
- **Grafiki:** karty wczytują się zawczasu w poczekalni i przeglądarka pamięta je przez dobę.
- **Efekty:** Stop, zmiana kierunku, +2, +4, wybór koloru, UNO, złapanie bez UNO i konfetti. Każdy trwa najwyżej 800 ms i zaczyna się, gdy karta wyląduje na stosie. Skutki jednego ruchu dzieją się jednocześnie.
- **+2 i +4:** napis leci do gracza, który dobiera. Znak Stop się wtedy nie pojawia, żeby efekty się nie zasłaniały.
