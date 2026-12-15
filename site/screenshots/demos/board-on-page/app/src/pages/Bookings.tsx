import BookingTable from '../components/BookingTable';
import Panel from '../components/Panel';
import type {Shop} from '../shop';

export default function Bookings({shop}: {shop: Shop}) {
  return <div className="page"><Panel title="Out today"><BookingTable rows={shop.bookings} /></Panel></div>;
}
