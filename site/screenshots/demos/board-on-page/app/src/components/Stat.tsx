export default function Stat({name, value}: {name: string; value: number}) {
  return <div className="stat"><b>{value}</b>{name}</div>;
}
