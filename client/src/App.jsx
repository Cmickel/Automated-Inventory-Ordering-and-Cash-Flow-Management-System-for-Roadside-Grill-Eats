import { useEffect, useState, useCallback, useRef } from 'react';
import './styles.css';
 
const peso = (n) => '₱' + Number(n).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
 
const num = (n) => String(Number(Number(n).toFixed(2)));
 
const api = async (url, body, method) => {
  const requestMethod = method || (body === undefined ? 'GET' : 'POST');
  let res;
  try {
    res = await fetch('/api' + url, body === undefined
      ? { method: requestMethod }
      : {
          method: requestMethod,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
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
  ['dashboard', '📊', 'Dashboard'], ['orders', '🧾', 'Orders'], ['billing', '💳', 'Billing'],
  ['inventory', '📦', 'Inventory'], ['records', '🗂️', 'Records'],
  ['purchasing', '🚚', 'Purchasing'], ['cash', '💰', 'Cash Flow'],
];
 
export default function App() {
  const [tab, setTab] = useState('dashboard');
  const [d, setD] = useState({ dash: null, ing: [], menu: [], orders: [], po: [], cash: [] });
  const [toast, setToast] = useState(null);
  const [user, setUser] = useState(null);
  const [authStatus, setAuthStatus] = useState('checking');
  const [setupRequired, setSetupRequired] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
 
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
      if (user.role === 'customer') {
        const [menu, orders] = await Promise.all([api('/menu'), api('/customer/orders')]);
        setD({ dash: null, ing: [], menu, orders, po: [], cash: [] });
        return;
      }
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
  }, [user]);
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
      setConfirmSignOut(false);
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
  if (user.role === 'customer') {
    return (
      <>
        <div className="customer-shell">
          <header className="customer-header">
            <b>🔥 Roadside Grill <small>&amp; Eats</small></b>
            <div><span>{user.username}</span><button className="sign-out" onClick={() => setConfirmSignOut(true)}>Sign out</button></div>
          </header>
          <main className="page customer-page">
            <Orders menu={d.menu} orders={d.orders} act={act} customerView />
          </main>
          {toast && <div className={'toast' + (toast.bad ? ' bad' : '')}>{toast.msg}</div>}
        </div>
        {confirmSignOut && (
          <ConfirmationDialog
            title="Sign out?"
            message="You’ll need to sign in again to place orders or view your bills."
            confirmLabel="Sign out"
            onCancel={() => setConfirmSignOut(false)}
            onConfirm={signOut}
          />
        )}
      </>
    );
  }
 
  const initials = user.username.slice(0, 2).toUpperCase();
 
  const alertCount = d.dash?.alerts?.length || 0;
 
  return (
    <>
    <div className="app">
      <aside className={'side' + (collapsed ? ' closed' : '')}>
        <div className="side-account">
          <div className="avatar">{initials}</div>
          <div className="account-text">
            <b>{user.username}</b>
            <button className="sign-out" onClick={() => setConfirmSignOut(true)}>Sign out</button>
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
        {tab === 'billing' && <Billing orders={d.orders} />}
        {tab === 'inventory' && <Inventory ing={d.ing} />}
        {tab === 'records' && <Records ing={d.ing} menu={d.menu} act={act} />}
        {tab === 'purchasing' && <Purchasing ing={d.ing} po={d.po} act={act} />}
        {tab === 'cash' && <Cash cash={d.cash} dash={d.dash} />}
      </main>
 
      {toast && <div className={'toast' + (toast.bad ? ' bad' : '')}>{toast.msg}</div>}
    </div>
    {confirmSignOut && (
      <ConfirmationDialog
        title="Sign out?"
        message="You’ll need to sign in again to access the restaurant workspace."
        confirmLabel="Sign out"
        onCancel={() => setConfirmSignOut(false)}
        onConfirm={signOut}
      />
    )}
    </>
  );
}

function ConfirmationDialog({ title, message, confirmLabel, onCancel, onConfirm }) {
  const confirmRef = useRef(null);

  useEffect(() => {
    confirmRef.current?.focus();
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') onCancel();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onCancel]);

  return (
    <div className="confirmation-backdrop" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onCancel();
    }}>
      <section className="confirmation-dialog" role="alertdialog" aria-modal="true"
        aria-labelledby="confirmation-title" aria-describedby="confirmation-message">
        <span className="confirmation-icon" aria-hidden="true">✓</span>
        <h2 id="confirmation-title">{title}</h2>
        <p id="confirmation-message">{message}</p>
        <div className="confirmation-actions">
          <button type="button" className="confirmation-cancel" onClick={onCancel}>Cancel</button>
          <button ref={confirmRef} type="button" className="confirmation-confirm" onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </section>
    </div>
  );
}
 
function AuthScreen({ setupRequired, onAuthenticated, checking, error, onRetry }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [authMode, setAuthMode] = useState('customer-signin');
  const creatingAccount = setupRequired || authMode.endsWith('create');
  const adminAccess = setupRequired || authMode.startsWith('admin');
 
  const switchMode = (mode) => {
    setAuthMode(mode);
    setMessage('');
  };

  const showcase = setupRequired
    ? {
        eyebrow: 'ADMIN SETUP',
        title: 'Protected admin setup',
        text: 'Create the first admin account with your security code.',
      }
    : adminAccess
      ? {
          eyebrow: 'ADMIN ACCESS',
          title: 'Management access',
          text: 'Admin sign-in and account creation require the security code.',
        }
      : creatingAccount
        ? {
            eyebrow: 'CUSTOMER ACCOUNT',
            title: 'Create your account',
            text: 'Use a username and password to place orders.',
          }
        : {
            eyebrow: 'CUSTOMER SIGN-IN',
            title: 'Fresh food, made for you.',
            text: 'Sign in to browse the menu and place an order.',
          };

  const submit = async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    const credentials = {
      username: values.get('username'),
      password: values.get('password'),
      ...(!setupRequired ? { role: adminAccess ? 'admin' : 'customer' } : {}),
      ...(adminAccess ? { admin_access_code: values.get('admin_access_code') } : {}),
    };

    form.reset();
    setBusy(true);
    setMessage('');
    try {
      const endpoint = setupRequired ? '/auth/setup' : creatingAccount ? '/auth/register' : '/auth/login';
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
            <span className="auth-eyebrow">{showcase.eyebrow}</span>
            <h2>{showcase.title}</h2>
            <p>{showcase.text}</p>
            <div className="auth-plates" aria-hidden="true"><span>🍳</span><span>🦐</span><span>🍗</span><span>🍜</span></div>
          </div>
        </aside>
 
        <section key={setupRequired ? 'setup' : authMode} className="auth-card" aria-labelledby="auth-title">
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
              <span className="auth-eyebrow">{showcase.eyebrow}</span>
              <h1 id="auth-title">
                {setupRequired
                  ? 'Create the admin account'
                  : adminAccess
                    ? creatingAccount ? 'Create admin account' : 'Admin sign in'
                    : creatingAccount ? 'Create customer account' : 'Sign in'}
              </h1>
              <p className="auth-intro">
                {setupRequired
                  ? 'Set the admin username, password, and security code.'
                  : adminAccess
                    ? creatingAccount
                      ? 'Enter the admin security code to create an account.'
                      : 'Enter the admin security code to continue.'
                    : creatingAccount
                      ? 'Choose a username and password.'
                      : 'Welcome back.'}
              </p>
              {!setupRequired && (
                <div className="auth-access-switch" role="group" aria-label="Choose account type">
                  <button type="button"
                    className={!adminAccess ? 'active' : ''}
                    aria-pressed={!adminAccess}
                    onClick={() => switchMode(creatingAccount ? 'customer-create' : 'customer-signin')}>
                    Customer
                  </button>
                  <button type="button"
                    className={adminAccess ? 'active' : ''}
                    aria-pressed={adminAccess}
                    onClick={() => switchMode(creatingAccount ? 'admin-create' : 'admin-signin')}>
                    Admin
                  </button>
                </div>
              )}
              <form className="auth-form" onSubmit={submit}>
                <label htmlFor="username">Username</label>
                <input id="username" name="username" type="text" autoComplete="username"
                  minLength="3" maxLength="32" pattern="[A-Za-z0-9._\-]{3,32}"
                  autoCapitalize="none" spellCheck="false" required disabled={busy} />
                <label htmlFor="password">Password</label>
                <input id="password" name="password" type="password"
                  autoComplete={creatingAccount ? 'new-password' : 'current-password'}
                  minLength={creatingAccount ? 12 : undefined} maxLength="128" required disabled={busy} />
                {creatingAccount && <small className="password-hint">Password must be at least 12 characters.</small>}
                {adminAccess && (
                  <>
                    <label htmlFor="admin-access-code">Admin security code</label>
                    <input id="admin-access-code" name="admin_access_code" type="password"
                      autoComplete="off" maxLength="128" required disabled={busy} />
                  </>
                )}
                {message && <p className="auth-error" role="alert">{message}</p>}
                <button className="btn auth-submit" type="submit" disabled={busy}>
                  {busy ? 'Please wait…' : setupRequired ? 'Create admin account' : creatingAccount ? 'Create account' : 'Sign in'}
                </button>
              </form>
              {!setupRequired && (
                <p className="auth-account-switch">
                  {creatingAccount ? 'Already have an account?' : 'Need an account?'}
                  <button type="button" onClick={() => switchMode(
                    adminAccess
                      ? creatingAccount ? 'admin-signin' : 'admin-create'
                      : creatingAccount ? 'customer-signin' : 'customer-create'
                  )}>
                    {creatingAccount
                      ? adminAccess ? 'Admin sign in' : 'Sign in'
                      : adminAccess ? 'Create admin account' : 'Create customer account'}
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

function Billing({ orders }) {
  const totals = orders.reduce((result, order) => {
    const method = order.payment_method || 'cash';
    const total = Number(order.calculated_total ?? order.total);
    result[method] += total;
    result.total += total;
    return result;
  }, { total: 0, cash: 0, card: 0, gcash: 0 });

  return (
    <>
      <Banner title="Billing" sub="Review customer bills and payment methods." />
      <div className="stats billing-stats">
        <Stat tone="red" icon="💳" label="Total billed"><CountUp value={totals.total} money /></Stat>
        <Stat icon="💵" label="Cash"><CountUp value={totals.cash} money /></Stat>
        <Stat tone="green" icon="💳" label="Card"><CountUp value={totals.card} money /></Stat>
        <Stat tone="red" icon="📱" label="GCash / Wallet"><CountUp value={totals.gcash} money /></Stat>
      </div>

      <h2>Customer billing history</h2>
      {orders.length === 0 ? (
        <p className="empty">No customer bills have been placed yet.</p>
      ) : (
        <div className="billing-table-wrap">
          <table>
            <thead>
              <tr>
                <th>Bill #</th><th>Customer</th><th>Items</th><th>Payment</th><th>Total</th><th>Status</th><th>Time</th>
              </tr>
            </thead>
            <tbody>
              {orders.map((order) => (
                <tr key={order.id}>
                  <td>#{order.id}</td>
                  <td>{order.customer || 'Walk-in'}</td>
                  <td>{order.items}</td>
                  <td>{order.payment_label || (order.payment_method === 'gcash' ? 'GCash / Wallet'
                    : order.payment_method === 'card' ? 'Card' : 'Cash')}</td>
                  <td><b>{peso(order.calculated_total ?? order.total)}</b></td>
                  <td><span className="payment-status">Paid</span></td>
                  <td>{new Date(order.created_at).toLocaleString([], {
                    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
                  })}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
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
 
function Orders({ menu, orders, act, showRecentOrders = true, customerView = false }) {
  const [qty, setQty] = useState({});
  const q = (id) => qty[id] || 1;
 
  const [cart, setCart] = useState({});
  const [placing, setPlacing] = useState(false);
  const [confirmOrder, setConfirmOrder] = useState(false);
  const [paymentMethod, setPaymentMethod] = useState('cash');
 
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
    const paymentMessage = customerView
      ? `Order placed. Payment: ${paymentMethod === 'gcash' ? 'GCash' : paymentMethod === 'card' ? 'Card' : 'Cash'}`
      : `Order placed. Payment: ${paymentMethod === 'gcash' ? 'GCash' : paymentMethod === 'card' ? 'Card' : 'Cash'}`;
    const ok = await act(async () => {
      if (customerView) {
        await api('/orders', {
          items: cartLines.map((line) => ({ menu_item_id: line.id, qty: line.n })),
          payment_method: paymentMethod,
        });
      } else {
        for (const [id, n] of Object.entries(cart)) {
          await api('/orders', { menu_item_id: Number(id), qty: n, payment_method: paymentMethod });
          delete left[id];
        }
      }
    }, paymentMessage);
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
        <p>{customerView ? 'Choose your dishes and add them to your order.' : 'Pick a quantity and press Done for each dish, then press Order at the bottom.'}</p>
      </div>
 
      {!customerView && menu.length > 0 && missing > 0 && (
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
        <h2>Billing summary</h2>
        {cartLines.length === 0 ? (
          <p className="empty">{customerView ? 'Add a dish from the menu to see your bill.' : 'Nothing yet. Press Done on a dish to add it.'}</p>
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
            <div className="billing-payment">
                <div className="billing-payment-heading">
                  <span>Payment method</span>
                  <small>Choose how you’ll pay</small>
                </div>
                <div className="payment-options" role="radiogroup" aria-label="Payment method">
                  {[
                    ['cash', '💵', 'Cash', 'Pay at the counter'],
                    ['card', '💳', 'Card', 'Debit or credit card'],
                    ['gcash', '📱', 'GCash / Wallet', 'Online wallet'],
                  ].map(([value, icon, label, detail]) => (
                    <button key={value} type="button" role="radio"
                      aria-checked={paymentMethod === value}
                      className={'payment-option' + (paymentMethod === value ? ' selected' : '')}
                      onClick={() => setPaymentMethod(value)}>
                      <span className="payment-option-icon" aria-hidden="true">{icon}</span>
                      <span className="payment-option-copy">
                        <b>{label}</b>
                        <small>{detail}</small>
                      </span>
                      <span className="payment-option-check" aria-hidden="true">✓</span>
                    </button>
                  ))}
                </div>
            </div>
            <div className="cart-total"><span>Total</span><b>{peso(cartTotal)}</b></div>
            <button className="btn place-order" disabled={placing} onClick={() => setConfirmOrder(true)}>
              {placing ? 'Placing order…' : `Place order · ${peso(cartTotal)}`}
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
 
      {showRecentOrders && (
        <>
          <h2>{customerView ? 'Billing history' : 'Recent Orders'}</h2>
          {orders.length === 0 ? <p className="empty">{customerView ? 'Your bills will appear here after checkout.' : 'No orders yet. Start adding from the menu above!'}</p> : (
            <table>
              <thead>
                <tr>
                  <th>Bill #</th><th>Items</th><th>Total</th>
                  {!customerView && <th>Customer</th>}
                  <th>Payment</th><th>Status</th><th>Time</th>
                </tr>
              </thead>
              <tbody>
                {orders.map((o) => (
                  <tr key={o.id}>
                    <td>{o.id}</td>
                    <td>{o.items}</td>
                    <td>{peso(o.calculated_total ?? o.total)}</td>
                    {!customerView && <td>{o.customer || 'Walk-in'}</td>}
                    <td>{o.payment_label || (o.payment_method === 'gcash' ? 'GCash / Online wallet'
                      : o.payment_method === 'card' ? 'Card' : 'Cash')}</td>
                    <td><span className="payment-status">Paid</span></td>
                    <td>{new Date(o.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {confirmOrder && (
            <ConfirmationDialog
              title="Confirm your order?"
              message={`${cartCount} ${cartCount === 1 ? 'item' : 'items'} · ${peso(cartTotal)} · ${
                paymentMethod === 'gcash' ? 'GCash / Online wallet' : paymentMethod === 'card' ? 'Card' : 'Cash'
              }`}
              confirmLabel="Confirm order"
              onCancel={() => setConfirmOrder(false)}
              onConfirm={() => {
                setConfirmOrder(false);
                placeOrder();
              }}
            />
          )}
        </>
      )}
    </>
  );
}

function Records({ ing, menu, act }) {
  const [recordType, setRecordType] = useState('ingredient');
  const [editing, setEditing] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [form, setForm] = useState({
    name: '', unit: '', stock: '', reorder_level: '', unit_cost: '', price: '', emoji: '',
  });

  const emptyForm = () => ({
    name: '', unit: '', stock: '', reorder_level: '', unit_cost: '', price: '', emoji: '',
  });
  const reset = () => {
    setEditing(null);
    setForm(emptyForm());
  };
  const changeType = (type) => {
    setRecordType(type);
    reset();
  };
  const startEdit = (record) => {
    setEditing(record);
    setForm(recordType === 'ingredient'
      ? {
          name: record.name,
          unit: record.unit,
          stock: record.stock,
          reorder_level: record.reorder_level,
          unit_cost: record.unit_cost,
          price: '',
          emoji: '',
        }
      : {
          name: record.name,
          unit: '',
          stock: '',
          reorder_level: '',
          unit_cost: '',
          price: record.price,
          emoji: record.emoji,
        });
  };
  const submit = async (event) => {
    event.preventDefault();
    const isIngredient = recordType === 'ingredient';
    const payload = isIngredient
      ? {
          name: form.name.trim(),
          unit: form.unit.trim(),
          stock: Number(form.stock),
          reorder_level: Number(form.reorder_level),
          unit_cost: Number(form.unit_cost),
        }
      : {
          name: form.name.trim(),
          price: Number(form.price),
          emoji: form.emoji.trim(),
        };
    const base = isIngredient ? '/ingredients' : '/menu-items';
    const endpoint = editing ? `${base}/${editing.id}` : base;
    const ok = await act(
      () => api(endpoint, payload, editing ? 'PUT' : 'POST'),
      editing ? 'Record updated' : 'Record added',
    );
    if (ok) reset();
  };
  const deleteRecord = async () => {
    const base = deleteTarget.type === 'ingredient' ? '/ingredients' : '/menu-items';
    const ok = await act(
      () => api(`${base}/${deleteTarget.id}`, undefined, 'DELETE'),
      'Record deleted',
    );
    if (ok) setDeleteTarget(null);
  };

  const isIngredient = recordType === 'ingredient';
  const records = isIngredient ? ing : menu;

  return (
    <>
      <Banner title="Record Management" sub="Add, update, and remove ingredients or menu items." />
      <div className="record-tabs" role="group" aria-label="Record type">
        <button type="button" className={isIngredient ? 'active' : ''}
          aria-pressed={isIngredient} onClick={() => changeType('ingredient')}>
          Ingredients
        </button>
        <button type="button" className={!isIngredient ? 'active' : ''}
          aria-pressed={!isIngredient} onClick={() => changeType('menu')}>
          Menu items
        </button>
      </div>

      <form className="record-form" onSubmit={submit}>
        <div className="record-form-heading">
          <div>
            <h2>{editing ? 'Edit record' : `Add ${isIngredient ? 'ingredient' : 'menu item'}`}</h2>
            <p>{editing ? 'Update the selected record.' : 'Create a new record for the restaurant.'}</p>
          </div>
          {editing && <button type="button" className="record-cancel" onClick={reset}>Cancel edit</button>}
        </div>
        <div className="record-fields">
          <div className="field">
            <label htmlFor="record-name">{isIngredient ? 'Ingredient name' : 'Menu item name'}</label>
            <input id="record-name" value={form.name} maxLength="60" required
              onChange={(event) => setForm({ ...form, name: event.target.value })} />
          </div>
          {isIngredient ? (
            <>
              <div className="field">
                <label htmlFor="record-unit">Unit</label>
                <input id="record-unit" value={form.unit} maxLength="10" required
                  onChange={(event) => setForm({ ...form, unit: event.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="record-stock">Current stock</label>
                <input id="record-stock" type="number" min="0" step="0.01" value={form.stock} required
                  onChange={(event) => setForm({ ...form, stock: event.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="record-reorder">Reorder level</label>
                <input id="record-reorder" type="number" min="0" step="0.01" value={form.reorder_level} required
                  onChange={(event) => setForm({ ...form, reorder_level: event.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="record-cost">Unit cost</label>
                <input id="record-cost" type="number" min="0" step="0.01" value={form.unit_cost} required
                  onChange={(event) => setForm({ ...form, unit_cost: event.target.value })} />
              </div>
            </>
          ) : (
            <>
              <div className="field">
                <label htmlFor="record-price">Price</label>
                <input id="record-price" type="number" min="0" step="0.01" value={form.price} required
                  onChange={(event) => setForm({ ...form, price: event.target.value })} />
              </div>
              <div className="field">
                <label htmlFor="record-emoji">Emoji</label>
                <input id="record-emoji" value={form.emoji} maxLength="8" required
                  onChange={(event) => setForm({ ...form, emoji: event.target.value })} />
              </div>
            </>
          )}
        </div>
        <button className="btn record-submit">{editing ? 'Save changes' : 'Add record'}</button>
      </form>

      <div className="record-table-wrap">
        <table className="record-table">
          <thead>
            <tr>
              {isIngredient
                ? <><th>Name</th><th>Stock</th><th>Reorder</th><th>Unit cost</th><th>Actions</th></>
                : <><th>Item</th><th>Price</th><th>Emoji</th><th>Actions</th></>}
            </tr>
          </thead>
          <tbody>
            {records.map((record) => (
              <tr key={record.id}>
                {isIngredient ? (
                  <>
                    <td><b>{record.name}</b><small>{record.unit}</small></td>
                    <td>{num(record.stock)} {record.unit}</td>
                    <td>{num(record.reorder_level)} {record.unit}</td>
                    <td>{peso(record.unit_cost)}</td>
                  </>
                ) : (
                  <>
                    <td><b>{record.name}</b></td>
                    <td>{peso(record.price)}</td>
                    <td><span className="record-emoji">{record.emoji}</span></td>
                  </>
                )}
                <td>
                  <div className="record-actions">
                    <button type="button" className="record-edit" onClick={() => startEdit(record)}>Edit</button>
                    <button type="button" className="record-delete" onClick={() =>
                      setDeleteTarget({ id: record.id, name: record.name, type: recordType })}>Delete</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {records.length === 0 && <p className="empty">No records to display.</p>}

      {deleteTarget && (
        <ConfirmationDialog
          title="Delete record?"
          message={`Delete “${deleteTarget.name}”? This action cannot be undone.`}
          confirmLabel="Delete"
          onCancel={() => setDeleteTarget(null)}
          onConfirm={deleteRecord}
        />
      )}
    </>
  );
}

function Inventory({ ing }) {
  const [filter, setFilter] = useState('');
  const isLow = (i) => i.is_low === undefined
    ? Number(i.stock) <= Number(i.reorder_level)
    : Number(i.is_low) === 1;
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