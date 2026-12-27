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

Kod sprawdza też ESLint:

```
npm run lint
```

Po wysłaniu zmian na GitHub testy i ESLint uruchamiają się same na Node.js 22 i 24.

## Struktura

- `server.js` – serwer HTTP i Socket.IO
- `rooms.js` – pokoje, tokeny, host i limity czasu
- `nicks.js` – czyszczenie i porównywanie nicków
- `limits.js` – limity żądań, prób i połączeń
- `link-preview.js` – adresy w podglądzie linku
- `game.js` – zasady gry, bez sieci
- `public/` – pliki dla przeglądarki
- `public/index.html`, `public/app.js` – ekrany gry
- `public/connection.js` – połączenie z serwerem i powrót do gry
- `public/seat-attempt.js` – ponawianie wejścia do pokoju po zgubionej odpowiedzi
- `public/retry.js` – ponawianie po odmowie z powodu limitu
- `public/turn-signal.js` – wibracja i dźwięk na początku tury
- `public/wake-lock.js` – ekran nie gaśnie w trakcie partii
- `public/update-queue.js` – kolejka aktualizacji i pomijanie animacji
- `public/animations.js` – kolejność animacji dla zdarzeń z serwera
- `public/stage.js` – uruchamianie i przerywanie animacji
- `public/flights.js` – loty kart
- `public/effects.js` – efekty kart akcji, UNO i wygranej
- `public/board.js` – miejsca na stole używane przez animacje
- `public/messages.js` – polskie opisy zdarzeń
- `public/cards.js` – nazwy plików i polskie etykiety kart
- `public/og-image.png` – obrazek w podglądzie linku
- `public/cards/` – grafiki kart i rewers
- `test/` – testy
- `eslint.config.js` – reguły ESLint, osobno dla serwera i przeglądarki
- `.github/workflows/ci.yml` – testy i ESLint na GitHubie

## Decyzje

