// Skerry Line's server: today's sailings, and seats held on them.
const sailings = [
  { id: 'h1', to: 'Holm', leaves: '09:40', vessel: 'MV Guillemot', seats_left: 23 },
  { id: 'h2', to: 'Holm', leaves: '13:15', vessel: 'MV Guillemot', seats_left: 0 },
  { id: 'h3', to: 'Holm', leaves: '17:50', vessel: 'MV Dunlin', seats_left: 41 },
  { id: 's1', to: 'Stennick', leaves: '08:20', vessel: 'MV Dunlin', seats_left: 12 },
  { id: 's2', to: 'Stennick', leaves: '15:05', vessel: 'MV Dunlin', seats_left: 30 },
  { id: 'f1', to: 'Far Skerry', leaves: '11:30', vessel: 'MV Petrel', seats_left: 6 },
];

module.exports = async (req) => {
  if (req.path === '/api/sailings') return { status: 200, json: { sailings: sailings.filter((s) => s.to === req.query.get('to')) } };
  if (req.path === '/api/holds' && req.method === 'POST') {
    const s = sailings.find((x) => x.id === JSON.parse(req.body).sailing);
    if (!s || !s.seats_left) return { status: 409, json: { error: 'that sailing is full' } };
    s.seats_left -= 1;
    return { status: 201, json: { code: s.id.toUpperCase() + '-' + (100 + s.seats_left), leaves: s.leaves, to: s.to } };
  }
  return { status: 404, json: { error: 'not found' } };
};
