import type {Shop} from '../shop';

export default function StandMap({stands}: {stands: Shop['stands']}) {
  return <div className="map">{stands.map((s) => <span key={s.name} style={{left: `${s.x}%`, top: `${s.y}%`}}>{s.name} · {s.free} free</span>)}</div>;
}