- **Typy grafik:** wszystkie karty to WebP o jakości 80, w oryginalnych wymiarach. Razem zajmują ok. 0,45 MB zamiast 3,1 MB, co widać przy wolnym łączu. W paczce źródłowej zera były plikami PNG, a reszta JPEG. Przezroczystość zer została zachowana.
- **Nazwy plików:** `kolor_wartość`, np. `red_reverse.webp`, `blue_draw_2.webp`, oraz `wild.webp` i `wild_draw_4.webp`.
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
- **Nick:** skracany do 16 widocznych znaków, a złożone emoji (np. rodzina lub flaga) liczy się jako jeden. Znaki niewidoczne są usuwane, chyba że należą do poprawnego emoji. Nick dłuższy niż 200 znaków w zapisie albo z więcej niż 4 znakami łączącymi pod rząd jest odrzucany.
- **Powtórzony nick:** w pokoju nie może się powtarzać. Wielkość liter i sposób zapisu nie mają znaczenia, więc „Żółw” z jednego znaku „ż” i z „z” z kropką to ten sam nick.
- **Limit tury:** każda tura trwa najwyżej 60 s od jej początku, także dla obecnych graczy. Dobranie karty, rozłączenie i powrót nie zerują tego czasu. Po limicie serwer dobiera kartę, jeśli gracz jeszcze tego nie zrobił, i pasuje, także wtedy, gdy dobrana karta pasuje.
- **Rozłączenie w trakcie partii:** miejsce i karty czekają do końca partii. W swojej turze rozłączona osoba ma 30 s od rozłączenia, a jeśli straciła połączenie wcześniej, to od początku tury. Nigdy nie wychodzi to poza limit 60 s.
- **Dłuższa nieobecność:** po dwóch kolejnych turach pominiętych z powodu rozłączenia limit spada do 5 s. Powrót do gry zeruje ten licznik.
- **Wykrycie rozłączenia:** zamknięcie strony widać od razu. Nagła utrata zasięgu wychodzi na jaw po najwyżej ok. 20 s i dopiero wtedy rusza 30 s.
- **Rozłączenie poza partią:** po 2 minutach miejsce przepada, jeśli w pokoju jest ktoś inny. Dzięki temu nieobecne osoby nie blokują następnej partii.
- **Nikogo w pokoju:** partia i zegar tury stoją, a po czyimś powrocie zegar rusza z pozostałym czasem. Po 30 minutach pokój znika. Jeśli partia nie trwa, znika po 5 minutach. Krócej nie można, bo telefon może zerwać połączenie, gdy host przełącza się do komunikatora, żeby wysłać link.
- **Wyjście w trakcie partii:** jest ostateczne. Karty gracza trafiają na spód talii, a ostatnia pozostała osoba wygrywa.
- **Usuwanie gracza:** host może usunąć każdego oprócz siebie, w poczekalni, w trakcie partii i po niej. W trakcie partii działa to jak wyjście gracza. Stary token przestaje działać, ale usunięta osoba może dołączyć od nowa, jeśli zna kod, bo to nie jest blokada.
- **Nowa partia bez nieobecnych:** host jest pytany, czy pominąć rozłączone osoby. Pominięte tracą miejsce w pokoju. Serwer pomija tylko osoby, o które host został zapytany i które nadal są rozłączone. Muszą zostać co najmniej 2 osoby.
- **Zgubiona odpowiedź:** gdy połączenie zerwie się podczas tworzenia pokoju lub dołączania, klient ponawia tę samą próbę i dostaje to samo miejsce. Działa to do odświeżenia strony. Identyfikator próby daje dostęp do miejsca tak jak token, więc nie trafia do innych graczy ani do logów.
- **Host:** rola przechodzi dalej, gdy host wyjdzie albo straci miejsce, w pierwszej kolejności na kogoś obecnego. Samo rozłączenie jej nie odbiera.
- **Bezczynny host:** traci rolę po 2 turach z rzędu zakończonych przez limit, a po partii po 2 minutach bez rozpoczęcia gry lub usunięcia kogoś. Zostaje w pokoju jako zwykły gracz. W pierwszej poczekalni, przed jakąkolwiek partią, może czekać dowolnie długo.
- **Nowy host:** to zawsze ktoś obecny, w pierwszej kolejności osoba, która nie przepuszcza swoich tur. Gdy takiej nie ma, host zostaje. Jeśli wszyscy obecni są tak samo bezczynni, rola nie przechodzi, żeby nie skakała co turę.
- **Dołączanie:** tylko poza trwającą partią. Nowa osoba po zakończonej partii przenosi wszystkich do poczekalni.
- **Jedno połączenie na miejsce:** otwarcie gry z tym samym tokenem w drugim miejscu rozłącza pierwsze.
- **Restart serwera:** usuwa wszystkie pokoje, bo stan jest tylko w pamięci.

### Limity

- **Na połączenie:** seria do 20 żądań, a potem 10 na sekundę. Zwykła gra w to nie trafia.
- **Na adres IP:** najwyżej 20 prób wejścia do nieistniejącego pokoju na minutę, 10 nowych pokoi na 10 minut i 40 jednoczesnych połączeń. Udane wejścia i powroty nie zużywają limitu prób, bo cały dom ma zwykle jeden adres.
- **Po wyczerpaniu limitu prób:** serwer odmawia każdego dołączenia z tego adresu, żeby nie zdradzać, które kody istnieją. Powrót z ważnym tokenem nadal działa.
- **Adres gracza:** przez tunel wszystkie połączenia przychodzą z localhost, a prawdziwy adres jest w nagłówku `CF-Connecting-IP`. Serwer wierzy mu tylko wtedy, gdy połączenie przychodzi z localhost. Adresy IPv6 są grupowane po /64.
- **Po odmowie:** gdy limit zatrzyma powrót do gry, klient zachowuje zapisane miejsce i ponawia próbę co 2–15 s. Odmowa połączenia (HTTP 403 z tekstem `too_many_requests`) też jest ponawiana.

### Protokół Socket.IO

Każde żądanie dostaje odpowiedź `{ ok: true, ... }` albo `{ ok: false, code, message }`. Po przekroczeniu limitu `code` to `too_many_requests`.

| Żądanie | Dane |
| --- | --- |
| `room:create` | `nick`, `attemptId` (opcjonalny) |
| `room:join` | `code`, `nick`, `attemptId` (opcjonalny) |
| `room:resume` | `code`, `token` |
| `room:kick` | `targetId` (tylko host) |
| `game:start` | `skipIds` – nieobecni do pominięcia (opcjonalne, tylko host) |
| `room:leave`, `game:draw`, `game:pass`, `game:uno` | – |
| `game:play` | `cardId`, `color` (joker), `uno` |
| `game:catch` | `targetId` |

