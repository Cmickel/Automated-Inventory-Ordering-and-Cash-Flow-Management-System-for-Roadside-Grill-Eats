// API server: connects React to XAMPP MySQL. Run with: npm start (port 3001).
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const express = require('express');
const mysql = require('mysql2/promise');

const app = express();
const scrypt = promisify(crypto.scrypt);
const SESSION_COOKIE = 'rg_session';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const DUMMY_SALT = 'roadside-grill-login-timing-salt';
const loginAttempts = new Map();

app.disable('x-powered-by');
app.use((req, res, next) => {
  res.set({
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  });
  if (process.env.NODE_ENV === 'production') res.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  if (req.method === 'POST') {
    const origin = req.get('origin');
    let parsedOrigin;
    try { parsedOrigin = new URL(origin); } catch { return res.status(403).json({ error: 'Request origin is not allowed' }); }
    const sameHost = parsedOrigin.host === req.get('host');
    const localDevOrigin = process.env.NODE_ENV !== 'production' &&
      parsedOrigin.protocol === 'http:' && parsedOrigin.port === '5173' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(parsedOrigin.hostname);
    if (!sameHost && !localDevOrigin) return res.status(403).json({ error: 'Request origin is not allowed' });
    if (!req.is('application/json')) return res.status(415).json({ error: 'JSON requests are required' });
  }
  next();
});
app.use(express.json({ limit: '16kb', strict: true }));

// Configure DB_HOST, DB_PORT, DB_USER, DB_PASSWORD, and DB_NAME for deployment.
const pool = mysql.createPool({
  host: process.env.DB_HOST || 'localhost',
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER || 'root',
  password: process.env.DB_PASSWORD || '',
  database: process.env.DB_NAME || 'roadside_grill',
  decimalNumbers: true,
  connectionLimit: 10,
});

const rows = async (sql, params = []) => (await pool.query(sql, params))[0];
const call = async (sql, params) => (await pool.query(sql, params))[0][0][0];
const route = (fn) => async (req, res) => {
  try { res.json(await fn(req, res)); }
  catch (e) {
    if (e.status) return res.status(e.status).json({ error: e.message });
    console.error('API request failed:', e);
    const applicationError = e.code === 'ER_SIGNAL_EXCEPTION';
    res.status(applicationError ? 400 : 500)
      .json({ error: applicationError ? e.sqlMessage : 'Request failed' });
  }
};

const authError = (status, message) => Object.assign(new Error(message), { status });
const getSessionToken = (req) => {
  const cookie = (req.headers.cookie || '').split(';').map((part) => part.trim())
    .find((part) => part.startsWith(`${SESSION_COOKIE}=`));
  const token = cookie && cookie.slice(SESSION_COOKIE.length + 1);
  return token && /^[a-f0-9]{64}$/.test(token) ? token : null;
};
const hashToken = (token) => crypto.createHash('sha256').update(token).digest('hex');
const cookieOptions = () => ({
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'strict',
  path: '/api',
  maxAge: SESSION_TTL_MS,
});
const setSession = async (userId, res) => {
  const token = crypto.randomBytes(32).toString('hex');
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await pool.execute('INSERT INTO auth_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
    [hashToken(token), userId, expiresAt]);
  res.cookie(SESSION_COOKIE, token, cookieOptions());
};
const requireAuth = async (req, res, next) => {
  const token = getSessionToken(req);
  if (!token) return res.status(401).json({ error: 'Please log in to continue' });
  try {
    const [user] = await rows(
      `SELECT u.id, u.username FROM auth_sessions s
       JOIN auth_users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > NOW()`,
      [hashToken(token)]);
    if (!user) return res.status(401).json({ error: 'Please log in to continue' });
    req.user = user;
    next();
  } catch (e) {
    console.error('Session validation failed:', e);
    res.status(500).json({ error: 'Could not validate session' });
  }
};
const normalizeUsername = (value) => {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9._-]{3,32}$/.test(value)) {
    throw authError(400, 'Username must be 3–32 letters, numbers, dots, underscores, or hyphens');
  }
  return value.toLowerCase();
};
const validatePassword = (value, setup = false) => {
  if (typeof value !== 'string' || value.length > 128 || (setup && value.length < 12)) {
    throw authError(400, setup ? 'Password must be 12–128 characters' : 'Invalid username or password');
  }
};
const hashPassword = async (password) => {
  const salt = crypto.randomBytes(16);
  const derived = await scrypt(password, salt, 64, { maxmem: 64 * 1024 * 1024 });
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
};
const verifyPassword = async (password, encoded) => {
  const parts = (encoded || '').split('$');
  const valid = parts.length === 3 && parts[0] === 'scrypt' && /^[a-f0-9]{32}$/.test(parts[1]) &&
    /^[a-f0-9]{128}$/.test(parts[2]);
  const salt = valid ? Buffer.from(parts[1], 'hex') : Buffer.from(DUMMY_SALT);
  const expected = valid ? Buffer.from(parts[2], 'hex') : Buffer.alloc(64);
  const actual = await scrypt(password, salt, 64, { maxmem: 64 * 1024 * 1024 });
  return valid && crypto.timingSafeEqual(actual, expected);
};
const takeLoginAttempt = (ip) => {
  const now = Date.now();
  const previous = loginAttempts.get(ip);
  if (!previous || now - previous.start >= 15 * 60 * 1000) {
    if (!previous && loginAttempts.size >= 10000) return false;
    loginAttempts.set(ip, { start: now, count: 1 });
    return true;
  }
  if (previous.count >= 10) return false;
  previous.count += 1;
  return true;
};

