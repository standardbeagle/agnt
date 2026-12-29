import type {Shop} from '../shop';
import Rack from '../Rack';

export default function StandMap({stands}: {stands: Shop['stands']}) {
  return <div className="map">{stands.map((s) => <span key={s.name} style={{left: `${s.x}%`, top: `${s.y}%`}}><b>{s.name}</b>{s.free} free<Rack bikes={s.free} /></span>)}</div>;
}
