-- =====================================================================
-- Roadside Grill & Eats - database (XAMPP MySQL / MariaDB)
-- HOW TO RUN: phpMyAdmin > Import tab > choose this file > Go.
-- (It supports the DELIMITER lines below. Re-importing resets everything.)
-- =====================================================================
DROP DATABASE IF EXISTS roadside_grill;
CREATE DATABASE roadside_grill;
USE roadside_grill;

-- ---------- TABLES ----------
-- Raw ingredients kept in stock. reorder_level = "running low" line.
CREATE TABLE ingredients (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(60) NOT NULL,
  unit VARCHAR(10) NOT NULL,
  stock DECIMAL(10,2) NOT NULL DEFAULT 0,
  reorder_level DECIMAL(10,2) NOT NULL,
  unit_cost DECIMAL(10,2) NOT NULL,
  supplier VARCHAR(60) NOT NULL
);
-- Dishes sold to customers.
CREATE TABLE menu_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(60) NOT NULL,
  price DECIMAL(10,2) NOT NULL,
  emoji VARCHAR(8) NOT NULL
);
-- Recipe: how much of each ingredient one serving of a dish uses.
CREATE TABLE recipes (
  menu_item_id INT NOT NULL,
  ingredient_id INT NOT NULL,
  qty_needed DECIMAL(10,3) NOT NULL,
  PRIMARY KEY (menu_item_id, ingredient_id),
  FOREIGN KEY (menu_item_id) REFERENCES menu_items(id),
  FOREIGN KEY (ingredient_id) REFERENCES ingredients(id)
);
-- A customer order (header) and its lines (details).
CREATE TABLE orders (
  id INT AUTO_INCREMENT PRIMARY KEY,
  total DECIMAL(10,2) NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE order_items (
  id INT AUTO_INCREMENT PRIMARY KEY,
  order_id INT NOT NULL,
  menu_item_id INT NOT NULL,
  qty INT NOT NULL,
  unit_price DECIMAL(10,2) NOT NULL,
  FOREIGN KEY (order_id) REFERENCES orders(id),
  FOREIGN KEY (menu_item_id) REFERENCES menu_items(id)
);
-- Restock orders sent to suppliers. pending -> received.
CREATE TABLE purchase_orders (
  id INT AUTO_INCREMENT PRIMARY KEY,
  ingredient_id INT NOT NULL,
  qty DECIMAL(10,2) NOT NULL,
  total_cost DECIMAL(10,2) NOT NULL,
  status ENUM('pending','received') NOT NULL DEFAULT 'pending',
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  received_at TIMESTAMP NULL DEFAULT NULL,
  FOREIGN KEY (ingredient_id) REFERENCES ingredients(id)
);
-- Every peso in (income) or out (expense). Balance = income - expense.
CREATE TABLE cash_transactions (
  id INT AUTO_INCREMENT PRIMARY KEY,
  type ENUM('income','expense') NOT NULL,
  amount DECIMAL(10,2) NOT NULL,
  description VARCHAR(120) NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);
-- Low-stock warnings created automatically by a trigger.
CREATE TABLE alerts (
  id INT AUTO_INCREMENT PRIMARY KEY,
  ingredient_id INT NOT NULL,
  message VARCHAR(160) NOT NULL,
  resolved TINYINT NOT NULL DEFAULT 0,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (ingredient_id) REFERENCES ingredients(id)
);
-- Login accounts and revocable server-side sessions.
CREATE TABLE auth_users (
  id INT AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(32) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;
CREATE TABLE auth_sessions (
  token_hash CHAR(64) PRIMARY KEY,
  user_id INT NOT NULL,
  expires_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_auth_sessions_expiry (expires_at),
  CONSTRAINT fk_auth_sessions_user FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

-- ---------- SAMPLE DATA ----------
INSERT INTO ingredients (name, unit, stock, reorder_level, unit_cost, supplier) VALUES
('Chicken', 'kg', 20, 5, 180, 'Davao Fresh Meats'),
('Beef Patty', 'pcs', 40, 10, 35, 'Davao Fresh Meats'),
('Burger Bun', 'pcs', 50, 15, 8, 'Sunrise Bakery'),
('Rice', 'kg', 25, 8, 55, 'Metro Grains'),
('Cooking Oil', 'L', 10, 3, 120, 'Metro Grains'),
('Cheese Slice', 'pcs', 60, 15, 10, 'Metro Dairy');

INSERT INTO menu_items (name, price, emoji) VALUES
('Grilled Chicken Plate', 149, '🍗'),
('Cheeseburger', 129, '🍔'),
('Chicken Burger', 119, '🥪'),
('Garlic Fried Rice', 89, '🍚');

INSERT INTO recipes (menu_item_id, ingredient_id, qty_needed) VALUES
(1,1,0.250),(1,4,0.200),(1,5,0.020),
(2,2,1),(2,3,1),(2,6,1),
(3,1,0.150),(3,3,1),(3,5,0.020),
(4,4,0.250),(4,5,0.030);

INSERT INTO cash_transactions (type, amount, description)
VALUES ('income', 5000, 'Opening cash balance');

-- ===================== TRIGGERS (3) =====================
DELIMITER $$

-- TRIGGER 1: when stock falls to/below the reorder level, create a low-stock alert.
CREATE TRIGGER trg_low_stock_alert
AFTER UPDATE ON ingredients
FOR EACH ROW
BEGIN
  IF NEW.stock <= NEW.reorder_level AND OLD.stock > NEW.reorder_level THEN
    INSERT INTO alerts (ingredient_id, message)
    VALUES (NEW.id, CONCAT(NEW.name, ' is running low (', NEW.stock, ' ', NEW.unit, ' left)'));
  END IF;
END$$

-- TRIGGER 2: every time an order line is added, add its price to the order total.
CREATE TRIGGER trg_order_total
AFTER INSERT ON order_items
FOR EACH ROW
BEGIN
  UPDATE orders SET total = total + (NEW.qty * NEW.unit_price) WHERE id = NEW.order_id;
END$$

-- TRIGGER 3: block cash records with zero or negative amounts.
CREATE TRIGGER trg_cash_validate
BEFORE INSERT ON cash_transactions
FOR EACH ROW
BEGIN
  IF NEW.amount <= 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Cash amount must be greater than zero';
  END IF;
END$$

-- ============ STORED PROCEDURES (3) + TRANSACTIONS (3) ============
-- Each procedure wraps its work in START TRANSACTION ... COMMIT.
-- If anything fails, the EXIT HANDLER rolls everything back (all-or-nothing).

-- PROCEDURE 1 / TRANSACTION 1: sell a dish.
-- Checks stock, creates the order, deducts ingredients, records the income.
CREATE PROCEDURE sp_place_order(IN p_menu_id INT, IN p_qty INT)
BEGIN
  DECLARE v_price DECIMAL(10,2);
  DECLARE v_order_id INT;
  DECLARE EXIT HANDLER FOR SQLEXCEPTION
  BEGIN
    ROLLBACK;
    RESIGNAL;
  END;

  START TRANSACTION;
  SELECT price INTO v_price FROM menu_items WHERE id = p_menu_id;
  IF v_price IS NULL THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Menu item not found';
  END IF;
  IF p_qty < 1 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Quantity must be at least 1';
  END IF;
  -- Any ingredient too low for this order? Then stop.
  IF EXISTS (SELECT 1 FROM recipes r JOIN ingredients i ON i.id = r.ingredient_id
             WHERE r.menu_item_id = p_menu_id AND i.stock < r.qty_needed * p_qty) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Not enough ingredients in stock';
  END IF;

  INSERT INTO orders (total) VALUES (0);
  SET v_order_id = LAST_INSERT_ID();
  INSERT INTO order_items (order_id, menu_item_id, qty, unit_price)
  VALUES (v_order_id, p_menu_id, p_qty, v_price);          -- fires trg_order_total

  UPDATE ingredients i JOIN recipes r ON r.ingredient_id = i.id
  SET i.stock = i.stock - (r.qty_needed * p_qty)           -- may fire trg_low_stock_alert
  WHERE r.menu_item_id = p_menu_id;

  INSERT INTO cash_transactions (type, amount, description)
  VALUES ('income', v_price * p_qty, CONCAT('Order #', v_order_id));  -- checked by trg_cash_validate
  COMMIT;
  SELECT v_order_id AS order_id;
END$$

-- PROCEDURE 2 / TRANSACTION 2: create a restock (purchase) order for an ingredient.
CREATE PROCEDURE sp_create_purchase(IN p_ingredient_id INT, IN p_qty DECIMAL(10,2))
BEGIN
  DECLARE v_cost DECIMAL(10,2);
  DECLARE v_po_id INT;
  DECLARE EXIT HANDLER FOR SQLEXCEPTION
  BEGIN
    ROLLBACK;
    RESIGNAL;
  END;

  START TRANSACTION;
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
  COMMIT;
  SELECT v_po_id AS purchase_id;
END$$

-- PROCEDURE 3 / TRANSACTION 3: receive a delivery.
-- Adds stock, marks the order received, records the expense, clears alerts.
CREATE PROCEDURE sp_receive_purchase(IN p_po_id INT)
BEGIN
  DECLARE v_ing INT;
  DECLARE v_qty DECIMAL(10,2);
  DECLARE v_cost DECIMAL(10,2);
  DECLARE v_status VARCHAR(10);
  DECLARE v_balance DECIMAL(12,2);
  DECLARE EXIT HANDLER FOR SQLEXCEPTION
  BEGIN
    ROLLBACK;
    RESIGNAL;
  END;

  START TRANSACTION;
  SELECT ingredient_id, qty, total_cost, status INTO v_ing, v_qty, v_cost, v_status
  FROM purchase_orders WHERE id = p_po_id FOR UPDATE;
  IF v_status IS NULL OR v_status <> 'pending' THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Purchase order is not pending';
  END IF;

  SELECT COALESCE(SUM(IF(type = 'income', amount, -amount)), 0) INTO v_balance FROM cash_transactions;
  IF v_balance < v_cost THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Not enough cash to pay this purchase';
  END IF;

  UPDATE ingredients SET stock = stock + v_qty WHERE id = v_ing;
  UPDATE purchase_orders SET status = 'received', received_at = NOW() WHERE id = p_po_id;
  INSERT INTO cash_transactions (type, amount, description)
  VALUES ('expense', v_cost, CONCAT('Purchase order #', p_po_id));
  UPDATE alerts a JOIN ingredients i ON i.id = a.ingredient_id
  SET a.resolved = 1
  WHERE a.ingredient_id = v_ing AND a.resolved = 0 AND i.stock > i.reorder_level;
  COMMIT;
  SELECT p_po_id AS purchase_id;
END$$

DELIMITER ;
