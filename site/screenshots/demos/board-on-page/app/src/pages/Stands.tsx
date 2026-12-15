import Panel from '../components/Panel';
import StandMap from '../components/StandMap';
import Stat from '../components/Stat';
import type {Shop} from '../shop';

export default function Stands({shop}: {shop: Shop}) {
  return (
    <div className="page">
      <div className="row" style={{gridTemplateColumns: 'repeat(3, 1fr)'}}>{shop.stands.map((s) => <Stat key={s.name} name={s.name} value={s.free} />)}</div>
      <div className="row" style={{height: 360}}><Panel title="Where they are"><StandMap stands={shop.stands} /></Panel></div>
    </div>
  );
}
