import HourChart from '../components/HourChart';
import Panel from '../components/Panel';
import type {Shop} from '../shop';

export default function Hours({shop}: {shop: Shop}) {
  return <div className="page"><Panel title="Pick-ups by hour"><HourChart hours={shop.hours} /></Panel></div>;
}
