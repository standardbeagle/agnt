import type {Shop} from '../shop';

export default function HourChart({hours}: {hours: Shop['hours']}) {
  const max = Math.max(...hours.map((x) => x.n));
  return <div className="chart">{hours.map((x) => <div key={x.h} className={x.n === max ? 'most' : ''} style={{height: `${(100 * x.n) / max}%`}}><b>{x.n}</b><em>{x.h}</em></div>)}</div>;
}
