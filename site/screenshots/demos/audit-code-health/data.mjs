// Synthetic patients of a made-up vet clinic, the same list on every run.
const PETS = ['Biscuit', 'Olive', 'Pickle', 'Maple', 'Ziggy', 'Pepper', 'Hazel', 'Mango', 'Scout', 'Clover', 'Tofu', 'Juno', 'Otis', 'Willow', 'Beans', 'Nori'];
const OWNERS = ['Adler', 'Brandt', 'Castro', 'Duarte', 'Ekman', 'Farrow', 'Gupta', 'Holm', 'Ivers', 'Joshi', 'Keller', 'Lund', 'Moreau', 'Novak', 'Osei', 'Petrov', 'Quist', 'Rossi', 'Sato', 'Tran'];
const KIND = ['Dog', 'Cat', 'Rabbit', 'Dog', 'Cat'];
const STATE = ['Checked in', 'Booked', 'Booked', 'Lab results', 'Booked'];
export const patients = Array.from({length: 320}, (_, i) => ({
  pet: PETS[(i * 7) % PETS.length], owner: OWNERS[(i * 3 + Math.floor(i / 16)) % OWNERS.length], kind: KIND[i % 5], state: STATE[(i * 2) % 5],
  time: `${String(8 + Math.floor((i % 40) / 4)).padStart(2, '0')}:${['00', '15', '30', '45'][i % 4]}`,
  open: i === 4, // Otis Moreau, whose owner's details are on the desk
}));
