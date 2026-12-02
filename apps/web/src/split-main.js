// The Split tracks app's page (split.html): only Split tracks and Join tracks (tabs/split.js), served
// by packages/split/src/server.js in the desktop app (apps/desktop) or by `npm run split`.
import { t } from './page.js';
import { initSplit } from './tabs/split.js';

document.title = `Patchbook · ${t('Split tracks')}`;

const split = initSplit(document.getElementById('view-split'), { isVisible: () => true });
split.load();

const es = new EventSource('/api/events');
es.addEventListener('split', (e) => split.onSplit(JSON.parse(e.data)));
es.addEventListener('join', (e) => split.onJoin(JSON.parse(e.data)));
es.addEventListener('wing', (e) => split.onWing(JSON.parse(e.data)));