const isLocalAccountRequest = (req) => {
  const address = req.socket.remoteAddress || '';
  const loopbackAddress = address === '::1' || /^127(?:\.\d{1,3}){3}$/.test(address) ||
    /^::ffff:127(?:\.\d{1,3}){3}$/.test(address);
  let hostname = '';
  try { hostname = new URL(`http://${req.get('host')}`).hostname; } catch { return false; }
  const loopbackHost = hostname === 'localhost' || hostname === '[::1]' ||
    /^127(?:\.\d{1,3}){3}$/.test(hostname);
  return loopbackAddress && loopbackHost;
};

const createAccount = async (req, res, firstAccountOnly) => {
  if (!isLocalAccountRequest(req)) {
    throw authError(403, 'Account creation is only available from this machine');
  }
  const username = normalizeUsername(req.body.username);
  validatePassword(req.body.password, true);
  if (!takeLoginAttempt(req.socket.remoteAddress || 'unknown')) {
    throw authError(429, 'Too many attempts. Try again in 15 minutes.');
  }
  const passwordHash = await hashPassword(req.body.password);
  const connection = await pool.getConnection();
  let locked = false;
  let transactionStarted = false;
  try {
    const [[lock]] = await connection.query("SELECT GET_LOCK('roadside_grill_account_creation', 0) AS acquired");
    locked = lock.acquired === 1;
    if (!locked) throw authError(409, 'Another account creation is already in progress. Try again.');
    if (firstAccountOnly) {
      const [[accounts]] = await connection.query('SELECT COUNT(*) AS count FROM auth_users');
      if (accounts.count !== 0) throw authError(409, 'Initial account setup is already complete');
    }

    await connection.beginTransaction();
    transactionStarted = true;
    const [result] = await connection.execute('INSERT INTO auth_users (username, password_hash) VALUES (?, ?)',
      [username, passwordHash]);
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    await connection.execute('INSERT INTO auth_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
      [hashToken(token), result.insertId, expiresAt]);
    await connection.commit();
    transactionStarted = false;
    res.cookie(SESSION_COOKIE, token, cookieOptions());
    return { user: { id: result.insertId, username } };
  } catch (e) {
    if (transactionStarted) await connection.rollback();
    if (e.code === 'ER_DUP_ENTRY') throw authError(409, 'That username is already in use');
    throw e;
  } finally {
    if (locked) await connection.query("SELECT RELEASE_LOCK('roadside_grill_first_user_setup')");
    connection.release();
  }
};

app.get('/api/auth/session', route(async (req) => {
  const token = getSessionToken(req);
  let user = null;
  if (token) {
    const [sessionUser] = await rows(
      `SELECT u.id, u.username FROM auth_sessions s
       JOIN auth_users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > NOW()`,
      [hashToken(token)]);
    user = sessionUser || null;
  }
  const [accounts] = await rows('SELECT COUNT(*) AS count FROM auth_users');
  return { user, setupRequired: accounts.count === 0 };
}));

app.post('/api/auth/setup', route((req, res) => createAccount(req, res, true)));
app.post('/api/auth/signup', route((req, res) => createAccount(req, res, false)));

