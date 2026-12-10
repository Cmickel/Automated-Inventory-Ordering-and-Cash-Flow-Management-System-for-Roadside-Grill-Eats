-- phpMyAdmin SQL Dump
-- version 5.2.1
-- https://www.phpmyadmin.net/
--
-- Host: 127.0.0.1
-- Generation Time: Dec 09, 2026 at 10:35 PM
-- Server version: 10.4.32-MariaDB
-- PHP Version: 8.2.12

SET SQL_MODE = "NO_AUTO_VALUE_ON_ZERO";
START TRANSACTION;
SET time_zone = "+00:00";


/*!40101 SET @OLD_CHARACTER_SET_CLIENT=@@CHARACTER_SET_CLIENT */;
/*!40101 SET @OLD_CHARACTER_SET_RESULTS=@@CHARACTER_SET_RESULTS */;
/*!40101 SET @OLD_COLLATION_CONNECTION=@@COLLATION_CONNECTION */;
/*!40101 SET NAMES utf8mb4 */;

--
-- Database: `roadside_grill`
--

DELIMITER $$
--
-- Procedures
--
CREATE DEFINER=`root`@`localhost` PROCEDURE `sp_create_purchase` (IN `p_ingredient_id` INT, IN `p_qty` DECIMAL(10,2))   BEGIN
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
END$$

DROP PROCEDURE IF EXISTS `sp_place_cart`$$
CREATE DEFINER=`root`@`localhost` PROCEDURE `sp_place_cart` (
  IN `p_items` VARCHAR(1000),
  IN `p_payment_method` VARCHAR(16),
  IN `p_customer_id` INT
) BEGIN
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
    SET v_part  = TRIM(SUBSTRING_INDEX(SUBSTRING_INDEX(p_items, ',', v_pos), ',', -1));
    SET v_menu  = CAST(SUBSTRING_INDEX(v_part, ':', 1) AS UNSIGNED);
    SET v_qty   = CAST(SUBSTRING_INDEX(v_part, ':', -1) AS UNSIGNED);
    SET v_price = NULL;
    SELECT price INTO v_price FROM menu_items WHERE id = v_menu;
    IF v_price IS NULL THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Menu item not found';
    END IF;
    IF v_qty < 1 THEN
      SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Quantity must be at least 1';
    END IF;
    IF EXISTS (SELECT 1 FROM recipes r JOIN ingredients i ON i.id = r.ingredient_id
               WHERE r.menu_item_id = v_menu AND i.stock < r.qty_needed * v_qty) THEN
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
END$$

CREATE DEFINER=`root`@`localhost` PROCEDURE `sp_place_order` (
  IN `p_menu_id` INT,
  IN `p_qty` INT,
  IN `p_payment_method` VARCHAR(16)
) BEGIN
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
  -- Any ingredient too low for this order? Then stop.
  IF EXISTS (SELECT 1 FROM recipes r JOIN ingredients i ON i.id = r.ingredient_id
             WHERE r.menu_item_id = p_menu_id AND i.stock < r.qty_needed * p_qty) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Not enough ingredients in stock';
  END IF;

  INSERT INTO orders (total, payment_method, payment_status)
  VALUES (0, p_payment_method, 'paid');
  SET v_order_id = LAST_INSERT_ID();
  INSERT INTO order_items (order_id, menu_item_id, qty, unit_price)
  VALUES (v_order_id, p_menu_id, p_qty, v_price);          -- fires trg_order_total

  UPDATE ingredients i JOIN recipes r ON r.ingredient_id = i.id
  SET i.stock = i.stock - (r.qty_needed * p_qty)           -- may fire trg_low_stock_alert
  WHERE r.menu_item_id = p_menu_id;

  IF p_payment_method = 'cash' THEN
    INSERT INTO cash_transactions (type, amount, description)
    VALUES ('income', v_price * p_qty, CONCAT('Order #', v_order_id));  -- checked by trg_cash_validate
  END IF;
  SELECT v_order_id AS order_id;
END$$

CREATE DEFINER=`root`@`localhost` PROCEDURE `sp_receive_purchase` (IN `p_po_id` INT)   BEGIN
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

CREATE DEFINER=`root`@`localhost` PROCEDURE `txn_create_purchase` (
  IN `p_ingredient_id` INT,
  IN `p_qty` DECIMAL(10,2)
) BEGIN
  DECLARE EXIT HANDLER FOR SQLEXCEPTION
  BEGIN
    ROLLBACK;
    RESIGNAL;
  END;
  START TRANSACTION;
  CALL sp_create_purchase(p_ingredient_id, p_qty);
  COMMIT;