Tworzenie, dołączanie i powrót zwracają `code`, `playerId` i `token`. `game:start` służy też do „Jeszcze raz”.

`attemptId` to 128 losowych bitów zapisanych jako 32 małe znaki szesnastkowe. Powtórzone żądanie z tym samym identyfikatorem zwraca to samo miejsce i token, także na nowym połączeniu, w pełnym pokoju i w trakcie partii. Identyfikator przestaje działać razem z miejscem lub pokojem.

Po każdej zmianie serwer wysyła do każdego `update` z polami `version`, `state` (pełny stan) i `events` (co się właśnie stało). Pokój dodaje zdarzenia `player_joined`, `player_left`, `player_disconnected`, `player_reconnected`, `player_kicked`, `player_skipped`, `host_changed` i `turn_timed_out`. To ostatnie ma pole `reason`: `idle` (koniec czasu) albo `disconnected` (brak połączenia).

`state.turnRemainingMs` to czas do końca tury w milisekundach albo `null` poza partią. Serwer wysyła pozostały czas, a nie godzinę, bo zegary urządzeń się różnią.

Osobne komunikaty dla jednej osoby: `session_replaced` oznacza, że miejsce przejęło inne połączenie, a `kicked`, że host usunął gracza z pokoju.

### Interfejs

- **Link do pokoju:** ma postać `/?pokoj=KOD`. Link do innego pokoju jest ważniejszy niż zapisane miejsce.
- **Podgląd linku:** komunikatory pokazują tytuł, opis i obrazek. Wymagają one pełnego adresu obrazka, więc serwer wstawia go z bieżącego żądania. Podgląd wygląda tak samo dla każdego kodu i nie zdradza, czy pokój istnieje.
- **Odliczanie:** czas tury widać obok informacji, czyja kolej, a ostatnie 10 s jest na czerwono. Klient liczy go od odebrania stanu, nie od jego pokazania po animacji. Czytnik ekranu może odczytać czas, ale nie ogłasza każdej sekundy.
- **Usuwanie gracza:** host widzi przycisk „Usuń” w poczekalni, w oknie „Gracze” podczas partii i w wynikach. Każde usunięcie wymaga potwierdzenia.
- **Nieobecni przy starcie:** „Rozpocznij grę” i „Jeszcze raz” podają nicki rozłączonych i pytają, czy ich pominąć, czy grać ze wszystkimi.
- **Sygnał tury:** krótka wibracja i cichy dźwięk, raz na początku swojej tury. Po odświeżeniu strony go nie ma. Dzwonek u góry włącza go i wyłącza, a wybór jest zapamiętany na urządzeniu. iPhone nie obsługuje wibracji w przeglądarce, a dźwięk działa dopiero po dotknięciu ekranu.
- **Wygaszanie ekranu:** w trakcie partii ekran nie gaśnie. Wymaga to HTTPS (tunel) lub localhost i Safari od wersji 16.4. Gdzie indziej ekran gaśnie jak zwykle.
- **UNO:** przycisk można wcisnąć przed zagraniem przedostatniej karty (zostaje podświetlony) albo tuż po nim.
- **Złapanie:** przycisk z nickiem pojawia się tylko wtedy, gdy jest kogo złapać.
- **Ręka:** karty są posortowane według koloru i wartości. W swojej turze te, które można zagrać, są uniesione i mają żółtą ramkę, a reszta jest przyciemniona. Karty nachodzą na siebie, a gdy jest ich dużo, układają się w kilku rzędach, bez przewijania w bok.
- **Rywale:** są ułożeni w kolejności gry, od następnej osoby. Od lewej do prawej to kierunek zgodny ze strzałkami na stole.
- **Komunikaty:** pod stołem widać dwa ostatnie zdarzenia, a 50 ostatnich jest pod przyciskiem „Przebieg”.
- **Ekran:** gra mieści się na ekranie telefonu bez przewijania strony. Główny układ jest pionowy, ale w poziomie też da się grać.
- **Starsze iPhone'y:** gra wymaga iOS 15.4, bo wcześniej Safari nie zna okien `<dialog>`, np. wyboru koloru. Przed iOS 16 talia i stos mają prostszy, trochę mniejszy rozmiar, zależny od ekranu.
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
