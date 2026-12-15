// Juniper front desk: the patient list.
const TONE = {'Checked in': ['#dff3e4', '#1f6b3a'], 'Booked': ['#eae3f3', '#5b4a6f'], 'Lab results': ['#fdebc8', '#7a5205']};
async function load() {
  const {total, rows} = await (await fetch('/api/patients')).json();
  document.getElementById('count').textContent = total + ' today';
  document.getElementById('patients').innerHTML = rows.map((p) => {
    const [bg, fg] = TONE[p.state];
    return `<li><time style="color: #8a6bb0; font-weight: 700">${p.time}</time>` +
      `<div><b style="color: #2b2138">${p.pet} ${p.owner}</b><br><small style="color: #77688a">${p.kind}</small></div>` +
      `<i style="background: ${bg}; color: ${fg}">${p.state}</i></li>`;
  }).join('');
  document.documentElement.dataset.ready = '1';
}
load();