END$$

CREATE DEFINER=`root`@`localhost` PROCEDURE `txn_place_cart` (
  IN `p_items` VARCHAR(1000),
  IN `p_payment_method` VARCHAR(16),
  IN `p_customer_id` INT
) BEGIN
  DECLARE EXIT HANDLER FOR SQLEXCEPTION
  BEGIN
    ROLLBACK;
    RESIGNAL;
  END;
  START TRANSACTION;
  CALL sp_place_cart(p_items, p_payment_method, p_customer_id);
  COMMIT;
END$$

CREATE DEFINER=`root`@`localhost` PROCEDURE `txn_place_order` (
  IN `p_menu_id` INT,
  IN `p_qty` INT,
  IN `p_payment_method` VARCHAR(16)
) BEGIN
  DECLARE EXIT HANDLER FOR SQLEXCEPTION
  BEGIN
    ROLLBACK;
    RESIGNAL;
  END;
  START TRANSACTION;
  CALL sp_place_order(p_menu_id, p_qty, p_payment_method);
  COMMIT;
END$$

CREATE DEFINER=`root`@`localhost` FUNCTION `fn_is_low_stock` (`p_ingredient_id` INT)
RETURNS TINYINT NOT DETERMINISTIC READS SQL DATA
BEGIN
  DECLARE v_result TINYINT DEFAULT 0;
  SELECT IF(stock <= reorder_level, 1, 0) INTO v_result
  FROM ingredients WHERE id = p_ingredient_id;
  RETURN v_result;
END$$

CREATE DEFINER=`root`@`localhost` FUNCTION `fn_order_total` (`p_order_id` INT)
RETURNS DECIMAL(10,2) NOT DETERMINISTIC READS SQL DATA
BEGIN
  DECLARE v_total DECIMAL(10,2) DEFAULT 0;
  SELECT COALESCE(SUM(qty * unit_price), 0) INTO v_total
  FROM order_items WHERE order_id = p_order_id;
  RETURN v_total;
END$$

CREATE DEFINER=`root`@`localhost` FUNCTION `fn_payment_label` (`p_method` VARCHAR(16))
RETURNS VARCHAR(32) DETERMINISTIC NO SQL
BEGIN
  RETURN CASE
    WHEN p_method = 'gcash' THEN 'GCash / Wallet'
    WHEN p_method = 'card' THEN 'Card'
    ELSE 'Cash'
  END;
END$$

DELIMITER ;

-- --------------------------------------------------------

--
-- Table structure for table `alerts`
--

