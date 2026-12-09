// The project for the persona-handoff film: a .agnt.kdl declaring Harbor
// Desk's dev sign-in (client desk-web, three test users), and an empty
// .agnt/handoffs that the scripted AI writes into during the take. The engine
// starts the proxy without a project, so it belongs to the daemon's working
// directory: render with a daemon started in PROJECT (seed it first). The
// issuer then reads this .agnt.kdl, and handoffs from PROJECT/.agnt/handoffs.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const PROJECT = path.join(here, 'out', '.work', 'project');
export const HANDOFFS = path.join(PROJECT, '.agnt', 'handoffs');

export const KDL = `// Harbor Desk: sign in through agnt's dev issuer as a test user.
dev-oidc {
    clients {
        desk-web {
            redirect-uri "http://127.0.0.1:*/auth/callback" "http://localhost:*/auth/callback"
            secret "dev-only"
            login-path "/auth/login"
            session-cookies "desk_session"
        }
    }
    personas {
        riley {
            email "riley@harbor.test"
            name "Riley"
            roles "employee"
        }
        morgan {
            email "morgan@harbor.test"
            name "Morgan"
            roles "manager"
        }
        sam {
            email "sam@harbor.test"
            name "Sam"
            roles "it"
        }
    }
    default-persona "riley"
}
`;

export function seed() {
  fs.rmSync(path.join(PROJECT, '.agnt'), {recursive: true, force: true});
  fs.mkdirSync(HANDOFFS, {recursive: true});
  fs.writeFileSync(path.join(PROJECT, '.agnt.kdl'), KDL);
}
