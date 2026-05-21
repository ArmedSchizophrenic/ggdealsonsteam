EXCEPT THIS SINGLE LINE EVERYTHING WAS WRITEN BY AI


# GG.deals on Steam

Rozszerzenie Chrome, ktore pokazuje najnizsza cene z GG.deals przy cenie gry na stronie Steam.

## Co robi

- dziala na stronach `https://store.steampowered.com/app/*`
- pobiera dane z oficjalnego API GG.deals
- pokazuje najnizsza aktualna cene oraz czy pochodzi z `oficjalnych sklepow` czy z `keyshopow`
- linkuje do strony oferty na GG.deals

## Instalacja

1. Otworz `chrome://extensions`
2. Wlacz `Developer mode`
3. Kliknij `Load unpacked`
4. Wskaz ten katalog: `The ai was pointing out a location of the extension inside MY project folder, so it wouldn't work for you xD. Just unzip the extension and select the unzipped folder`
5. Otworz `Details` rozszerzenia i `Extension options`, albo kliknij link `ustawienia` pokazany na stronie Steam
6. Wpisz swoj klucz API GG.deals i zapisz

## Region

Pole `Region` w ustawieniach jest opcjonalne.

- jesli zostawisz je puste, rozszerzenie sprobuje odgadnac region po walucie widocznej na stronie Steam
- jesli wynik sie nie zgadza, wpisz region recznie, np. `pl`, `us`, `eu`, `gb`

## Uwaga o API

Jesli GG.deals zwroci komunikat o potwierdzeniu adresu e-mail, potwierdz mail na koncie GG.deals. Bez tego klucz moze zwracac blad `HTTP 400`.
