// Ludo League admin panel: browse the database, approve MoMo/Airtel requests, adjust coins.
const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let key = sessionStorageGet('ll_admin_key');
let data = null;
let tab = 'users';

function sessionStorageGet(k) { try { return sessionStorage.getItem(k) || ''; } catch { return ''; } }
function sessionStorageSet(k, v) { try { v ? sessionStorage.setItem(k, v) : sessionStorage.removeItem(k); } catch { /* ignore */ } }

async function call(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { 'x-admin-key': key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
  if (!res.ok) throw new Error(json?.error || `HTTP ${res.status}`);
  return json;
}

async function load() {
  try {
    data = await call('GET', '/api/admin/overview');
  } catch (e) {
    $('#login-err').textContent = e.message;
    lock(false);
    return;
  }
  $('#login').hidden = true;
  $('#dash').hidden = false;
  $('#top-actions').hidden = false;
  renderStats();
  renderTable();
}

function lock(clear = true) {
  if (clear) { key = ''; sessionStorageSet('ll_admin_key', ''); }
  $('#login').hidden = false;
  $('#dash').hidden = true;
  $('#top-actions').hidden = true;
}

function renderStats() {
  const s = data.stats;
  const items = [
    ['Users', s.users], ['Verified', s.verified], ['Online now', s.online], ['Matches', s.matches],
    ['Coins in circulation', s.coinsInCirculation.toLocaleString()], ['Pending requests', s.pendingRequests],
  ];
  $('#stats').innerHTML = items.map(([l, v]) => `<div class="stat"><small>${l}</small><b>${esc(v)}</b></div>`).join('');
}

const yesNo = (v) => (v ? '<span class="yes">✔</span>' : '<span class="no">✘</span>');

const VIEWS = {
  users: {
    cols: ['name', 'username', 'phone', 'email', 'network', 'password (hashed)', 'total deposited', 'total withdrawn', 'balance', 'savings', 'points', 'W/L', 'email ✔', 'joined', 'last login', 'id', ''],
    row: (u) => [esc(u.full_name || ''), esc(u.username), esc(u.phone), esc(u.email), esc(u.network),
      `<code title="One-way hash — the real password is never stored">${esc((u.password_hash || '').slice(0, 24))}…</code>`,
      (u.total_deposited || 0).toLocaleString(), (u.total_withdrawn || 0).toLocaleString(), `<b>${u.balance.toLocaleString()}</b>`,
      u.savings.toLocaleString(), u.points, `${u.wins}/${u.losses}`, yesNo(u.email_verified), esc(u.created_at), esc(u.last_login_at || '—'), u.id,
      `<button data-coins="${u.id}" data-name="${esc(u.username)}">± coins</button>`],
    rows: () => data.users,
  },
  transactions: {
    cols: ['id', 'user', 'type', 'amount', 'network', 'phone', 'status', 'note', 'created', ''],
    row: (t) => [t.id, esc(t.username), esc(t.type), t.amount.toLocaleString(), esc(t.network || ''), esc(t.phone || ''),
      `<span class="${t.status === 'pending' ? 'pending' : ''}">${esc(t.status)}</span>`, esc(t.note || ''), esc(t.created_at),
      t.status === 'pending' ? `<button class="ok" data-tx="${t.id}" data-act="approve">Approve</button><button class="bad" data-tx="${t.id}" data-act="reject">Reject</button>` : ''],
    rows: () => data.transactions,
  },
  matches: {
    cols: ['id', 'mode', 'stake', 'players', 'winner id', 'pot', 'payout', 'status', 'started', 'ended'],
    row: (m) => {
      let players = m.players;
      try { players = JSON.parse(m.players).map((p) => p.username).join(', '); } catch { /* raw */ }
      return [m.id, esc(m.mode), m.stake, esc(players), m.winner_id ?? '—', m.pot, m.payout, esc(m.status), esc(m.started_at), esc(m.ended_at || '—')];
    },
    rows: () => data.matches,
  },
};

function renderTable() {
  const v = VIEWS[tab];
  const f = $('#filter').value.trim().toLowerCase();
  const rows = v.rows().filter((r) => !f || JSON.stringify(r).toLowerCase().includes(f));
  $('#table').innerHTML = `<thead><tr>${v.cols.map((c) => `<th>${c}</th>`).join('')}</tr></thead>
    <tbody>${rows.map((r) => `<tr>${v.row(r).map((c) => `<td>${c}</td>`).join('')}</tr>`).join('') || `<tr><td colspan="${v.cols.length}">No rows</td></tr>`}</tbody>`;
}

$('#login').addEventListener('submit', (e) => {
  e.preventDefault();
  key = $('#key').value.trim();
  sessionStorageSet('ll_admin_key', key);
  $('#login-err').textContent = '';
  load();
});
$('#refresh').onclick = load;
$('#logout').onclick = () => lock();
$('#filter').oninput = renderTable;
$('#csv').onclick = async () => {
  const res = await fetch('/api/admin/users.csv', { headers: { 'x-admin-key': key } });
  if (!res.ok) return alert('Export failed');
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: 'ludo-league-users.csv' });
  a.click();
  URL.revokeObjectURL(url);
};
$('#momo').onclick = async () => {
  try {
    const st = await call('GET', '/api/admin/momo');
    const msg = `MTN MoMo: collection ${st.collection ? 'ON' : 'off'}, disbursement ${st.disbursement ? 'ON' : 'off'} (${st.env}).\n\nCreate sandbox login now? Enter C for Collections or D for Disbursements (Cancel to stop):`;
    const ans = (prompt(msg, 'C') || '').trim().toUpperCase();
    if (!ans) return;
    const product = ans.startsWith('D') ? 'disbursement' : 'collection';
    const subKey = (prompt(`Paste the Primary key of your ${product === 'collection' ? 'Collections' : 'Disbursements'} subscription:`) || '').trim();
    if (!subKey) return;
    const r = await call('POST', '/api/admin/momo/sandbox-setup', { subKey, product });
    const lines = Object.entries(r.env).map(([k, v]) => `${k}=${v}`).join('\n');
    prompt('Copy these into Render → Environment (or send them to Claude). Select all and copy:', lines);
  } catch (err) { alert(err.message); }
};
document.querySelector('.tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tab]');
  if (!b) return;
  tab = b.dataset.tab;
  document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('active', x === b));
  renderTable();
});
$('#table').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  try {
    if (b.dataset.tx) {
      if (!confirm(`${b.dataset.act === 'approve' ? 'Approve' : 'Reject'} transaction #${b.dataset.tx}?`)) return;
      await call('POST', `/api/admin/transactions/${b.dataset.tx}`, { action: b.dataset.act });
    } else if (b.dataset.coins) {
      const amount = Number(prompt(`Add coins to ${b.dataset.name} (use a negative number to remove):`, '1000'));
      if (!amount) return;
      await call('POST', `/api/admin/users/${b.dataset.coins}/coins`, { amount, note: 'Admin adjustment' });
    }
    await load();
  } catch (err) {
    alert(err.message);
  }
});

if (key) load();
