// Harbour desk: where the ferries lie, the tide, and who is coming in. React
// without a build step. Everything here is invented.
(function () {
  const {createElement: h, useState, useEffect, useMemo, memo} = React;

  function loadBerths(query) {
    return fetch('/api/berths?quay=' + query.quay).then((r) => r.json());
  }

  // The quay seen from above: six berths, and the ferry in each.
  function BerthPlan({find}) {
    const [berths, setBerths] = useState([]);
    const query = {quay: 'north'};
    useEffect(() => { loadBerths(query).then(setBerths); }, [query]);

    return h('section', {className: 'plan'},
      h('h2', null, 'North quay'),
      h('svg', {viewBox: '0 0 760 440', role: 'img', 'aria-label': 'Plan of the north quay'},
        h('rect', {className: 'quay', x: 0, y: 0, width: 760, height: 74}),
        h('path', {className: 'edge', d: 'M0 74H760'}),
        berths.map((b, i) => h(Berth, {key: b.id, berth: b, x: 22 + i * 122, lit: !!find && b.vessel.toLowerCase().includes(find)}))));
  }

  const HULL = 'M0 14 Q0 0 14 0 H58 Q72 0 72 14 V176 Q72 214 36 238 Q0 214 0 176 Z';
  const Berth = memo(function Berth({berth, x, lit}) {
    return h('g', {className: 'berth' + (lit ? ' lit' : '') + (berth.vessel ? '' : ' free'), transform: `translate(${x} 0)`},
      h('path', {className: 'pier', d: 'M100 74V300'}),
      h('text', {className: 'no', x: 36, y: 50, textAnchor: 'middle'}, berth.id),
      berth.vessel
        ? h('g', {transform: 'translate(0 92)'},
          h('path', {className: 'hull', d: HULL}),
          h('rect', {className: 'bridge', x: 16, y: 120, width: 40, height: 26, rx: 4}),
          h('text', {className: 'name', x: 40, y: 60, transform: 'rotate(-90 40 60)', textAnchor: 'middle'}, berth.vessel),
          h('text', {className: 'off', x: 36, y: 272, textAnchor: 'middle'}, berth.departs))
        : h('text', {className: 'off', x: 36, y: 180, textAnchor: 'middle'}, 'free'));
  });

  // The tide gauge moves with every frame the screen draws.
  function TideGauge() {
    const [t, setT] = useState(0);
    useEffect(() => {
      let id = requestAnimationFrame(function frame(now) { setT(now); id = requestAnimationFrame(frame); });
      return () => cancelAnimationFrame(id);
    }, []);
    const y = (x) => 46 + 16 * Math.sin(x / 46 + t / 900) + 5 * Math.sin(x / 19 - t / 500);
    let d = `M0 ${y(0)}`;
    for (let x = 8; x <= 344; x += 8) d += `L${x} ${y(x).toFixed(1)}`;
    return h('section', {className: 'tide'},
      h('h2', null, 'Tide at the pierhead'),
      h('p', null, (2.4 + Math.sin(t / 900) * 0.1).toFixed(2) + ' m'),
      h('svg', {viewBox: '0 0 344 92', preserveAspectRatio: 'none', 'aria-hidden': true}, h('path', {d: d + 'V92H0Z'})));
  }

  const COMING = [['Solan', 41], ['Kittiwake', 96], ['Petrel', 153], ['Storm Tern', 228], ['Dunlin', 307]];

  // Positions come in twenty times a second.
  function Approaching({find}) {
    const [tick, setTick] = useState(0);
    useEffect(() => {
      const id = setInterval(() => setTick((n) => n + 1), 50);
      return () => clearInterval(id);
    }, []);
    return h('section', {className: 'coming'},
      h('h2', null, 'Coming in'),
      h('ol', null, COMING.map(([name, tenths], i) => h(Approach, {
        key: name, name, miles: ((tenths * 20 - tick * (1 + i % 3) % (tenths * 18)) / 200).toFixed(2),
        lit: !!find && name.toLowerCase().includes(find)}))));
  }

  function Approach({name, miles, lit}) {
    return h('li', {className: lit ? 'lit' : ''}, h('span', null, name), h('b', null, miles + ' nm'));
  }

  function HarbourDesk() {
    const [find, setFind] = useState('');
    return h('div', {className: 'desk'},
      h('header', null,
        h('strong', null, 'Skerry Ferries'),
        h('span', null, 'Harbour desk'),
        h('label', null, 'Find a ferry ', h('input', {id: 'find', value: find, onChange: (e) => setFind(e.target.value)}))),
      h('main', null,
        h(BerthPlan, {find: find.trim().toLowerCase()}),
        h('aside', null, h(TideGauge), h(Approaching, {find: find.trim().toLowerCase()}))));
  }

  ReactDOM.createRoot(document.getElementById('root')).render(h(HarbourDesk));
})();
