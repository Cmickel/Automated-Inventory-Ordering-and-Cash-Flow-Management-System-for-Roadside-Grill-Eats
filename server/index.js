const crypto = require('node:crypto');
const { promisify } = require('node:util');
require('dotenv').config();
const express = require('express');
const mysql = require('mysql2/promise');

const app = express();
const scrypt = promisify(crypto.scrypt);
const SESSION_COOKIE = 'rg_session';
const SESSION_TTL_MS = 8 * 60 * 60 * 1000;
const DUMMY_SALT = 'roadside-grill-login-timing-salt';
const loginAttempts = new Map();
const ADMIN_ACCESS_CODE = process.env.ADMIN_ACCESS_CODE || '';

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
const placeCartProcedure = `
  CREATE PROCEDURE sp_place_cart (
    IN p_items VARCHAR(1000),
    IN p_payment_method VARCHAR(16),
    IN p_customer_id INT
  )
  BEGIN
    DECLARE v_count INT;
    DECLARE v_pos INT DEFAULT 1;
    DECLARE v_part VARCHAR(40);
    DECLARE v_menu INT;
    DECLARE v_qty INT;
    DECLARE v_price DECIMAL(10,2);
    DECLARE v_order_id INT;
    DECLARE v_total DECIMAL(10,2) DEFAULT 0;
    IF p_payment_method IS NULL OR p_payment_method NOT IN ('cash', 'gcash', 'card') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Unsupported payment method';
    END IF;
    IF p_customer_id IS NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Customer account is required';
    END IF;
    IF p_items IS NULL OR TRIM(p_items) = '' THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'The order is empty';
    END IF;

    INSERT INTO orders (total, customer_id, payment_method, payment_status)
    VALUES (0, p_customer_id, p_payment_method, 'paid');
    SET v_order_id = LAST_INSERT_ID();
    SET v_count = 1 + LENGTH(p_items) - LENGTH(REPLACE(p_items, ',', ''));

    WHILE v_pos <= v_count DO
      SET v_part = TRIM(SUBSTRING_INDEX(SUBSTRING_INDEX(p_items, ',', v_pos), ',', -1));
      SET v_menu = CAST(SUBSTRING_INDEX(v_part, ':', 1) AS UNSIGNED);
      SET v_qty = CAST(SUBSTRING_INDEX(v_part, ':', -1) AS UNSIGNED);
      SET v_price = NULL;
      SELECT price INTO v_price FROM menu_items WHERE id = v_menu;
      IF v_price IS NULL THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Menu item not found';
      END IF;
      IF v_qty < 1 THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Quantity must be at least 1';
      END IF;
      IF EXISTS (
        SELECT 1 FROM recipes r JOIN ingredients i ON i.id = r.ingredient_id
        WHERE r.menu_item_id = v_menu AND i.stock < r.qty_needed * v_qty
      ) THEN
        SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Not enough ingredients in stock';
      END IF;

      INSERT INTO order_items (order_id, menu_item_id, qty, unit_price)
      VALUES (v_order_id, v_menu, v_qty, v_price);
      UPDATE ingredients i JOIN recipes r ON r.ingredient_id = i.id
      SET i.stock = i.stock - (r.qty_needed * v_qty)
      WHERE r.menu_item_id = v_menu;

      SET v_total = v_total + v_price * v_qty;
      SET v_pos = v_pos + 1;
    END WHILE;

    IF p_payment_method = 'cash' THEN
      INSERT INTO cash_transactions (type, amount, description)
      VALUES ('income', v_total, CONCAT('Order #', v_order_id));
    END IF;
    SELECT v_order_id AS order_id;
  END`;

