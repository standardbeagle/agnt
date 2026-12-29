import Rack from '../Rack';

export default function Stat({name, value}: {name: string; value: number}) {
  return <div className="stat"><b>{value}</b><Rack bikes={value} />{name}</div>;
}
