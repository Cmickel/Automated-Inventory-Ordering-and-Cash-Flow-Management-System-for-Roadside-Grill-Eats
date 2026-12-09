import { useEffect, useState, useCallback } from 'react';
import './styles.css';
 
const peso = (n) => '₱' + Number(n).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
 
const num = (n) => String(Number(Number(n).toFixed(2)));
 
const api = async (url, body) => {
  let res;
  try {
    res = await fetch('/api' + url, body === undefined ? undefined : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
  } catch {
    throw new Error('Cannot reach the server. Is the API running?');
  }
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = { error: text.slice(0, 120) }; }
  if (!res.ok) {
    const error = new Error(data.error || data.message || data.sqlMessage || `Request failed (${res.status} ${res.statusText})`);
    error.status = res.status;
    throw error;
  }
  return data;
};
 
function CountUp({ value, money }) {
  const [v, setV] = useState(0);
  useEffect(() => {
    let raf, start;
    const step = (t) => {
      start = start ?? t;
      const p = Math.min((t - start) / 900, 1);
      setV(value * (1 - Math.pow(1 - p, 3)));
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
  const [collapsed, setCollapsed] = useState(false);
 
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
 
  const load = useCallback(async () => {
    try {
      const [dash, ing, menu, orders, po, cash] = await Promise.all(
        ['/dashboard', '/ingredients', '/menu', '/orders', '/purchases', '/cash'].map((u) => api(u)));
      setD({ dash, ing, menu, orders, po, cash });
    } catch (e) {
      if (e.status === 401) {
        setUser(null);
        setD({ dash: null, ing: [], menu: [], orders: [], po: [], cash: [] });
      } else {
 
        notify(e.message && e.status ? `Could not load data: ${e.message}` : 'Cannot reach the server. Start XAMPP MySQL and the API.', true);
      }
    }
  }, []);
  useEffect(() => { if (user) load(); }, [user, load]);
 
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
 
  const initials = user.username.slice(0, 2).toUpperCase();
 
  const alertCount = d.dash?.alerts?.length || 0;
 
  return (
    <div className="app">
      <aside className={'side' + (collapsed ? ' closed' : '')}>
        <div className="side-account">
          <div className="avatar">{initials}</div>
          <div className="account-text">
            <b>{user.username}</b>
            <button className="sign-out" onClick={signOut}>Sign out</button>
          </div>
        </div>
        <nav>
          {TABS.map(([id, icon, label]) => (
            <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>
              <span className="nav-icon">{icon}</span>
              <span className="nav-text">{label}</span>
              {id === 'dashboard' && alertCount > 0 && <i className="dot">{alertCount}</i>}
            </button>
          ))}
        </nav>
        <div className="brand">
          <span className="flame">🔥</span>
          <div className="brand-text">
            <b>Roadside Grill</b>
            <small>& Eats</small>
          </div>
        </div>
        <button className="sidebar-toggle" onClick={() => setCollapsed((c) => !c)}>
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
  const creatingAccount = setupRequired;
 
  const submit = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const credentials = { username: values.get('username'), password: values.get('password') };
    form.reset();
    setBusy(true);
    setMessage('');
    try {
      const endpoint = setupRequired ? '/auth/setup' : '/auth/login';
      const result = await api(endpoint, credentials);
      onAuthenticated(result.user);
    } catch (e) {
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  };
 
  return (
    <main className={`auth-page ${setupRequired ? 'auth-setup' : 'auth-login'}`}>
      <div className="auth-layout">
        <aside className="auth-showcase">
          <div className="auth-brand"><span className="flame">🔥</span><span>Roadside Grill <small>&amp; Eats</small></span></div>
          <div className="auth-showcase-copy">
            <span className="auth-eyebrow">{setupRequired ? 'FIRST-TIME SETUP' : 'RESTAURANT MANAGEMENT'}</span>
            <h2>{setupRequired ? 'A fresh start for your grill.' : 'Good food starts with a smooth service.'}</h2>
            <p>{setupRequired
              ? 'Create the administrator account to keep your restaurant operations private and protected.'
              : 'Your orders, inventory, purchasing, and cash flow are ready when you are.'}</p>
            <div className="auth-plates" aria-hidden="true"><span>🍳</span><span>🦐</span><span>🍗</span><span>🍜</span></div>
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
              <span className="auth-eyebrow">{setupRequired ? 'ADMINISTRATOR ACCESS' : 'ADMIN LOGIN'}</span>
              <h1 id="auth-title">{setupRequired ? 'Create the admin account' : 'Admin log in'}</h1>
              <p className="auth-intro">{setupRequired
                ? 'This one-time setup is available only from the computer running the app.'
                : 'This system is for the administrator only. Enter your credentials to continue.'}</p>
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
                  {busy ? 'Please wait…' : setupRequired ? 'Create admin account' : 'Log in'}
                </button>
              </form>
            </>
          )}
        </section>
      </div>
    </main>
  );
}
 
function Banner({ title, sub }) {
  return (
    <header className="banner">
      <div>
        <h1>{title}</h1>
        <p>{sub}</p>
      </div>
    </header>
  );
}
 
function Stat({ tone, icon, label, children }) {
  return (
    <div className={'stat ' + (tone || '')}>
      <span className="stat-icon" aria-hidden="true">{icon}</span>
      <div><span>{label}</span><b>{children}</b></div>
    </div>
  );
}
 
function Dashboard({ dash }) {
  if (!dash) return <p className="empty">Loading your numbers…</p>;
  const hour = new Date().getHours();
  const greet = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
 
  return (
    <>
      <Banner title={`${greet}, Boss`} sub="Here is how the grill is doing right now." />
      <div className="stats">
        <Stat tone="red" icon="💵" label="Cash on hand"><CountUp value={dash.balance} money /></Stat>
        <Stat icon="🧾" label="Sales today"><CountUp value={dash.sales} money /></Stat>
        <Stat tone="green" icon="🍽️" label="Orders today"><CountUp value={dash.orders} /></Stat>
        <Stat tone="red" icon="🚚" label="Total expenses"><CountUp value={dash.expense} money /></Stat>
      </div>
 
      <h2>Low-stock alerts</h2>
      {dash.alerts.length === 0 ? (
        <p className="empty">All ingredients are well stocked. 🎉</p>
      ) : (
        <ul className="alerts">
          {dash.alerts.map((a) => (
            <li key={a.id}><span aria-hidden="true">⚠️</span><span>{a.message}</span></li>
          ))}
        </ul>
      )}
    </>
  );
}
 
const MENU_LAYOUT = [
  {
    category: 'Sizzling Platter',
    items: [
      { id: 1, emoji: '🍳', name: 'Pork Sisig w/ Egg', desc: '2-3 persons', price: 260 },
      { id: 2, emoji: '🦑', name: 'Squid Rings', desc: '', price: 280 },
      { id: 3, emoji: '🍚', name: 'Pork Sisig w/ Rice', desc: '', price: 150 },
      { id: 4, emoji: '🦐', name: 'Garlic Butter Shrimp', desc: '', price: 320 },
      { id: 5, emoji: '🥘', name: 'Pinakbet w/ Pork', desc: '', price: 190 },
      { id: 6, emoji: '🍗', name: 'Chicken Buffalo Wings', desc: '', price: 300 },
      { id: 7, emoji: '🥗', name: 'Chopsuey', desc: '', price: 350 },
      { id: 8, emoji: '🐟', name: 'Tinolang Isda Malasugue', desc: '', price: 300 },
      { id: 9, emoji: '🐟', name: 'Tinolang Tuna', desc: '', price: 180 },
      { id: 10, emoji: '🥣', name: 'Pork Sinigang', desc: '', price: 300 },
      { id: 11, emoji: '🦐', name: 'Shrimp Sinigang', desc: '', price: 310 },
      { id: 12, emoji: '🍜', name: 'Bihon Guisado', desc: '', price: 210 },
      { id: 13, emoji: '🍜', name: 'Bam-e Guisado', desc: '', price: 210 },
      { id: 14, emoji: '🍜', name: 'Sotanghon Guisado', desc: '', price: 210 },
      { id: 15, emoji: '🍲', name: 'Lomi', desc: '4-5 persons', price: 310 },
    ],
  },
  {
    category: 'Short Orders',
    subtitle: '(Morning & Evening until 9PM)',
    items: [
      { id: 16, emoji: '🍗', name: 'Buttered Chicken', desc: '5-6 pcs', price: 345 },
      { id: 17, emoji: '🥟', name: 'Lumpia Shanghai', desc: '10 pcs', price: 130 },
      { id: 18, emoji: '🐟', name: 'Bangus Boneless', desc: 'Deep Fried', price: 250 },
      { id: 19, emoji: '🥗', name: 'Kinilaw', desc: '', price: 200 },
    ],
  },
  {
    category: 'Desserts',
    items: [
      { id: 20, emoji: '🍮', name: 'Leche Flan', desc: '', price: 110 },
      { id: 21, emoji: '🍹', name: 'Mango Float', desc: '', price: 150 },
    ],
  },
  {
    category: 'Beverage',
    items: [
      { id: 22, emoji: '🍋', name: 'Iced Tea w/ Fresh Lemon', desc: '', price: 170 },
    ],
  },
];
 
const goTo = (id) => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
 
function Orders({ menu, orders, act }) {
  const [qty, setQty] = useState({});
  const q = (id) => qty[id] || 1;
 
  const [cart, setCart] = useState({});
  const [placing, setPlacing] = useState(false);
 
  const menuData = MENU_LAYOUT
    .map((sec) => ({
      ...sec,
      items: sec.items
        .map((it) => {
          const db = menu.find((m) => m.name === it.name);
          return db ? { ...it, id: db.id, price: Number(db.price), emoji: db.emoji || it.emoji } : null;
        })
        .filter(Boolean),
    }))
    .filter((sec) => sec.items.length > 0);
  const missing = MENU_LAYOUT.flatMap((s) => s.items).length - menuData.flatMap((s) => s.items).length;
 
  const allItems = menuData.flatMap((s) => s.items);
  const cartLines = Object.entries(cart).map(([id, n]) => ({
    ...allItems.find((m) => m.id === Number(id)), n,
  }));
  const cartTotal = cartLines.reduce((sum, l) => sum + l.price * l.n, 0);
  const cartCount = cartLines.reduce((sum, l) => sum + l.n, 0);
 
  const addToCart = (m) => {
    setCart({ ...cart, [m.id]: (cart[m.id] || 0) + q(m.id) });
    setQty({ ...qty, [m.id]: 1 });
  };
  const changeLine = (id, delta) => {
    const next = { ...cart, [id]: cart[id] + delta };
    if (next[id] <= 0) delete next[id];
    setCart(next);
  };
  const cancelLine = (id) => {
    const next = { ...cart };
    delete next[id];
    setCart(next);
  };
 
  const placeOrder = async () => {
    setPlacing(true);
    const left = { ...cart };
    const ok = await act(async () => {
      for (const [id, n] of Object.entries(cart)) {
        await api('/orders', { menu_item_id: Number(id), qty: n });
        delete left[id];
      }
    }, 'Order placed!');
    setCart(ok ? {} : left);
    setPlacing(false);
  };
 
  return (
    <>
      <header className="hero">
        <div className="hero-copy">
          <h1>Roadside Grill &amp; Eats</h1>
          <p>Sizzling platters, Filipino comfort food and cold drinks, cooked fresh to order.</p>
          <div className="hero-actions">
            <button className="hero-btn primary" onClick={() => goTo('menu')}>Browse the menu</button>
            <button className="hero-btn" onClick={() => goTo('your-order')}>
              Your order{cartCount > 0 ? ` (${cartCount})` : ''}
            </button>
          </div>
        </div>
        <div className="hero-plates" aria-hidden="true">
          <span className="plate p1">🍳</span>
          <span className="plate p2">🦐</span>
          <span className="plate p3">🍗</span>
        </div>
      </header>
 
      <div id="menu" className="menu-intro">
        <h2>Our menu</h2>
        <p>Pick a quantity and press Done for each dish, then press Order at the bottom.</p>
      </div>
 
      {menu.length > 0 && missing > 0 && (
        <p className="empty">
          {missing} dish{missing === 1 ? ' is' : 'es are'} hidden because {missing === 1 ? 'it is' : 'they are'} not in your database.
          Re-import roadside_grill.sql in phpMyAdmin, then refresh this page.
        </p>
      )}
 
      <div className="cats" role="navigation" aria-label="Menu categories">
        {menuData.map((section, idx) => (
          <button key={idx} className="chip" onClick={() => goTo(`cat-${idx}`)}>{section.category}</button>
        ))}
      </div>
 
      {menuData.map((section, idx) => (
        <section key={idx} id={`cat-${idx}`} className="menu-section">
          <h2 className="menu-category-title">{section.category}</h2>
          {section.subtitle && <p className="menu-subtitle">{section.subtitle}</p>}
 
          <div className="menu">
            {section.items.map((m) => (
              <article className={'dish' + (cart[m.id] ? ' picked' : '')} key={m.id}>
                <div className="dish-media">
                  <div className="tile" role="img" aria-label={m.name}>{m.emoji}</div>
                  <span className="price">{peso(m.price)}</span>
                  {cart[m.id] > 0 && <span className="in-cart">✓ {cart[m.id]} in your order</span>}
                </div>
                <div className="dish-body">
                  <h3>{m.name}</h3>
                  <p className="dish-desc">{m.desc || '\u00A0'}</p>
                  <div className="dish-actions">
                    <div className="stepper">
                      <button aria-label={`Fewer ${m.name}`} onClick={() => setQty({ ...qty, [m.id]: Math.max(1, q(m.id) - 1) })}>−</button>
                      <span>{q(m.id)}</span>
                      <button aria-label={`More ${m.name}`} onClick={() => setQty({ ...qty, [m.id]: q(m.id) + 1 })}>+</button>
                    </div>
                    <button className="btn" onClick={() => addToCart(m)}>Done</button>
                  </div>
                </div>
              </article>
            ))}
          </div>
        </section>
      ))}
 
      <section id="your-order" className="cart">
        <h2>Your Order</h2>
        {cartLines.length === 0 ? (
          <p className="empty">Nothing yet. Press Done on a dish to add it.</p>
        ) : (
          <>
            <div className="list">
              {cartLines.map((l) => (
                <div className="row" key={l.id}>
                  <div className="cart-tile" aria-hidden="true">{l.emoji}</div>
                  <div className="grow"><b>{l.name}</b><small>{peso(l.price)} each</small></div>
                  <div className="stepper">
                    <button aria-label={`Fewer ${l.name}`} onClick={() => changeLine(l.id, -1)}>−</button>
                    <span>{l.n}</span>
                    <button aria-label={`More ${l.name}`} onClick={() => changeLine(l.id, 1)}>+</button>
                  </div>
                  <div className="amt">{peso(l.price * l.n)}</div>
                  <button className="cancel-btn" onClick={() => cancelLine(l.id)} aria-label={`Cancel ${l.name}`}>✕</button>
                </div>
              ))}
            </div>
            <div className="cart-total"><span>Total</span><b>{peso(cartTotal)}</b></div>
            <button className="btn place-order" disabled={placing} onClick={placeOrder}>
              {placing ? 'Placing order…' : `Order · ${peso(cartTotal)}`}
            </button>
          </>
        )}
      </section>
 
      {cartLines.length > 0 && (
        <div className="order-bar">
          <span>{cartCount} {cartCount === 1 ? 'item' : 'items'} · <b>{peso(cartTotal)}</b></span>
          <button onClick={() => goTo('your-order')}>View order</button>
        </div>
      )}
 
      <h2>Recent Orders</h2>
      {orders.length === 0 ? <p className="empty">No orders yet. Start adding from the menu above!</p> : (
        <table>
          <thead>
            <tr><th>#</th><th>Items</th><th>Total</th><th>Time</th></tr>
          </thead>
          <tbody>
            {orders.map((o) => (
              <tr key={o.id}>
                <td>{o.id}</td>
                <td>{o.items}</td>
                <td>{peso(o.total)}</td>
                <td>{new Date(o.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
 
function Inventory({ ing }) {
  const [filter, setFilter] = useState('');
  const isLow = (i) => Number(i.stock) <= Number(i.reorder_level);
  const lowCount = ing.filter(isLow).length;
  const shown = ing.filter((i) => i.name.toLowerCase().includes(filter.trim().toLowerCase()));
 
  return (
    <>
      <Banner title="Kitchen Inventory" sub="Monitor raw ingredients. Red bars mean it's time to restock." />
 
      <div className="inv-top">
        <div className="pill-stats">
          <span>{ing.length} ingredients</span>
          <span className={lowCount > 0 ? 'warn' : 'good'}>{lowCount} running low</span>
        </div>
        <input className="search" type="search" placeholder="Search ingredients…"
          value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Search ingredients" />
      </div>
 
      <div className="list">
        {shown.map((i) => {
          const low = isLow(i);
          const pct = Math.min(100, (i.stock / (i.reorder_level * 3)) * 100);
          return (
            <div className="row inventory-row" key={i.id}>
              <div className="grow">
                <b>{i.name}</b>
                <small>Reorder at {num(i.reorder_level)} {i.unit}</small>
              </div>
              <span className={'tag ' + (low ? 'low' : 'ok')}>{low ? 'Low' : 'In stock'}</span>
              <div className="bar">
                <div className={low ? 'fill low' : 'fill'} style={{ width: pct + '%' }} />
              </div>
              <div className="qty">
                <span className="stock-number">{num(i.stock)}</span> {i.unit}
              </div>
            </div>
          );
        })}
      </div>
      {shown.length === 0 && <p className="empty">No ingredient matches “{filter}”.</p>}
    </>
  );
}
 
function Purchasing({ ing, po, act }) {
  const [id, setId] = useState('');
  const [qty, setQty] = useState('');
  const chosen = ing.find((i) => String(i.id) === String(id));
  const estimate = chosen && qty ? Number(chosen.unit_cost) * Number(qty) : 0;
 
  const submit = async (e) => {
    e.preventDefault();
    const ok = await act(() => api('/purchases', { ingredient_id: Number(id), qty: Number(qty) }), 'Purchase order created');
    if (ok) setQty('');
  };
 
  return (
    <>
      <Banner title="Restock Supply" sub="Order fresh ingredients. Mark them as received when they arrive." />
 
      <form className="form-card" onSubmit={submit}>
        <div className="field">
          <label htmlFor="po-ing">Ingredient</label>
          <select id="po-ing" value={id} onChange={(e) => setId(e.target.value)} required>
            <option value="">Choose ingredient to order…</option>
            {ing.map((i) => (
              <option key={i.id} value={i.id}>{i.name} ({peso(i.unit_cost)}/{i.unit})</option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="po-qty">Quantity{chosen ? ` (${chosen.unit})` : ''}</label>
          <input id="po-qty" type="number" min="1" step="1" placeholder="0"
            value={qty} onChange={(e) => setQty(e.target.value)} required />
        </div>
        <div className="field">
          <label>Estimated cost</label>
          <div className="estimate">{peso(estimate)}</div>
        </div>
        <button className="btn">Create order</button>
      </form>
 
      {po.length === 0 ? <p className="empty">No pending purchase orders. Stock is looking good!</p> : (
        <table>
          <thead>
            <tr><th>#</th><th>Ingredient</th><th>Qty</th><th>Cost</th><th>Status</th><th /></tr>
          </thead>
          <tbody>
            {po.map((p) => (
              <tr key={p.id}>
                <td>{p.id}</td>
                <td>{p.name}</td>
                <td>{num(p.qty)} {p.unit}</td>
                <td>{peso(p.total_cost)}</td>
                <td><span className={'tag ' + p.status}>{p.status}</span></td>
                <td>
                  {p.status === 'pending' && (
                    <button className="btn small" onClick={() => act(() => api(`/purchases/${p.id}/receive`, {}), 'Delivery received')}>
                      Receive
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
 
function Cash({ cash, dash }) {
  return (
    <>
      <Banner title="Cash flow" sub="Every sale and every restocking payment, newest first." />
 
      {dash && (
        <div className="stats two">
          <Stat tone="green" icon="⬆️" label="Money in"><CountUp value={dash.income} money /></Stat>
          <Stat tone="red" icon="⬇️" label="Money out"><CountUp value={dash.expense} money /></Stat>
        </div>
      )}
 
      {cash.length === 0 && <p className="empty">No transactions yet.</p>}
      <div className="list">
        {cash.map((c) => (
          <div className="row" key={c.id}>
            <span className={'cash-icon ' + c.type} aria-hidden="true">{c.type === 'income' ? '+' : '−'}</span>
            <div className="grow"><b>{c.description}</b><small>{new Date(c.created_at).toLocaleString()}</small></div>
            <div className={'amt ' + c.type}>{c.type === 'income' ? '+' : '−'}{peso(c.amount)}</div>
          </div>
        ))}
      </div>
    </>
  );
}