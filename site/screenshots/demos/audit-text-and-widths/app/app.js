// Halden Ferries: the page text in English and German. ?lang=de opens German.
const DE = {
  title: 'Überfahrt buchen', sub: 'Halden nach Kragen, Samstag, 18. Juli', leaves: 'Abfahrt', arrives: 'Ankunft', ship: 'Schiff', deck: 'Autodeck', price: 'Preis',
  open: 'Frei', few: 'Wenige Plätze', full: 'Ausgebucht', yours: 'Ihre Buchung', adults: 'Erwachsene', vehicle: 'Fahrzeugdeckreservierung', total: 'Gesamt',
  book: 'Jetzt verbindlich buchen',
};
const lang = new URLSearchParams(location.search).get('lang') === 'de' ? 'de' : 'en';
if (lang === 'de') {
  document.documentElement.lang = 'de';
  document.querySelectorAll('[data-t]').forEach((e) => { e.textContent = DE[e.dataset.t]; });
}
document.getElementById(lang).setAttribute('aria-current', 'true');
for (const id of ['en', 'de']) document.getElementById(id).addEventListener('click', () => { location.search = id === 'de' ? '?lang=de' : ''; });
document.documentElement.dataset.ready = lang;
