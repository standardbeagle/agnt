// Juniper front desk: the patient list.
const TONE = {'Checked in': ['#1b6b3c', '#ffffff'], 'Booked': ['#e4e8f4', '#1b2a5e'], 'Lab results': ['#ffd23f', '#3d2c00']};
async function load() {
  const {total, rows} = await (await fetch('/api/patients')).json();
  document.getElementById('count').textContent = total + ' this week';
  document.getElementById('patients').innerHTML = rows.map((p) => {
    const [bg, fg] = TONE[p.state];
    return `<li${p.open ? ' class="on"' : ''}><time style="color: #33416f; font-weight: 700">${p.time}</time>` +
      `<div><b style="color: #1b2a5e">${p.pet} ${p.owner}</b><br><small style="color: #33416f">${p.kind}</small></div>` +
      `<i style="background: ${bg}; color: ${fg}">${p.state}</i></li>`;
  }).join('');
  document.documentElement.dataset.ready = '1';
}
load();
