export type Shop = {
  counts: {out: number; due: number; free: number; repair: number};
  hours: {h: string; n: number}[];
  stands: {name: string; x: number; y: number; free: number}[];
  bookings: {who: string; bike: string; stand: string; due: string}[];
};