const placeOrderProcedure = `
  CREATE PROCEDURE sp_place_order (
    IN p_menu_id INT,
    IN p_qty INT,
    IN p_payment_method VARCHAR(16)
  )
  BEGIN
    DECLARE v_price DECIMAL(10,2);
    DECLARE v_order_id INT;
    IF p_payment_method IS NULL OR p_payment_method NOT IN ('cash', 'gcash', 'card') THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Unsupported payment method';
    END IF;
    SELECT price INTO v_price FROM menu_items WHERE id = p_menu_id;
    IF v_price IS NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Menu item not found';
    END IF;
    IF p_qty < 1 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Quantity must be at least 1';
    END IF;
    IF EXISTS (
      SELECT 1 FROM recipes r JOIN ingredients i ON i.id = r.ingredient_id
      WHERE r.menu_item_id = p_menu_id AND i.stock < r.qty_needed * p_qty
    ) THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Not enough ingredients in stock';
    END IF;

    INSERT INTO orders (total, payment_method, payment_status)
    VALUES (0, p_payment_method, 'paid');
    SET v_order_id = LAST_INSERT_ID();
    INSERT INTO order_items (order_id, menu_item_id, qty, unit_price)
    VALUES (v_order_id, p_menu_id, p_qty, v_price);
    UPDATE ingredients i JOIN recipes r ON r.ingredient_id = i.id
    SET i.stock = i.stock - (r.qty_needed * p_qty)
    WHERE r.menu_item_id = p_menu_id;

    IF p_payment_method = 'cash' THEN
      INSERT INTO cash_transactions (type, amount, description)
      VALUES ('income', v_price * p_qty, CONCAT('Order #', v_order_id));
    END IF;
    SELECT v_order_id AS order_id;
  END`;

const createPurchaseProcedure = `
  CREATE PROCEDURE sp_create_purchase (
    IN p_ingredient_id INT,
    IN p_qty DECIMAL(10,2)
  )
  BEGIN
    DECLARE v_cost DECIMAL(10,2);
    DECLARE v_po_id INT;

    SELECT unit_cost INTO v_cost FROM ingredients WHERE id = p_ingredient_id;
    IF v_cost IS NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Ingredient not found';
    END IF;
    IF p_qty <= 0 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Quantity must be greater than zero';
    END IF;
    INSERT INTO purchase_orders (ingredient_id, qty, total_cost)
    VALUES (p_ingredient_id, p_qty, v_cost * p_qty);
    SET v_po_id = LAST_INSERT_ID();
    SELECT v_po_id AS purchase_id;
  END`;

const txnPlaceCartProcedure = `
  CREATE PROCEDURE txn_place_cart (
    IN p_items VARCHAR(1000),
    IN p_payment_method VARCHAR(16),
    IN p_customer_id INT
  )
  BEGIN
    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
      ROLLBACK;
      RESIGNAL;
    END;
    START TRANSACTION;
    CALL sp_place_cart(p_items, p_payment_method, p_customer_id);
    COMMIT;
  END`;

const txnPlaceOrderProcedure = `
  CREATE PROCEDURE txn_place_order (
    IN p_menu_id INT,
    IN p_qty INT,
    IN p_payment_method VARCHAR(16)
  )
  BEGIN
    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
      ROLLBACK;
      RESIGNAL;
    END;
    START TRANSACTION;
    CALL sp_place_order(p_menu_id, p_qty, p_payment_method);
    COMMIT;
  END`;

const txnCreatePurchaseProcedure = `
  CREATE PROCEDURE txn_create_purchase (
    IN p_ingredient_id INT,
    IN p_qty DECIMAL(10,2)
  )
  BEGIN
    DECLARE EXIT HANDLER FOR SQLEXCEPTION
    BEGIN
      ROLLBACK;
      RESIGNAL;
    END;
    START TRANSACTION;
    CALL sp_create_purchase(p_ingredient_id, p_qty);
    COMMIT;
  END`;

