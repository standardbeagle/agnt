import type {Shop} from '../shop';

export default function HourChart({hours}: {hours: Shop['hours']}) {
  const max = Math.max(...hours.map((x) => x.n));
  return <div className="chart">{hours.map((x) => <div key={x.h} style={{height: `${(100 * x.n) / max}%`}}><em>{x.h}</em></div>)}</div>;
}