CREATE TABLE `alerts` (
  `id` int(11) NOT NULL,
  `ingredient_id` int(11) NOT NULL,
  `message` varchar(160) NOT NULL,
  `resolved` tinyint(4) NOT NULL DEFAULT 0,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp()
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

--
-- Dumping data for table `alerts`
--

INSERT INTO `alerts` (`id`, `ingredient_id`, `message`, `resolved`, `created_at`) VALUES
(1, 6, 'Bangus (Milkfish) is running low (3.70 kg left)', 0, '2026-12-09 21:19:07');

-- --------------------------------------------------------

--
-- Table structure for table `auth_sessions`
--

CREATE TABLE `auth_sessions` (
  `token_hash` char(64) NOT NULL,
  `user_id` int(11) NOT NULL,
  `expires_at` datetime NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp()
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- --------------------------------------------------------

--
-- Table structure for table `auth_users`
--

CREATE TABLE `auth_users` (
  `id` int(11) NOT NULL,
  `username` varchar(32) NOT NULL,
  `role` enum('admin','customer') NOT NULL DEFAULT 'admin',
  `password_hash` varchar(255) NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp()
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

--
-- Dumping data for table `auth_users`
--

INSERT INTO `auth_users` (`id`, `username`, `role`, `password_hash`, `created_at`) VALUES
(1, 'systemadmin_2026', 'admin', 'scrypt$85436c59c774f3495b2119dae30afeb4$86efedd583c3958a5a44b04661e6e62217a403b4d841e35ed5f96061816824e8a81353e64c42a9998b39fd5d59a2cb0b4fec46db2540128073b221f75081cfa8', '2026-12-07 10:33:18');

-- --------------------------------------------------------

--
-- Table structure for table `cash_transactions`
--

CREATE TABLE `cash_transactions` (
  `id` int(11) NOT NULL,
  `type` enum('income','expense') NOT NULL,
  `amount` decimal(10,2) NOT NULL,
  `description` varchar(120) NOT NULL,
  `created_at` timestamp NOT NULL DEFAULT current_timestamp()
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

--
-- Dumping data for table `cash_transactions`
--

INSERT INTO `cash_transactions` (`id`, `type`, `amount`, `description`, `created_at`) VALUES
(1, 'income', 10000.00, 'Opening cash balance', '2026-12-09 21:19:07');

--
-- Triggers `cash_transactions`
--
DELIMITER $$
CREATE TRIGGER `trg_cash_validate` BEFORE INSERT ON `cash_transactions` FOR EACH ROW BEGIN
  IF NEW.amount <= 0 THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'Cash amount must be greater than zero';
  END IF;
END
$$
DELIMITER ;

-- --------------------------------------------------------

--
-- Table structure for table `ingredients`
--

CREATE TABLE `ingredients` (
  `id` int(11) NOT NULL,
  `name` varchar(60) NOT NULL,
  `unit` varchar(10) NOT NULL,
  `stock` decimal(10,2) NOT NULL DEFAULT 0.00,
  `reorder_level` decimal(10,2) NOT NULL,
  `unit_cost` decimal(10,2) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

--
-- Dumping data for table `ingredients`
--

INSERT INTO `ingredients` (`id`, `name`, `unit`, `stock`, `reorder_level`, `unit_cost`) VALUES
(1, 'Pork Belly (Liempo)', 'kg', 14.05, 5.00, 280.00),
(2, 'Pork Sisig Mix (Maskara)', 'kg', 7.35, 3.00, 220.00),
(3, 'Chicken Wings', 'kg', 11.35, 4.00, 210.00),
(4, 'Pork Pata (Knuckles)', 'kg', 6.00, 2.00, 180.00),
(5, 'Squid Rings', 'kg', 9.60, 3.00, 350.00),
(6, 'Bangus (Milkfish)', 'kg', 3.70, 5.00, 190.00),
(7, 'Shrimp (Suahe)', 'kg', 6.55, 3.00, 420.00),
(8, 'Malasugue Fish', 'kg', 5.00, 2.00, 320.00),
(9, 'Tuna (Cubes)', 'kg', 7.50, 3.00, 260.00),
(10, 'Garlic', 'kg', 19.85, 5.00, 120.00),
(11, 'Red Onions', 'kg', 14.90, 4.00, 130.00),
(12, 'Kangkong', 'bundles', 20.00, 4.00, 20.00),
(13, 'Eggplant', 'kg', 5.90, 2.00, 80.00),
(14, 'Sitaw (String Beans)', 'kg', 3.90, 2.00, 90.00),
(15, 'Cabbage', 'kg', 7.75, 3.00, 100.00),
(16, 'Carrots', 'kg', 4.90, 2.00, 90.00),
(17, 'Calamansi', 'kg', 4.95, 2.00, 60.00),
(18, 'Sili (Chili Peppers)', 'kg', 2.00, 1.00, 150.00),
(19, 'Bihon Noodles', 'packs', 14.40, 5.00, 45.00),
(20, 'Sotanghon Noodles', 'packs', 9.80, 5.00, 50.00),
(21, 'Lomi Egg Noodles', 'packs', 7.70, 4.00, 65.00),
(22, 'Lumpia Wrappers', 'packs', 11.00, 5.00, 35.00),
(23, 'Sinigang Mix', 'packs', 23.00, 10.00, 25.00),
(24, 'Oyster Sauce', 'liters', 6.00, 2.00, 95.00),
(25, 'Soy Sauce', 'liters', 7.85, 3.00, 75.00),
(26, 'Cooking Oil', 'liters', 19.15, 5.00, 90.00),
(27, 'Buffalo Wing Sauce', 'liters', 3.90, 2.00, 180.00),
(28, 'Iced Tea Powder', 'packs', 9.00, 3.00, 110.00),
(29, 'Leche Flan Mix', 'packs', 7.00, 3.00, 75.00),
(30, 'Mango Puree', 'liters', 4.85, 2.00, 160.00),
(31, 'Eggs', 'pcs', 54.50, 20.00, 8.00),
(32, 'White Sugar', 'kg', 9.90, 3.00, 60.00),
(33, 'Salt', 'kg', 4.98, 2.00, 25.00),
(34, 'Black Pepper', 'kg', 2.00, 1.00, 400.00),
(35, 'White Vinegar', 'liters', 4.85, 2.00, 45.00),
(36, 'Lemon', 'pcs', 30.00, 10.00, 15.00),
(37, 'Rice', 'kg', 25.00, 8.00, 55.00);

--
-- Triggers `ingredients`
--
DELIMITER $$
CREATE TRIGGER `trg_low_stock_alert` AFTER UPDATE ON `ingredients` FOR EACH ROW BEGIN
  IF NEW.stock <= NEW.reorder_level
     AND NOT EXISTS (SELECT 1 FROM alerts WHERE ingredient_id = NEW.id AND resolved = 0) THEN
    INSERT INTO alerts (ingredient_id, message)
    VALUES (NEW.id, CONCAT(NEW.name, ' is running low (', NEW.stock, ' ', NEW.unit, ' left)'));
  END IF;
END
$$
DELIMITER ;

-- --------------------------------------------------------

--
-- Table structure for table `menu_items`
--

CREATE TABLE `menu_items` (
  `id` int(11) NOT NULL,
  `name` varchar(60) NOT NULL,
  `price` decimal(10,2) NOT NULL,
  `emoji` varchar(8) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

--
-- Dumping data for table `menu_items`
--

INSERT INTO `menu_items` (`id`, `name`, `price`, `emoji`) VALUES
(1, 'Pork Sisig w/ Egg', 260.00, '🍳'),
(2, 'Squid Rings', 280.00, '🦑'),
(3, 'Pork Sisig w/ Rice', 150.00, '🍚'),
(4, 'Garlic Butter Shrimp', 320.00, '🦐'),
(5, 'Pinakbet w/ Pork', 190.00, '🥘'),
(6, 'Chicken Buffalo Wings', 300.00, '🍗'),
(7, 'Chopsuey', 350.00, '🥗'),
(8, 'Tinolang Isda Malasugue', 300.00, '🐟'),
(9, 'Tinolang Tuna', 180.00, '🐟'),
(10, 'Pork Sinigang', 300.00, '🥣'),
(11, 'Shrimp Sinigang', 310.00, '🦐'),
(12, 'Bihon Guisado', 210.00, '🍜'),
(13, 'Bam-e Guisado', 210.00, '🍜'),
(14, 'Sotanghon Guisado', 210.00, '🍜'),
(15, 'Lomi', 310.00, '🍲'),
(16, 'Buttered Chicken', 345.00, '🍗'),
(17, 'Lumpia Shanghai', 130.00, '🥟'),
(18, 'Bangus Boneless', 250.00, '🐟'),
(19, 'Kinilaw', 200.00, '🥗'),
(20, 'Leche Flan', 110.00, '🍮'),
(21, 'Mango Float', 150.00, '🍹'),
(22, 'Iced Tea w/ Fresh Lemon', 170.00, '🍋');

-- --------------------------------------------------------

--
-- Table structure for table `orders`
--

CREATE TABLE `orders` (
  `id` int(11) NOT NULL,
  `customer_id` int(11) DEFAULT NULL,
  `total` decimal(10,2) NOT NULL DEFAULT 0.00,
  `payment_method` enum('cash','gcash','card') NOT NULL DEFAULT 'cash',
  `payment_status` enum('paid') NOT NULL DEFAULT 'paid',
  `created_at` timestamp NOT NULL DEFAULT current_timestamp()
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- --------------------------------------------------------

--
-- Table structure for table `order_items`
--

CREATE TABLE `order_items` (
  `id` int(11) NOT NULL,
  `order_id` int(11) NOT NULL,
  `menu_item_id` int(11) NOT NULL,
  `qty` int(11) NOT NULL,
  `unit_price` decimal(10,2) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

--
-- Triggers `order_items`
--
DELIMITER $$
CREATE TRIGGER `trg_order_total` AFTER INSERT ON `order_items` FOR EACH ROW BEGIN
  UPDATE orders SET total = total + (NEW.qty * NEW.unit_price) WHERE id = NEW.order_id;
END
$$
DELIMITER ;

-- --------------------------------------------------------

--
-- Table structure for table `purchase_orders`
--

CREATE TABLE `purchase_orders` (
  `id` int(11) NOT NULL,
  `ingredient_id` int(11) NOT NULL,
  `qty` decimal(10,2) NOT NULL,
  `total_cost` decimal(10,2) NOT NULL,
  `status` enum('pending','received') NOT NULL DEFAULT 'pending',
  `created_at` timestamp NOT NULL DEFAULT current_timestamp(),
  `received_at` timestamp NULL DEFAULT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

-- --------------------------------------------------------

--
-- Table structure for table `recipes`
--

CREATE TABLE `recipes` (
  `menu_item_id` int(11) NOT NULL,
  `ingredient_id` int(11) NOT NULL,
  `qty_needed` decimal(10,3) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci;

--
-- Dumping data for table `recipes`
--

INSERT INTO `recipes` (`menu_item_id`, `ingredient_id`, `qty_needed`) VALUES
(1, 2, 0.250),
(1, 10, 0.050),
(1, 11, 0.050),
(1, 25, 0.020),
(1, 26, 0.050),
(1, 31, 1.000),
(1, 33, 0.010),
(2, 5, 0.200),
(2, 26, 0.100),
(3, 2, 0.150),
(3, 31, 1.000),
(3, 37, 0.250),
(4, 7, 0.250),
(4, 10, 0.050),
(4, 26, 0.050),
(5, 1, 0.150),
(5, 12, 1.000),
(5, 13, 0.100),
(5, 14, 0.100),
(5, 24, 0.050),
(6, 3, 0.300),
(6, 26, 0.150),
(6, 27, 0.100),
(7, 1, 0.100),
(7, 15, 0.150),
(7, 16, 0.100),
(7, 26, 0.050),
(8, 8, 0.300),
(8, 12, 1.000),
(8, 35, 0.050),
(9, 9, 0.300),
(9, 12, 1.000),
(9, 35, 0.050),
(10, 1, 0.250),
(10, 12, 1.000),
(10, 13, 0.100),
(10, 14, 0.100),
(10, 23, 1.000),
(11, 7, 0.200),
(11, 12, 1.000),
(11, 23, 1.000),
(12, 1, 0.100),
(12, 15, 0.100),
(12, 19, 0.200),
(12, 25, 0.020),
(12, 26, 0.050),
(13, 1, 0.100),
(13, 19, 0.200),
(13, 25, 0.020),
(14, 1, 0.100),
(14, 20, 0.200),
(14, 25, 0.020),
(15, 1, 0.150),
(15, 21, 0.300),
(15, 25, 0.050),
(15, 31, 0.500),
(16, 3, 0.350),
(16, 32, 0.050),
(17, 1, 0.150),
(17, 22, 1.000),
(17, 26, 0.100),
(18, 6, 0.300),
(18, 26, 0.150),
(19, 9, 0.200),
(19, 17, 0.050),
(19, 35, 0.100),
(20, 29, 1.000),
(20, 31, 2.000),
(21, 30, 0.150),
(22, 28, 1.000),
(22, 32, 0.050),
(22, 36, 0.500);

--
-- Indexes for dumped tables
--

--
-- Indexes for table `alerts`
--
ALTER TABLE `alerts`
  ADD PRIMARY KEY (`id`),
  ADD KEY `ingredient_id` (`ingredient_id`);

--
-- Indexes for table `auth_sessions`
--
ALTER TABLE `auth_sessions`
  ADD PRIMARY KEY (`token_hash`),
  ADD KEY `idx_auth_sessions_expiry` (`expires_at`),
  ADD KEY `fk_auth_sessions_user` (`user_id`);

--
-- Indexes for table `auth_users`
--
ALTER TABLE `auth_users`
  ADD PRIMARY KEY (`id`),
  ADD UNIQUE KEY `username` (`username`);

--
-- Indexes for table `cash_transactions`
--
ALTER TABLE `cash_transactions`
  ADD PRIMARY KEY (`id`);

--
-- Indexes for table `ingredients`
--
ALTER TABLE `ingredients`
  ADD PRIMARY KEY (`id`);

--
-- Indexes for table `menu_items`
--
ALTER TABLE `menu_items`
  ADD PRIMARY KEY (`id`);

--
-- Indexes for table `orders`
--
ALTER TABLE `orders`
  ADD PRIMARY KEY (`id`),
  ADD KEY `idx_orders_customer` (`customer_id`);

--
-- Indexes for table `order_items`
--
ALTER TABLE `order_items`
  ADD PRIMARY KEY (`id`),
  ADD KEY `order_id` (`order_id`),
  ADD KEY `menu_item_id` (`menu_item_id`);

--
-- Indexes for table `purchase_orders`
--
ALTER TABLE `purchase_orders`
  ADD PRIMARY KEY (`id`),
  ADD KEY `ingredient_id` (`ingredient_id`);

--
-- Indexes for table `recipes`
--
ALTER TABLE `recipes`
  ADD PRIMARY KEY (`menu_item_id`,`ingredient_id`),
  ADD KEY `ingredient_id` (`ingredient_id`);

--
-- AUTO_INCREMENT for dumped tables
--

--
-- AUTO_INCREMENT for table `alerts`
--
ALTER TABLE `alerts`
  MODIFY `id` int(11) NOT NULL AUTO_INCREMENT, AUTO_INCREMENT=2;

--
-- AUTO_INCREMENT for table `auth_users`
--
ALTER TABLE `auth_users`
  MODIFY `id` int(11) NOT NULL AUTO_INCREMENT, AUTO_INCREMENT=2;

--
-- AUTO_INCREMENT for table `cash_transactions`
--
ALTER TABLE `cash_transactions`
  MODIFY `id` int(11) NOT NULL AUTO_INCREMENT, AUTO_INCREMENT=2;

--
-- AUTO_INCREMENT for table `ingredients`
--
ALTER TABLE `ingredients`
  MODIFY `id` int(11) NOT NULL AUTO_INCREMENT, AUTO_INCREMENT=38;

--
-- AUTO_INCREMENT for table `menu_items`
--
ALTER TABLE `menu_items`
  MODIFY `id` int(11) NOT NULL AUTO_INCREMENT, AUTO_INCREMENT=23;

--
-- AUTO_INCREMENT for table `orders`
--
ALTER TABLE `orders`
  MODIFY `id` int(11) NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT for table `order_items`
--
ALTER TABLE `order_items`
  MODIFY `id` int(11) NOT NULL AUTO_INCREMENT;

--
-- AUTO_INCREMENT for table `purchase_orders`
--
ALTER TABLE `purchase_orders`
  MODIFY `id` int(11) NOT NULL AUTO_INCREMENT;

--
-- Constraints for dumped tables
--

--
-- Constraints for table `alerts`
--
ALTER TABLE `alerts`
  ADD CONSTRAINT `alerts_ibfk_1` FOREIGN KEY (`ingredient_id`) REFERENCES `ingredients` (`id`);

--
-- Constraints for table `auth_sessions`
--
ALTER TABLE `auth_sessions`
  ADD CONSTRAINT `fk_auth_sessions_user` FOREIGN KEY (`user_id`) REFERENCES `auth_users` (`id`) ON DELETE CASCADE;

--
-- Constraints for table `orders`
--
ALTER TABLE `orders`
  ADD CONSTRAINT `fk_orders_customer` FOREIGN KEY (`customer_id`) REFERENCES `auth_users` (`id`) ON DELETE SET NULL;

--
-- Constraints for table `order_items`
--
ALTER TABLE `order_items`
  ADD CONSTRAINT `order_items_ibfk_1` FOREIGN KEY (`order_id`) REFERENCES `orders` (`id`),
  ADD CONSTRAINT `order_items_ibfk_2` FOREIGN KEY (`menu_item_id`) REFERENCES `menu_items` (`id`);

--
-- Constraints for table `purchase_orders`
--
ALTER TABLE `purchase_orders`
  ADD CONSTRAINT `purchase_orders_ibfk_1` FOREIGN KEY (`ingredient_id`) REFERENCES `ingredients` (`id`);

--
-- Constraints for table `recipes`
--
ALTER TABLE `recipes`
  ADD CONSTRAINT `recipes_ibfk_1` FOREIGN KEY (`menu_item_id`) REFERENCES `menu_items` (`id`),
  ADD CONSTRAINT `recipes_ibfk_2` FOREIGN KEY (`ingredient_id`) REFERENCES `ingredients` (`id`);
COMMIT;

/*!40101 SET CHARACTER_SET_CLIENT=@OLD_CHARACTER_SET_CLIENT */;
/*!40101 SET CHARACTER_SET_RESULTS=@OLD_CHARACTER_SET_RESULTS */;
/*!40101 SET COLLATION_CONNECTION=@OLD_COLLATION_CONNECTION */;
