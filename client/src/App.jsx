import { useEffect, useState, useCallback } from 'react';
import './styles.css';

// ---------- helpers ----------
// Formats a number as pesos, e.g. 1250 -> ₱1,250.00
const peso = (n) => '₱' + Number(n).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Talks to the Express API. Pass a body to send a POST, otherwise it is a GET.
const api = async (url, body) => {
  const res = await fetch('/api' + url, body === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) {
    const error = new Error(data.error || 'Request failed');
    error.status = res.status;
    throw error;
  }
  return data;
};

// Counts a number up from 0 when it appears (page-load animation).
function CountUp({ value, money }) {
  const [v, setV] = useState(0);
  useEffect(() => {
    let raf, start;
    const step = (t) => {
      start = start ?? t;
      const p = Math.min((t - start) / 900, 1);
      setV(value * (1 - Math.pow(1 - p, 3))); // ease-out
      if (p < 1) raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value]);
  return <>{money ? peso(v) : Math.round(v)}</>;
}

const TABS = [
  ['dashboard', '📊', 'Dashboard'], ['orders', '🧾', 'Orders'],
  ['inventory', '📦', 'Inventory'], ['purchasing', '🚚', 'Purchasing'], ['cash', '💰', 'Cash Flow'],
];

export default function App() {
  const [tab, setTab] = useState('dashboard');
  const [d, setD] = useState({ dash: null, ing: [], menu: [], orders: [], po: [], cash: [] });
  const [toast, setToast] = useState(null);
  const [user, setUser] = useState(null);
  const [authStatus, setAuthStatus] = useState('checking');
  const [setupRequired, setSetupRequired] = useState(false);
  // State for collapsing the sidebar
  const [collapsed, setCollapsed] = useState(false);

  // Shows a message at the bottom for 3 seconds.
  const notify = (msg, bad) => { setToast({ msg, bad }); setTimeout(() => setToast(null), 3000); };

  const checkSession = useCallback(async () => {
    setAuthStatus('checking');
    try {
      const session = await api('/auth/session');
      setUser(session.user);
      setSetupRequired(session.setupRequired);
      setAuthStatus('ready');
    } catch {
      setAuthStatus('error');
    }
  }, []);
  useEffect(() => { checkSession(); }, [checkSession]);

  // Loads everything from the database.
  const load = useCallback(async () => {
    try {
      const [dash, ing, menu, orders, po, cash] = await Promise.all(
        ['/dashboard', '/ingredients', '/menu', '/orders', '/purchases', '/cash'].map((u) => api(u)));
      setD({ dash, ing, menu, orders, po, cash });
    } catch (e) {
      if (e.status === 401) {
        setUser(null);
        setD({ dash: null, ing: [], menu: [], orders: [], po: [], cash: [] });
      } else notify('Cannot reach the server or database. Start XAMPP MySQL and the API.', true);
    }
  }, []);
  useEffect(() => { if (user) load(); }, [user, load]);

  // Runs an action (POST), shows success/error, then refreshes the data.
  const act = async (fn, okMsg) => {
    try { await fn(); notify(okMsg); await load(); return true; }
    catch (e) {
      if (e.status === 401) setUser(null);
      notify(e.message, true);
      return false;
    }
  };

  const authenticate = (authenticatedUser) => {
    setUser(authenticatedUser);
    setSetupRequired(false);
    setAuthStatus('ready');
  };
  const signOut = async () => {
    try {
      await api('/auth/logout', {});
      setUser(null);
      setD({ dash: null, ing: [], menu: [], orders: [], po: [], cash: [] });
      setTab('dashboard');
    } catch (e) {
      notify(e.message, true);
    }
  };

  if (authStatus === 'checking') return <AuthScreen checking />;
  if (authStatus === 'error') {
    return <AuthScreen error="Cannot reach the server. Start the API and MySQL, then try again." onRetry={checkSession} />;
  }
  if (!user) return <AuthScreen setupRequired={setupRequired} onAuthenticated={authenticate} />;

  // Get initials for the avatar
  const initials = user.username.slice(0, 2).toUpperCase();

  return (
    <div className="app">
      {/* Sidebar - applies 'closed' class when collapsed */}
      <aside className={'side' + (collapsed ? ' closed' : '')}>
        
        {/* 1. Profile at the TOP */}
        <div className="side-account">
          <div className="avatar">{initials}</div>
          <div className="account-text">
            <b>{user.username}</b>
            <button className="sign-out" onClick={signOut}>Sign out</button>
          </div>
        </div>

        {/* 2. Navigation in the middle */}
        <nav>
          {TABS.map(([id, icon, label]) => (
            <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>
              <span className="nav-icon">{icon}</span>
              <span className="nav-text">{label}</span> {/* <-- Added class here */}
              {id === 'dashboard' && d.dash?.alerts.length > 0 && <i className="dot">{d.dash.alerts.length}</i>}
            </button>
          ))}
        </nav>

        {/* 3. Brand at the BOTTOM */}
        <div className="brand">
          <span className="flame">🔥</span>
          <div className="brand-text">
            <b>Roadside Grill</b>
            <small>& Eats</small>
          </div>
        </div>

        {/* 4. Floating Toggle on the edge */}
        <button
          className="sidebar-toggle"
          onClick={() => setCollapsed((c) => !c)}
          aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          aria-expanded={!collapsed}
        >
          <span className="arrow">◀</span>
        </button>
      </aside>

      <main key={tab} className="page">
        {tab === 'dashboard' && <Dashboard dash={d.dash} />}
        {tab === 'orders' && <Orders menu={d.menu} orders={d.orders} act={act} />}
        {tab === 'inventory' && <Inventory ing={d.ing} />}
        {tab === 'purchasing' && <Purchasing ing={d.ing} po={d.po} act={act} />}
        {tab === 'cash' && <Cash cash={d.cash} dash={d.dash} />}
      </main>

      {toast && <div className={'toast' + (toast.bad ? ' bad' : '')}>{toast.msg}</div>}
    </div>
  );
}

function AuthScreen({ setupRequired, onAuthenticated, checking, error, onRetry }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [signUp, setSignUp] = useState(false);
  const creatingAccount = setupRequired || signUp;
  const submit = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const credentials = {
      username: values.get('username'),
      password: values.get('password'),
    };
    form.reset();
    setBusy(true);
    setMessage('');
    try {
      const endpoint = setupRequired ? '/auth/setup' : signUp ? '/auth/signup' : '/auth/login';
      const result = await api(endpoint, credentials);
      onAuthenticated(result.user);
    } catch (e) {
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className={`auth-page ${setupRequired ? 'auth-setup' : creatingAccount ? 'auth-signup' : 'auth-login'}`}>
      <div className="auth-layout">
        <aside className="auth-showcase">
          <div className="auth-brand"><span className="flame">🔥</span><span>Roadside Grill <small>&amp; Eats</small></span></div>
          <div className="auth-showcase-copy">
            <span className="auth-eyebrow">{setupRequired ? 'FIRST-TIME SETUP' : signUp ? 'CREATE ACCOUNT' : 'RESTAURANT MANAGEMENT'}</span>
            <h2>{setupRequired || signUp ? 'A fresh start for your grill.' : 'Good food starts with a smooth service.'}</h2>
            <p>{creatingAccount
              ? 'Create the administrator account to keep your restaurant operations private and protected.'
              : 'Your orders, inventory, purchasing, and cash flow are ready when you are.'}</p>
          </div>
          <div className="auth-security-note"><span aria-hidden="true">●</span> Protected restaurant workspace</div>
        </aside>

        <section className="auth-card" aria-labelledby="auth-title">
          {checking ? (
            <>
              <span className="auth-eyebrow">PLEASE WAIT</span>
              <h1 id="auth-title">Checking your session</h1>
              <p className="auth-intro">We’re preparing your workspace.</p>
            </>
          ) : error ? (
            <>
              <span className="auth-eyebrow">TEMPORARILY UNAVAILABLE</span>
              <h1 id="auth-title">Can’t connect</h1>
              <p className="auth-intro">{error}</p>
              <button className="btn auth-submit" onClick={onRetry}>Try again</button>
            </>
          ) : (
            <>
              <span className="auth-eyebrow">{setupRequired ? 'ADMINISTRATOR ACCESS' : signUp ? 'NEW ACCOUNT' : 'WELCOME BACK'}</span>
              <h1 id="auth-title">{setupRequired ? 'Create your account' : signUp ? 'Sign up' : 'Log in to your account'}</h1>
              <p className="auth-intro">{setupRequired
                ? 'This one-time setup is available only from the computer running the app.'
                : signUp
                  ? 'Create your account from the computer running the app.'
                  : 'Enter your credentials to continue to the dashboard.'}</p>
              <form className="auth-form" onSubmit={submit}>
                <label htmlFor="username">Username</label>
                <input id="username" name="username" type="text" autoComplete="username"
                  minLength="3" maxLength="32" required disabled={busy} />
                <label htmlFor="password">Password</label>
                <input id="password" name="password" type="password"
                  autoComplete={creatingAccount ? 'new-password' : 'current-password'}
                  minLength={creatingAccount ? 12 : undefined} maxLength="128" required disabled={busy} />
                {creatingAccount && <small className="password-hint">Use at least 12 characters. Usernames may contain letters, numbers, dots, underscores, and hyphens.</small>}
                {message && <p className="auth-error" role="alert">{message}</p>}
                <button className="btn auth-submit" type="submit" disabled={busy}>
                  {busy ? 'Please wait…' : setupRequired ? 'Create admin account' : signUp ? 'Sign up' : 'Log in'}
                </button>
              </form>
              {!setupRequired && (
                <p className="auth-switch">
                  {signUp ? 'Already have an account?' : 'New to Roadside Grill?'}
                  <button type="button" onClick={() => { setSignUp(!signUp); setMessage(''); }}>
                    {signUp ? 'Log in' : 'Sign up'}
                  </button>
                </p>
              )}
            </>
          )}
        </section>
      </div>
    </main>
  );
}

// ---------- Dashboard: key numbers + low-stock alerts ----------
function Dashboard({ dash }) {
  if (!dash) return <p className="empty">Loading your numbers…</p>;
  return (
    <>
      <h1>Good day, chef 👋</h1>
      <p className="sub">Here is how the grill is doing right now.</p>
      <div className="stats">
        <div className="stat red"><span>Cash on hand</span><b><CountUp value={dash.balance} money /></b></div>
        <div className="stat"><span>Sales today</span><b><CountUp value={dash.sales} money /></b></div>
        <div className="stat"><span>Orders today</span><b><CountUp value={dash.orders} /></b></div>
        <div className="stat"><span>Total expenses</span><b><CountUp value={dash.expense} money /></b></div>
      </div>
      <h2>Low-stock alerts</h2>
      {dash.alerts.length === 0
        ? <p className="empty">All ingredients are well stocked. 🎉</p>
        : <ul className="alerts">{dash.alerts.map((a) => <li key={a.id}>⚠️ {a.message}</li>)}</ul>}
    </>
  );
}

// ---------- Orders: pick a dish, set quantity, sell it ----------
function Orders({ menu, orders, act }) {
  const [qty, setQty] = useState({});
  const q = (id) => qty[id] || 1;
  return (
    <>
      <h1>Take an order</h1>
      <p className="sub">Selling a dish uses up ingredients and adds to your cash automatically.</p>
      <div className="menu">
        {menu.map((m) => (
          <div className="dish" key={m.id}>
            <div className="emoji">{m.emoji}</div>
            <h3>{m.name}</h3>
            <p className="price">{peso(m.price)}</p>
            <div className="stepper">
              <button onClick={() => setQty({ ...qty, [m.id]: Math.max(1, q(m.id) - 1) })}>−</button>
              <span>{q(m.id)}</span>
              <button onClick={() => setQty({ ...qty, [m.id]: q(m.id) + 1 })}>+</button>
            </div>
            <button className="btn" onClick={() => act(() => api('/orders', { menu_item_id: m.id, qty: q(m.id) }), 'Order placed')}>
              Place order
            </button>
          </div>
        ))}
      </div>
      <h2>Recent orders</h2>
      {orders.length === 0 ? <p className="empty">No orders yet. Place the first one above.</p> : (
        <table><thead><tr><th>#</th><th>Items</th><th>Total</th><th>Time</th></tr></thead>
          <tbody>{orders.map((o) => (
            <tr key={o.id}><td>{o.id}</td><td>{o.items}</td><td>{peso(o.total)}</td>
              <td>{new Date(o.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td></tr>
          ))}</tbody></table>
      )}
    </>
  );
}

// ---------- Inventory: stock levels with animated bars ----------
function Inventory({ ing }) {
  return (
    <>
      <h1>Inventory</h1>
      <p className="sub">Red bars mean it is time to reorder.</p>
      <div className="list">
        {ing.map((i) => {
          const low = i.stock <= i.reorder_level;
          const pct = Math.min(100, (i.stock / (i.reorder_level * 4)) * 100); // full bar = 4x reorder level
          return (
            <div className="row" key={i.id}>
              <div className="grow"><b>{i.name}</b><small>{i.supplier}</small></div>
              <div className="bar"><div className={low ? 'fill low' : 'fill'} style={{ width: pct + '%' }} /></div>
              <div className="qty">{Number(i.stock).toFixed(2)} {i.unit}{low && <em> low</em>}</div>
            </div>
          );
        })}
      </div>
    </>
  );
}

// ---------- Purchasing: order from suppliers and receive deliveries ----------
function Purchasing({ ing, po, act }) {
  const [id, setId] = useState('');
  const [qty, setQty] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    const ok = await act(() => api('/purchases', { ingredient_id: Number(id), qty: Number(qty) }), 'Purchase order created');
    if (ok) setQty('');
  };
  return (
    <>
      <h1>Purchasing</h1>
      <p className="sub">Order more stock, then mark it received when it arrives.</p>
      <form className="form" onSubmit={submit}>
        <select value={id} onChange={(e) => setId(e.target.value)} required>
          <option value="">Choose ingredient…</option>
          {ing.map((i) => <option key={i.id} value={i.id}>{i.name} ({peso(i.unit_cost)}/{i.unit})</option>)}
        </select>
        <input type="number" min="0.01" step="0.01" placeholder="Quantity" value={qty} onChange={(e) => setQty(e.target.value)} required />
        <button className="btn">Create purchase order</button>
      </form>
      {po.length === 0 ? <p className="empty">No purchase orders yet.</p> : (
        <table><thead><tr><th>#</th><th>Ingredient</th><th>Qty</th><th>Cost</th><th>Status</th><th /></tr></thead>
          <tbody>{po.map((p) => (
            <tr key={p.id}><td>{p.id}</td><td>{p.name}</td><td>{p.qty} {p.unit}</td><td>{peso(p.total_cost)}</td>
              <td><span className={'tag ' + p.status}>{p.status}</span></td>
              <td>{p.status === 'pending' &&
                <button className="btn small" onClick={() => act(() => api(`/purchases/${p.id}/receive`, {}), 'Delivery received')}>Receive</button>}</td></tr>
          ))}</tbody></table>
      )}
    </>
  );
}

// ---------- Cash flow: money in and out ----------
function Cash({ cash, dash }) {
  return (
    <>
      <h1>Cash flow</h1>
      <p className="sub">Every sale and every supplier payment, newest first.</p>
      {dash && <div className="stats two">
        <div className="stat green"><span>Money in</span><b><CountUp value={dash.income} money /></b></div>
        <div className="stat red"><span>Money out</span><b><CountUp value={dash.expense} money /></b></div>
      </div>}
      <div className="list">
        {cash.map((c) => (
          <div className="row" key={c.id}>
            <div className="grow"><b>{c.description}</b><small>{new Date(c.created_at).toLocaleString()}</small></div>
            <div className={'amt ' + c.type}>{c.type === 'income' ? '+' : '−'}{peso(c.amount)}</div>
          </div>
        ))}
      </div>
    </>
  );
}