app.post('/api/auth/login', route(async (req, res) => {
  const username = normalizeUsername(req.body.username);
  validatePassword(req.body.password);
  if (!takeLoginAttempt(req.socket.remoteAddress || 'unknown')) {
    throw authError(429, 'Too many attempts. Try again in 15 minutes.');
  }
  const [user] = await rows('SELECT id, username, password_hash FROM auth_users WHERE username = ?', [username]);
  const passwordMatches = await verifyPassword(req.body.password, user && user.password_hash);
  if (!user || !passwordMatches) throw authError(401, 'Invalid username or password');
  await setSession(user.id, res);
  return { user: { id: user.id, username: user.username } };
}));

app.post('/api/auth/logout', requireAuth, route(async (req, res) => {
  const token = getSessionToken(req);
  await pool.execute('DELETE FROM auth_sessions WHERE token_hash = ?', [hashToken(token)]);
  res.clearCookie(SESSION_COOKIE, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'strict',
    path: '/api',
  });
  return { ok: true };
}));

app.use('/api', requireAuth);

app.get('/api/dashboard', route(async () => {
  const [cash] = await rows(`SELECT
    COALESCE(SUM(IF(type='income', amount, -amount)), 0) AS balance,
    COALESCE(SUM(IF(type='income', amount, 0)), 0) AS income,
    COALESCE(SUM(IF(type='expense', amount, 0)), 0) AS expense
    FROM cash_transactions`);
  const [sales] = await rows(
    `SELECT COALESCE(SUM(total), 0) AS today, COUNT(*) AS orders FROM orders WHERE DATE(created_at) = CURDATE()`);
  const alerts = await rows(`SELECT id, message FROM alerts WHERE resolved = 0 ORDER BY id DESC`);
  return { ...cash, sales: sales.today, orders: sales.orders, alerts };
}));

app.get('/api/ingredients', route(() => rows('SELECT * FROM ingredients ORDER BY name')));
app.get('/api/menu', route(() => rows('SELECT * FROM menu_items ORDER BY id')));
app.get('/api/cash', route(() => rows('SELECT * FROM cash_transactions ORDER BY id DESC LIMIT 30')));

app.get('/api/orders', route(() => rows(`
  SELECT o.id, o.total, o.created_at,
         GROUP_CONCAT(CONCAT(oi.qty, ' x ', m.name) SEPARATOR ', ') AS items
  FROM orders o
  JOIN order_items oi ON oi.order_id = o.id
  JOIN menu_items m ON m.id = oi.menu_item_id
  GROUP BY o.id, o.total, o.created_at ORDER BY o.id DESC LIMIT 15`)));

app.get('/api/purchases', route(() => rows(`
  SELECT p.*, i.name, i.unit, i.supplier
  FROM purchase_orders p JOIN ingredients i ON i.id = p.ingredient_id
  ORDER BY p.id DESC LIMIT 20`)));

app.post('/api/orders', route((req) =>
  call('CALL sp_place_order(?, ?)', [req.body.menu_item_id, req.body.qty])));
app.post('/api/purchases', route((req) =>
  call('CALL sp_create_purchase(?, ?)', [req.body.ingredient_id, req.body.qty])));
app.post('/api/purchases/:id/receive', route((req) =>
  call('CALL sp_receive_purchase(?)', [req.params.id])));

const start = async () => {
  await pool.query(`CREATE TABLE IF NOT EXISTS auth_users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(32) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB`);
  await pool.query(`CREATE TABLE IF NOT EXISTS auth_sessions (
    token_hash CHAR(64) PRIMARY KEY,
    user_id INT NOT NULL,
    expires_at DATETIME NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_auth_sessions_expiry (expires_at),
    CONSTRAINT fk_auth_sessions_user FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB`);
  await pool.query('DELETE FROM auth_sessions WHERE expires_at <= NOW()');
  setInterval(() => {
    pool.query('DELETE FROM auth_sessions WHERE expires_at <= NOW()')
      .catch((e) => console.error('Expired session cleanup failed:', e));
  }, 60 * 60 * 1000).unref();
  setInterval(() => {
    const cutoff = Date.now() - 15 * 60 * 1000;
    for (const [ip, attempts] of loginAttempts) {
      if (attempts.start < cutoff) loginAttempts.delete(ip);
    }
  }, 60 * 1000).unref();
  app.listen(Number(process.env.PORT || 3001), () =>
    console.log(`API running on port ${Number(process.env.PORT || 3001)}`));
};

start().catch((e) => {
  console.error('Could not start API server:', e);
  process.exitCode = 1;
});
