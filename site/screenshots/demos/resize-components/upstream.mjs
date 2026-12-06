// Upstream for resize-components: Orbit Arcade (site/screenshots/showcase/orbit-arcade),
// copied fresh into out/live/ at the 00-meh beat on every start, so each take
// begins broken and the scripted AI's edits to out/live/.../app/styles.css
// never touch the showcase. Serves the copy with the showcase's own upstream
// (files re-read per request, deterministic API). Loopback only; PORT from the
// engine.
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {prepareLive, liveDirFor} from '../../showcase/orbit-arcade/responsive-kit.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
process.env.PORT = process.env.PORT || '8047';
const live = prepareLive(liveDirFor(here));
await import(path.join(live, 'upstream.mjs'));
