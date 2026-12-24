// One wheel for every bike.
export default function Rack({bikes}: {bikes: number}) {
  return <span className="rack" aria-hidden="true">{Array.from({length: bikes}, (_, i) => <i key={i} />)}</span>;
}
