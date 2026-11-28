// @ts-nocheck -- formularze panelu na gotowym HTML, przeniesione ze starego admin.js i achievements-admin.js
// Panel admina: skrzynki, karty, linki, wiadomości, osiągnięcia, questy, wyścigi, skiny, gracze i dziennik.
import { crateIconPath } from '../../icons/crateIcons';
import { TABLOID_DEF, TABLOID_LABEL, tabloidMarks } from '../../cards/cardHtml';
import { toast } from '../../ui/Toaster';
import { openCropper } from './cropper';
import { SK_PIECES, skPreview } from '../chess/skins';
import { createCardsTool } from './cardsTool';
import { initMailTemplates } from './mailTemplates';

const crateIconSvg = emoji => emoji ? String(emoji).replace(/[<>&"]/g, "") : `<svg viewBox="0 0 24 24" width="1em" height="1em" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${crateIconPath(emoji)}"/></svg>`;

export function startPanel() {
  // Panel admina: skrzynki i karty.
  
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = n => Math.round(n).toLocaleString("pl-PL") + " gr";
  
  const A = { cat: null, crate: null, search: "", rarity: "all", showSecrets: false };
  // wyszukiwarka wszystkich kart, import i eksport (cardsTool.ts) - uzupełnione niżej, gdy są potrzebne funkcje panelu
  const tools = { render() {}, bind() {} };
  // zakładka Szachy (/admin/chess): ta sama strona, tylko skrzynki szachów i skiny; zwykła zakładka ich nie pokazuje
  const CHESS_TAB = location.pathname === "/admin/chess", CHESS_CRATES = ["szachy", "szachy_czarne"];
  const tabCrates = () => A.cat.crates.filter(c => CHESS_CRATES.includes(c.id) === CHESS_TAB);
  // tryby skrzynki (catalog::CRATE_MODES): [klucz, nazwa, opis]
  const CRATE_MODES = [
    ["fixed", "Stała", "zawsze w sklepie"],
    ["rotation", "Rotacyjna", "bierze udział w losowej codziennej rotacji (zmiana o północy)"],
    ["seasonal", "Sezonowa", "w sklepie od wybranego dnia do wybranego dnia"],
    ["offshop", "Poza sklepem", "zdobywa się ją inaczej niż w sklepie (np. skrzynki szachów)"],
    ["disabled", "Wyłączona", "przeznaczona do sklepu, ale teraz jej tam nie ma"],
  ];
  const modeName = m => (CRATE_MODES.find(x => x[0] === m) || CRATE_MODES[1])[1];
  const crateModeBadge = c => {
    const name = modeName(c.mode);
    if (c.mode === "rotation") return `<i class="${c.shop ? "own" : ""}">${name}${c.shop ? " · dziś w sklepie" : " · dziś poza"}</i>`;
    if (c.mode === "seasonal") return `<i class="${c.shop ? "own" : "mod"}">${name} ${esc(c.seasonFrom)} – ${esc(c.seasonTo)}</i>`;
    return `<i class="${c.shop ? "" : "hid"}">${name}</i>`;
  };
  document.body.classList.toggle("a-chess", CHESS_TAB);
  try { A.showSecrets = localStorage.getItem("adminSecrets") === "1"; } catch (_) {}
  
  async function api(path, { method = "GET", json, form } = {}) {
    const opts = { method };
    if (json !== undefined) { opts.headers = { "Content-Type": "application/json" }; opts.body = JSON.stringify(json); }
    if (form) opts.body = form;
    const res = await fetch(path, opts);
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) { location.href = "/login"; throw new Error("Zaloguj się"); }
    if (!res.ok) throw new Error(data.error || "Błąd serwera");
    return data;
  }
  
  
  // lista kart skrzynki: zwinięta / rozwinięta (zapamiętane w przeglądarce)
  function setCardsCollapsed(on) {
    $("#cardList").hidden = on;
    const b = $("#cardsToggle");
    b.textContent = on ? "▸" : "▾";
    b.setAttribute("aria-expanded", String(!on));
    try { localStorage.setItem("adminCardsCollapsed", on ? "1" : "0"); } catch (_) {}
  }
  
  async function load() {
    // ranga bez uprawnienia do danego działu dostaje 403 - ten dział jest wtedy schowany w menu, więc błąd pomijamy
    const quiet = f => Promise.resolve(f()).catch(() => {});
    quiet(loadUsers);
    quiet(loadLog);
    A.cat = await api("/api/admin/catalog");
    quiet(loadLinks);
    quiet(loadMessages);
    quiet(loadHorses);
    quiet(loadSkins);
    quiet(loadQuests);
    quiet(loadCtf);
    quiet(loadPiggy);
    renderEgg();
    if (!A.crate || !tabCrates().some(c => c.id === A.crate)) A.crate = tabCrates().find(c => !c.hidden)?.id || null;
    render();
  }
  
  function avHTML(u) {
    if (u.avatarCard) {
      const rc = A.cat?.rarities?.[u.avatarRarity]?.color || "#ffffff55";
      const vcls = (u.avatarVariant || "normal").split("+").map(v => "avv-" + v).join(" ");   // flag+gold -> obie warstwy
      return `<span class="av av-card ${vcls}" style="--rc:${rc}"><img src="/avatar/${encodeURIComponent(u.username)}?c=${encodeURIComponent(u.avatarCard)}" alt=""></span>`;
    }
    return `<span class="av">${esc(u.avatar)}</span>`;
  }
  
  function hiddenSecret(card) { return card.rarity === "secret" && !A.showSecrets; }
  function imgSrc(card, alt = false, force = false) {
    return `/img/${card.id}${alt ? "/alt" : ""}?admin=${A.showSecrets || force ? 1 : 0}&v=${card.imgv}`;
  }
  
  // ================================================================ RENDER
  
  function renderShopSize() {
    const f = $("#shopSizeForm");
    if (document.activeElement !== f.elements.size) f.elements.size.value = A.cat.shopSize;
    $("#shopSizeInfo").textContent = `Stałe i sezonowe są zawsze w sklepie, rotacyjne uzupełniają do tej liczby. Dziś w sklepie: ${A.cat.shopCount}.`;
  }

  function render() {
    renderShopSize();
    renderCrates();
    renderCrateForm();
    renderCards();
    tools.render();
  }
  
  function renderCrates() {
    const counts = {};
    A.cat.cards.forEach(c => { if (!c.hidden) (c.crates || [c.crate]).forEach(k => { counts[k] = (counts[k] || 0) + 1; }); });
    $("#crateList").innerHTML = tabCrates().map(c => `
      <button class="a-crate${c.id === A.crate ? " active" : ""}${c.hidden ? " is-hidden" : ""}" data-crate="${c.id}"
              style="--c1:${esc(c.color1)}; --c2:${esc(c.color2)}">
        <span class="a-crate-ico">${crateIconSvg(c.emoji)}</span>
        <span class="a-crate-txt"><b>${esc(c.name)}</b>
          <small>${c.hidden ? "ukryta" : `${counts[c.id] || 0} kart · ${fmt(c.price)}${c.rtp != null ? ` · zwrot ${+(c.rtp * 100).toFixed(0)}%` : ""}`}${c.builtin ? " · wbudowana" : " · własna"}${c.modified ? " · zmieniona" : ""}</small>
          <span class="a-badges">${!c.hidden && !c.special ? crateModeBadge(c) : ""}${c.restricted ? `<i class="mod">dla wybranych (${(c.allowed || []).length})</i>` : ""}</span></span>
      </button>`).join("");
  }
  
  function crateFormHTML(c) {
    const isNew = !c.id;
    return `
      <div class="a-form-head">
        <h3>${isNew ? "Nowa skrzynka" : `Edytuj: ${esc(c.name)}`}</h3>
        <div class="a-crate-preview crate" style="--crate-bg: linear-gradient(180deg, ${esc(c.color1)} 0 50%, ${esc(c.color2)} 50%); --crate-lid: linear-gradient(180deg, ${esc(c.color1)}, ${esc(c.color2)})">
          <div class="crate-art"><div class="crate-box"><div class="crate-emblem">${crateIconSvg(c.emoji)}</div></div><div class="crate-lid"></div><div class="crate-lock"></div></div>
        </div>
      </div>
      <input type="hidden" name="id" value="${esc(c.id || "")}">
      ${!isNew && !c.hidden && !c.special ? `<div class="a-testopen"><b>Otwórz testowo</b>
        <span>Prawdziwe losowanie zapisanej skrzynki. Bez kosztów, karty nie trafiają do ekwipunku, osiągnięć ani rankingu.</span>
        <span class="a-testopen-btns"><button class="btn" type="button" data-act="test-open" data-n="1">1</button><button class="btn" type="button" data-act="test-open" data-n="5">5</button><button class="btn" type="button" data-act="test-open" data-n="10">10</button></span></div>` : ""}
      <div class="a-grid">
        <label>Nazwa<input type="text" name="name" value="${esc(c.name)}" required maxlength="60" placeholder="np. Skrzynka YouTuberów"></label>
        <label>Krótka nazwa<input type="text" name="short" value="${esc(c.short)}" maxlength="24" placeholder="np. YouTube"></label>
        <label>Kod (na kartach)<input type="text" name="code" value="${esc(c.code)}" maxlength="4" placeholder="np. YT"></label>
        <label>Symbol<input type="text" name="emoji" value="${esc(c.emoji)}" maxlength="8"></label>
        <label>Kolor górny<input type="color" name="color1" value="${esc(c.color1)}"></label>
        <label>Kolor dolny<input type="color" name="color2" value="${esc(c.color2)}"></label>
        <label>Cena skrzynki (gr)<input type="number" name="price" value="${esc(c.price)}" min="1" max="1000000"></label>
        <label class="wide">Opis<input type="text" name="desc" value="${esc(c.desc)}" maxlength="120" placeholder="krótki opis pod nazwą"></label>
      </div>
      ${c.special ? `<p class="a-special-note">Skrzynka kart specjalnych, nie ma jej w sklepie i nie da się jej otworzyć ani kupić.
        Karty z niej gracze dostają tylko w kasynie albo z linku od admina. Dodaj tu kartę z rzadkością „Specjalna”.</p>` : ""}
      <fieldset ${c.special ? "hidden" : ""}>
        <legend>Sklep i dostęp</legend>
        <div class="a-modes">${CRATE_MODES.map(([m, name, desc]) => `<label class="chk"><input type="radio" name="mode" value="${m}" ${(c.mode || "rotation") === m ? "checked" : ""}>
          <b>${name}</b> <span class="muted small">· ${desc}</span></label>`).join("")}</div>
        <div class="a-grid a-season" ${c.mode === "seasonal" ? "" : "hidden"}>
          <label>Od (włącznie)<input type="date" name="seasonFrom" value="${esc(c.seasonFrom || "")}"></label>
          <label>Do (włącznie)<input type="date" name="seasonTo" value="${esc(c.seasonTo || "")}"></label>
        </div>
        <label class="chk"><input type="checkbox" name="restricted" ${c.restricted ? "checked" : ""}> Tylko dla wybranych graczy</label>
        <div class="a-allowed" ${c.restricted ? "" : "hidden"}>
          <div class="muted small">Gracze, którzy mogą kupować tę skrzynkę (admini mogą zawsze):</div>
          <div class="a-user-checks">${A.cat.users.map(u => `<label class="chk"><input type="checkbox" name="allowed" value="${u.id}" ${(c.allowed || []).includes(u.id) ? "checked" : ""}> ${avHTML(u)} ${esc(u.username)}</label>`).join("") || '<span class="muted small">Brak graczy</span>'}</div>
        </div>
        <p class="muted small">Skrzynki, które gracz ma w ekwipunku, zawsze może otworzyć, nawet gdy skrzynki nie ma w sklepie.</p>
      </fieldset>
      <fieldset ${c.special ? "hidden" : ""}>
        <legend>Warianty w tej skrzynce <small class="muted">(każdy wariant wypada tylko ze skrzynek, do których jest przypięty)</small></legend>
        ${[["Zwykłe", V => !V.exclusive], ["Wyjątkowe, nie z kontraktu ani ulepszacza", V => V.exclusive && !V.always], ["Halloweenowe, każda karta ma jeden z nich", V => V.always]]
          .map(([title, fits]) => { const vs = A.cat.exclusiveVariants.filter(v => fits(A.cat.variants[v])); return vs.length ? `<div class="a-vgroup"><div class="muted small"><b>${title}</b></div>${vs.map(v => {
            const V = A.cat.variants[v], off = A.cat.variantEnabled && A.cat.variantEnabled[v] === false;
            return `<label class="chk"><input type="checkbox" name="variants" value="${v}" ${(c.variants || []).includes(v) ? "checked" : ""}>
            <b>${esc(V.name)}</b>${off ? ' <span class="a-voff">wyłączony</span>' : ""} <span class="muted small">· szansa ${+(V.chance * 100).toFixed(2)}% · wartość ×${V.mult}</span></label>`; }).join("")}</div>` : ""; }).join("")}
        <p class="muted small">Wyłączone warianty (włączasz je na stronie <a href="/variants" target="_blank">Warianty</a>) nie wypadają, nawet przypięte.
          Przy wariancie Flagowym ustaw każdej karcie tej skrzynki kraj (np. PL) w jej edycji.</p>
      </fieldset>
      <fieldset ${c.special ? "hidden" : ""}>
        <legend>Szanse rzadkości</legend>
        <label class="chk"><input type="checkbox" name="customOdds" ${c.customOdds ? "checked" : ""}> <b>Niestandardowe szanse rzadkości w tej skrzynce</b></label>
        <p class="muted small">Bez zaznaczenia obowiązują stałe szanse, takie same we wszystkich skrzynkach. Po zaznaczeniu wpisz własne wagi: szansa rzadkości to jej waga podzielona przez sumę wag rzadkości, które mają karty w tej skrzynce (waga nie jest procentem). Puste pole = waga domyślna (widoczna w szarym podpowiedzi); przy Tajnej puste = automatycznie 1 na ${A.cat.secretOdds || ""} otwarć.</p>
        <div class="a-odds">${A.cat.rarityOrder.map(r => { const R = A.cat.rarities[r], w = (c.customWeights || {})[r];
          return `<label>${esc(R.name)}<input type="number" min="0" max="1000" step="any" name="w_${r}" value="${w ?? ""}" placeholder="${r === "secret" ? "auto" : +(+R.weight).toFixed(3)}" ${c.customOdds ? "" : "disabled"}></label>`; }).join("")}</div>
      </fieldset>
      <fieldset ${c.special ? "hidden" : ""}>
        <legend>Zwrot skrzynki (tylko dla adminów)</legend>
        <p>${c.rtp == null ? '<span class="muted">Brak danych (skrzynka bez kart albo nowa, zapisz ją i otwórz ponownie).</span>' : `<b style="font-size:1.4em">${+(c.rtp * 100).toFixed(1)}%</b> <span class="muted">średnio oddaje tyle wartości, ile kosztuje (cena ${c.price} gr)</span>`}</p>
        <p class="muted small">Oczekiwana wartość jednej karty ze skrzynki: szansa rzadkości × średnia z kart tej rzadkości × szanse wariantów × wartość karty w wariancie, podzielona przez cenę. Szanse rzadkości są stałe dla wszystkich skrzynek (chyba że zaznaczysz niestandardowe wyżej), więc zwrot zależy od ceny, kart, przypiętych wariantów i ewentualnie własnych szans. Liczone na dziś (trwające wydarzenia wariantów wliczone).</p>
      </fieldset>
      <div class="a-actions">
        <button class="btn primary" type="submit">${isNew ? "Utwórz skrzynkę" : "Zapisz"}</button>
        ${!isNew && c.hidden ? `<button class="btn" type="button" data-act="restore-crate">Przywróć skrzynkę</button>` : ""}
        ${!isNew && !c.hidden && c.builtin && c.modified ? `<button class="btn" type="button" data-act="restore-crate">Przywróć domyślne</button>` : ""}
        ${!isNew && !c.hidden && !c.special ? `<button class="btn danger" type="button" data-act="clear-crate" title="Odpina wszystkie karty od tej skrzynki. Karty zostają w grze i u graczy.">Wyczyść skrzynkę</button>` : ""}
        ${!isNew && !c.hidden ? `<button class="btn danger" type="button" data-act="delete-crate">${c.builtin ? "Ukryj skrzynkę" : "Usuń skrzynkę"}</button>` : ""}
        ${isNew ? `<button class="btn" type="button" data-act="cancel-crate">Anuluj</button>` : ""}
      </div>`;
  }
  
  function renderCrateForm() {
    const c = A.crate === "__new"
      ? { name: "", short: "", code: "", emoji: "📦", color1: "#ffcf3f", color2: "#7a3b00", price: A.cat.defaultPrice, desc: "",
          shop: true, mode: "rotation", restricted: false, customWeights: {}, customOdds: false, allowed: [], variants: [] }
      : A.cat.crates.find(x => x.id === A.crate);
    $("#crateForm").innerHTML = c ? crateFormHTML(c) : "<p class='muted'>Wybierz albo utwórz skrzynkę.</p>";
    $("#newCard").disabled = !c || A.crate === "__new" || c.hidden;
  }
  
  function renderCards() {
    $("#rarityFilter").innerHTML = [["all", "Wszystkie rzadkości"], ...A.cat.rarityOrder.map(r => [r, A.cat.rarities[r].name])]
      .map(([v, n]) => `<option value="${v}"${A.rarity === v ? " selected" : ""}>${n}</option>`).join("");
    const crate = A.cat.crates.find(c => c.id === A.crate);
    if (!crate || A.crate === "__new") { $("#cardList").innerHTML = ""; $("#cardsTitle").textContent = "Karty"; A.listedIds = []; if ($("#cardListExport")) $("#cardListExport").hidden = true; return; }
    const q = A.search.toLowerCase();
    const order = A.cat.rarityOrder;
    const cards = A.cat.cards.filter(c => (c.crates || [c.crate]).includes(A.crate) && (A.rarity === "all" || c.rarity === A.rarity) &&
      (!q || (!hiddenSecret(c) && c.name.toLowerCase().includes(q))))
      .sort((a, b) => a.hidden - b.hidden || order.indexOf(b.rarity) - order.indexOf(a.rarity) || a.name.localeCompare(b.name, "pl"));
    A.listedIds = cards.filter(c => !c.hidden).map(c => c.id);   // do eksportu: to, co widać na liście, w tej kolejności
    $("#cardsTitle").textContent = `Karty, ${crate.name} (${A.listedIds.length})`;
    const ex = $("#cardListExport");
    if (ex) {
      ex.hidden = false;
      $("#cardListExportLabel").textContent = `Pobierz (${A.listedIds.length}):`;
      ex.querySelectorAll("[data-exp]").forEach(b => { b.disabled = !A.listedIds.length; });
    }
    $("#cardList").innerHTML = cards.map(c => cardTile(c, A.crate)).join("") || '<div class="empty">Brak kart. Dodaj pierwszą!</div>';
  }

  // kafelek karty na liście (skrzynka, wyszukiwarka); `crate` = skrzynka, której lista to jest (puste = wyszukiwarka wszystkich kart)
  function cardTile(c, crate) {
    const R = A.cat.rarities[c.rarity];
    const secret = hiddenSecret(c);
    const crateName = k => esc(A.cat.crates.find(x => x.id === k)?.short || k);
    return `<button class="a-card${c.hidden ? " is-hidden" : ""}${c.rarity === "secret" ? " is-secret" : ""}" data-card="${c.id}" style="--rc:${R.color}">
      <img src="${imgSrc(c)}" alt="" loading="lazy">
      <span class="a-card-body">
        <b>${secret ? "★ ??? (tajna)" : esc(c.name)}</b>
        <small style="color:${R.color}">${R.name}</small>
        <small>${A.cat.types[c.type]?.icon || ""} ${secret ? "???" : esc(c.attack) + " · " + c.dmg} </small>
        <span class="a-badges">
          ${crate ? "" : (c.crates || [c.crate]).map(k => `<i class="own">${crateName(k)}</i>`).join("")}
          ${c.builtin ? '<i>wbudowana</i>' : '<i class="own">własna</i>'}
          ${c.modified ? '<i class="mod">zmieniona</i>' : ""}
          ${c.hidden ? '<i class="hid">ukryta</i>' : ""}
          ${crate && (c.exclusive || []).includes(crate) ? '<i class="mod" title="Nie wypada z kasyna, ulepszacza, kuźni ani wyścigów">ekskluzywna</i>' : ""}
          ${!c.hasImage ? '<i class="warn">brak zdjęcia</i>' : ""}
          ${crate && (c.crates || []).length > 1 ? `<i class="own">też w: ${(c.crates || []).filter(k => k !== crate).map(crateName).join(", ")}</i>` : ""}
          ${c.owned ? `<i>gracze mają ×${c.owned}</i>` : ""}
        </span>
      </span>
    </button>`;
  }
  
  // ================================================================ FORMULARZ KARTY
  
  // pole "Kraj" jest potrzebne, gdy karta jest w skrzynce z wariantem Flagowym
  function countryNeeded(crateIds) {
    return crateIds.some(id => (A.cat.crates.find(x => x.id === id)?.variants || []).includes("flag"));
  }
  
  function openCardForm(id, presetCrate) {
    const base = presetCrate || A.crate;   // skrzynka zaznaczona na starcie w nowej karcie
    const inSpecial = base === A.cat.specialCrate;
    const c = id ? A.cat.cards.find(x => x.id === id)
      : { id: "", name: "", crate: base, crates: [base], rarity: inSpecial ? "special" : "green", type: "polityka", hp: 60, attack: "",
          dmg: 40, wiki: null, builtin: false, source: "casino", fixedVariant: "joker", style: 1 };
    if (id && hiddenSecret(c) && !confirm("To tajna karta. Pokazać, kto to jest?")) return;
    const isNew = !id;
    const opt = (obj, sel) => Object.entries(obj).map(([k, v]) => `<option value="${k}"${k === sel ? " selected" : ""}>${esc(v)}</option>`).join("");
    $("#cardForm").innerHTML = `
      <div class="a-card-preview">
        <div class="a-img-box"><img src="${id ? imgSrc(c, false, true) : ""}" alt="" id="prevMain" ${id ? "" : "hidden"}><span>Zdjęcie główne</span></div>
      </div>
      <div class="a-card-fields">
        <h3>${isNew ? "Nowa karta" : `Edytuj: ${esc(c.name)}`}</h3>
        <input type="hidden" name="id" value="${esc(c.id)}">
        <div class="a-grid">
          <label class="wide">Imię i nazwisko / nazwa<input type="text" name="name" value="${esc(c.name)}" maxlength="60"><small class="a-err" data-err="name" hidden></small></label>
          <label>Rzadkość<select name="rarity">${opt(Object.fromEntries(A.cat.rarityOrder.map(r => [r, A.cat.rarities[r].name])), c.rarity)}</select></label>
          <label>Typ<select name="type">${opt(Object.fromEntries(Object.entries(A.cat.types).map(([k, t]) => [k, `${t.icon} ${t.name}`])), c.type)}</select></label>
          ${specialFieldsHTML(c)}
        </div>

        <details class="a-fold a-crates-fold"${isNew ? " open" : ""} ${c.rarity === "special" ? "hidden" : ""}>
          <summary data-sum="crates">Skrzynki</summary>
          <div class="a-crate-checks"><span class="muted small">Karta może być w kilku skrzynkach; pierwsza zaznaczona to skrzynka główna, jej kod jest na karcie.</span>
            <small class="a-err" data-err="crates" hidden></small>
            ${A.cat.crates.filter(x => !x.hidden && !x.special).map(x => `<span class="a-crate-row"><label class="chk"><input type="checkbox" name="crates" value="${esc(x.id)}" ${(c.crates || [c.crate]).includes(x.id) ? "checked" : ""}> ${esc(x.emoji)} ${esc(x.name)}${(x.variants || []).includes("flag") ? ' <small title="Skrzynka z wariantem Flagowym"></small>' : ""}</label>
              <label class="chk a-excl" title="Ekskluzywna w tej skrzynce: karta nie wypada z kasyna, ulepszacza, kuźni ani wyścigów (tylko ze skrzynki)" ${c.rarity === "secret" ? "hidden" : ""}><input type="checkbox" name="exclusive" value="${esc(x.id)}" ${(c.exclusive || []).includes(x.id) ? "checked" : ""} ${(c.crates || [c.crate]).includes(x.id) ? "" : "disabled"}>Zablokuj</label></span>`).join("")}
            <span class="muted small a-excl" ${c.rarity === "secret" ? "hidden" : ""}>Zablokuj = ekskluzywna w tej skrzynce: karta nie wypada z kasyna, ulepszacza, kuźni ani wyścigów (tajna karta ma to zawsze).</span></div>
          <div class="a-grid"><label class="wide a-country" ${countryNeeded(c.crates || [c.crate]) || c.country ? "" : "hidden"}>Kraj <small class="muted">(kod ISO, np. PL, DE, US, GB-ENG, flaga do wariantu Flagowego)</small>
            <span class="a-country-row"><input type="text" name="country" value="${esc((c.country || "").toUpperCase())}" maxlength="6" placeholder="PL">
            <img class="a-flag" src="${c.country ? `/flag/${esc(c.country)}.svg` : ""}" alt="" ${c.country ? "" : "hidden"}></span></label></div>
        </details>

        <details class="a-fold a-text-fold">
          <summary data-sum="text">Opis i podtytuł</summary>
          <div class="a-grid">
            <label class="wide">Podtytuł <small class="muted">(krótki tekst na karcie pod zdjęciem, max 40 znaków, pusty: typ i skrzynka)</small>
              <input type="text" name="subtitle" value="${esc(c.subtitle || "")}" maxlength="40" placeholder="np. Mistrz świata 2026"></label>
            <label class="wide">Opis <small class="muted">(dłuższy tekst obok karty w podglądzie, max 1000 znaków)</small>
              <textarea name="desc" rows="3" maxlength="1000" placeholder="Kim jest ta osoba, ciekawostki…">${esc(c.desc || "")}</textarea></label>
            <label class="wide chk"><input type="checkbox" name="bibi" ${c.bibi ? "checked" : ""}> 🇮🇱 Easter egg „Tel Aviv impressed”: gdy ta karta wypadnie (z dowolnego źródła), obrazek wjeżdża z boku i lecą gwiazdy</label>
          </div>
        </details>

        <details class="a-fold a-stats-fold"${isNew ? " open" : ""}>
          <summary data-sum="stats">Statystyki i ataki</summary>
          <div class="a-grid">
            <label>HP<input type="number" name="hp" value="${c.hp}" min="0" max="9999"></label>
            <label>Nazwa ataku<input type="text" name="attack" value="${esc(c.attack)}" maxlength="40"></label>
            <label>Wartość<input type="number" name="dmg" value="${c.dmg}" min="0" max="9999"></label>
            <label>Rodzaj<select name="kind1">${kindOpts(c.kind1)}</select></label>
            <label>Druga zdolność <small class="muted">(opcjonalna)</small><input type="text" name="attack2" value="${esc(c.attack2 || "")}" maxlength="40" placeholder="np. dla legendarnych"></label>
            <label>Wartość 2<input type="number" name="dmg2" value="${c.dmg2 || ""}" min="0" max="9999"></label>
            <label>Rodzaj 2<select name="kind2">${kindOpts(c.kind2)}</select></label>
          </div>
        </details>
  
        <details class="a-fold a-abil-fold">
          <summary data-sum="abil">Dodatkowe zdolności</summary>
          <div id="abilityRows">${(c.abilities || []).map(abilityRowHTML).join("")}</div>
          <button class="btn tiny" type="button" data-act="add-ability">Dodaj zdolność</button>
          <p class="muted small">Wartość zdolności zależy od rodzaju, ofensywna: obrażenia, defensywna: osłona (), lecząca: leczone HP (), ekonomiczna: monety w Arenie. Maksymalnie ${A.cat.maxExtraAbilities}.</p>
        </details>
  
        <details class="a-fold">
          <summary data-sum="arena">Arena <small class="muted">(wersja testowa, tylko dla adminów, animacja, koszt i efekty zdolności)</small></summary>
          <input type="hidden" name="arena_json">
          <div class="a-arena">${[0, 1, 2, 3].map(i => arenaSlotHTML(i, (c.arena || [])[i])).join("")}</div>
        </details>
  
        <details class="a-fold a-photo-fold">
          <summary>Zdjęcie główne: źródło i kadrowanie</summary>
          <div class="a-grid">
            <label>Wikipedia<select name="wiki_lang">${opt({ pl: "pl.wikipedia", en: "en.wikipedia", de: "de.wikipedia", fr: "fr.wikipedia" }, c.wiki?.[0] || "pl")}</select></label>
            <label class="wide">Tytuł artykułu<input type="text" name="wiki_title" value="${esc(c.wiki?.[1] || "")}" placeholder="np. Robert Lewandowski"></label>
            <label class="wide">Link do zdjęcia (bezpośredni adres obrazka)<input type="text" name="image_url" placeholder="https://…"></label>
            <label class="wide">…albo plik z dysku<input type="file" name="image" accept="image/jpeg,image/png,image/webp,image/gif" data-prev="prevMain"></label>
            <input type="hidden" name="crop">
            <div class="wide"><button class="btn tiny" type="button" data-recrop="" hidden>Kadruj ponownie</button> <small class="muted">Po wybraniu pliku lub wpisaniu linku otworzy się okno kadrowania. Zdjęcie jest zapisywane jako WebP.</small></div>
          </div>
        </details>
  
        ${(c.cardVariants || []).map(v => `<details class="a-fold a-vphoto">
          <summary>Zdjęcie wariantu ${esc(A.cat.variants[v].name)} <small class="muted">(użyte zamiast zwykłego zdjęcia w tym wariancie, gdy brak, ${A.cat.variants[v].photoFallback ? `zdjęcie wariantu ${esc(A.cat.variants[A.cat.variants[v].photoFallback].name)}, a gdy i tego brak - ` : ""}zwykłe zdjęcie)</small></summary>
          <div class="a-vphoto-row">
            <div class="a-img-box"><img src="${(c.variantPhotos || {})[v] != null ? `/img/${esc(c.id)}/${v}?admin=1&v=${c.variantPhotos[v]}` : ""}" alt="" id="prevV_${v}" ${(c.variantPhotos || {})[v] != null ? "" : "hidden"}><span>${esc(A.cat.variants[v].name)}</span></div>
            <div class="a-grid">
              <label class="wide">Link do zdjęcia (bezpośredni adres obrazka)<input type="text" name="image_url_v_${v}" placeholder="https://…"></label>
              <label class="wide">…albo plik z dysku<input type="file" name="image_v_${v}" accept="image/jpeg,image/png,image/webp,image/gif" data-prev="prevV_${v}"></label>
              <input type="hidden" name="crop_v_${v}">
              <div class="wide"><button class="btn tiny" type="button" data-recrop="_v_${v}" hidden>Kadruj ponownie</button></div>
              ${(c.variantPhotos || {})[v] != null ? `<label class="chk"><input type="checkbox" name="remove_v_${v}" value="1"> usuń to zdjęcie</label>` : ""}
            </div>
          </div>
        </details>`).join("")}

        <input type="hidden" name="vx_json">
        ${tabloidEditorHTML(c)}
        ${variantTextsHTML(c)}

        <details class="a-fold a-preview">
          <summary>Podgląd we wszystkich wariantach</summary>
          ${isNew ? '<p class="muted small">Podgląd będzie dostępny po dodaniu karty.</p>'
            : `<p class="muted small">Karta tak jak w grze, w każdym wariancie, który może mieć${c.rarity === "secret" ? " (także tajna)" : ""}. Pokazuje zapisaną wersję, po zapisaniu odśwież podgląd.</p>
          <button class="btn" type="button" data-act="preview-variants">Pokaż podgląd</button>
          <div class="a-preview-box" hidden></div>`}
        </details>
  
        ${c.owned ? `<p class="muted small">Masz ${c.owned} ${c.owned === 1 ? "egzemplarz" : "egzemplarzy"} tej karty. Usunięta karta zniknie z ekwipunku (ukrytą można przywrócić).</p>` : ""}
        <div class="a-card-bar">
          <span class="a-bar-msg" id="cardBarMsg" role="alert" hidden></span>
          <button class="btn primary" type="submit" title="Ctrl+S">${isNew ? "Dodaj kartę" : "Zapisz"}</button>
          <button class="btn" type="button" data-act="close-card">Anuluj</button>
          ${isNew ? "" : '<button class="btn a-bar-toggle" type="button" data-act="bar-more" aria-expanded="false" aria-label="Więcej akcji">\u22EF</button>'}
          <span class="a-bar-more">
          ${!isNew && !c.hidden ? '<button class="btn" type="button" data-act="refetch">Pobierz zdjęcie ponownie</button>' : ""}
          ${!isNew && c.builtin && (c.modified || c.hidden) ? `<button class="btn" type="button" data-act="restore-card">${c.hidden ? "Przywróć kartę" : "Przywróć domyślne"}</button>` : ""}
          ${!isNew && !c.hidden ? `<button class="btn danger a-bar-del" type="button" data-act="delete-card">${c.builtin ? "Ukryj kartę" : "Usuń kartę"}</button>` : ""}
          </span>
        </div>
      </div>`;
    $("#cardModal").hidden = false;
    arenaRefresh();
    A.tb = null; A.tbTouched = false;
    tabloidBind(c);
    cardSummaries();
    A.cardSig = cardSig();   // stan wyjściowy do wykrywania niezapisanych zmian
  }

  // odcisk stanu formularza karty (pola, Arena, Tabloid, napisy wariantów); różny od A.cardSig = są niezapisane zmiany
  function cardSig() {
    const f = $("#cardForm");
    const fields = [...new FormData(f)].filter(([k]) => k !== "arena_json" && k !== "vx_json")
      .map(([k, v]) => [k, v instanceof File ? (v.name ? `${v.name}:${v.size}` : "") : v]);
    return JSON.stringify([fields, arenaCollect(), A.tb, $$("#cardForm [data-vxt]").map(i => i.value)]);
  }
  const cardDirty = () => !$("#cardModal").hidden && A.cardSig != null && cardSig() !== A.cardSig;
  // zamknięcie z pytaniem, gdy są niezapisane zmiany (Esc, tło okna, Anuluj)
  // podpisy zwiniętych sekcji formularza karty (żeby bez rozwijania było widać, co w nich jest)
  function cardSummaries() {
    const f = $("#cardForm"); if (!f) return;
    const set = (k, html) => { const el = $(`[data-sum="${k}"]`, f); if (el) el.innerHTML = html; };
    const v = n => (f.elements[n]?.value || "").trim();
    const picked = $$("[name=crates]:checked", f).map(x => A.cat.crates.find(c => c.id === x.value)).filter(Boolean);
    const short = c => c.name.replace(/^Skrzynk[aię]\s+/, "");
    set("crates", picked.length ? `Skrzynki: ${esc(picked[0].emoji)} ${esc(short(picked[0]))} (główna)${picked.slice(1).map(c => ", " + esc(short(c))).join("")}` : `Skrzynki: <span class="a-sum-warn">brak - wybierz</span>`);
    const t = [v("subtitle") && `Podtytuł: ${esc(v("subtitle"))}`, v("desc") && "opis", f.elements.bibi?.checked && "easter egg"].filter(Boolean);
    set("text", `Opis i podtytuł${t.length ? ` <small class="muted">${t.join(" · ")}</small>` : ""}`);
    set("stats", `Statystyki i ataki <small class="muted">HP ${esc(v("hp"))}${v("attack") ? ` · ${esc(v("attack"))} ${esc(v("dmg"))}` : ""}${v("attack2") ? ` · ${esc(v("attack2"))} ${esc(v("dmg2"))}` : ""}</small>`);
    const na = $$("#abilityRows > *", f).length;
    set("abil", `Dodatkowe zdolności${na ? ` <small class="muted">(${na})</small>` : ""}`);
    const nar = $$(".a-arena [name=ae_id]", f).filter(x => x.value).length;
    set("arena", `Arena <small class="muted">(wersja testowa, tylko dla adminów${nar ? `, ${nar} ${nar === 1 ? "efekt" : "efekty"}` : ""})</small>`);
  }

  function tryCloseCardForm() {
    if (cardDirty() && !confirm("Masz niezapisane zmiany w karcie. Zamknąć bez zapisywania?")) return;
    closeCardForm();
  }

  // błędy przy polach (nazwa, skrzynka) + komunikat przy pasku; zwraca pierwsze błędne pole
  function validateCardForm() {
    const f = $("#cardForm"), fd = new FormData(f), errs = [];
    if (!String(fd.get("name") || "").trim()) errs.push(["name", "Podaj imię i nazwisko / nazwę karty", $("[name=name]", f)]);
    if (fd.get("rarity") !== "special" && !fd.getAll("crates").length) errs.push(["crates", "Zaznacz co najmniej jedną skrzynkę", $(".a-crate-checks", f)]);
    $$("[data-err]", f).forEach(el => { const e = errs.find(x => x[0] === el.dataset.err); el.hidden = !e; el.textContent = e ? e[1] : ""; });
    $$(".a-invalid", f).forEach(el => el.classList.remove("a-invalid"));
    errs.forEach(e => { e[2].classList.add("a-invalid"); e[2].closest("details")?.setAttribute("open", ""); });
    const bar = $("#cardBarMsg");
    bar.hidden = !errs.length;
    bar.textContent = errs.length ? (errs.length > 1 ? `Popraw ${errs.length} pola w formularzu` : errs[0][1]) : "";
    return errs.length ? errs[0][2] : null;
  }

  // okno kadrowania po wybraniu pliku / wpisaniu linku; kadr (ułamki oryginału) idzie do serwera w polu crop<suffix>
  async function askCrop(suffix, src, keepOnCancel = false) {
    const res = await openCropper(src);
    const crop = $(`#cardForm [name="crop${suffix}"]`);
    if (!res) {
      if (keepOnCancel) return;
      crop.value = ""; $(`#cardForm [name="image${suffix}"]`).value = ""; $(`#cardForm [name="image_url${suffix}"]`).value = "";
      return;
    }
    crop.value = res.crop ? JSON.stringify(res.crop) : "";
    const again = $(`#cardForm [data-recrop="${suffix}"]`); if (again) again.hidden = false;
    const prev = $(`#cardForm [data-prev][name="image${suffix}"]`)?.dataset.prev;
    if (prev && !src.startsWith("blob:")) { const img = $("#" + prev); img.src = src; img.hidden = false; }
  }

  // napisy wariantów z polem "texts" (np. dane na Wizytówce) tylko dla tej karty - pole karty vx.<wariant>; puste = domyślne z /variants
  const textVariants = () => Object.entries(A.cat.variants).filter(([, x]) => x.texts && Object.keys(x.texts).length && !x.combo);
  function variantTextsHTML(c) {
    const list = textVariants();
    if (!list.length || c.rarity === "special") return "";
    return list.map(([v, x]) => `<details class="a-fold a-vtexts">
      <summary>Napisy wariantu ${esc(x.name)} <small class="muted">(tylko ta karta; puste pole = domyślne, ustawiasz je na <a href="/variants" target="_blank">/variants</a>)</small></summary>
      <div class="a-grid">${Object.entries(x.texts).map(([k, f]) => `<label>${esc(f.label)}<input type="text" data-vxt="${v}.${k}" maxlength="${f.max || 60}"
        value="${esc(c.vx?.[v]?.[k] || "")}" placeholder="${esc(f.default || "")}"></label>`).join("")}</div>
    </details>`).join("");
  }

  // ---------------------------------------------------------------- Tabloid: kółko, strzałka i napis na zdjęciu tej karty
  // Pole karty vx.tabloid (catalog::clean_vx): środek x, y w % zdjęcia, skala s, obrót r, napis label. Elementy przeciąga się
  // myszą na podglądzie, suwaki zmieniają skalę i obrót. Ten sam rysunek co w grze (tabloidMarks w cardHtml.ts).
  const TB_PARTS = [["circle", "Kółko"], ["arrow", "Strzałka"], ["text", "Napis"]];
  function tabloidEditorHTML(c) {
    if (!A.cat.variants.tabloid || c.rarity === "special") return "";
    return `<details class="a-fold a-tabloid">
      <summary>Wariant Tabloid <small class="muted">(żółte kółko, strzałka i napis na zdjęciu tej karty; przeciągnij element myszą)</small></summary>
      <div class="a-tb-row">
        <div class="a-tb-photo"><img alt="" id="tbPhoto"><div class="a-tb-marks"></div></div>
        <div class="a-tb-ctl">
          <label class="wide">Napis <small class="muted">(pusty: „${esc(TABLOID_LABEL)}”)</small><input type="text" data-tb="label" maxlength="30" placeholder="${esc(TABLOID_LABEL)}"></label>
          ${TB_PARTS.map(([k, name]) => `<div class="a-tb-part"><b>${name}</b>
            <label>Skala <input type="range" min="0.2" max="4" step="0.05" data-tb="${k}.s"><output data-tbo="${k}.s"></output></label>
            <label>Obrót <input type="range" min="-180" max="180" step="1" data-tb="${k}.r"><output data-tbo="${k}.r"></output></label></div>`).join("")}
          <button class="btn tiny" type="button" data-act="tb-reset">Przywróć domyślne położenie</button>
          <p class="muted small">Bez zmian karta używa położenia domyślnego. Zdjęcie: własne zdjęcie wariantu Tabloid (wyżej), a gdy go nie ma - zwykłe.</p>
        </div>
      </div>
    </details>`;
  }
  function tabloidBind(c) {
    const box = $("#cardForm .a-tabloid");
    if (!box) return;
    const fresh = () => JSON.parse(JSON.stringify(TABLOID_DEF));
    const saved = c.vx?.tabloid;
    A.tb = { ...fresh(), ...(saved || {}), label: saved?.label || "" };
    A.tbTouched = !!saved;
    const photo = $("#tbPhoto", box);
    photo.src = c.id ? ((c.variantPhotos || {}).tabloid != null ? `/img/${encodeURIComponent(c.id)}/tabloid?admin=1&v=${c.variantPhotos.tabloid}` : imgSrc(c, false, true)) : "";
    const marks = $(".a-tb-marks", box);
    // podgląd i podpisy suwaków; inputs = także wartości pól (na starcie i po przywróceniu domyślnych)
    const draw = (inputs = false) => {
      marks.innerHTML = tabloidMarks(A.tb);
      if (inputs) $("[data-tb=label]", box).value = A.tb.label || "";
      for (const [k] of TB_PARTS) for (const f of ["s", "r"]) {
        if (inputs) $(`[data-tb="${k}.${f}"]`, box).value = A.tb[k][f];
        $(`[data-tbo="${k}.${f}"]`, box).textContent = f === "s" ? `×${(+A.tb[k][f]).toFixed(2)}` : `${A.tb[k][f]}°`;
      }
    };
    draw(true);
    box.addEventListener("input", e => {
      const key = e.target.dataset.tb; if (!key) return;
      A.tbTouched = true;
      if (key === "label") A.tb.label = e.target.value;
      else { const [k, f] = key.split("."); A.tb[k][f] = +e.target.value; }
      draw();
    });
    box.addEventListener("click", e => {
      if (e.target.closest("[data-act=tb-reset]")) { A.tb = { ...fresh(), label: A.tb.label }; A.tbTouched = true; draw(true); }
    });
    // przeciąganie: środek elementu idzie za kursorem (w % zdjęcia)
    marks.addEventListener("pointerdown", e => {
      const el = e.target.closest("[data-k]"); if (!el) return;
      e.preventDefault();
      const k = el.dataset.k, r = marks.getBoundingClientRect();
      const o = A.tb[k], startX = e.clientX, startY = e.clientY, x0 = o.x, y0 = o.y;
      const move = ev => {
        o.x = Math.round(Math.max(-10, Math.min(110, x0 + (ev.clientX - startX) / r.width * 100)) * 10) / 10;
        o.y = Math.round(Math.max(-10, Math.min(110, y0 + (ev.clientY - startY) / r.height * 100)) * 10) / 10;
        el.style.left = `${o.x}%`; el.style.top = `${o.y}%`;
        A.tbTouched = true;
      };
      const up = () => { removeEventListener("pointermove", move); removeEventListener("pointerup", up); };
      addEventListener("pointermove", move); addEventListener("pointerup", up);
    });
  }
  // wartość pola vx_json przy zapisie: inne warianty zostają, Tabloid tylko gdy admin coś zmienił (albo już było zapisane)
  // + napisy wariantów (Wizytówka...) z pól data-vxt; bez edytora Tabloidu (karta specjalna) zostaje zapisany
  function vxCollect() {
    const id = $("#cardForm [name=id]").value, c = A.cat.cards.find(x => x.id === id) || {};
    const vx = { ...(c.vx || {}) };
    if ($("#cardForm .a-tabloid")) { if (A.tbTouched) vx.tabloid = A.tb; else delete vx.tabloid; }
    for (const [v, x] of textVariants()) {
      if (!$(`#cardForm [data-vxt^="${v}."]`)) continue;
      const texts = Object.fromEntries(Object.keys(x.texts).map(k => [k, ($(`#cardForm [data-vxt="${v}.${k}"]`)?.value || "").trim()]).filter(([, t]) => t));
      if (Object.keys(texts).length) vx[v] = texts; else delete vx[v];
    }
    return JSON.stringify(vx);
  }
  
  // karta specjalna (rzadkość Specjalna): skąd ją zdobyć, jej jedyny wariant i wygląd (makiety: /mockups)
  function specialFieldsHTML(c) {
    const variant = c.fixedVariant || "joker";
    return `<fieldset class="wide a-special" ${c.rarity === "special" ? "" : "hidden"}>
      <legend>Karta specjalna <small class="muted">(nie wypada ze skrzynek, nie da się jej sprzedać grze, postawić ani zużyć w kuźni)</small></legend>
      <div class="a-grid">
        <label class="wide">Skąd gracze ją dostają<select name="source">${Object.entries(A.cat.specialSources).map(([k, v]) =>
          `<option value="${k}"${k === (c.source || "casino") ? " selected" : ""}>${esc(v)}</option>`).join("")}</select></label>
        <label>Jedyny wariant karty<select name="fixed_variant">${A.cat.specialVariants.map(v =>
          `<option value="${v}"${v === variant ? " selected" : ""}>${esc(A.cat.variants[v].name)}</option>`).join("")}</select></label>
        <label class="a-style" ${(A.cat.variants[variant]?.styles || []).length > 1 ? "" : "hidden"}>Wygląd<select name="style">${styleOpts(variant, c.style)}</select></label>
        <div class="wide">${c.id ? '<button class="btn" type="button" data-act="preview-special" title="W nowej karcie, tak jak w skrzynce - z wybranym wariantem i wyglądem, nawet niezapisanym">Podgląd karty</button>'
          : '<span class="muted small">Podgląd po dodaniu karty</span>'}
          <button class="btn" type="button" data-act="ufo-test" ${c.source === "ufo" ? "" : "hidden"} title="Przy następnym wejściu do ekwipunku w grze zobaczysz kartę ze źródłem UFO">Test: pokaż mi ją w ekwipunku</button></div>
      </div>
      ${cardTextsHTML(c)}
      <p class="muted small">Wszystkie wyglądy zobaczysz na stronie <a href="/mockups" target="_blank">makiety</a> (tylko dla adminów). Karta trafi do skrzynki „Karty specjalne”.
        Kartę z linku rozdajesz w sekcji Linki do kart specjalnych.</p>
    </fieldset>`;
  }
  // własne napisy na karcie specjalnej (pole "texts") - niezależne od statystyk; puste = zwykły tekst
  function cardTextsHTML(c) {
    const t = c.texts || {}, slots = Object.entries(A.cat.cardTextSlots);
    const group = (title, keys) => `<div class="a-texts-group"><span class="muted small">${title}</span><div class="a-grid">${keys.map(k =>
      `<label>${esc(A.cat.cardTextSlots[k])}<input type="text" name="t_${k}" value="${esc(t[k] || "")}" maxlength="60" placeholder="zwykły"></label>`).join("")}</div></div>`;
    const atk = slots.filter(([k]) => k.startsWith("atk")).map(([k]) => k);
    const rest = slots.filter(([k]) => !k.startsWith("atk")).map(([k]) => k);
    return `<details class="wide a-texts">
      <summary>Teksty na karcie <small class="muted">(każdy napis osobno, niezależnie od statystyk, puste pole = zwykły tekst)</small></summary>
      ${group("Napisy", rest)}${group("Zdolności (po kolei, tak jak na karcie)", atk)}
      <p class="muted small">Np. „Cena” zmienia tylko napis, prawdziwa wartość karty zostaje taka, jak wynika z rzadkości. Napisy ozdobne pojawiają się w niektórych wyglądach.</p>
    </details>`;
  }
  function styleOpts(variant, sel) {
    return (A.cat.variants[variant]?.styles || ["—"]).map((name, i) =>
      `<option value="${i + 1}"${i + 1 === (+sel || 1) ? " selected" : ""}>${i + 1}. ${esc(name)}</option>`).join("");
  }
  
  function kindOpts(sel) {
    return Object.entries(A.cat.abilityKinds).map(([k, v]) =>
      `<option value="${k}"${k === (sel || "off") ? " selected" : ""}>${v.icon} ${esc(v.name)}</option>`).join("");
  }
  
  function abilityRowHTML(a = {}) {
    return `<div class="a-grid a-ability">
      <label>Nazwa<input type="text" name="ab_name" value="${esc(a.name || "")}" maxlength="40" required></label>
      <label>Wartość<input type="number" name="ab_value" value="${a.value ?? 30}" min="0" max="9999"></label>
      <label>Rodzaj<select name="ab_kind">${kindOpts(a.kind)}</select></label>
      <button class="btn tiny danger" type="button" data-act="del-ability" title="Usuń zdolność">✕</button>
    </div>`;
  }
  
  // ================================================================ ARENA - ustawienia zdolności w walce
  // 4 stałe miejsca: 0 = zdolność 1, 1 = zdolność 2, 2-3 = dodatkowe zdolności (puste miejsca są pomijane w walce)
  const ARENA_SLOT_NAMES = ["Zdolność 1", "Zdolność 2", "Dodatkowa 1", "Dodatkowa 2"];
  
  function arenaSlotName(i) {
    const form = $("#cardForm");
    const name = i === 0 ? form?.querySelector("[name=attack]")?.value
      : i === 1 ? form?.querySelector("[name=attack2]")?.value
      : form?.querySelectorAll("#abilityRows [name=ab_name]")[i - 2]?.value;
    return name ? `${ARENA_SLOT_NAMES[i]}: „${esc(name)}”` : `${ARENA_SLOT_NAMES[i]} <span class="muted">(brak zdolności)</span>`;
  }
  
  function arenaEffectRowHTML(e = {}) {
    const A_ = A.cat.arena;
    return `<div class="a-arena-effect">
      <select name="ae_id">${Object.entries(A_.effects).map(([k, v]) =>
        `<option value="${k}"${k === e.id ? " selected" : ""} title="${esc(v.desc)}">${v.icon} ${esc(v.name)}${v.unique ? " ★ unikalny" : ""}</option>`).join("")}</select>
      <label>Siła<input type="number" name="ae_value" value="${e.value ?? 20}" min="0" max="9999"></label>
      <label>Tury<input type="number" name="ae_turns" value="${e.turns ?? 2}" min="1" max="9"></label>
      <select name="ae_target">${Object.entries(A_.effectTargets).map(([k, v]) => `<option value="${k}"${k === (e.target || "target") ? " selected" : ""}>${esc(v)}</option>`).join("")}</select>
      <button class="btn tiny danger" type="button" data-act="del-arena-effect" title="Usuń efekt">✕</button>
    </div>`;
  }
  
  function arenaSlotHTML(i, cfg = {}) {
    const A_ = A.cat.arena;
    cfg = cfg || {};
    return `<div class="a-arena-slot" data-slot="${i}">
      <div class="a-arena-name">${arenaSlotName(i)}</div>
      <div class="a-grid">
        <label>Animacja<select name="ar_visual">${Object.entries(A_.visuals).map(([k, v]) => `<option value="${k}"${k === (cfg.visual || "hit") ? " selected" : ""}>${v.icon} ${esc(v.name)}</option>`).join("")}</select></label>
        <label>Koszt (monety)<select name="ar_cost"><option value="auto">auto (z wartości)</option>${[0, 1, 2, 3, 4, 5].map(n => `<option value="${n}"${cfg.cost === n ? " selected" : ""}>${n === 0 ? "za darmo" : "" + n}</option>`).join("")}</select></label>
        <label>Cel<select name="ar_target"><option value="">auto (wróg / ta karta)</option>${Object.entries(A_.targets).map(([k, v]) => `<option value="${k}"${k === cfg.target ? " selected" : ""}>${esc(v)}</option>`).join("")}</select></label>
      </div>
      <div class="a-arena-effects">${(cfg.effects || []).map(arenaEffectRowHTML).join("")}</div>
      <button class="btn tiny" type="button" data-act="add-arena-effect">Efekt</button>
    </div>`;
  }
  
  // nazwy zdolności w nagłówkach + pole "Siła" tylko tam, gdzie efekt jej używa (z opisem, co znaczy liczba)
  function arenaRefresh() {
    $$("#cardForm .a-arena-slot").forEach(s => { s.querySelector(".a-arena-name").innerHTML = arenaSlotName(+s.dataset.slot); });
    $$("#cardForm .a-arena-effect").forEach(r => {
      const ef = A.cat.arena.effects[r.querySelector("[name=ae_id]").value] || {};
      const v = r.querySelector("[name=ae_value]"), t = r.querySelector("[name=ae_turns]");
      v.disabled = !ef.value; v.title = ef.value || "ten efekt nie używa siły";
      v.closest("label").firstChild.textContent = ef.value ? `Siła (${ef.value})` : "Siła —";
      t.disabled = !ef.turns; t.title = ef.turns ? "liczba tur" : "działa od razu";
    });
  }
  
  function arenaCollect() {
    return [...document.querySelectorAll("#cardForm .a-arena-slot")].map(s => ({
      visual: s.querySelector("[name=ar_visual]").value,
      cost: s.querySelector("[name=ar_cost]").value === "auto" ? null : +s.querySelector("[name=ar_cost]").value,
      target: s.querySelector("[name=ar_target]").value || null,
      effects: [...s.querySelectorAll(".a-arena-effect")].map(r => ({
        id: r.querySelector("[name=ae_id]").value, value: +r.querySelector("[name=ae_value]").value,
        turns: +r.querySelector("[name=ae_turns]").value, target: r.querySelector("[name=ae_target]").value })),
    }));
  }
  
  function closeCardForm() { $("#cardModal").hidden = true; }
  
  // ================================================================ GRACZE
  
  async function loadUsers() {
    const [{ users, me, chestKinds, restrictedCrates }, role] = await Promise.all([api("/api/admin/users"), api("/api/admin/role")]);
    const can = p => role.perms.includes(p);   // przyciski tylko dla tego, na co pozwala ranga (serwer i tak sprawdza)
    A.users = users; A.chestKinds = chestKinds; A.restrictedCrates = restrictedCrates;
    const chestTxt = u => Object.entries(u.chests || {}).map(([k, n]) => {
      const ck = chestKinds.find(c => c.kind === k);
      return `${ck ? ck.name : "skrzynka"} ×${n}`;
    }).join(" ") || '<span class="muted">—</span>';
    $("#userList").innerHTML = `
      <div class="a-user head"><span>Gracz</span><span>Saldo</span><span>Kolekcja</span><span>Karty</span><span>Skrzynki</span><span></span></div>
      ${users.map(u => `
      <div class="a-user${u.banned ? " banned" : ""}" data-uid="${u.id}" data-name="${esc(u.username)}">
        <span>${avHTML(u)} <b>${esc(u.username)}</b> ${u.isAdmin ? "" : ""}${u.id === me ? ' <small class="muted">(ty)</small>' : ""}
          ${u.banned ? `<br><small class="ban-tag">zablokowany${u.banReason ? ": " + esc(u.banReason) : ""}</small>` : ""}
          ${u.rankingHidden ? '<br><small class="muted">ukryty w rankingu</small>' : ""}
          ${u.moneyGenerated ? '<br><small class="money-tag" title="Dostał pieniądze lub skrzynki od admina">pieniądze od admina, poza rankingiem</small>' : ""}
          ${u.access.length ? `<br><small class="muted">${u.access.map(k => esc(A.restrictedCrates.find(c => c.id === k)?.name || k)).join(", ")}</small>` : ""}</span>
        <span>${fmt(u.balance)}</span>
        <span>${fmt(u.value)}</span>
        <span>${u.unique} / ${u.total}</span>
        <span class="a-chests">${chestTxt(u)}</span>
        <span class="a-user-actions">
          ${can("users") ? '<button class="btn tiny" data-uact="cards">Karty</button>' : ""}
          ${can("economy") ? '<button class="btn tiny" data-uact="chests">Skrzynki</button><button class="btn tiny" data-uact="giveCard" title="Daj karty w wybranym wariancie i z wersją (Powered Up / Lucky)">Daj kartę</button>' : ""}
          ${can("users") ? '<button class="btn tiny" data-uact="access">Dostęp</button>' : ""}
          ${can("economy") ? '<button class="btn tiny" data-uact="money">Pieniądze</button><button class="btn tiny" data-uact="euro" title="Dodaj albo odejmij euro (waluta na kosmetyki; nie wyklucza z rankingu)">Euro</button>' : ""}
          ${can("accounts") ? `<button class="btn tiny" data-uact="resetLink" title="Wyślij mail z linkiem do ustawienia nowego hasła">Reset hasła</button>
          <button class="btn tiny" data-uact="setEmail" title="Zmień adres email gracza (albo dopisz, gdy go nie ma)">Zmień email</button>` : ""}
          ${can("users") ? `<button class="btn tiny" data-uact="ranking">${u.rankingHidden ? "Pokaż w rankingu" : "Ukryj w rankingu"}</button>` : ""}
          ${u.id !== me ? `${role.owner ? `<button class="btn tiny" data-uact="admin">${u.isAdmin ? "Odbierz admina" : "Daj admina"}</button>` : ""}
          ${can("users") ? `<button class="btn tiny ${u.banned ? "" : "danger"}" data-uact="ban">${u.banned ? "Odblokuj" : "Zablokuj"}</button>` : ""}
          ${can("accounts") ? '<button class="btn tiny danger" data-uact="delete">Usuń</button>' : ""}` : ""}
        </span>
      </div>`).join("")}`;
    loadLog();
  }
  
  // ================================================================ LINKI DO KART SPECJALNYCH
  // Gracz, który otworzy link, dostaje kartę specjalną (każdy gracz raz na link). Adres: <adres gry>/link/<kod>.
  
  // schowek działa tylko przez https albo localhost - w sieci lokalnej (http) pokazujemy link do skopiowania ręcznie
  async function copyText(text, msg) {
    try { await navigator.clipboard.writeText(text); toast(msg); }
    catch (_) { prompt("Skopiuj link:", text); }
  }
  
  async function loadLinks() {
    try { A.links = await api("/api/admin/links"); } catch (e) { return toast(e.message, true); }
    const { cards, links } = A.links;
    $("#linkForm").innerHTML = cards.length ? `
      <label>Karta<select name="person">${cards.map(c => `<option value="${esc(c.id)}">${esc(c.name)} · ${esc(A.cat?.variants?.[c.variant]?.name || c.variant)}</option>`).join("")}</select></label>
      <label>Notatka <small class="muted">(np. dla kogo)</small><input type="text" name="note" maxlength="80" placeholder="np. turniej 20.10"></label>
      <label>Limit graczy <small class="muted">(0 = bez limitu)</small><input type="number" name="maxUses" value="0" min="0" max="100000"></label>
      <button class="btn primary" type="submit">Utwórz link</button>`
      : `<p class="muted small">Najpierw dodaj kartę specjalną ze źródłem „Link od admina” (skrzynka „Karty specjalne” → + Nowa karta).</p>`;
    const when = t => new Date(t * 1000).toLocaleString("pl-PL", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
    $("#linkList").innerHTML = links.map(l => `<div class="a-link${l.active ? "" : " off"}" data-link="${l.id}">
        <div class="a-link-main"><b>${esc(l.name)}</b>${l.note ? ` <span class="muted">· ${esc(l.note)}</span>` : ""}
          <code class="a-link-url">${esc(location.origin + l.path)}</code>
          <small class="muted">utworzył ${esc(l.createdBy || "?")} · ${when(l.created)} · odebrało: <b>${l.uses}</b>${l.maxUses ? ` / ${l.maxUses}` : ""}
            ${l.claimedBy.length ? ` (${l.claimedBy.slice(0, 12).map(esc).join(", ")}${l.claimedBy.length > 12 ? "…" : ""})` : ""}</small></div>
        <span class="a-link-actions">
          <button class="btn tiny" data-lact="copy">Kopiuj</button>
          <button class="btn tiny ${l.active ? "danger" : ""}" data-lact="toggle">${l.active ? "Wyłącz" : "Włącz"}</button>
        </span>
      </div>`).join("") || '<div class="muted small">Brak linków.</div>';
  }
  
  // ================================================================ WIADOMOŚCI DO GRACZY
  // Wiadomość pokazuje się raz każdemu graczowi, który wejdzie do gry między "Od" a "Do" (czas z zegara przeglądarki admina).
  
  const msgWhen = t => new Date(t * 1000).toLocaleString("pl-PL", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  // wartość pola datetime-local (czas lokalny) dla znacznika czasu w ms
  function localInput(ms) { const d = new Date(ms); d.setMinutes(d.getMinutes() - d.getTimezoneOffset(), 0, 0); return d.toISOString().slice(0, 16); }
  
  async function loadMessages() {
    try { A.messages = (await api("/api/admin/messages")).messages; } catch (e) { return toast(e.message, true); }
    const now = Date.now() / 1000;
    $("#msgList").innerHTML = A.messages.map(m => {
      const state = now < m.start ? ["later", "zaplanowana"] : now < m.end ? ["now", "wyświetla się teraz"] : ["past", "zakończona"];
      return `<div class="a-link${state[0] === "past" ? " off" : ""}" data-msg="${m.id}">
        <img class="a-msg-img" src="${esc(m.image || "/static/img/notice-default.webp")}" alt="" title="${m.image ? "Własne zdjęcie" : "Domyślny obrazek"}">
        <div class="a-link-main"><b>${esc(m.title)}</b>
          <span class="a-msg-body">${esc(m.body)}</span>
          <small class="muted"><span class="a-msg-state ${state[0]}">${state[1]}</span> · ${msgWhen(m.start)} – ${msgWhen(m.end)} ·
            dodał ${esc(m.admin || "?")} · zobaczyło: <b>${m.seen}</b></small></div>
        <span class="a-link-actions"><label class="btn tiny">${m.image ? "Zmień zdjęcie" : "Dodaj zdjęcie"}<input type="file" accept="image/png,image/jpeg,image/webp,image/gif" data-mimg hidden></label>
          ${m.image ? '<button class="btn tiny" data-mact="noimg">Usuń zdjęcie</button>' : ""}<button class="btn tiny danger" data-mact="delete">Usuń</button></span>
      </div>`;
    }).join("") || '<div class="muted small">Brak wiadomości.</div>';
  }
  
  // ================================================================ WYŚCIGI KONNE: nazwy i mnożniki koni
  
  async function loadHorses() {
    let d;
    try { d = await api("/api/admin/horses"); } catch (e) { return toast(e.message, true); }
    A.horses = d;
    $("#horseRows").innerHTML = d.horses.map((h, i) => {
      const def = d.defaults[i];
      return `<div class="a-horse" data-horse="${h.id}">
        <i class="a-horse-dot" style="background:${esc(h.color)}">${h.id + 1}</i>
        <input type="text" name="name" maxlength="${d.nameMax}" value="${esc(h.name)}" placeholder="${esc(def.name)}" title="Nazwa konia">
        <label>×<input type="number" name="pays" min="0.5" max="1000" step="0.5" value="${h.pays}" title="Mnożnik wygranej"></label>
        <button class="btn tiny" type="button" data-hreset title="Przywróć domyślne">↺ ${esc(def.name)} ×${def.pays}</button>
      </div>`;
    }).join("");
  }
  
  // ================================================================ SKINY FIGUR (szachy)
  
  async function loadSkins() {
    let d;
    try { d = await api("/api/admin/chess-skins"); } catch (e) { return toast(e.message, true); }
    A.skins = d;
    const rarity = v => d.rarities.map(r => `<option value="${r.id}"${r.id === v ? " selected" : ""}>${esc(r.name)} · ${fmt(r.value)}</option>`).join("");
    $("#skinRows").innerHTML = d.skins.map(s => `<div class="a-skin${s.enabled ? "" : " off"}" data-skinrow="${s.id}">
      ${skPreview(s.id, s.pieces[0])}
      <div class="a-skin-main">
        <div class="a-skin-line">
          <input type="text" name="name" maxlength="${d.nameMax}" value="${esc(s.name)}" placeholder="${esc(s.default.name)}" title="Nazwa skina">
          <select name="rarity" title="Rzadkość">${rarity(s.rarity)}</select>
          <label class="chk"><input type="checkbox" name="enabled"${s.enabled ? " checked" : ""}> Włączony</label>
        </div>
        <input type="text" name="desc" maxlength="${d.descMax}" value="${esc(s.desc)}" placeholder="${esc(s.default.desc)}" title="Opis skina">
        <small class="muted">${s.pieces.map(p => SK_PIECES[p]).join(", ")} · ${s.copies} szt. · graczy: ${s.players} · założony: ${s.worn}</small>
      </div>
      <button class="btn tiny" type="button" data-skreset title="Przywróć nazwę, rzadkość i opis z gry">↺</button>
    </div>`).join("");
  }
  
  // ================================================================ CODZIENNE QUESTY
  
  async function loadQuests() {
    let d;
    try { d = await api("/api/admin/quests"); } catch (e) { return toast(e.message, true); }
    $("#questOn").checked = d.enabled;
    $("#questReroll").hidden = !d.enabled;
    $("#questReroll").disabled = d.done;
    $("#questDailyLimit").value = d.dailyLimit;
    const next = d.nextAt ? `${d.done ? "Quest wypełniony, następny" : "Następny quest"} ${msgWhen(d.nextAt)}. ` : "";
    $("#questInfo").innerHTML = next + `Można teraz wylosować ${d.cards} kart, ${d.variants} rzadkich wariantów.` + (d.history.length ? `<ul>${d.history.map(q =>
      `<li><b>${q.startsAt ? msgWhen(q.startsAt) : esc(q.day)}</b>: ${esc(q.target)} · ${q.winner ? `${esc(q.winner)} (+${q.money} gr${q.wonAt ? `, wykonał(a) ${msgWhen(q.wonAt)}` : ""})` : "nikt"}</li>`).join("")}</ul>` : "");
  }
  
  // ================================================================ SKARBONKA (routes/piggy.rs)

  async function loadPiggy() {
    let d;
    try { d = await api("/api/admin/quests/piggy"); } catch (e) { return toast(e.message, true); }
    const st = d.settings, f = $("#piggyForm");
    $("#piggyOn").checked = !!st.enabled;
    f.elements.base.value = st.base; f.elements.hits.value = st.hits; f.elements.breakers.value = st.breakers; f.elements.playerPct.value = st.playerPct;
    const kind = $("#piggyKind"), rar = $("#piggyRarity");
    if (kind.options.length <= 1) kind.insertAdjacentHTML("beforeend", d.kinds.map(k => `<option value="${esc(k.kind)}">${esc(k.title)}</option>`).join(""));
    if (rar.options.length <= 1) rar.insertAdjacentHTML("beforeend", d.rarities.map(r => `<option value="${esc(r)}">${esc(A.cat?.rarities?.[r]?.name || r)}</option>`).join(""));
    const t = d.today, kindName = k => d.kinds.find(x => x.kind === k)?.title || k;
    const nm = k => d.kinds.find(x => x.kind === k)?.title || k;
    const rn = r => A.cat?.rarities?.[r]?.name || r;
    $("#piggyPct").innerHTML = `<div><b>Mnożniki zadań (%)</b> ${d.kinds.map(k => `<label style="margin-right:12px">${esc(nm(k.kind))} <input type="number" min="1" max="100000" data-kpct="${esc(k.kind)}" value="${d.kindPct[k.kind]}" style="width:6em"></label>`).join("")}</div>`
      + `<div><b>Mnożniki rzadkości nagrody (%)</b> ${d.rarities.map(r => `<label style="margin-right:12px">${esc(rn(r))} <input type="number" min="1" max="100000" data-rpct="${esc(r)}" value="${d.rarityPct[r]}" style="width:6em"></label>`).join("")}</div>`;
    $("#piggyInfo").innerHTML = !t ? (st.enabled ? "Dzisiejsza skarbonka powstanie przy pierwszym wejściu gracza." : "Skarbonka jest wyłączona.")
      : `Dziś: <b>${esc(kindName(t.kind))}</b>, nagroda ${esc(A.cat?.rarities?.[t.rarity]?.name || t.rarity)} · ${(t.total / 100).toFixed(2)} z ${(t.target / 100).toFixed(2)} zł`
        + (t.brokenAt ? " · rozbita" : t.filledAt ? ` · pełna, uderzeń ${t.hits} / ${t.needHits}` : "");
    $("#piggyTargets").innerHTML = `Cele przy obecnej podstawie (zł): <ul>${d.targets.map(k => `<li>${esc(k.title)}: ${k.targets.map(x => `${esc(A.cat?.rarities?.[x.rarity]?.name || x.rarity)} ${(x.target / 100).toFixed(0)}`).join(" · ")}</li>`).join("")}</ul>`;
  }

  async function savePiggy(body, msg) {
    try {
      await api("/api/admin/quests/piggy", { method: "POST", json: body });
      toast(msg);
      loadPiggy(); loadLog();
    } catch (err) { toast(err.message, true); loadPiggy(); }
  }

  // ================================================================ QUEST CTF

  async function loadCtf() {
    let d;
    try { d = await api("/api/admin/ctf"); } catch (e) { return toast(e.message, true); }
    $("#ctfOn").checked = d.enabled;
    const pick = $("#ctfPick");
    if (pick.options.length <= 1) pick.insertAdjacentHTML("beforeend", d.challenges.map(c =>
      `<option value="${esc(c.id)}">${esc(c.title)} (${esc(c.category)}, poziom ${c.level})</option>`).join(""));
    $("#ctfReroll").disabled = !d.enabled || !!d.current?.done;
    pick.disabled = !d.enabled;
    const cur = d.current;
    $("#ctfInfo").innerHTML = !cur ? (d.enabled ? "Brak zadania (nie ma kart do nagrody)." : "Quest CTF jest wyłączony.")
      : `Teraz: <b>${esc(cur.title)}</b>${cur.url ? ` · <a href="${esc(cur.url)}" target="_blank" rel="noopener">strona zadania</a>` : ""} · prób: ${cur.attempts} · `
        + `${cur.done ? "wypełniony, następny" : "następny"} ${msgWhen(cur.nextAt)}.`;
    $("#ctfFlag").textContent = cur?.flag || "";
    $("#ctfFlagShow").hidden = !cur;
    $("#ctfHistory").innerHTML = d.history.length ? `<ul>${d.history.map(q =>
      `<li><b>${msgWhen(q.startsAt)}</b>: ${esc(q.title)} · nagroda ${esc(q.person || "?")} · prób ${q.attempts} · ${q.winner ? `${esc(q.winner)} (+${q.money} gr${q.wonAt ? `, ${msgWhen(q.wonAt)}` : ""})` : "nikt"}</li>`).join("")}</ul>` : "";
  }

  async function saveCtf(body, msg) {
    try {
      await api("/api/admin/ctf", { method: "POST", json: body });
      toast(msg);
      loadCtf(); loadLog();
    } catch (err) { toast(err.message, true); loadCtf(); }
  }

  async function saveQuests(body, msg) {
    try {
      await api("/api/admin/quests", { method: "POST", json: body });
      toast(msg);
      loadQuests(); loadLog();
    } catch (err) { toast(err.message, true); loadQuests(); }
  }
  
  function resetMessageForm() {
    const f = $("#msgForm"), start = Date.now();
    f.reset();
    f.elements.start.value = localInput(start);
    f.elements.end.value = localInput(start + 3 * 3600 * 1000);   // domyślnie przez 3 godziny od teraz
  }
  
  // ================================================================ EASTER EGG W BĘBNIE
  
  function renderEgg() {
    if (!A.cat) return;
    const e = A.cat.easterEgg, img = $("#eggPreview");
    $("#eggChance").textContent = `${+(A.cat.eggChance * 100).toFixed(3)}%`;
    img.hidden = !e; if (e) img.src = e.url;
    $("#eggRemove").hidden = !e;
  }
  
  async function saveEgg(form) {
    try {
      const r = await api("/api/admin/egg", { method: "POST", form });
      A.cat.easterEgg = r.easterEgg;
      $("#eggForm").reset();
      renderEgg();
      toast(r.easterEgg ? "Obrazek zapisany" : "Obrazek usunięty");
    } catch (err) { toast(err.message, true); }
  }
  
  // ================================================================ DZIENNIK ADMINÓW
  
  const LOG_ACTIONS = {
    money: "Pieniądze", chests: "Skrzynki", give_card: "Karty dla gracza", cards_delete: "Usunięte karty", access: "Dostęp do skrzynek",
    ban: "Blokada", unban: "Odblokowanie", message_image: "Zdjęcie wiadomości", message_image_delete: "Usunięcie zdjęcia wiadomości", admin_grant: "Dał admina", admin_revoke: "Odebrał admina", role_save: "Zapisał rangę", radio_album_save: "Zapis albumu radia", radio_album_delete: "Usunięcie albumu radia", radio_track_add: "Dodanie utworu radia", radio_track_save: "Zapis utworu radia", radio_track_delete: "Usunięcie utworu radia", radio_order: "Kolejność w radiu", theme_save: "Ustawienia motywu", role_delete: "Usunął rangę", role_assign: "Nadał rangę",
    password: "Zmiana hasła (stara akcja)", password_link: "Link do resetu hasła", email_change: "Zmiana emaila gracza", email_template_save: "Zapis szablonu maila", email_template_reset: "Przywrócenie szablonu maila",user_delete: "Usunięte konto", ranking_hide: "Ukrył w rankingu", ranking_show: "Pokazał w rankingu",
    crate_save: "Zapis skrzynki", crate_delete: "Usunięcie skrzynki", crate_restore: "Przywrócenie skrzynki",
    card_save: "Zapis karty", card_delete: "Usunięcie karty", card_restore: "Przywrócenie karty",
    link_create: "Nowy link do karty", link_on: "Włączył link", link_off: "Wyłączył link",
    message_add: "Nowa wiadomość do graczy", message_delete: "Usunięcie wiadomości",
    stickers_save: "Naklejki wariantu", stickers_card: "Naklejki jednej karty",
    egg_save: "Easter egg w bębnie", egg_delete: "Usunięcie easter egga",
    achievement: "Osiągnięcie (zapis)", achievement_delete: "Usunięcie osiągnięcia",
    variant_save: "Ustawienia wariantu", variant_crate: "Wariant w skrzynce", variant_event: "Wydarzenie wariantu", variant_event_stop: "Koniec wydarzenia wariantu",
  };
  
  async function loadLog() {
    try { A.log = (await api("/api/admin/log?limit=500")).log; } catch (e) { return; }
    const sel = $("#logFilter");
    if (!sel.options.length) {
      sel.innerHTML = `<option value="">Wszystkie działania</option><option value="@money">Tylko pieniądze i skrzynki</option>` +
        Object.entries(LOG_ACTIONS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("");
    }
    renderLog();
  }
  
  function renderLog() {
    const f = $("#logFilter").value, q = $("#logSearch").value.trim().toLowerCase();
    const rows = (A.log || []).filter(r => (!f || (f === "@money" ? ["money", "chests"].includes(r.action) : r.action === f)) &&
      (!q || r.admin.toLowerCase().includes(q) || r.target.toLowerCase().includes(q)));
    const when = t => new Date(t * 1000).toLocaleString("pl-PL", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
    $("#adminLog").innerHTML = rows.length ? `
      <div class="a-log-row head"><span>Kiedy</span><span>Admin</span><span>Działanie</span><span>Komu</span><span>Szczegóły</span></div>
      ${rows.map(r => `<div class="a-log-row${["money", "chests"].includes(r.action) ? " money" : ""}">
        <span class="muted">${when(r.time)}</span><b>${esc(r.admin)}</b><span>${esc(LOG_ACTIONS[r.action] || r.action)}</span>
        <span>${r.target ? esc(r.target) : '<span class="muted">—</span>'}</span><span>${esc(r.details) || '<span class="muted">—</span>'}</span>
      </div>`).join("")}` : '<div class="muted">Brak wpisów.</div>';
  }
  
  async function userAction(row, act) {
    const id = row.dataset.uid, name = row.dataset.name;
    try {
      if (act === "chests") return openChestDialog(id, name);
      if (act === "giveCard") return openGiveCardDialog(id, name);
      if (act === "cards") return openUserCards(id, name);
      if (act === "access") return openAccessDialog(id, name);
      if (act === "ban") {
        const u = A.users.find(x => String(x.id) === String(id));
        if (u.banned) {
          await api(`/api/admin/users/${id}/ban`, { method: "POST", json: { ban: false } });
          toast(`Odblokowano ${name}`);
        } else {
          const reason = prompt(`Zablokować ${name}? Gracz zostanie wylogowany i nie będzie mógł się zalogować.\nPowód (opcjonalnie):`, "");
          if (reason === null) return;
          await api(`/api/admin/users/${id}/ban`, { method: "POST", json: { ban: true, reason } });
          toast(`Zablokowano ${name}`);
        }
      }
      if (act === "money") {
        const v = prompt(`Ile groszy dodać graczowi ${name}? (ujemna kwota odejmuje)`, "5000");
        if (!v) return;
        await api(`/api/admin/users/${id}/money`, { method: "POST", json: { amount: parseInt(v, 10) } });
        toast(`Zmieniono saldo gracza ${name}`);
      }
      if (act === "euro") {
        const v = prompt(`Ile euro dodać graczowi ${name}? (ujemna kwota odejmuje; euro nie wyklucza z rankingu)`, "1000");
        if (!v) return;
        await api(`/api/admin/users/${id}/euro`, { method: "POST", json: { amount: parseInt(v, 10) } });
        toast(`Zmieniono euro gracza ${name}`);
      }
      if (act === "resetLink") {
        const v = prompt(`Wysłać ${name} link do resetu hasła?\nAdres e-mail (puste = e-mail z konta gracza).

Gracz BEZ e-maila na koncie (np. zgubił hasło przed dodaniem e-maila): wpisz adres - zostanie przypisany do jego konta i dostanie link do ustawienia nowego hasła.`, "");
        if (v === null) return;
        const email = v.trim();
        if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return toast("Podaj poprawny adres email", true);
        await api(`/api/admin/users/${id}/reset-link`, { method: "POST", json: { email } });
        toast(email ? `Jeśli ${email} ma konto, dostanie link do resetu hasła` : `Wysłano link do resetu hasła na e-mail gracza ${name}`);
      }
      if (act === "setEmail") {
        const v = prompt(`Nowy adres email gracza ${name}.\nGracz dostanie powiadomienie na stary adres (jeśli go miał). Dopisany adres nie jest potwierdzany linkiem.`, "");
        if (v === null) return;
        const email = v.trim();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return toast("Podaj poprawny adres email", true);
        await api(`/api/admin/users/${id}/email`, { method: "POST", json: { email } });
        toast(`Zmieniono email gracza ${name}`);
      }
      if (act === "ranking") {
        const u = A.users.find(x => String(x.id) === String(id));
        await api(`/api/admin/users/${id}/ranking`, { method: "POST", json: { hidden: !u.rankingHidden } });
        toast(u.rankingHidden ? `${name} znów jest w rankingu` : `${name} ukryty w rankingu`);
      }
      if (act === "admin") {
        await api(`/api/admin/users/${id}/admin`, { method: "POST" });
        toast("Zmieniono uprawnienia");
      }
      if (act === "delete") {
        if (!confirm(`Usunąć konto ${name} razem z kartami? Tego nie da się cofnąć.`)) return;
        await api(`/api/admin/users/${id}`, { method: "DELETE" });
        toast(`Usunięto konto ${name}`);
      }
      loadUsers();
    } catch (e) { toast(e.message, true); }
  }
  
  // karty z wersją dla gracza (testy wersji kart i prezenty): karta, wariant, wersja (Powered Up / Lucky), ilość
  function openGiveCardDialog(id, name) {
    const cards = (A.cat.cards || []).filter(c => !c.deleted);
    const variants = Object.entries(A.cat.variants).filter(([, x]) => !x.combo);
    const vers = A.cat.cardVersions || { pu: { name: "Powered Up" }, lucky: { name: "Lucky" } };
    const dlg = modalDialog(`
      <form class="a-chest-form">
        <h3>Karty dla: ${esc(name)}</h3>
        <div class="a-grid">
          <label class="wide">Karta<input type="text" name="card" list="a-gc-cards" placeholder="Wpisz nazwę karty…" required autocomplete="off"></label>
          <datalist id="a-gc-cards">${cards.map(c => `<option value="${esc(c.name)}">`).join("")}</datalist>
          <label>Wariant<select name="variant">${variants.map(([k, v]) => `<option value="${esc(k)}">${esc(v.name || k)}</option>`).join("")}</select></label>
          <label>Wersja<select name="ver"><option value="">Brak</option>${Object.entries(vers).map(([k, v]) => `<option value="${esc(k)}">${esc(v.name)}</option>`).join("")}</select></label>
          <label>Ilość<input type="number" name="count" value="1" min="1" max="20" required></label>
        </div>
        <p class="muted small">Wersja nie zmienia wartości karty. Gracz znajdzie karty w ekwipunku (nie trafiają do Hall of Fame).</p>
        <div class="a-actions"><button class="btn primary" type="submit">Daj karty</button><button class="btn" type="button" data-x>Anuluj</button></div>
      </form>`);
    dlg.querySelector("form").addEventListener("submit", async e => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      const card = cards.find(c => c.name.toLowerCase() === String(f.card).trim().toLowerCase());
      if (!card) return toast("Wybierz kartę z listy", true);
      try {
        await api(`/api/admin/users/${id}/cards/give`, { method: "POST", json: { person: card.id, variant: f.variant, ver: f.ver, count: parseInt(f.count, 10) } });
        toast(`Dano ${f.count} × ${card.name}, ${name}`);
        dlg.remove();
        loadUsers();
      } catch (err) { toast(err.message, true); }
    });
  }

  function openChestDialog(id, name) {
    const u = A.users.find(x => String(x.id) === String(id));
    const dlg = document.createElement("div");
    dlg.className = "modal";
    dlg.innerHTML = `
      <form class="modal-box a-chest-form">
        <h3>Skrzynki dla: ${esc(name)}</h3>
        <div class="a-grid">
          <label class="wide">Rodzaj skrzynki<select name="kind">${A.chestKinds.map(k =>
            `<option value="${esc(k.kind)}">${esc(k.name)} (ma: ${(u.chests || {})[k.kind] || 0})</option>`).join("")}</select></label>
          <label>Ilość<input type="number" name="count" value="5" min="-1000" max="1000" required></label>
        </div>
        <p class="muted small">Ujemna ilość zabiera skrzynki. Gracz znajdzie je w zakładce Ekwipunek.</p>
        <div class="a-actions"><button class="btn primary" type="submit">Daj skrzynki</button><button class="btn" type="button" data-x>Anuluj</button></div>
      </form>`;
    document.body.appendChild(dlg);
    dlg.addEventListener("click", e => { if (e.target === dlg || e.target.closest("[data-x]")) dlg.remove(); });
    dlg.querySelector("form").addEventListener("submit", async e => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      try {
        await api(`/api/admin/users/${id}/chests`, { method: "POST", json: { kind: f.kind, count: parseInt(f.count, 10) } });
        const k = A.chestKinds.find(c => c.kind === f.kind);
        toast(`${parseInt(f.count, 10) > 0 ? "Dano" : "Zabrano"} ${Math.abs(f.count)} × ${k.name}, ${name}`);
        dlg.remove();
        loadUsers();
      } catch (err) { toast(err.message, true); }
    });
  }
  
  function modalDialog(html, cls = "") {
    const dlg = document.createElement("div");
    dlg.className = "modal";
    dlg.innerHTML = `<div class="modal-box ${cls}">${html}</div>`;
    document.body.appendChild(dlg);
    dlg.addEventListener("click", e => { if (e.target === dlg || e.target.closest("[data-x]")) dlg.remove(); });
    return dlg;
  }
  
  async function openUserCards(id, name) {
    let data;
    try { data = await api(`/api/admin/users/${id}/cards`); } catch (e) { return toast(e.message, true); }
    const total = data.cards.reduce((a, c) => a + c.count, 0);
    const dlg = modalDialog(`
      <h3>Karty gracza ${esc(name)} <small class="muted">(${total})</small></h3>
      <input type="text" class="a-cards-search" placeholder="Szukaj…">
      <div class="a-ucards">${data.cards.map(c => {
        const R = A.cat.rarities[c.rarity];
        return `<div class="a-ucard" data-person="${esc(c.person)}" data-variant="${esc(c.variant)}" data-name="${esc(c.name.toLowerCase())}" style="--rc:${R.color}">
          <img src="/img/${esc(c.person)}?admin=1" alt="" loading="lazy">
          <span><b>${esc(c.name)}</b><br><small style="color:${R.color}">${R.name}</small> · <small>${esc(data.variants[c.variant] || c.variant)}</small></span>
          <span class="a-ucount">×${c.count}</span>
          <span class="a-uc-actions"><button class="btn tiny" data-del="1">Usuń 1</button>${c.count > 1 ? `<button class="btn tiny danger" data-del="${c.count}">Usuń ×${c.count}</button>` : ""}</span>
        </div>`;
      }).join("") || '<div class="empty">Brak kart.</div>'}</div>
      <div class="a-actions">${total ? '<button class="btn danger" data-delall>Usuń WSZYSTKIE karty</button>' : ""}<button class="btn" data-x>Zamknij</button></div>`, "a-ucards-box");
    dlg.querySelector(".a-cards-search").addEventListener("input", e => {
      const q = e.target.value.toLowerCase();
      dlg.querySelectorAll(".a-ucard").forEach(r => { r.hidden = q && !r.dataset.name.includes(q); });
    });
    dlg.addEventListener("click", async e => {
      const del = e.target.closest("[data-del]"), all = e.target.closest("[data-delall]");
      try {
        if (del) {
          const row = del.closest(".a-ucard");
          await api(`/api/admin/users/${id}/cards/delete`, { method: "POST", json: { person: row.dataset.person, variant: row.dataset.variant, count: +del.dataset.del } });
        } else if (all) {
          if (!confirm(`Usunąć WSZYSTKIE karty gracza ${name}? Tego nie da się cofnąć.`)) return;
          await api(`/api/admin/users/${id}/cards/delete`, { method: "POST", json: { all: true } });
        } else return;
        toast("Usunięto karty");
        dlg.remove();
        loadUsers();
        openUserCards(id, name);
      } catch (err) { toast(err.message, true); }
    });
  }
  
  function openAccessDialog(id, name) {
    const u = A.users.find(x => String(x.id) === String(id));
    if (!A.restrictedCrates.length) {
      return toast("Żadna skrzynka nie jest „tylko dla wybranych”. Zaznacz to w ustawieniach skrzynki.", true);
    }
    const dlg = modalDialog(`
      <form class="a-access-form">
        <h3>Dostęp do skrzynek: ${esc(name)}</h3>
        <p class="muted small">Skrzynki „tylko dla wybranych”, które ten gracz może kupować:</p>
        ${A.restrictedCrates.map(c => `<label class="chk"><input type="checkbox" name="crates" value="${esc(c.id)}" ${u.access.includes(c.id) ? "checked" : ""}> ${esc(c.emoji)} ${esc(c.name)}${c.shop ? "" : ' <small class="muted">(teraz poza sklepem)</small>'}</label>`).join("")}
        <div class="a-actions"><button class="btn primary" type="submit">Zapisz</button><button class="btn" type="button" data-x>Anuluj</button></div>
      </form>`);
    dlg.querySelector("form").addEventListener("submit", async e => {
      e.preventDefault();
      const crates = new FormData(e.target).getAll("crates");
      try {
        await api(`/api/admin/users/${id}/access`, { method: "POST", json: { crates } });
        toast(`Zapisano dostęp gracza ${name}`);
        dlg.remove();
        loadUsers();
        load();
      } catch (err) { toast(err.message, true); }
    });
  }
  
  // ================================================================ ZDARZENIA
  
  function bind() {
    $("#linkForm").addEventListener("submit", async e => {
      e.preventDefault();
      const f = Object.fromEntries(new FormData(e.target));
      try {
        const res = await api("/api/admin/links", { method: "POST", json: { person: f.person, note: f.note, maxUses: +f.maxUses || 0 } });
        await copyText(location.origin + res.path, "Link utworzony i skopiowany");
        loadLinks(); loadLog();
      } catch (err) { toast(err.message, true); }
    });
    $("#linkList").addEventListener("click", async e => {
      const b = e.target.closest("[data-lact]"); if (!b) return;
      const l = A.links.links.find(x => String(x.id) === b.closest("[data-link]").dataset.link);
      try {
        if (b.dataset.lact === "copy") return copyText(location.origin + l.path, "Skopiowano link");
        await api(`/api/admin/links/${l.id}`, { method: "POST", json: { active: !l.active } });
        toast(l.active ? "Link wyłączony" : "Link włączony");
        loadLinks(); loadLog();
      } catch (err) { toast(err.message, true); }
    });
    $("#questOn").addEventListener("change", e => saveQuests({ enabled: e.target.checked }, e.target.checked ? "Questy włączone" : "Questy wyłączone"));
    $("#questReroll").addEventListener("click", () => saveQuests({ reroll: true }, "Nowy cel questa"));
    $("#questDailyLimitSave").addEventListener("click", () => {
      const n = Math.floor(Number($("#questDailyLimit").value));
      if (!Number.isFinite(n) || n < 0 || n > 1000) return toast("Limit questów: liczba od 0 do 1000", true);
      saveQuests({ dailyLimit: n }, `Limit wykonanych questów na dobę: ${n}`);
    });
    $("#piggyOn").addEventListener("change", e => savePiggy({ enabled: e.target.checked ? 1 : 0 }, e.target.checked ? "Skarbonka włączona" : "Skarbonka wyłączona"));
    $("#piggyForm").addEventListener("submit", e => {
      e.preventDefault();
      const f = e.target, n = k => Math.floor(Number(f.elements[k].value));
      const pct = attr => Object.fromEntries([...document.querySelectorAll(`#piggyPct [${attr}]`)].map(i => [i.getAttribute(attr), Math.floor(Number(i.value))]));
      savePiggy({ base: n("base"), hits: n("hits"), breakers: n("breakers"), playerPct: n("playerPct"), kindPct: pct("data-kpct"), rarityPct: pct("data-rpct") }, "Zapisano ustawienia skarbonki");
    });
    $("#piggyReroll").addEventListener("click", () => {
      if (!confirm("Zmienić dzisiejszą skarbonkę? Jeśli ktoś już wpłacił, jego wpłaty zostają i liczą się do nowego celu.")) return;
      savePiggy({ reroll: true, kind: $("#piggyKind").value || null, rarity: $("#piggyRarity").value || null }, "Nowa skarbonka na dziś");
    });
    $("#ctfOn").addEventListener("change", e => saveCtf({ enabled: e.target.checked }, e.target.checked ? "Quest CTF włączony" : "Quest CTF wyłączony"));
    $("#ctfReroll").addEventListener("click", () => saveCtf({ reroll: true, challenge: $("#ctfPick").value }, "Nowe zadanie CTF"));
    $("#ctfFlagShow").addEventListener("click", () => { const f = $("#ctfFlag"); f.hidden = !f.hidden; });
    $("#horseRows").addEventListener("click", e => {
      const b = e.target.closest("[data-hreset]"); if (!b) return;
      const row = b.closest("[data-horse]"), def = A.horses.defaults[+row.dataset.horse];
      row.querySelector("[name=name]").value = def.name;
      row.querySelector("[name=pays]").value = def.pays;
    });
    $("#horseForm").addEventListener("submit", async e => {
      e.preventDefault();
      const horses = [...$$("#horseRows [data-horse]")].map(r => ({ id: +r.dataset.horse, name: r.querySelector("[name=name]").value, pays: r.querySelector("[name=pays]").value }));
      try {
        await api("/api/admin/horses", { method: "POST", json: { horses } });
        toast("Konie zapisane");
        loadHorses(); loadLog();
      } catch (err) { toast(err.message, true); }
    });
    $("#skinRows").addEventListener("change", e => {
      if (e.target.name === "enabled") e.target.closest("[data-skinrow]").classList.toggle("off", !e.target.checked);
    });
    $("#skinRows").addEventListener("click", e => {
      const b = e.target.closest("[data-skreset]"); if (!b) return;
      const row = b.closest("[data-skinrow]"), def = A.skins.skins.find(s => s.id === row.dataset.skinrow).default;
      row.querySelector("[name=name]").value = def.name;
      row.querySelector("[name=rarity]").value = def.rarity;
      row.querySelector("[name=desc]").value = def.desc;
    });
    $("#skinForm").addEventListener("submit", async e => {
      e.preventDefault();
      const skins = [...$$("#skinRows [data-skinrow]")].map(r => ({ id: r.dataset.skinrow, name: r.querySelector("[name=name]").value, rarity: r.querySelector("[name=rarity]").value,
        desc: r.querySelector("[name=desc]").value, enabled: r.querySelector("[name=enabled]").checked }));
      try {
        await api("/api/admin/chess-skins", { method: "POST", json: { skins } });
        toast("Skiny zapisane");
        loadSkins(); loadLog();
      } catch (err) { toast(err.message, true); }
    });
    $("#msgForm").addEventListener("submit", async e => {
      e.preventDefault();
      const f = e.target.elements, start = new Date(f.start.value).getTime() / 1000, end = new Date(f.end.value).getTime() / 1000;
      try {
        const r = await api("/api/admin/messages", { method: "POST", json: { title: f.title.value, body: f.body.value, start, end } });
        const file = f.image.files[0];
        if (file && r.id) {
          const fd = new FormData(); fd.append("image", file);
          await api(`/api/admin/messages/${r.id}/image`, { method: "POST", form: fd });
        }
        toast("Wiadomość zaplanowana");
        resetMessageForm(); loadMessages(); loadLog();
      } catch (err) { toast(err.message, true); }
    });
    // zdjęcie wiadomości: wybór pliku od razu je zapisuje, „Usuń zdjęcie” wraca do domyślnego obrazka
    $("#msgList").addEventListener("change", async e => {
      const inp = e.target.closest("[data-mimg]"); if (!inp || !inp.files[0]) return;
      const id = inp.closest("[data-msg]").dataset.msg, fd = new FormData(); fd.append("image", inp.files[0]);
      try { await api(`/api/admin/messages/${id}/image`, { method: "POST", form: fd }); toast("Zdjęcie zapisane"); loadMessages(); loadLog(); }
      catch (err) { toast(err.message, true); }
    });
    $("#msgList").addEventListener("click", async e => {
      const b = e.target.closest("[data-mact]"); if (!b) return;
      const m = A.messages.find(x => String(x.id) === b.closest("[data-msg]").dataset.msg);
      if (b.dataset.mact === "noimg") {
        const fd = new FormData(); fd.append("remove", "1");
        try { await api(`/api/admin/messages/${m.id}/image`, { method: "POST", form: fd }); toast("Zdjęcie usunięte"); loadMessages(); loadLog(); }
        catch (err) { toast(err.message, true); }
        return;
      }
      if (!confirm(`Usunąć wiadomość „${m.title}”?`)) return;
      try {
        await api(`/api/admin/messages/${m.id}`, { method: "DELETE" });
        toast("Wiadomość usunięta");
        loadMessages(); loadLog();
      } catch (err) { toast(err.message, true); }
    });
    resetMessageForm();
    $("#eggForm").addEventListener("submit", e => { e.preventDefault(); saveEgg(new FormData(e.target)); });
    $("#eggRemove").addEventListener("click", () => {
      if (!confirm("Usunąć obrazek easter egga? Bęben przestanie go pokazywać.")) return;
      const f = new FormData(); f.append("remove", "1"); saveEgg(f);
    });
    $("#logFilter").addEventListener("change", renderLog);
    $("#logSearch").addEventListener("input", renderLog);
    $("#logRefresh").addEventListener("click", loadLog);
    $("#userList").addEventListener("click", e => {
      const b = e.target.closest("[data-uact]"); if (b) userAction(b.closest(".a-user"), b.dataset.uact);
    });
    $("#showSecrets").checked = A.showSecrets;
    $("#showSecrets").addEventListener("change", e => {
      A.showSecrets = e.target.checked;
      try { localStorage.setItem("adminSecrets", A.showSecrets ? "1" : "0"); } catch (_) {}
      renderCards();
    });
    $("#crateList").addEventListener("click", e => {
      const b = e.target.closest("[data-crate]"); if (!b) return;
      A.crate = b.dataset.crate; render();
    });
    $("#shopSizeForm").addEventListener("submit", async e => {
      e.preventDefault();
      try {
        await api("/api/admin/shop-size", { method: "POST", json: { size: e.target.elements.size.value } });
        toast("Zapisano liczbę skrzynek w sklepie");
        await load();
      } catch (err) { toast(err.message, true); }
    });
    $("#newCrate").addEventListener("click", () => { A.crate = "__new"; render(); $("#crateForm [name=name]").focus(); });
    $("#cardsToggle").addEventListener("click", () => setCardsCollapsed(!$("#cardList").hidden));
    try { if (localStorage.getItem("adminCardsCollapsed") === "1") setCardsCollapsed(true); } catch (_) {}
    $("#newCard").addEventListener("click", () => openCardForm(null));
    $("#cardSearch").addEventListener("input", e => { A.search = e.target.value; renderCards(); });
    $("#rarityFilter").addEventListener("change", e => { A.rarity = e.target.value; renderCards(); });
    $("#cardList").addEventListener("click", e => {
      const b = e.target.closest("[data-card]"); if (b) openCardForm(b.dataset.card);
    });
    $("#cardListExport").addEventListener("click", async e => {
      const b = e.target.closest("[data-exp]"); if (!b) return;
      const ids = A.listedIds || [], ext = b.dataset.exp;
      if (!ids.length) return toast("Brak kart do pobrania", true);
      try {
        const res = await fetch("/api/admin/cards/export", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ format: ext, ids }) });
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || "Błąd serwera");
        const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(await res.blob()), download: `scambox-karty-${A.crate}-${ids.length}.${ext}` });
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(a.href), 4000);
        toast(`Pobrano karty z listy (${ids.length})`);
      } catch (err) { toast(err.message, true); }
    });
  
    // podgląd skrzynki na żywo
    $("#crateForm").addEventListener("change", e => {
      if (e.target.name === "restricted") $(".a-allowed").hidden = !e.target.checked;
      if (e.target.name === "mode") $(".a-season").hidden = e.target.value !== "seasonal";
      if (e.target.name === "customOdds") $(".a-odds input").forEach(i => { i.disabled = !e.target.checked; });
    });
    $("#crateForm").addEventListener("input", e => {
      if (!["color1", "color2", "emoji"].includes(e.target.name)) return;
      const f = new FormData($("#crateForm"));
      const prev = $(".a-crate-preview");
      prev.style.setProperty("--crate-bg", `linear-gradient(180deg, ${f.get("color1")} 0 50%, ${f.get("color2")} 50%)`);
      prev.style.setProperty("--crate-lid", `linear-gradient(180deg, ${f.get("color1")}, ${f.get("color2")})`);
      $(".crate-emblem", prev).innerHTML = crateIconSvg(f.get("emoji"));
    });
    $("#crateForm").addEventListener("submit", async e => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const data = Object.fromEntries(fd);
      data.restricted = fd.has("restricted");
      data.allowed = fd.getAll("allowed").map(Number);
      data.variants = fd.getAll("variants");
      data.customOdds = fd.has("customOdds");
      data.weights = Object.fromEntries(A.cat.rarityOrder.map(r => [r, fd.get("w_" + r)]).filter(([, v]) => v !== "" && v !== null));
      try {
        const res = await api("/api/admin/crates", { method: "POST", json: data });
        A.crate = res.id;
        toast(data.id ? "Zapisano skrzynkę" : "Utworzono skrzynkę ");
        await load();
      } catch (err) { toast(err.message, true); }
    });
    $("#crateForm").addEventListener("click", async e => {
      const act = e.target.closest("[data-act]")?.dataset.act; if (!act) return;
      const c = A.cat.crates.find(x => x.id === A.crate);
      try {
        if (act === "test-open") { location.assign(`/crates?test=${encodeURIComponent(c.id)}&n=${+e.target.closest("[data-n]").dataset.n || 1}`); return; }
        if (act === "cancel-crate") { A.crate = A.cat.crates.find(x => !x.hidden)?.id || null; return render(); }
        if (act === "delete-crate") {
          const msg = c.builtin ? `Ukryć skrzynkę „${c.name}”? (Można ją przywrócić.)`
            : `Usunąć skrzynkę „${c.name}” razem z jej własnymi kartami? Tego nie da się cofnąć.`;
          if (!confirm(msg)) return;
          await api(`/api/admin/crates/${encodeURIComponent(c.id)}`, { method: "DELETE" });
          toast(c.builtin ? "Skrzynka ukryta" : "Skrzynka usunięta");
        }
        if (act === "clear-crate") {
          const n = A.cat.cards.filter(x => !x.hidden && (x.crates || [x.crate]).includes(c.id)).length;
          const both = CHESS_CRATES.includes(c.id) ? " Skrzynka Czarnych ma te same karty, więc wyczyszczą się obie." : "";
          if (!confirm(`Odpiąć ${n} kart od skrzynki „${c.name}”?${both} Karty zostają w grze i u graczy, ale z powrotem trzeba je przypinać ręcznie.`)) return;
          const r = await api(`/api/admin/crates/${encodeURIComponent(c.id)}/clear`, { method: "POST" });
          toast(`Odpięto ${r.removed} kart${r.kept ? `, zostało ${r.kept}: nie mają innej skrzynki` : ""}`, r.kept > 0);
        }
        if (act === "restore-crate") {
          await api(`/api/admin/crates/${encodeURIComponent(c.id)}/restore`, { method: "POST" });
          toast("Przywrócono skrzynkę");
        }
        await load();
      } catch (err) { toast(err.message, true); }
    });
  
    // formularz karty
    $("#cardModal").addEventListener("click", e => { if (e.target.id === "cardModal") tryCloseCardForm(); });
    $("#cardForm").addEventListener("input", e => {
      if (!$("#cardBarMsg").hidden) validateCardForm();   // błędy znikają na bieżąco po poprawieniu
      if (e.target.matches("[name=attack], [name=attack2], [name=ab_name]")) arenaRefresh();
      if (e.target.name === "country") {  // podgląd flagi
        const code = e.target.value.trim().toLowerCase(), img = $("#cardForm .a-flag");
        const ok = /^[a-z]{2}(-[a-z0-9]{1,3})?$/.test(code);
        img.hidden = !ok;
        if (ok) img.src = `/flag/${code}.svg`;
      }
    });
    $("#cardForm").addEventListener("input", () => cardSummaries());
    $("#cardForm").addEventListener("change", e => {
      cardSummaries();
      const inp = e.target;
      if (!$("#cardBarMsg").hidden) validateCardForm();
      if (inp.name === "rarity") {   // karta specjalna: własne pola zamiast skrzynek
        const sp = inp.value === "special";
        $("#cardForm .a-special").hidden = !sp;
        $("#cardForm .a-crates-fold").hidden = sp;
        $$("#cardForm .a-excl").forEach(x => { x.hidden = inp.value === "secret"; });   // tajna i tak nie wypada poza skrzynkami
      }
      if (inp.name === "source") $("#cardForm [data-act=ufo-test]").hidden = inp.value !== "ufo";
      if (inp.name === "fixed_variant") {   // wariant z jednym wyglądem (Dżinsowa) - bez wyboru wyglądu
        $("#cardForm [name=style]").innerHTML = styleOpts(inp.value, 1);
        $("#cardForm .a-style").hidden = (A.cat.variants[inp.value]?.styles || []).length < 2;
      }
      if (inp.name === "crates") {
        const ex = $(`#cardForm [name=exclusive][value="${CSS.escape(inp.value)}"]`);
        if (ex) { ex.disabled = !inp.checked; if (!inp.checked) ex.checked = false; }
        const box = $("#cardForm .a-country");
        box.hidden = !countryNeeded($$("#cardForm [name=crates]:checked").map(x => x.value)) && !$("#cardForm [name=country]").value;
      }
      if (inp.matches("[name=ae_id]")) arenaRefresh();
      if (inp.type === "file" && inp.files[0]) {
        const img = $("#" + inp.dataset.prev), suffix = inp.name.slice(5);   // image -> "", image_v_x -> "_v_x"
        img.src = URL.createObjectURL(inp.files[0]); img.hidden = false;
        $(`#cardForm [name="image_url${suffix}"]`).value = "";
        askCrop(suffix, img.src);
      }
      if (/^image_url/.test(inp.name || "") && inp.value.trim()) {
        const suffix = inp.name.slice(9), file = $(`#cardForm [name="image${suffix}"]`);
        if (!/^https?:\/\//i.test(inp.value.trim())) { toast("Link musi zaczynać się od http:// lub https://", true); inp.value = ""; return; }
        file.value = "";
        askCrop(suffix, inp.value.trim());
      }
    });
    $("#cardForm").addEventListener("click", e => {
      const b = e.target.closest("[data-recrop]"); if (!b) return;
      const suffix = b.dataset.recrop, f = $(`#cardForm [name="image${suffix}"]`).files[0], u = $(`#cardForm [name="image_url${suffix}"]`).value.trim();
      const src = f ? URL.createObjectURL(f) : u;
      if (src) askCrop(suffix, src, true);
    });
    $("#cardForm").addEventListener("submit", async e => {
      e.preventDefault();
      const bad = validateCardForm();
      if (bad) { bad.scrollIntoView({ behavior: "smooth", block: "center" }); bad.focus?.({ preventScroll: true }); return; }
      const btn = $("button[type=submit]", e.target);
      $("#cardForm [name=arena_json]").value = JSON.stringify(arenaCollect());
      if ($("#cardForm [name=vx_json]")) $("#cardForm [name=vx_json]").value = vxCollect();
      btn.disabled = true; btn.textContent = "Zapisuję…";
      try {
        const res = await api("/api/admin/cards", { method: "POST", form: new FormData(e.target) });
        (res.warnings || []).forEach(w => toast(w, true));
        toast("Zapisano kartę ");
        closeCardForm();
        await load();
      } catch (err) { toast(err.message, true); btn.disabled = false; btn.textContent = "Zapisz"; }
    });
    $("#cardForm").addEventListener("click", async e => {
      setTimeout(cardSummaries, 0);   // dodanie/usunięcie zdolności zmienia podpisy sekcji
      const act = e.target.closest("[data-act]")?.dataset.act; if (!act) return;
      const id = $("#cardForm [name=id]").value;
      const c = A.cat.cards.find(x => x.id === id);
      try {
        if (act === "close-card") return tryCloseCardForm();
        if (act === "bar-more") { const t = e.target.closest("[data-act]"), on = t.closest(".a-card-bar").classList.toggle("more"); t.setAttribute("aria-expanded", String(on)); return; }
        if (act === "preview-special") {   // podgląd karty specjalnej w grze (makiety), z wyborem z formularza
          const f = new FormData($("#cardForm"));
          const q = new URLSearchParams({ card: id, variant: f.get("fixed_variant") || "", style: f.get("style") || "" });
          return window.open(`/mockups?${q}`, "_blank");
        }
        if (act === "ufo-test") {
          await api("/api/admin/ufo/test", { method: "POST" });
          return toast("Wejdź do gry i otwórz ekwipunek (najpóźniej po 30 s), karta będzie na samej górze");
        }
        if (act === "preview-variants") {   // podgląd karty we wszystkich wariantach - strona gry osadzona w oknie edycji
          const box = $("#cardForm .a-preview-box");
          box.innerHTML = `<iframe src="/mockups?${new URLSearchParams({ preview: id, embed: 1 })}" title="Podgląd karty"></iframe>`;
          box.hidden = false;
          e.target.textContent = "Odśwież podgląd";
          return;
        }
        if (act === "add-ability") {
          if (document.querySelectorAll("#abilityRows .a-ability").length >= A.cat.maxExtraAbilities) return toast(`Maksymalnie ${A.cat.maxExtraAbilities} dodatkowe zdolności`, true);
          return $("#abilityRows").insertAdjacentHTML("beforeend", abilityRowHTML());
        }
        if (act === "del-ability") return e.target.closest(".a-ability").remove();
        if (act === "add-arena-effect") {
          const box = e.target.closest(".a-arena-slot").querySelector(".a-arena-effects");
          if (box.children.length >= A.cat.arena.maxEffects) return toast(`Maksymalnie ${A.cat.arena.maxEffects} efekty na zdolność`, true);
          box.insertAdjacentHTML("beforeend", arenaEffectRowHTML());
          return arenaRefresh();
        }
        if (act === "del-arena-effect") return e.target.closest(".a-arena-effect").remove();
        if (act === "refetch") {
          e.target.disabled = true; e.target.textContent = "Pobieram…";
          const r = await api(`/api/admin/cards/${encodeURIComponent(id)}/refetch`, { method: "POST" });
          toast(`Zdjęcie: ${r.main ? "pobrane " : "nie znaleziono ✘"}`, !r.main);
        }
        if (act === "delete-card") {
          const msg = c.builtin ? `Ukryć kartę „${c.name}”? (Można ją przywrócić.)` : `Usunąć kartę „${c.name}”? Tego nie da się cofnąć.`;
          if (!confirm(msg)) return;
          await api(`/api/admin/cards/${encodeURIComponent(id)}`, { method: "DELETE" });
          toast(c.builtin ? "Karta ukryta" : "Karta usunięta");
        }
        if (act === "restore-card") {
          await api(`/api/admin/cards/${encodeURIComponent(id)}/restore`, { method: "POST" });
          toast("Przywrócono kartę");
        }
        closeCardForm();
        await load();
      } catch (err) { toast(err.message, true); }
    });
    document.addEventListener("keydown", e => {
      if (e.key === "s" && (e.ctrlKey || e.metaKey) && !$("#cardModal").hidden) {   // Ctrl/Cmd+S zapisuje otwartą kartę
        e.preventDefault();
        const btn = $("#cardForm button[type=submit]");
        if (btn && !btn.disabled && !$("body > .modal:not(#cardModal)")) $("#cardForm").requestSubmit();
        return;
      }
      if (e.key !== "Escape") return;
      const others = $$("body > .modal:not(#cardModal)");
      if (others.length) return others.forEach(d => d.remove());   // najpierw okna nad formularzem (np. kadrowanie)
      if (!$("#cardModal").hidden) tryCloseCardForm();
    });
  }
  
  bind();
  Object.assign(tools, createCardsTool({ A, $, $$, esc, api, toast, cardTile, openCardForm, load, hiddenSecret }));
  tools.bind();
  initMailTemplates();
  load();
  
  // Panel admina: osiągnięcia (lista + edytor w panelu "Osiągnięcia" w admin.html). Zapis: /api/admin/achievements.
  // Osiągnięcie ma 1-2 warunki (oba muszą być spełnione) i dowolnie wiele nagród; warunki i nagrody opisuje achievements.py.
  
  const AE = { list: [], meta: null, cur: null };
  const aeOpt = (list, value, empty) => (empty != null ? `<option value="">${esc(empty)}</option>` : "") +
    list.map(o => `<option value="${esc(o.id)}"${o.id === value ? " selected" : ""}>${esc(o.name)}</option>`).join("");
  const aePeople = () => AE.meta.people.map(p => ({ id: p.id, name: `${p.name} (${AE.meta.rarities.find(r => r.id === p.rarity)?.name || p.rarity})` }));
  const aeGames = () => Object.entries(AE.meta.games).map(([id, name]) => ({ id, name }));
  
  async function loadAchievements() {
    let d;
    try { d = await api("/api/admin/achievements"); } catch (e) { return toast(e.message, true); }
    AE.list = d.list; AE.meta = d.meta;
    renderAchList();
  }
  
  function aeCritLine(c) {
    const m = AE.meta, person = id => m.people.find(p => p.id === id)?.name || (id ? "?" : "—");
    const n = c.count > 1 ? `${c.count}× ` : "";
    const bits = [m.types[c.type]];
    if (c.type === "cards") bits.push(n, c.person ? person(c.person) : "", c.variant ? `wariant ${m.variants.find(v => v.id === c.variant)?.name || c.variant}` : "",
      c.rarity ? m.rarities.find(r => r.id === c.rarity)?.name : "", c.crate ? m.crates.find(x => x.id === c.crate)?.name : "", c.unique ? "(różne)" : "");
    if (c.type === "open") bits.push(n, c.crate ? m.crates.find(x => x.id === c.crate)?.name : "dowolne");
    if (c.type === "casino_plays") bits.push(n, m.games[c.game] || "dowolna gra", Number.isInteger(c.weekday) ? `(${m.weekdays[c.weekday]})` : "");
    if (c.type === "casino_streak") bits.push(`${c.count} z rzędu`, m.games[c.game] || "dowolna gra");
    if (c.type === "casino_win") bits.push(n, m.games[c.game] || "dowolna gra", c.person ? `kartą ${person(c.person)}` : "", c.variant ? `wariant ${c.variant}` : "");
    if (c.type === "drop_together") bits.push((c.persons || []).map(person).join(" + "));
    if (c.type === "quest") bits.push(n);
    if (c.type === "arena") bits.push(c.mode === "finisher" ? `ostatni cios: ${person(c.person)}` : `${n}wygrane walki`);
    return bits.filter(Boolean).join(" ");
  }
  
  function renderAchList() {
    $("#achList").innerHTML = AE.list.map(a => `
      <div class="ach-row${a.enabled === false ? " off" : ""}" data-id="${esc(a.id)}">
        <span class="ach-ic">${esc(a.icon || "")}</span>
        <div class="ach-info"><b>${esc(a.name)}</b>${a.hidden ? ' <span class="chip">ukryte</span>' : ""}${a.enabled === false ? ' <span class="chip">wyłączone</span>' : ""}
          <div class="muted small">${a.criteria.map(aeCritLine).join("  +  ")}</div>
          <div class="muted small">${a.rewards.map(r => r.type === "money" ? `${r.amount} gr` : r.type === "euro" ? `${r.amount} euro` : r.type === "chest" ? `${r.count}× ${AE.meta.chests.concat(AE.meta.crates).find(x => x.id === r.kind)?.name || r.kind}` : r.type === "cosmetic" ? `kosmetyk: ${(AE.meta.cosmetics || []).find(x => x.id === r.id)?.name || r.id}` :
            `${r.count}× ${AE.meta.people.find(p => p.id === r.person)?.name || "?"}`).join(", ") || "brak nagród"}</div></div>
        <span class="muted small">zdobyło: ${a.earned}</span>
        <button class="btn" data-ae="edit">Edytuj</button>
        <button class="btn danger" data-ae="del">Usuń</button>
      </div>`).join("") || '<p class="muted">Brak osiągnięć.</p>';
  }
  
  const aeNew = () => ({ id: "", name: "", desc: "", icon: "", hidden: false, enabled: true,
    criteria: [{ type: "cards", count: 1 }], rewards: [{ type: "money", amount: 10000 }] });
  
  // pola warunku zależnie od rodzaju
  function aeCritFields(c, i) {
    const at = k => `data-ae-path="criteria.${i}.${k}"`;
    const people = (k, label, empty = "— dowolna —") => `<label>${label}<select ${at(k)}>${aeOpt(aePeople(), c[k], empty)}</select></label>`;
    const variants = (k, label) => `<label>${label}<select ${at(k)}>${aeOpt(AE.meta.variants, c[k], "— dowolny —")}</select></label>`;
    const games = `<label>Gra<select ${at("game")}>${aeOpt(aeGames(), c.game, "— dowolna —")}</select></label>`;
    const count = `<label>Ile razy / ile sztuk<input type="number" min="1" ${at("count")} value="${c.count || 1}"></label>`;
    switch (c.type) {
      case "cards": return people("person", "Karta") + variants("variant", "Wariant") +
        `<label>Rzadkość<select ${at("rarity")}>${aeOpt(AE.meta.rarities, c.rarity, "— dowolna —")}</select></label>
         <label>Skrzynka<select ${at("crate")}>${aeOpt(AE.meta.crates, c.crate, "— dowolna —")}</select></label>` + count +
        `<label class="chk"><input type="checkbox" ${at("unique")} ${c.unique ? "checked" : ""}> liczą się różne karty z klasera (bez duplikatów)</label>
         <p class="muted small wide">Karta i wariant razem = konkretna karta w konkretnym wariancie. Rzadkość i skrzynka razem = karty tej rzadkości z tej skrzynki.</p>`;
      case "open": return `<label>Skrzynka<select ${at("crate")}>${aeOpt(AE.meta.crates, c.crate, "— dowolna —")}</select></label>` + count;
      case "quest": return count;
      case "casino_plays": return games + `<label>Dzień tygodnia<select ${at("weekday")} data-num="1">${aeOpt(AE.meta.weekdays.map((name, id) => ({ id: String(id), name })), Number.isInteger(c.weekday) ? String(c.weekday) : "", "— dowolny —")}</select></label>` + count;
      case "casino_streak": return games + `<label>Ile wygranych z rzędu<input type="number" min="1" ${at("count")} value="${c.count || 1}"></label>
        <p class="muted small wide">Przegrana zeruje serię, remis (blackjack) i zwrot (wyścig bez zwycięzcy) jej nie przerywają.</p>`;
      case "casino_win": return games + people("person", "Wygrana kartą (postawioną)") + variants("variant", "Wariant postawionej karty") + count;
      case "drop_together": return [0, 1, 2, 3].map(j => `<label>Karta ${j + 1}${j < 2 ? "" : " (opcjonalnie)"}<select data-ae-path="criteria.${i}.persons.${j}">${aeOpt(aePeople(), (c.persons || [])[j], "— brak —")}</select></label>`).join("") +
        '<p class="muted small wide">Wszystkie te karty muszą wypaść przy jednym otwieraniu kilku skrzynek naraz. Ta sama karta wybrana dwa razy = muszą wypaść dwie takie karty.</p>';
      case "arena": return `<label>Co<select ${at("mode")}><option value="win"${c.mode !== "finisher" ? " selected" : ""}>Wygrane walki</option>
          <option value="finisher"${c.mode === "finisher" ? " selected" : ""}>Wygrana, a ostatni cios zadała karta…</option></select></label>` +
        (c.mode === "finisher" ? people("person", "Karta zadająca ostatni cios", "— dowolna —") : "") + count;
    }
    return "";
  }
  
  function aeRewardFields(r, i) {
    const at = k => `data-ae-path="rewards.${i}.${k}"`;
    if (r.type === "money") return `<label>Kwota (gr)<input type="number" min="1" ${at("amount")} value="${r.amount || ""}"></label>`;
    if (r.type === "euro") return `<label>Kwota (euro)<input type="number" min="1" ${at("amount")} value="${r.amount || ""}"></label>`;
    if (r.type === "cosmetic") return `<label>Kosmetyk profilu<select ${at("id")}>${aeOpt([{ id: "", name: "— wybierz —" }].concat((AE.meta.cosmetics || []).map(c => ({ id: c.id, name: `${c.kindLabel}: ${c.name}` }))), r.id || "")}</select></label>`;
    if (r.type === "chest") return `<label>Skrzynka<select ${at("kind")}>${aeOpt(AE.meta.crates.concat(AE.meta.chests), r.kind)}</select></label>
      <label>Ile<input type="number" min="1" ${at("count")} value="${r.count || 1}"></label>`;
    return `<label>Karta<select ${at("person")}>${aeOpt(aePeople(), r.person)}</select></label>
      <label>Wariant<select ${at("variant")}>${aeOpt(AE.meta.variants, r.variant || "normal")}</select></label>
      <label>Ile<input type="number" min="1" ${at("count")} value="${r.count || 1}"></label>`;
  }
  
  function renderAchForm() {
    const a = AE.cur, f = $("#achForm");
    f.hidden = !a;
    if (!a) return;
    const typeOpts = Object.entries(AE.meta.types).map(([id, name]) => ({ id, name }));
    const rtOpts = Object.entries(AE.meta.rewardTypes).map(([id, name]) => ({ id, name }));
    f.innerHTML = `
      <h4>${a.id ? "Edycja osiągnięcia" : "Nowe osiągnięcie"}</h4>
      <div class="a-grid">
        <label>Nazwa<input type="text" data-ae-path="name" maxlength="60" value="${esc(a.name)}"></label>
        <label>Ikona (emoji)<input type="text" data-ae-path="icon" maxlength="8" value="${esc(a.icon)}"></label>
        <label class="wide">Opis dla gracza <small class="muted">(pusty: opis zostanie ułożony z warunków)</small>
          <textarea data-ae-path="desc" rows="2" maxlength="300">${esc(a.desc)}</textarea></label>
        <label class="chk"><input type="checkbox" data-ae-path="hidden" ${a.hidden ? "checked" : ""}> Ukryte (gracz widzi „???”, dopóki go nie zdobędzie)</label>
        <label class="chk"><input type="checkbox" data-ae-path="enabled" ${a.enabled !== false ? "checked" : ""}> Włączone</label>
      </div>
      <h4>Warunki <small class="muted">(wszystkie muszą być spełnione; najwyżej ${AE.meta.maxCriteria})</small></h4>
      ${a.criteria.map((c, i) => `<fieldset class="ae-block"><div class="ae-head">
          <select data-ae-path="criteria.${i}.type" data-rerender="1">${aeOpt(typeOpts, c.type)}</select>
          ${a.criteria.length > 1 ? `<button type="button" class="btn danger tiny" data-ae="rm-crit" data-i="${i}">Usuń</button>` : ""}</div>
        <div class="a-grid">${aeCritFields(c, i)}</div></fieldset>`).join("")}
      ${a.criteria.length < AE.meta.maxCriteria ? '<button type="button" class="btn" data-ae="add-crit">+ Drugi warunek</button>' : ""}
      <h4>Nagrody <small class="muted">(gracz dostaje wszystkie)</small></h4>
      ${a.rewards.map((r, i) => `<fieldset class="ae-block"><div class="ae-head">
          <select data-ae-path="rewards.${i}.type" data-rerender="1">${aeOpt(rtOpts, r.type)}</select>
          <button type="button" class="btn danger tiny" data-ae="rm-rew" data-i="${i}">Usuń</button></div>
        <div class="a-grid">${aeRewardFields(r, i)}</div></fieldset>`).join("")}
      ${a.rewards.length < AE.meta.maxRewards ? '<button type="button" class="btn" data-ae="add-rew">+ Nagroda</button>' : ""}
      <div class="ae-actions"><button type="submit" class="btn primary">Zapisz</button><button type="button" class="btn" data-ae="cancel">Anuluj</button></div>`;
  }
  
  // wartość pola -> model (ścieżka typu criteria.0.person); lista "persons" zbiera niepuste wybory
  function aeSet(path, el) {
    const ks = path.split("."), a = AE.cur;
    let o = a;
    ks.slice(0, -1).forEach((k, j) => { o = o[k] ??= (/^\d+$/.test(ks[j + 1]) ? [] : {}); });
    const last = ks[ks.length - 1];
    o[last] = el.type === "checkbox" ? el.checked : el.type === "number" ? +el.value : el.dataset.num ? (el.value === "" ? "" : +el.value) : el.value;
    if (path.endsWith(".type")) {   // zmiana rodzaju: czyste pola warunku / nagrody
      const holder = a[ks[0]][+ks[1]], t = holder.type;
      a[ks[0]][+ks[1]] = ks[0] === "criteria" ? { type: t, count: 1, ...(t === "drop_together" ? { persons: [] } : {}) }
        : { type: t, ...(t === "money" ? { amount: 10000 } : t === "euro" ? { amount: 100 } : t === "cosmetic" ? { id: "" } : { count: 1 }) };
    }
  }
  
  function aeBind() {
    const f = $("#achForm");
    f.addEventListener("input", e => {
      const p = e.target.dataset.aePath;
      if (!p) return;
      aeSet(p, e.target);
      if (e.target.dataset.rerender) renderAchForm();
      else if (e.target.matches("select[data-ae-path*='mode']")) renderAchForm();
    });
    f.addEventListener("click", e => {
      const b = e.target.closest("[data-ae]");
      if (!b) return;
      const a = AE.cur, i = +b.dataset.i;
      if (b.dataset.ae === "add-crit") a.criteria.push({ type: "cards", count: 1 });
      else if (b.dataset.ae === "rm-crit") a.criteria.splice(i, 1);
      else if (b.dataset.ae === "add-rew") a.rewards.push({ type: "money", amount: 10000 });
      else if (b.dataset.ae === "rm-rew") a.rewards.splice(i, 1);
      else if (b.dataset.ae === "cancel") AE.cur = null;
      renderAchForm();
    });
    f.addEventListener("submit", async e => {
      e.preventDefault();
      const a = AE.cur;
      a.criteria.forEach(c => { if (c.type === "drop_together") c.persons = (c.persons || []).filter(Boolean); });
      try {
        await api("/api/admin/achievements", { method: "POST", json: a });
        toast("Zapisano osiągnięcie");
        AE.cur = null; renderAchForm(); await loadAchievements(); loadLog();
      } catch (err) { toast(err.message, true); }
    });
    $("#achList").addEventListener("click", async e => {
      const b = e.target.closest("[data-ae]"), row = e.target.closest("[data-id]");
      if (!b || !row) return;
      const a = AE.list.find(x => x.id === row.dataset.id);
      if (b.dataset.ae === "edit") {
        AE.cur = JSON.parse(JSON.stringify(a));
        renderAchForm();
        $("#achForm").scrollIntoView({ behavior: "smooth", block: "nearest" });
      } else if (b.dataset.ae === "del") {
        if (!confirm(`Usunąć osiągnięcie „${a.name}”? Znika też z list graczy, którzy je zdobyli (nagrody zostają).`)) return;
        try { await api(`/api/admin/achievements/${encodeURIComponent(a.id)}/delete`, { method: "POST", json: {} }); toast("Usunięto"); loadAchievements(); loadLog(); }
        catch (err) { toast(err.message, true); }
      }
    });
    $("#achNew").addEventListener("click", () => { AE.cur = aeNew(); renderAchForm(); $("#achForm").scrollIntoView({ behavior: "smooth", block: "nearest" }); });
  }
  
  if ($("#achList")) { aeBind(); loadAchievements(); }
  
}
