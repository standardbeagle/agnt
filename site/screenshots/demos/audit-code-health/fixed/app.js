// Juniper front desk: the patient list, one page at a time.
const TONE = {'Checked in': 'ok', 'Booked': '', 'Lab results': 'lab'};
const $ = (id) => document.getElementById(id);
const SIZE = 7;
let page = 1;
async function load() {
  const {total, rows} = await (await fetch(`/api/patients?page=${page}&size=${SIZE}`)).json();
  $('count').textContent = total + ' this week';
  $('patients').innerHTML = rows.map((p) =>
    `<li${p.open ? ' class="on"' : ''}><time>${p.time}</time><div><b>${p.pet} ${p.owner}</b><br><small>${p.kind}</small></div><i class="${TONE[p.state]}">${p.state}</i></li>`).join('');
  $('page').textContent = `${page} of ${Math.ceil(total / SIZE)}`;
  document.documentElement.dataset.ready = '1';
}
$('next').addEventListener('click', () => { page++; load(); });
$('prev').addEventListener('click', () => { page = Math.max(1, page - 1); load(); });
load();