const functionDefinitions = [
  {
    name: 'fn_is_low_stock',
    sql: `CREATE FUNCTION fn_is_low_stock(p_ingredient_id INT)
      RETURNS TINYINT NOT DETERMINISTIC READS SQL DATA
      BEGIN
        DECLARE v_result TINYINT DEFAULT 0;
        SELECT IF(stock <= reorder_level, 1, 0) INTO v_result
        FROM ingredients WHERE id = p_ingredient_id;
        RETURN v_result;
      END`,
  },
  {
    name: 'fn_order_total',
    sql: `CREATE FUNCTION fn_order_total(p_order_id INT)
      RETURNS DECIMAL(10,2) NOT DETERMINISTIC READS SQL DATA
      BEGIN
        DECLARE v_total DECIMAL(10,2) DEFAULT 0;
        SELECT COALESCE(SUM(qty * unit_price), 0) INTO v_total
        FROM order_items WHERE order_id = p_order_id;
        RETURN v_total;
      END`,
  },
  {
    name: 'fn_payment_label',
    sql: `CREATE FUNCTION fn_payment_label(p_method VARCHAR(16))
      RETURNS VARCHAR(32) DETERMINISTIC NO SQL
      BEGIN
        RETURN CASE
          WHEN p_method = 'gcash' THEN 'GCash / Wallet'
          WHEN p_method = 'card' THEN 'Card'
          ELSE 'Cash'
        END;
      END`,
  },
];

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
      `SELECT u.id, u.username, u.role FROM auth_sessions s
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
  if (typeof value !== 'string' || value.length > 128 || (setup ? value.length < 12 : value.length === 0)) {
    throw authError(400, setup ? 'Password must be 12–128 characters' : 'Invalid username or password');
  }
};
const validateAdminAccessCode = (value) => {
  if (!ADMIN_ACCESS_CODE) {
    throw authError(503, 'Admin access is not configured');
  }
  const supplied = crypto.createHash('sha256').update(typeof value === 'string' ? value : '').digest();
  const configured = crypto.createHash('sha256').update(ADMIN_ACCESS_CODE).digest();
  if (!crypto.timingSafeEqual(supplied, configured)) {
    throw authError(401, 'Invalid admin security code');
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

const createAccount = async (req, res, firstAccountOnly, role = 'admin') => {
  if (role === 'admin' && !isLocalAccountRequest(req)) {
    throw authError(403, 'Admin account creation is only available from this machine');
  }
  if (role === 'admin') validateAdminAccessCode(req.body.admin_access_code);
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
    const [result] = await connection.execute(
      'INSERT INTO auth_users (username, password_hash, role) VALUES (?, ?, ?)',
      [username, passwordHash, role]);
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
    await connection.execute('INSERT INTO auth_sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)',
      [hashToken(token), result.insertId, expiresAt]);
    await connection.commit();
    transactionStarted = false;
    res.cookie(SESSION_COOKIE, token, cookieOptions());
    return { user: { id: result.insertId, username, role } };
  } catch (e) {
    if (transactionStarted) await connection.rollback();
    if (e.code === 'ER_DUP_ENTRY') throw authError(409, 'That username is already in use');
    throw e;
  } finally {
    if (locked) await connection.query("SELECT RELEASE_LOCK('roadside_grill_account_creation')");
    connection.release();
  }
};

app.get('/api/auth/session', route(async (req) => {
  const token = getSessionToken(req);
  let user = null;
  if (token) {
    const [sessionUser] = await rows(
      `SELECT u.id, u.username, u.role FROM auth_sessions s
       JOIN auth_users u ON u.id = s.user_id
       WHERE s.token_hash = ? AND s.expires_at > NOW()`,
      [hashToken(token)]);
    user = sessionUser || null;
  }
  const [accounts] = await rows('SELECT COUNT(*) AS count FROM auth_users');
  return { user, setupRequired: accounts.count === 0 };
}));

app.post('/api/auth/setup', route((req, res) => createAccount(req, res, true, 'admin')));
app.post('/api/auth/register', route((req, res) => {
  const { role } = req.body;
  if (role !== 'admin' && role !== 'customer') {
    throw authError(400, 'Choose either a customer or admin account');
  }
  return createAccount(req, res, false, role);
}));

app.post('/api/auth/login', route(async (req, res) => {
  const username = normalizeUsername(req.body.username);
  validatePassword(req.body.password);
  const requestedRole = req.body.role;
  if (requestedRole !== undefined && requestedRole !== 'admin' && requestedRole !== 'customer') {
    throw authError(400, 'Choose either a customer or admin account');
  }
  if (requestedRole === 'admin') validateAdminAccessCode(req.body.admin_access_code);
  if (!takeLoginAttempt(req.socket.remoteAddress || 'unknown')) {
    throw authError(429, 'Too many attempts. Try again in 15 minutes.');
  }
  const [user] = await rows('SELECT id, username, password_hash, role FROM auth_users WHERE username = ?', [username]);
  const passwordMatches = await verifyPassword(req.body.password, user && user.password_hash);
  if (!user || !passwordMatches || (requestedRole && user.role !== requestedRole)) {
    throw authError(401, 'Invalid username or password');
  }
  await setSession(user.id, res);
  return { user: { id: user.id, username: user.username, role: user.role } };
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

const requireAdmin = (req, res, next) => {
  if (req.user.role !== 'admin') return res.status(403).json({ error: 'Admin access is required' });
  next();
};

const validateId = (value) => {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 1) throw authError(400, 'A valid record ID is required');
  return id;
};
const validateText = (value, field, maxLength) => {
  if (typeof value !== 'string' || value.trim().length < 1 || value.trim().length > maxLength) {
    throw authError(400, `${field} must be 1–${maxLength} characters`);
  }
  return value.trim();
};
const validateNumber = (value, field, minimum, maximum = Number.MAX_SAFE_INTEGER) => {
  if ((typeof value !== 'number' && typeof value !== 'string') ||
      (typeof value === 'string' && value.trim() === '')) {
    throw authError(400, `${field} is required`);
  }
  const number = Number(value);
  if (!Number.isFinite(number) || number < minimum || number > maximum) {
    throw authError(400, `${field} is outside the allowed range`);
  }
  return number;
};
const validateIngredient = (body) => {
  if (!body || typeof body !== 'object') throw authError(400, 'Ingredient details are required');
  return {
    name: validateText(body.name, 'Ingredient name', 60),
    unit: validateText(body.unit, 'Unit', 10),
    stock: validateNumber(body.stock, 'Stock', 0, 99999999),
    reorder_level: validateNumber(body.reorder_level, 'Reorder level', 0, 99999999),
    unit_cost: validateNumber(body.unit_cost, 'Unit cost', 0, 99999999),
  };
};
const validateMenuItem = (body) => {
  if (!body || typeof body !== 'object') throw authError(400, 'Menu item details are required');
  return {
    name: validateText(body.name, 'Menu item name', 60),
    price: validateNumber(body.price, 'Price', 0, 99999999),
    emoji: validateText(body.emoji, 'Emoji', 8),
  };
};

app.get('/api/dashboard', requireAdmin, route(async () => {
  const [cash] = await rows(`SELECT
    COALESCE(SUM(IF(type='income', amount, -amount)), 0) AS balance,
    COALESCE(SUM(IF(type='income', amount, 0)), 0) AS income,
    COALESCE(SUM(IF(type='expense', amount, 0)), 0) AS expense
    FROM cash_transactions`);
  const [sales] = await rows(
    `SELECT COALESCE(SUM(total), 0) AS today, COUNT(*) AS orders
     FROM orders WHERE payment_status = 'paid' AND DATE(created_at) = CURDATE()`);
  const alerts = await rows(`SELECT id, message FROM alerts WHERE resolved = 0 ORDER BY id DESC`);
  return { ...cash, sales: sales.today, orders: sales.orders, alerts };
}));

app.get('/api/ingredients', requireAdmin, route(() =>
  rows('SELECT i.*, fn_is_low_stock(i.id) AS is_low FROM ingredients i ORDER BY i.name')));
app.get('/api/menu', route(() => rows('SELECT * FROM menu_items ORDER BY id')));
app.get('/api/cash', requireAdmin, route(() => rows('SELECT * FROM cash_transactions ORDER BY id DESC LIMIT 30')));

app.get('/api/orders', requireAdmin, route(() => rows(`
  SELECT o.id, o.total, fn_order_total(o.id) AS calculated_total,
         o.created_at, o.payment_method, fn_payment_label(o.payment_method) AS payment_label,
         o.payment_status,
         u.username AS customer,
         GROUP_CONCAT(CONCAT(oi.qty, ' x ', m.name) SEPARATOR ', ') AS items
  FROM orders o
  LEFT JOIN auth_users u ON u.id = o.customer_id
  JOIN order_items oi ON oi.order_id = o.id
  JOIN menu_items m ON m.id = oi.menu_item_id
  GROUP BY o.id, o.total, o.created_at, o.payment_method, o.payment_status, u.username
  ORDER BY o.id DESC LIMIT 15`)));

const requireCustomer = (req, res, next) => {
  if (req.user.role !== 'customer') return res.status(403).json({ error: 'Customer access is required' });
  next();
};

app.get('/api/customer/orders', requireCustomer, route((req) => rows(`
  SELECT o.id, o.total, fn_order_total(o.id) AS calculated_total,
         o.created_at, o.payment_method, fn_payment_label(o.payment_method) AS payment_label,
         o.payment_status,
         GROUP_CONCAT(CONCAT(oi.qty, ' x ', m.name) SEPARATOR ', ') AS items
  FROM orders o
  JOIN order_items oi ON oi.order_id = o.id
  JOIN menu_items m ON m.id = oi.menu_item_id
  WHERE o.customer_id = ?
  GROUP BY o.id, o.total, o.created_at, o.payment_method, o.payment_status
  ORDER BY o.id DESC LIMIT 20`, [req.user.id])));

app.get('/api/purchases', requireAdmin, route(() => rows(`
  SELECT p.*, i.name, i.unit
  FROM purchase_orders p JOIN ingredients i ON i.id = p.ingredient_id
  ORDER BY p.id DESC LIMIT 20`)));

app.post('/api/orders', route((req) => {
  if (req.user.role !== 'customer') {
    const paymentMethod = req.body.payment_method;
    if (!['cash', 'gcash', 'card'].includes(paymentMethod)) {
      throw authError(400, 'Choose cash, card, or GCash');
    }
    return call('CALL txn_place_order(?, ?, ?)', [req.body.menu_item_id, req.body.qty, paymentMethod]);
  }
  const { items, payment_method: paymentMethod } = req.body;
  if (!Array.isArray(items) || items.length < 1 || items.length > 30) {
    throw authError(400, 'Choose between 1 and 30 menu items');
  }
  if (!['cash', 'gcash', 'card'].includes(paymentMethod)) {
    throw authError(400, 'Choose cash, card, or GCash');
  }
  const itemParts = [];
  for (const item of items) {
    if (!item || !Number.isSafeInteger(item.menu_item_id) || item.menu_item_id < 1 ||
        !Number.isSafeInteger(item.qty) || item.qty < 1 || item.qty > 99) {
      throw authError(400, 'Each item needs a valid menu item and quantity from 1 to 99');
    }
    itemParts.push(`${item.menu_item_id}:${item.qty}`);
  }
  const encodedItems = itemParts.join(',');
  if (encodedItems.length > 1000) throw authError(400, 'The order is too large');
  return call('CALL txn_place_cart(?, ?, ?)', [encodedItems, paymentMethod, req.user.id]);
}));
app.post('/api/purchases', requireAdmin, route((req) =>
  call('CALL txn_create_purchase(?, ?)', [req.body.ingredient_id, req.body.qty])));
app.post('/api/purchases/:id/receive', requireAdmin, route((req) =>
  call('CALL sp_receive_purchase(?)', [req.params.id])));

app.post('/api/ingredients', requireAdmin, route(async (req) => {
  const ingredient = validateIngredient(req.body);
  const [result] = await pool.execute(
    'INSERT INTO ingredients (name, unit, stock, reorder_level, unit_cost) VALUES (?, ?, ?, ?, ?)',
    [ingredient.name, ingredient.unit, ingredient.stock, ingredient.reorder_level, ingredient.unit_cost]);
  return { id: result.insertId, ...ingredient };
}));
app.put('/api/ingredients/:id', requireAdmin, route(async (req) => {
  const id = validateId(req.params.id);
  const ingredient = validateIngredient(req.body);
  const [result] = await pool.execute(
    'UPDATE ingredients SET name=?, unit=?, stock=?, reorder_level=?, unit_cost=? WHERE id=?',
    [ingredient.name, ingredient.unit, ingredient.stock, ingredient.reorder_level, ingredient.unit_cost, id]);
  if (result.affectedRows === 0) throw authError(404, 'Ingredient not found');
  return { id, ...ingredient };
}));
app.delete('/api/ingredients/:id', requireAdmin, route(async (req) => {
  const id = validateId(req.params.id);
  const [[references]] = await pool.query(
    `SELECT (
       (SELECT COUNT(*) FROM recipes WHERE ingredient_id=?) +
       (SELECT COUNT(*) FROM purchase_orders WHERE ingredient_id=?) +
       (SELECT COUNT(*) FROM alerts WHERE ingredient_id=?)
     ) AS count`, [id, id, id]);
  if (references.count > 0) {
    throw authError(409, 'This ingredient is used by recipes, purchases, or alerts');
  }
  const [result] = await pool.execute('DELETE FROM ingredients WHERE id=?', [id]);
  if (result.affectedRows === 0) throw authError(404, 'Ingredient not found');
  return { ok: true };
}));

app.post('/api/menu-items', requireAdmin, route(async (req) => {
  const item = validateMenuItem(req.body);
  const [result] = await pool.execute(
    'INSERT INTO menu_items (name, price, emoji) VALUES (?, ?, ?)',
    [item.name, item.price, item.emoji]);
  return { id: result.insertId, ...item };
}));
app.put('/api/menu-items/:id', requireAdmin, route(async (req) => {
  const id = validateId(req.params.id);
  const item = validateMenuItem(req.body);
  const [result] = await pool.execute(
    'UPDATE menu_items SET name=?, price=?, emoji=? WHERE id=?',
    [item.name, item.price, item.emoji, id]);
  if (result.affectedRows === 0) throw authError(404, 'Menu item not found');
  return { id, ...item };
}));
app.delete('/api/menu-items/:id', requireAdmin, route(async (req) => {
  const id = validateId(req.params.id);
  const [[references]] = await pool.query(
    `SELECT (
       (SELECT COUNT(*) FROM recipes WHERE menu_item_id=?) +
       (SELECT COUNT(*) FROM order_items WHERE menu_item_id=?)
     ) AS count`, [id, id]);
  if (references.count > 0) {
    throw authError(409, 'This menu item is used by recipes or existing orders');
  }
  const [result] = await pool.execute('DELETE FROM menu_items WHERE id=?', [id]);
  if (result.affectedRows === 0) throw authError(404, 'Menu item not found');
  return { ok: true };
}));

const start = async () => {
  await pool.query(`CREATE TABLE IF NOT EXISTS auth_users (
    id INT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(32) NOT NULL UNIQUE,
    password_hash VARCHAR(255) NOT NULL,
    role ENUM('admin', 'customer') NOT NULL DEFAULT 'admin',
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB`);
  const [roleColumn] = await pool.query("SHOW COLUMNS FROM auth_users LIKE 'role'");
  if (roleColumn.length === 0) {
    await pool.query("ALTER TABLE auth_users ADD COLUMN role ENUM('admin', 'customer') NOT NULL DEFAULT 'admin' AFTER username");
  }
  await pool.query(`CREATE TABLE IF NOT EXISTS auth_sessions (
    token_hash CHAR(64) PRIMARY KEY,
    user_id INT NOT NULL,
    expires_at DATETIME NOT NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    INDEX idx_auth_sessions_expiry (expires_at),
    CONSTRAINT fk_auth_sessions_user FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE
  ) ENGINE=InnoDB`);
  const [customerColumn] = await pool.query("SHOW COLUMNS FROM orders LIKE 'customer_id'");
  if (customerColumn.length === 0) {
    await pool.query('ALTER TABLE orders ADD COLUMN customer_id INT NULL AFTER id');
  }
  const [paymentMethodColumn] = await pool.query("SHOW COLUMNS FROM orders LIKE 'payment_method'");
  if (paymentMethodColumn.length === 0) {
    await pool.query("ALTER TABLE orders ADD COLUMN payment_method ENUM('cash') NOT NULL DEFAULT 'cash' AFTER total");
  }
  const [paymentStatusColumn] = await pool.query("SHOW COLUMNS FROM orders LIKE 'payment_status'");
  if (paymentStatusColumn.length === 0) {
    await pool.query("ALTER TABLE orders ADD COLUMN payment_status ENUM('paid') NOT NULL DEFAULT 'paid' AFTER payment_method");
  }
  await pool.query("UPDATE orders SET payment_status = 'paid'");
  await pool.query("ALTER TABLE orders MODIFY payment_method ENUM('cash', 'gcash', 'card') NOT NULL DEFAULT 'cash'");
  await pool.query("ALTER TABLE orders MODIFY payment_status ENUM('paid') NOT NULL DEFAULT 'paid'");
  const [customerForeignKey] = await pool.query(
    `SELECT CONSTRAINT_NAME FROM information_schema.KEY_COLUMN_USAGE
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'orders'
       AND COLUMN_NAME = 'customer_id' AND REFERENCED_TABLE_NAME = 'auth_users'`);
  if (customerForeignKey.length === 0) {
    await pool.query(
      'ALTER TABLE orders ADD CONSTRAINT fk_orders_customer FOREIGN KEY (customer_id) REFERENCES auth_users(id) ON DELETE SET NULL');
  }
  for (const fn of functionDefinitions) {
    await pool.query(`DROP FUNCTION IF EXISTS ${fn.name}`);
    await pool.query(fn.sql);
  }
  await pool.query('DROP PROCEDURE IF EXISTS txn_place_cart');
  await pool.query('DROP PROCEDURE IF EXISTS txn_place_order');
  await pool.query('DROP PROCEDURE IF EXISTS txn_create_purchase');
  await pool.query('DROP PROCEDURE IF EXISTS sp_place_cart');
  await pool.query(placeCartProcedure);
  await pool.query('DROP PROCEDURE IF EXISTS sp_place_order');
  await pool.query(placeOrderProcedure);
  await pool.query('DROP PROCEDURE IF EXISTS sp_create_purchase');
  await pool.query(createPurchaseProcedure);
  await pool.query(txnPlaceCartProcedure);
  await pool.query(txnPlaceOrderProcedure);
  await pool.query(txnCreatePurchaseProcedure);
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