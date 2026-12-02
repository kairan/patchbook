// Settings: the WING's address (typed, or found on the network) and the stage box port.
import { t, $, esc, toast, api } from '../page.js';
import { state } from '../store.js';

export function renderSettings() {
  if (document.activeElement?.id !== 'wingIp') $('wingIp').value = state.settings.wingIp;
  $('sbPort').value = state.settings.stageboxPort;
  const c = state.status.console;
  $('consoleInfo').textContent = c ? t('Connected to {name} ({model}), firmware {fw}, serial {serial}.', { name: c.name, model: c.model, fw: c.firmware, serial: c.serial }) : '';
}

$('settingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const res = await api('POST', '/api/settings', { wingIp: $('wingIp').value, stageboxPort: $('sbPort').value });
    toast(res.status.online ? t('Connected to {name}.', { name: res.status.console.name }) : t('Saved, but the WING is not answering at that address.'), res.status.online);
  } catch (err) { toast(err.message); }
});

// Find on network: one WING found → connect straight away; several → tap the right one.
async function connectTo(ip) {
  $('wingIp').value = ip;
  try {
    const res = await api('POST', '/api/settings', { wingIp: ip, stageboxPort: $('sbPort').value });
    toast(res.status.online ? t('Connected to {name}.', { name: res.status.console.name }) : t('Saved, but the WING is not answering at that address.'), res.status.online);
    return res.status.online;
  } catch (err) { toast(err.message); return false; }
}

$('findBtn').addEventListener('click', async () => {
  const btn = $('findBtn');
  btn.disabled = true;
  btn.textContent = t('Searching…');
  $('found').innerHTML = '';
  try {
    const { found, current: was } = await api('POST', '/api/discover');
    let current = was;
    if (found.length === 1 && found[0].ip !== current && !state.offline && !state.demo && await connectTo(found[0].ip)) current = found[0].ip;
    $('found').innerHTML = found.length
      ? `${found.length > 1 ? `<li class="hint">${t('More than one WING answered. Tap the one to use:')}</li>` : ''}${found.map((f) => `<li><button class="btn" type="button" data-ip="${esc(f.ip)}"><span>${esc(f.name)}${f.ip === current ? ` · ${t('connected')}` : ''}</span><span class="num">${esc(f.ip)}</span></button></li>`).join('')}`
      : `<li class="hint">${t('No WING answered. Check the network cable or Wi-Fi, and that the console is on. You can also type the IP from the console’s Setup → Remote screen.')}</li>`;
  } catch (err) { toast(err.message); }
  btn.disabled = false;
  btn.textContent = t('Find on network');
});
$('found').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-ip]');
  // Tapping the current console again retries it (useful when it stopped answering).
  if (b && (b.dataset.ip !== state.settings.wingIp || !state.status.online)) connectTo(b.dataset.ip);
});
