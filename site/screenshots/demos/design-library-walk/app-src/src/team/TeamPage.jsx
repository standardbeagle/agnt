import {InviteButton} from './InviteButton.jsx';
import {RemoveButton} from './RemoveButton.jsx';

const PEOPLE = [['Dana Ruiz', 'Office manager'], ['Sam Okafor', 'Facilities'], ['Priya Nair', 'Finance'], ['Lena Fischer', 'Reception']];

export function TeamPage() {
  return <>
    <div className="bar"><h1>Team</h1><InviteButton /></div>
    <article className="card wide">{PEOPLE.map(([name, role]) => <div key={name} className="person">
      <div><b>{name}</b><p>{role}</p></div>
      <RemoveButton />
    </div>)}</article>
  </>;
}
