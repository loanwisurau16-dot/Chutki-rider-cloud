
const encoder = new TextEncoder();

function b64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/=/g, "").replace(/\+/g, "-").replace(/\//g, "_");
}

function unb64(value) {
  const s = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(s + "=".repeat((4 - s.length % 4) % 4));
  return Uint8Array.from(binary, c => c.charCodeAt(0));
}

async function hashPassword(password, salt) {
  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(password), "PBKDF2", false, ["deriveBits"]
  );

  const bits = await crypto.subtle.deriveBits({
    name: "PBKDF2",
    salt,
    iterations: 100000,
    hash: "SHA-256"
  }, key, 256);

  return new Uint8Array(bits);
}

async function makeToken(user, secret) {
  const header = b64(encoder.encode(JSON.stringify({ alg: "HS256", typ: "JWT" })));
  const payload = b64(encoder.encode(JSON.stringify({
    sub: user.id,
    role: user.role,
    tv: Number(user.token_version || 0),
    exp: Math.floor(Date.now() / 1000) + 7200
  })));

  const input = header + "." + payload;

  const key = await crypto.subtle.importKey(
    "raw", encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false, ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "HMAC", key, encoder.encode(input)
  );

  return input + "." + b64(new Uint8Array(signature));
}

async function verifyToken(token, secret) {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return null;

    const header = JSON.parse(new TextDecoder().decode(unb64(parts[0])));
    if (header.alg !== "HS256" || header.typ !== "JWT") return null;

    const key = await crypto.subtle.importKey(
      "raw", encoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false, ["verify"]
    );

    const valid = await crypto.subtle.verify(
      "HMAC", key, unb64(parts[2]),
      encoder.encode(parts[0] + "." + parts[1])
    );

    if (!valid) return null;

    const payload = JSON.parse(new TextDecoder().decode(unb64(parts[1])));

    if (!payload.sub || !payload.exp ||
        payload.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }

    return payload;
  } catch {
    return null;
  }
}

const responseHeaders = {
  "Content-Type": "application/json",
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization"
};

function response(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: responseHeaders
  });
}
async function getAuthUser(request, env) {
  const auth = request.headers.get("Authorization") || "";

  if (!auth.startsWith("Bearer ")) {
    return { error: response({ success: false, message: "Unauthorized" }, 401) };
  }

  const payload = await verifyToken(auth.slice(7), env.JWT_SECRET);

  if (!payload) {
    return { error: response({ success: false, message: "Invalid token" }, 401) };
  }

  const user = await env.DB.prepare(
    "SELECT id, name, email, phone, role, status, token_version FROM users WHERE id = ?"
  ).bind(payload.sub).first();

  if (!user || user.status !== "active") {
    return { error: response({ success: false, message: "Account inactive" }, 403) };
  }

  // Tokens issued before Phase 10 are treated as version 0. Password resets
  // increment the DB version, immediately invalidating previously issued tokens.
  if (Number(payload.tv || 0) !== Number(user.token_version || 0)) {
    return { error: response({ success: false, code: "TOKEN_REVOKED", message: "Session expired. Please sign in again." }, 401) };
  }

  return { user };
}

function checkRole(user, allowedRoles) {
  if (!allowedRoles.includes(user.role)) {
    return response({ success: false, message: "Forbidden: insufficient role" }, 403);
  }
  return null;
}

// Rider operational access requires explicit Admin approval.
async function checkRiderOperationalAccess(user, env) {
  const profile = await env.DB.prepare(
    "SELECT approved, suspended FROM rider_profiles WHERE rider_id = ? LIMIT 1"
  ).bind(user.id).first();

  if (!profile) {
    return response({ success: false, code: "RIDER_PROFILE_MISSING", message: "Rider profile not found. Contact Admin." }, 403);
  }
  if (Number(profile.suspended) === 1) {
    return response({ success: false, code: "RIDER_SUSPENDED", message: "Rider account is suspended. Contact Admin." }, 403);
  }
  if (Number(profile.approved) !== 1) {
    return response({ success: false, code: "RIDER_NOT_APPROVED", message: "Rider account is awaiting Admin approval." }, 403);
  }
  return null;
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (request.method === "OPTIONS") {
      return new Response(null, { headers: responseHeaders });
    }

    if (url.pathname === "/api/health" && request.method === "GET") {
      return response({
        success: true,
        service: "Chutki API",
        status: "online"
      });
    }

    if (url.pathname === "/api/db-test" && request.method === "GET") {
      try {
        const result = await env.DB.prepare(
          "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name"
        ).all();

        return response({
          success: true,
          database: "connected",
          tables: result.results
        });
      } catch {
        return response({ success: false, message: "Database error" }, 500);
      }
    }

    // CUSTOMER REGISTRATION
    if (url.pathname === "/api/auth/register" && request.method === "POST") {
      try {
        const body = await request.json();

        const name = String(body.name || "").trim();
        const email = String(body.email || "").trim().toLowerCase();
        const password = String(body.password || "");
        const phone = String(body.phone || "").trim();

        if (!name || !email || password.length < 10) {
          return response({
            success: false,
            message: "Name, valid email and password of at least 10 characters required"
          }, 400);
        }

        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return response({ success: false, message: "Invalid email" }, 400);
        }

        if (name.length > 100 || email.length > 254 || phone.length > 20) {
          return response({ success: false, message: "Input too long" }, 400);
        }

        const id = crypto.randomUUID();
        const salt = crypto.getRandomValues(new Uint8Array(16));
        const passwordHash = await hashPassword(password, salt);

        const storedHash = b64(salt) + ":" + b64(passwordHash);

        await env.DB.prepare(`
          INSERT INTO users
          (id, email, password_hash, name, phone, role, status)
          VALUES (?, ?, ?, ?, ?, 'customer', 'active')
        `).bind(id, email, storedHash, name, phone || null).run();

        return response({
          success: true,
          message: "Customer registered successfully",
          userId: id
        }, 201);

      } catch (error) {
        if (error.message && error.message.toLowerCase().includes("unique")) {
          return response({
            success: false,
            message: "Email already registered"
          }, 409);
        }

        return response({
          success: false,
          message: "Registration failed"
        }, 500);
      }
    }

    // CUSTOMER LOGIN
    if (url.pathname === "/api/auth/login" && request.method === "POST") {
      try {
        const body = await request.json();

        const email = String(body.email || "").trim().toLowerCase();
        const password = String(body.password || "");

        if (!email || !password || password.length > 128) {
          return response({ success: false, message: "Invalid credentials" }, 401);
        }

        const user = await env.DB.prepare(`
          SELECT id, email, password_hash, name, role, status, token_version
          FROM users WHERE email = ?
        `).bind(email).first();

        if (!user || !user.password_hash ||
            user.status !== "active") {
          return response({ success: false, message: "Invalid credentials" }, 401);
        }

        const [saltText, hashText] = user.password_hash.split(":");

        if (!saltText || !hashText) {
          return response({ success: false, message: "Invalid credentials" }, 401);
        }

        const calculated = await hashPassword(password, unb64(saltText));
        const stored = unb64(hashText);

        if (calculated.length !== stored.length) {
          return response({ success: false, message: "Invalid credentials" }, 401);
        }

        let difference = 0;
        for (let i = 0; i < calculated.length; i++) {
          difference |= calculated[i] ^ stored[i];
        }

        if (difference !== 0) {
          return response({ success: false, message: "Invalid credentials" }, 401);
        }

        const token = await makeToken(user, env.JWT_SECRET);

        return response({
          success: true,
          token,
          expiresIn: 7200,
          user: {
            id: user.id,
            name: user.name,
            email: user.email,
            role: user.role
          }
        });

      } catch {
        return response({ success: false, message: "Login failed" }, 500);
      }
    }

    // AUTHENTICATED USER PROFILE
   if (url.pathname === "/api/auth/me" && request.method === "GET") {
  const authResult = await getAuthUser(request, env);

  if (authResult.error) {
    return authResult.error;
  }

  return response({
    success: true,
    user: authResult.user
  });
}if (url.pathname === "/api/admin/test" && request.method === "GET") {
  const authResult = await getAuthUser(request, env);

  if (authResult.error) {
    return authResult.error;
  }

  const roleError = checkRole(authResult.user, ["admin"]);

  if (roleError) {
    return roleError;
  }

  return response({
    success: true,
    message: "Admin access verified",
    role: authResult.user.role
  });
}

// ADMIN: RESET RIDER PASSWORD. The new password is supplied by the Admin,
// hashed with the same PBKDF2 format as login, and never returned by the API.
if (url.pathname === "/api/admin/riders/reset-password" && request.method === "POST") {
  const authResult = await getAuthUser(request, env);
  if (authResult.error) return authResult.error;
  const roleError = checkRole(authResult.user, ["admin"]);
  if (roleError) return roleError;

  try {
    const body = await request.json();
    const riderId = String(body.riderId || "").trim();
    const newPassword = String(body.newPassword || "");

    if (!riderId || newPassword.length < 12 || newPassword.length > 128) {
      return response({ success: false, message: "riderId and a new password of 12 to 128 characters are required" }, 400);
    }

    const rider = await env.DB.prepare(
      "SELECT id, role, status FROM users WHERE id = ? LIMIT 1"
    ).bind(riderId).first();

    if (!rider || rider.role !== "rider") {
      return response({ success: false, message: "Rider account not found" }, 404);
    }
    if (rider.status !== "active") {
      return response({ success: false, message: "Rider account is inactive; activate it before resetting its password" }, 409);
    }

    const salt = crypto.getRandomValues(new Uint8Array(16));
    const passwordHash = await hashPassword(newPassword, salt);
    const storedHash = b64(salt) + ":" + b64(passwordHash);

    const update = await env.DB.prepare(`
      UPDATE users
      SET password_hash = ?, token_version = COALESCE(token_version, 0) + 1
      WHERE id = ? AND role = 'rider'
    `).bind(storedHash, riderId).run();

    if (!update.success || (update.meta && update.meta.changes === 0)) {
      return response({ success: false, message: "Password reset was not applied" }, 500);
    }

    return response({
      success: true,
      message: "Rider password reset successfully. Existing rider sessions have been revoked; sign in with the new password."
    });
  } catch (error) {
    return response({ success: false, message: "Could not reset rider password" }, 500);
  }
}

// ADMIN: VIEW RIDER EARNINGS
if (
  url.pathname === "/api/admin/rider-earnings" &&
  request.method === "GET"
) {
  const authResult = await getAuthUser(request, env);
  if (authResult.error) return authResult.error;

  const roleError = checkRole(authResult.user, ["admin"]);
  if (roleError) return roleError;

  try {
    const result = await env.DB.prepare(`
      SELECT
        de.id,
        de.rider_id,
        u.name AS rider_name,
        u.email AS rider_email,
        de.order_id,
        de.amount_paise,
        de.status,
        de.created_at
      FROM delivery_earnings de
      JOIN users u ON u.id = de.rider_id
      ORDER BY de.created_at DESC
      LIMIT 100
    `).all();

    return response({
      success: true,
      earnings: result.results || [],
      count: (result.results || []).length
    });
  } catch (error) {
    return response({
      success: false,
      message: "Could not fetch rider earnings"
    }, 500);
  }
}
// ADMIN: CREATE STORE OWNER
if (
  url.pathname === "/api/admin/create-store-owner" &&
  request.method === "POST"
) {
  const authResult = await getAuthUser(request, env);

  if (authResult.error) {
    return authResult.error;
  }

  const roleError = checkRole(authResult.user, ["admin"]);
  if (roleError) {
    return roleError;
  }

  try {
    const body = await request.json();

    const name = String(body.name || "").trim();
    const email = String(body.email || "").trim().toLowerCase();
    const phone = String(body.phone || "").trim();
    const password = String(body.password || "");

    if (!name || !email || password.length < 10) {
      return response({
        success: false,
        message: "Name, valid email and password of at least 10 characters required"
      }, 400);
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return response({
        success: false,
        message: "Invalid email"
      }, 400);
    }

    const id = crypto.randomUUID();
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const passwordHash = await hashPassword(password, salt);
    const storedHash = b64(salt) + ":" + b64(passwordHash);

    await env.DB.prepare(`
      INSERT INTO users
      (id, email, password_hash, name, phone, role, status)
      VALUES (?, ?, ?, ?, ?, 'store', 'active')
    `).bind(
      id, email, storedHash, name, phone
    ).run();

    return response({
      success: true,
      message: "Store owner account created",
      userId: id,
      role: "store"
    }, 201);

  } catch (error) {
    return response({
      success: false,
      message: "Account creation failed"
    }, 500);
  }
}
// STORE: CREATE STORE PROFILE
if (url.pathname === "/api/store/profile" && request.method === "POST") {
  const authResult = await getAuthUser(request, env);

  if (authResult.error) {
    return authResult.error;
  }

  const roleError = checkRole(authResult.user, ["store"]);
  if (roleError) {
    return roleError;
  }

  try {
    const body = await request.json();

    const name = String(body.name || "").trim();
    const address = String(body.address || "").trim();
    const latitude = body.latitude == null ? null : Number(body.latitude);
    const longitude = body.longitude == null ? null : Number(body.longitude);

    if (!name || !address) {
      return response({
        success: false,
        message: "Store name and address are required"
      }, 400);
    }

    const existing = await env.DB.prepare(
      "SELECT id FROM stores WHERE owner_id = ?"
    ).bind(authResult.user.id).first();

    if (existing) {
      return response({
        success: false,
        message: "Store profile already exists",
        storeId: existing.id
      }, 409);
    }

    const storeId = crypto.randomUUID();

    await env.DB.prepare(`
      INSERT INTO stores
      (id, owner_id, name, address, latitude, longitude, status)
      VALUES (?, ?, ?, ?, ?, ?, 'pending')
    `).bind(
      storeId,
      authResult.user.id,
      name,
      address,
      latitude,
      longitude
    ).run();

    return response({
      success: true,
      message: "Store profile created",
      storeId,
      status: "pending"
    }, 201);

  } catch (error) {
    return response({
      success: false,
      message: "Store profile creation failed"
    }, 500);
  }
}
// STORE: GET OWN PROFILE
if (url.pathname === "/api/store/profile" && request.method === "GET") {
  const authResult = await getAuthUser(request, env);

  if (authResult.error) {
    return authResult.error;
  }

  const roleError = checkRole(authResult.user, ["store"]);
  if (roleError) {
    return roleError;
  }

  try {
    const store = await env.DB.prepare(`
      SELECT id, owner_id, name, address, latitude, longitude, status, created_at
      FROM stores
      WHERE owner_id = ?
      LIMIT 1
    `).bind(authResult.user.id).first();

    if (!store) {
      return response({
        success: false,
        message: "Store profile not found"
      }, 404);
    }

    return response({
      success: true,
      store: store
    });

  } catch (error) {
    return response({
      success: false,
      message: "Could not fetch store profile"
    }, 500);
  }
}
// STORE: UPDATE OWN PROFILE
if (url.pathname === "/api/store/profile" && request.method === "PUT") {
  const authResult = await getAuthUser(request, env);

  if (authResult.error) return authResult.error;

  const roleError = checkRole(authResult.user, ["store"]);
  if (roleError) return roleError;

  try {
    const body = await request.json();

    const name = String(body.name || "").trim();
    const address = String(body.address || "").trim();
    const latitude = Number(body.latitude);
    const longitude = Number(body.longitude);

    if (!name || !address || name.length > 150 || address.length > 500) {
      return response({
        success: false,
        message: "Valid store name and address required"
      }, 400);
    }

    if (
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      latitude < -90 || latitude > 90 ||
      longitude < -180 || longitude > 180
    ) {
      return response({
        success: false,
        message: "Valid latitude and longitude required"
      }, 400);
    }

    const result = await env.DB.prepare(`
      UPDATE stores
      SET name = ?, address = ?, latitude = ?, longitude = ?
      WHERE owner_id = ?
    `).bind(
      name,
      address,
      latitude,
      longitude,
      authResult.user.id
    ).run();

    if (result.meta.changes === 0) {
      return response({
        success: false,
        message: "Store profile not found"
      }, 404);
    }

    return response({
      success: true,
      message: "Store profile updated"
    });

  } catch (error) {
    return response({
      success: false,
      message: "Store profile update failed"
    }, 500);
  }
}
// STORE: PRODUCT MANAGEMENT
const productPath = url.pathname;
const productPrefix = "/api/store/products";

if (
  productPath === productPrefix ||
  productPath.startsWith(productPrefix + "/")
) {
  const authResult = await getAuthUser(request, env);
  if (authResult.error) return authResult.error;

  const roleError = checkRole(authResult.user, ["store"]);
  if (roleError) return roleError;

  try {
    const store = await env.DB.prepare(
      "SELECT id FROM stores WHERE owner_id = ? AND status = 'active' LIMIT 1"
    ).bind(authResult.user.id).first();

    if (!store) {
      return response({
        success: false,
        message: "Active store not found"
      }, 404);
    }

    // GET: LIST STORE PRODUCTS
    if (productPath === productPrefix && request.method === "GET") {
      const result = await env.DB.prepare(`
        SELECT id, name, description, price_paise, stock, image_key, active, created_at
        FROM products
        WHERE store_id = ? AND active = 1
        ORDER BY created_at DESC
      `).bind(store.id).all();

      return response({
        success: true,
        products: result.results
      });
    }

    // POST: ADD PRODUCT
    if (productPath === productPrefix && request.method === "POST") {
      const body = await request.json();

      const name = String(body.name || "").trim();
      const description = String(body.description || "").trim();
      const price = Number(body.price);
      const stock = Number(body.stock);
      const imageKey = String(body.image_key || "").trim();

      if (
        !name || name.length > 150 ||
        !Number.isFinite(price) || price <= 0 ||
        !Number.isInteger(stock) || stock < 0 ||
        description.length > 2000 ||
        imageKey.length > 500
      ) {
        return response({
          success: false,
          message: "Valid name, price and stock required"
        }, 400);
      }

      const id = crypto.randomUUID();
      const pricePaise = Math.round(price * 100);

      await env.DB.prepare(`
        INSERT INTO products
        (id, store_id, name, description, price_paise, stock, image_key, active)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1)
      `).bind(
        id, store.id, name, description,
        pricePaise, stock, imageKey || null
      ).run();

      return response({
        success: true,
        message: "Product added successfully",
        productId: id
      }, 201);
    }

    const productId = productPath.slice(productPrefix.length + 1);

    if (!productId || productId.includes("/")) {
      return response({
        success: false,
        message: "Invalid product ID"
      }, 400);
    }

    // PUT: UPDATE PRODUCT
    if (request.method === "PUT") {
      const body = await request.json();

      const name = String(body.name || "").trim();
      const description = String(body.description || "").trim();
      const price = Number(body.price);
      const stock = Number(body.stock);
      const imageKey = String(body.image_key || "").trim();

      if (
        !name || name.length > 150 ||
        !Number.isFinite(price) || price <= 0 ||
        !Number.isInteger(stock) || stock < 0 ||
        description.length > 2000 ||
        imageKey.length > 500
      ) {
        return response({
          success: false,
          message: "Valid name, price and stock required"
        }, 400);
      }

      const result = await env.DB.prepare(`
        UPDATE products
        SET name = ?, description = ?, price_paise = ?,
            stock = ?, image_key = ?
        WHERE id = ? AND store_id = ? AND active = 1
      `).bind(
        name, description, Math.round(price * 100),
        stock, imageKey || null, productId, store.id
      ).run();

      if (result.meta.changes === 0) {
        return response({
          success: false,
          message: "Product not found"
        }, 404);
      }

      return response({
        success: true,
        message: "Product updated successfully"
      });
    }

    // DELETE: DEACTIVATE PRODUCT
    if (request.method === "DELETE") {
      const result = await env.DB.prepare(`
        UPDATE products
        SET active = 0
        WHERE id = ? AND store_id = ? AND active = 1
      `).bind(productId, store.id).run();

      if (result.meta.changes === 0) {
        return response({
          success: false,
          message: "Product not found"
        }, 404);
      }

      return response({
        success: true,
        message: "Product deactivated successfully"
      });
    }

    return response({
      success: false,
      message: "Method not allowed"
    }, 405);

  } catch (error) {
    return response({
      success: false,
      message: "Product operation failed"
    }, 500);
  }
}

// CUSTOMER: CREATE ORDER
if (
  url.pathname === "/api/orders" &&
  request.method === "POST"
) {
  const authResult = await getAuthUser(request, env);
  if (authResult.error) return authResult.error;

  const roleError = checkRole(authResult.user, ["customer"]);
  if (roleError) return roleError;

  try {
    const body = await request.json();

    const storeId = String(body.store_id || "").trim();
    const items = body.items;
    const deliveryLatitude = Number(body.delivery_latitude);
    const deliveryLongitude = Number(body.delivery_longitude);

    if (
      !storeId ||
      !Array.isArray(items) ||
      items.length === 0 ||
      items.length > 30
    ) {
      return response({
        success: false,
        message: "Valid store ID and order items required"
      }, 400);
    }
if (
  !Number.isFinite(deliveryLatitude) ||
  !Number.isFinite(deliveryLongitude) ||
  deliveryLatitude < -90 ||
  deliveryLatitude > 90 ||
  deliveryLongitude < -180 ||
  deliveryLongitude > 180
) {
  return response({
    success: false,
    message: "Valid delivery location is required"
  }, 400);
}

    // Verify active store
    const store = await env.DB.prepare(`
      SELECT id FROM stores
      WHERE id = ? AND status = 'active'
      LIMIT 1
    `).bind(storeId).first();

    if (!store) {
      return response({
        success: false,
        message: "Store not found or inactive"
      }, 404);
    }

    // Combine duplicate product IDs
    const quantities = new Map();

    for (const item of items) {
      const productId = String(item.product_id || "").trim();
      const quantity = Number(item.quantity);

      if (
        !productId ||
        !Number.isInteger(quantity) ||
        quantity < 1 ||
        quantity > 100
      ) {
        return response({
          success: false,
          message: "Invalid product ID or quantity"
        }, 400);
      }

      quantities.set(
        productId,
        (quantities.get(productId) || 0) + quantity
      );
    }

    const orderItems = [];
    let subtotalPaise = 0;

    // Read trusted prices from database
    for (const [productId, quantity] of quantities) {
      const product = await env.DB.prepare(`
        SELECT id, name, price_paise, stock
        FROM products
        WHERE id = ?
          AND store_id = ?
          AND active = 1
        LIMIT 1
      `).bind(productId, storeId).first();

      if (!product) {
        return response({
          success: false,
          message: "Product not found or inactive",
          productId
        }, 404);
      }

      if (product.stock < quantity) {
        return response({
          success: false,
          message: "Insufficient product stock",
          product: product.name,
          availableStock: product.stock
        }, 409);
      }

      const lineTotal = product.price_paise * quantity;

      if (!Number.isSafeInteger(lineTotal)) {
        return response({
          success: false,
          message: "Invalid product price"
        }, 400);
      }

      subtotalPaise += lineTotal;

      orderItems.push({
        productId: product.id,
        name: product.name,
        quantity,
        unitPrice: product.price_paise
      });
    }

    if (!Number.isSafeInteger(subtotalPaise)) {
      return response({
        success: false,
        message: "Order total is invalid"
      }, 400);
    }

    // Delivery fee: temporarily zero
    const deliveryFeePaise = 0;
    const totalPaise = subtotalPaise + deliveryFeePaise;

    const orderId = crypto.randomUUID();
    const now = new Date().toISOString();

    const statements = [];

    statements.push(env.DB.prepare(`
      INSERT INTO orders (
        id, customer_id, store_id, rider_id,
        status, subtotal_paise, delivery_fee_paise,
        total_paise, payment_status, payment_method,
        pickup_code_hash, delivery_latitude, delivery_longitude, created_at, updated_at
      )
      VALUES (?, ?, ?, NULL, 'pending', ?, ?, ?, 'pending', NULL, NULL, ?, ?, ?, ?)
    `).bind(
      orderId,
      authResult.user.id,
      storeId,
      subtotalPaise,
      deliveryFeePaise,
      totalPaise,
      deliveryLatitude,
      deliveryLongitude,
      now,
      now
    ));

    for (const item of orderItems) {
      statements.push(env.DB.prepare(`
        INSERT INTO order_items (
          id, order_id, product_id,
          product_name, quantity, unit_price_paise
        )
        VALUES (?, ?, ?, ?, ?, ?)
      `).bind(
        crypto.randomUUID(),
        orderId,
        item.productId,
        item.name,
        item.quantity,
        item.unitPrice
      ));
    }

    // Save order and all items in one D1 batch
    await env.DB.batch(statements);

    return response({
      success: true,
      message: "Order created successfully",
      order: {
        id: orderId,
        status: "pending",
        subtotal_paise: subtotalPaise,
        delivery_fee_paise: deliveryFeePaise,
        total_paise: totalPaise,
        payment_status: "pending",
        items: orderItems
      }
    }, 201);

  } catch (error) {
    return response({
      success: false,
      message: "Order creation failed"
    }, 500);
  }
}

// CUSTOMER: ORDER HISTORY
if (
  url.pathname === "/api/orders" &&
  request.method === "GET"
) {
  const authResult = await getAuthUser(request, env);
  if (authResult.error) return authResult.error;

  const roleError = checkRole(authResult.user, ["customer"]);
  if (roleError) return roleError;

  try {
    const result = await env.DB.prepare(`
      SELECT
        id,
        store_id,
        status,
        subtotal_paise,
        delivery_fee_paise,
        total_paise,
        payment_status,
        payment_method,
        created_at,
        updated_at
      FROM orders
      WHERE customer_id = ?
      ORDER BY created_at DESC
      LIMIT 50
    `).bind(authResult.user.id).all();

    const orders = [];

    for (const order of result.results || []) {
      const itemResult = await env.DB.prepare(`
        SELECT
          product_id,
          product_name,
          quantity,
          unit_price_paise
        FROM order_items
        WHERE order_id = ?
      `).bind(order.id).all();

      orders.push({
        ...order,
        items: itemResult.results || []
      });
    }

    return response({
      success: true,
      count: orders.length,
      orders
    });

  } catch (error) {
    return response({
      success: false,
      message: "Could not fetch order history"
    }, 500);
  }
}

// STORE: VIEW OWN ORDERS
if (
  url.pathname === "/api/store/orders" &&
  request.method === "GET"
) {
  const authResult = await getAuthUser(request, env);
  if (authResult.error) return authResult.error;

  const roleError = checkRole(authResult.user, ["store"]);
  if (roleError) return roleError;

  try {
    const store = await env.DB.prepare(`
      SELECT id
      FROM stores
      WHERE owner_id = ?
      LIMIT 1
    `).bind(authResult.user.id).first();

    if (!store) {
      return response({
        success: false,
        message: "Store profile not found"
      }, 404);
    }

    const result = await env.DB.prepare(`
      SELECT
        id,
        customer_id,
        status,
        subtotal_paise,
        delivery_fee_paise,
        total_paise,
        payment_status,
        payment_method,
        created_at,
        updated_at
      FROM orders
      WHERE store_id = ?
      ORDER BY created_at DESC
      LIMIT 100
    `).bind(store.id).all();

    const orders = [];

    for (const order of result.results || []) {
      const itemResult = await env.DB.prepare(`
        SELECT
          product_id,
          product_name,
          quantity,
          unit_price_paise
        FROM order_items
        WHERE order_id = ?
      `).bind(order.id).all();

      orders.push({
        ...order,
        items: itemResult.results || []
      });
    }

    return response({
      success: true,
      count: orders.length,
      orders
    });

  } catch (error) {
    return response({
      success: false,
      message: "Could not fetch store orders"
    }, 500);
  }
}

 // STORE: MARK ORDER READY FOR PICKUP
if (
  url.pathname === "/api/store/orders/ready-for-pickup" &&
  request.method === "POST"
) {
  const authResult = await getAuthUser(request, env);
  if (authResult.error) return authResult.error;

  const roleError = checkRole(authResult.user, ["store"]);
  if (roleError) return roleError;

  try {
    const body = await request.json();
    const orderId = String(body.order_id || "").trim();

    if (!orderId) {
      return response({
        success: false,
        message: "Order ID is required"
      }, 400);
    }

    const store = await env.DB.prepare(`
      SELECT id
      FROM stores
      WHERE owner_id = ?
      LIMIT 1
    `).bind(authResult.user.id).first();

    if (!store) {
      return response({
        success: false,
        message: "Store profile not found"
      }, 404);
    }

    const order = await env.DB.prepare(`
      SELECT id, status
      FROM orders
      WHERE id = ? AND store_id = ?
      LIMIT 1
    `).bind(orderId, store.id).first();

    if (!order) {
      return response({
        success: false,
        message: "Order not found"
      }, 404);
    }

    if (!["confirmed", "preparing"].includes(order.status)) {
      return response({
        success: false,
        message: "Order must be confirmed or preparing before marking ready",
        current_status: order.status
      }, 409);
    }

    const now = new Date().toISOString();

const pickupCode = String(
  crypto.getRandomValues(new Uint32Array(1))[0] % 1000000
).padStart(6, "0");

const hashBuffer = await crypto.subtle.digest(
  "SHA-256",
  new TextEncoder().encode(pickupCode)
);

const pickupCodeHash = Array.from(new Uint8Array(hashBuffer))
  .map(b => b.toString(16).padStart(2, "0"))
  .join("");

const update = await env.DB.prepare(`
  UPDATE orders
  SET status = 'ready_for_pickup',
      pickup_code_hash = ?,
      updated_at = ?
  WHERE id = ?
    AND store_id = ?
    AND status = ?
`).bind(
  pickupCodeHash,
  now,
  orderId,
  store.id,
  order.status
).run();
    if (update.meta.changes !== 1) {
      return response({
        success: false,
        message: "Order status changed. Refresh and try again."
      }, 409);
    }

    await env.DB.prepare(`
      INSERT INTO order_events
      (id, order_id, actor_id, old_status, new_status, note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(
      crypto.randomUUID(),
      orderId,
      authResult.user.id,
      order.status,
      "ready_for_pickup",
      "Store marked order ready for pickup",
      now
    ).run();

    return response({
      success: true,
      message: "Order marked Ready for Pickup",
      order_id: orderId,
      status: "ready_for_pickup",
      pickup_code: pickupCode
    });

  } catch (error) {
    return response({
      success: false,
      message: "Could not update order status"
    }, 500);
  }
}
// RIDER: VERIFY PICKUP CODE
if (
  url.pathname === "/api/rider/verify-pickup" &&
  request.method === "POST"
) {
  const authResult = await getAuthUser(request, env);
  if (authResult.error) return authResult.error;

  const roleError = checkRole(authResult.user, ["rider"]);
  if (roleError) return roleError;
  const accessError = await checkRiderOperationalAccess(authResult.user, env);
  if (accessError) return accessError;

  try {
    const body = await request.json();
    const orderId = String(body.order_id || "").trim();
    const pickupCode = String(body.pickup_code || "").trim();

    if (!orderId || !/^\d{6}$/.test(pickupCode)) {
      return response({
        success: false,
        message: "Valid order ID and 6-digit pickup code required"
      }, 400);
    }

    const order = await env.DB.prepare(`
      SELECT id, store_id, rider_id, status, pickup_code_hash
      FROM orders
      WHERE id = ?
        AND rider_id = ?
      LIMIT 1
    `).bind(orderId, authResult.user.id).first();

    if (!order) {
      return response({
        success: false,
        message: "Order is not assigned to your rider account"
      }, 403);
    }

    if (order.status !== "ready_for_pickup") {
      return response({
        success: false,
        message: "Order not ready for pickup"
      }, 409);
    }

    if (!order.pickup_code_hash) {
      return response({
        success: false,
        message: "Pickup code unavailable"
      }, 400);
    }

    const hashBuffer = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(pickupCode)
    );

    const submittedHash = Array.from(new Uint8Array(hashBuffer))
      .map(b => b.toString(16).padStart(2, "0"))
      .join("");

    if (submittedHash !== order.pickup_code_hash) {
      return response({
        success: false,
        message: "Incorrect pickup code"
      }, 403);
    }

    const now = new Date().toISOString();

    const update = await env.DB.prepare(`
      UPDATE orders
      SET status = 'picked_up',
          pickup_code_hash = NULL,
          updated_at = ?
      WHERE id = ?
        AND rider_id = ?
        AND status = 'ready_for_pickup'
        AND pickup_code_hash = ?
    `).bind(
      now,
      orderId,
      authResult.user.id,
      order.pickup_code_hash
    ).run();

    if (update.meta.changes !== 1) {
      return response({
        success: false,
        message: "Order already picked up or changed"
      }, 409);
    }

    await env.DB.prepare(`
      INSERT INTO order_events
      (id, order_id, actor_id, old_status, new_status, note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(
      crypto.randomUUID(),
      orderId,
      authResult.user.id,
      "ready_for_pickup",
      "picked_up",
      "Pickup code verified by rider",
      now
    ).run();

    return response({
      success: true,
      message: "Pickup verified successfully",
      order_id: orderId,
      status: "picked_up"
    });

  } catch (error) {
    return response({
      success: false,
      message: "Could not verify pickup code"
    }, 500);
  }
}
// RIDER: MARK ORDER DELIVERED
if (
  url.pathname === "/api/rider/complete-delivery" &&
  request.method === "POST"
) {
  const authResult = await getAuthUser(request, env);
  if (authResult.error) return authResult.error;

  const roleError = checkRole(authResult.user, ["rider"]);
  if (roleError) return roleError;
  const accessError = await checkRiderOperationalAccess(authResult.user, env);
  if (accessError) return accessError;

  try {
    const body = await request.json();
    const orderId = String(body.order_id || "").trim();

    if (!orderId) {
      return response({
        success: false,
        message: "Order ID is required"
      }, 400);
    }
const deliveryInfo = await env.DB.prepare(`
  SELECT o.delivery_latitude, o.delivery_longitude,
         s.latitude AS store_latitude,
         s.longitude AS store_longitude
  FROM orders o
  JOIN stores s ON s.id = o.store_id
  WHERE o.id = ? AND o.rider_id = ?
    AND o.status = 'picked_up'
  LIMIT 1
`).bind(orderId, authResult.user.id).first();

if (!deliveryInfo) {
  return response({
    success: false,
    message: "Order location not found"
  }, 404);
}

const settings = await env.DB.prepare(`
  SELECT key, value FROM app_settings
  WHERE key IN (
    'rider_earning_minimum_paise',
    'rider_earning_included_km',
    'rider_earning_extra_per_km_paise'
  )
`).all();

const earningSettings = {};
for (const item of settings.results || []) {
  earningSettings[item.key] = Number(item.value);
}

const toRad = value => value * Math.PI / 180;
const dLat = toRad(
  deliveryInfo.delivery_latitude - deliveryInfo.store_latitude
);
const dLon = toRad(
  deliveryInfo.delivery_longitude - deliveryInfo.store_longitude
);

const a =
  Math.sin(dLat / 2) ** 2 +
  Math.cos(toRad(deliveryInfo.store_latitude)) *
  Math.cos(toRad(deliveryInfo.delivery_latitude)) *
  Math.sin(dLon / 2) ** 2;

const distanceKm = 6371 * 2 *
  Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

const minimumPaise =
  earningSettings.rider_earning_minimum_paise ?? 2000;
const includedKm =
  earningSettings.rider_earning_included_km ?? 2;
const extraPerKmPaise =
  earningSettings.rider_earning_extra_per_km_paise ?? 600;

const extraKm = Math.ceil(Math.max(0, distanceKm - includedKm));
const riderEarningPaise = minimumPaise + extraKm * extraPerKmPaise;

    const now = new Date().toISOString();

    const update = await env.DB.prepare(`
      UPDATE orders
      SET status = 'delivered',
          updated_at = ?
      WHERE id = ?
        AND rider_id = ?
        AND status = 'picked_up'
    `).bind(
      now,
      orderId,
      authResult.user.id
    ).run();

    if (update.meta.changes !== 1) {
      return response({
        success: false,
        message: "Order not assigned to you or not picked up"
      }, 409);
    }
await env.DB.prepare(`
  INSERT INTO delivery_earnings
  (id, rider_id, order_id, amount_paise, status, created_at)
  VALUES (?, ?, ?, ?, 'pending', ?)
`).bind(
  crypto.randomUUID(),
  authResult.user.id,
  orderId,
  riderEarningPaise,
  now
).run();
    await env.DB.prepare(`
      INSERT INTO order_events
      (id, order_id, actor_id, old_status, new_status, note, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).bind(
      crypto.randomUUID(),
      orderId,
      authResult.user.id,
      "picked_up",
      "delivered",
      "Rider marked order delivered",
      now
    ).run();

    return response({
      success: true,
      message: "Order delivered successfully",
      order_id: orderId,
      status: "delivered"
    });

  } catch (error) {
    return response({
      success: false,
      message: "Could not complete delivery"
    }, 500);
  }
}
// RIDER: GET OWN PROFILE (users + rider_profiles)
if (url.pathname === "/api/rider/profile" && request.method === "GET") {
  const authResult = await getAuthUser(request, env);
  if (authResult.error) return authResult.error;
  const roleError = checkRole(authResult.user, ["rider"]);
  if (roleError) return roleError;

  try {
    // Safe for older rider accounts created before rider_profiles existed.
    await env.DB.prepare(`
      INSERT OR IGNORE INTO rider_profiles (rider_id)
      VALUES (?)
    `).bind(authResult.user.id).run();

    const rider = await env.DB.prepare(`
      SELECT
        u.id,
        u.name,
        u.email,
        u.phone,
        u.role,
        u.status,
        u.created_at,
        u.current_latitude,
        u.current_longitude,
        rp.vehicle_type,
        rp.vehicle_number,
        rp.upi_id,
        rp.approved,
        rp.online,
        rp.suspended,
        rp.admin_note,
        rp.rating_avg,
        rp.rating_count,
        rp.kyc_status,
        rp.kyc_document_key,
        rp.created_at AS profile_created_at,
        rp.updated_at AS profile_updated_at
      FROM users u
      LEFT JOIN rider_profiles rp ON rp.rider_id = u.id
      WHERE u.id = ? AND u.role = 'rider'
      LIMIT 1
    `).bind(authResult.user.id).first();

    if (!rider) {
      return response({ success: false, message: "Rider profile not found" }, 404);
    }

    return response({ success: true, rider });
  } catch (error) {
    return response({ success: false, message: "Could not fetch rider profile" }, 500);
  }
}

// RIDER: LIST ONLY THIS RIDER'S ACTIVE ASSIGNED ORDERS
if (url.pathname === "/api/rider/orders" && request.method === "GET") {
  const authResult = await getAuthUser(request, env);
  if (authResult.error) return authResult.error;
  const roleError = checkRole(authResult.user, ["rider"]);
  if (roleError) return roleError;
  const accessError = await checkRiderOperationalAccess(authResult.user, env);
  if (accessError) return accessError;

  try {
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 50));
    const result = await env.DB.prepare(`
      SELECT o.id, o.customer_id, cu.name AS customer_name,
        cu.phone AS customer_phone, o.store_id, s.name AS store_name,
        s.address AS store_address, s.latitude AS store_latitude,
        s.longitude AS store_longitude, o.rider_id, o.status,
        o.subtotal_paise, o.delivery_fee_paise, o.total_paise,
        o.payment_status, o.payment_method, o.created_at, o.updated_at,
        o.delivery_latitude, o.delivery_longitude
      FROM orders o
      LEFT JOIN users cu ON cu.id = o.customer_id
      LEFT JOIN stores s ON s.id = o.store_id
      WHERE o.rider_id = ?
        AND LOWER(o.status) NOT IN ('delivered', 'cancelled')
      ORDER BY o.created_at DESC
      LIMIT ?
    `).bind(authResult.user.id, limit).all();

    const orders = [];
    for (const order of (result.results || [])) {
      const itemResult = await env.DB.prepare(`
        SELECT product_id, product_name, quantity, unit_price_paise
        FROM order_items WHERE order_id = ?
      `).bind(order.id).all();
      orders.push({ ...order, items: itemResult.results || [] });
    }

    return response({ success: true, count: orders.length, orders });
  } catch (error) {
    return response({ success: false, message: "Could not fetch rider orders" }, 500);
  }
}

// RIDER: GET OWN EARNINGS ONLY
if (url.pathname === "/api/rider/earnings" && request.method === "GET") {
  const authResult = await getAuthUser(request, env);
  if (authResult.error) return authResult.error;
  const roleError = checkRole(authResult.user, ["rider"]);
  if (roleError) return roleError;
  const accessError = await checkRiderOperationalAccess(authResult.user, env);
  if (accessError) return accessError;

  try {
    const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 50));
    const result = await env.DB.prepare(`
      SELECT de.id, de.order_id, de.amount_paise, de.status, de.created_at,
        o.store_id, s.name AS store_name
      FROM delivery_earnings de
      LEFT JOIN orders o ON o.id = de.order_id
      LEFT JOIN stores s ON s.id = o.store_id
      WHERE de.rider_id = ?
      ORDER BY de.created_at DESC
      LIMIT ?
    `).bind(authResult.user.id, limit).all();

    const totals = await env.DB.prepare(`
      SELECT COALESCE(SUM(amount_paise), 0) AS total_paise,
        COALESCE(SUM(CASE WHEN LOWER(status) = 'pending' THEN amount_paise ELSE 0 END), 0) AS pending_paise,
        COALESCE(SUM(CASE WHEN LOWER(status) = 'paid' THEN amount_paise ELSE 0 END), 0) AS paid_paise,
        COUNT(*) AS delivery_count
      FROM delivery_earnings WHERE rider_id = ?
    `).bind(authResult.user.id).first();

    return response({
      success: true,
      totals: totals || { total_paise: 0, pending_paise: 0, paid_paise: 0, delivery_count: 0 },
      count: (result.results || []).length,
      earnings: result.results || []
    });
  } catch (error) {
    return response({ success: false, message: "Could not fetch rider earnings" }, 500);
  }
}

// RIDER: UPDATE LIVE LOCATION
if (
  url.pathname === "/api/rider/location" &&
  request.method === "POST"
) {
  const authResult = await getAuthUser(request, env);
  if (authResult.error) return authResult.error;

  const roleError = checkRole(authResult.user, ["rider"]);
  if (roleError) return roleError;
  const accessError = await checkRiderOperationalAccess(authResult.user, env);
  if (accessError) return accessError;

  try {
    const body = await request.json();
    const latitude = Number(body.latitude);
    const longitude = Number(body.longitude);

    if (
      !Number.isFinite(latitude) ||
      !Number.isFinite(longitude) ||
      latitude < -90 || latitude > 90 ||
      longitude < -180 || longitude > 180
    ) {
      return response({
        success: false,
        message: "Invalid GPS coordinates"
      }, 400);
    }

    await env.DB.prepare(`
      UPDATE users
      SET current_latitude = ?,
          current_longitude = ?
      WHERE id = ? AND role = 'rider'
    `).bind(
      latitude,
      longitude,
      authResult.user.id
    ).run();

    return response({
      success: true,
      message: "Rider location updated"
    });

  } catch (error) {
    return response({
      success: false,
      message: "Could not update rider location"
    }, 500);
  }
}

    // PHASE 11: RIDER PAYOUT REQUESTS
    if (url.pathname === "/api/rider/payouts" && (request.method === "GET" || request.method === "POST")) {
      const authResult = await getAuthUser(request, env);
      if (authResult.error) return authResult.error;
      const roleError = checkRole(authResult.user, ["rider"]);
      if (roleError) return roleError;
      const accessError = await checkRiderOperationalAccess(authResult.user, env);
      if (accessError) return accessError;
      try {
        if (request.method === "GET") {
          const [items, balance] = await Promise.all([
            env.DB.prepare(`SELECT id, amount_paise, upi_id_snapshot, status, rider_note, admin_note, reviewed_at, paid_at, payment_reference, created_at, updated_at FROM rider_payout_requests WHERE rider_id = ? ORDER BY created_at DESC LIMIT 100`).bind(authResult.user.id).all(),
            env.DB.prepare(`SELECT COALESCE(SUM(de.amount_paise),0) AS available_paise FROM delivery_earnings de LEFT JOIN rider_payout_allocations a ON a.earning_id = de.id WHERE de.rider_id = ? AND LOWER(de.status) = 'pending' AND a.id IS NULL`).bind(authResult.user.id).first()
          ]);
          return response({ success: true, payouts: items.results || [], available_paise: balance?.available_paise || 0 });
        }
        const body = await request.json();
        const amountPaise = Number(body.amount_paise);
        const note = String(body.rider_note || "").trim();
        if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0 || amountPaise > 100000000 || note.length > 500) {
          return response({ success: false, message: "A valid amount_paise and note up to 500 characters are required" }, 400);
        }
        const profile = await env.DB.prepare("SELECT upi_id FROM rider_profiles WHERE rider_id = ? LIMIT 1").bind(authResult.user.id).first();
        const upi = String(profile?.upi_id || "").trim();
        if (!upi || upi.length > 120 || !/^[A-Za-z0-9._-]+@[A-Za-z0-9.-]+$/.test(upi)) {
          return response({ success: false, message: "Add a valid payout UPI ID in your rider profile first" }, 409);
        }
        const eligible = await env.DB.prepare(`SELECT de.id, de.amount_paise FROM delivery_earnings de LEFT JOIN rider_payout_allocations a ON a.earning_id = de.id WHERE de.rider_id = ? AND LOWER(de.status) = 'pending' AND a.id IS NULL ORDER BY de.created_at ASC, de.id ASC`).bind(authResult.user.id).all();
        const selected = [];
        let total = 0;
        for (const row of (eligible.results || [])) {
          if (total + Number(row.amount_paise) <= amountPaise) {
            selected.push(row);
            total += Number(row.amount_paise);
          }
          if (total === amountPaise) break;
        }
        if (total !== amountPaise || selected.length === 0) {
          return response({ success: false, code: "INSUFFICIENT_OR_UNMATCHED_BALANCE", message: "Requested amount must match available, unallocated delivery earnings", available_paise: eligible.results?.reduce((s, x) => s + Number(x.amount_paise || 0), 0) || 0 }, 409);
        }
        const now = new Date().toISOString();
        const payoutId = crypto.randomUUID();
        const statements = [env.DB.prepare(`INSERT INTO rider_payout_requests (id, rider_id, amount_paise, upi_id_snapshot, status, rider_note, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`).bind(payoutId, authResult.user.id, amountPaise, upi, note || null, now, now)];
        for (const earning of selected) statements.push(env.DB.prepare(`INSERT INTO rider_payout_allocations (id, payout_request_id, earning_id, amount_paise, created_at) VALUES (?, ?, ?, ?, ?)`).bind(crypto.randomUUID(), payoutId, earning.id, Number(earning.amount_paise), now));
        await env.DB.batch(statements);
        return response({ success: true, message: "Payout request submitted for Admin review", payout_id: payoutId, amount_paise: amountPaise, allocated_earnings: selected.length }, 201);
      } catch (error) {
        return response({ success: false, message: "Could not process payout request" }, 500);
      }
    }

    // PHASE 11: RIDER COD SETTLEMENT HISTORY / SUBMISSION
    if (url.pathname === "/api/rider/cod-settlements" && (request.method === "GET" || request.method === "POST")) {
      const authResult = await getAuthUser(request, env);
      if (authResult.error) return authResult.error;
      const roleError = checkRole(authResult.user, ["rider"]);
      if (roleError) return roleError;
      const accessError = await checkRiderOperationalAccess(authResult.user, env);
      if (accessError) return accessError;
      try {
        if (request.method === "GET") {
          const result = await env.DB.prepare(`SELECT id, amount_paise, payment_reference, rider_note, status, admin_note, verified_at, created_at, updated_at FROM rider_cod_settlements WHERE rider_id = ? ORDER BY created_at DESC LIMIT 100`).bind(authResult.user.id).all();
          return response({ success: true, settlements: result.results || [] });
        }
        const body = await request.json();
        const amountPaise = Number(body.amount_paise);
        const reference = String(body.payment_reference || "").trim();
        const note = String(body.rider_note || "").trim();
        if (!Number.isSafeInteger(amountPaise) || amountPaise <= 0 || amountPaise > 250000000 || !/^[A-Za-z0-9-]{8,32}$/.test(reference) || note.length > 500) {
          return response({ success: false, message: "Valid amount_paise, UTR/reference (8-32 characters), and note are required" }, 400);
        }
        const duplicate = await env.DB.prepare("SELECT id FROM rider_cod_settlements WHERE payment_reference = ? LIMIT 1").bind(reference).first();
        if (duplicate) return response({ success: false, message: "This payment reference has already been submitted" }, 409);
        const id = crypto.randomUUID();
        const now = new Date().toISOString();
        await env.DB.prepare(`INSERT INTO rider_cod_settlements (id, rider_id, amount_paise, payment_reference, rider_note, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)`).bind(id, authResult.user.id, amountPaise, reference, note || null, now, now).run();
        return response({ success: true, message: "COD settlement submitted for verification", settlement_id: id }, 201);
      } catch (error) {
        return response({ success: false, message: "Could not process COD settlement" }, 500);
      }
    }

    // PHASE 11: RIDER SOS
    if (url.pathname === "/api/rider/sos" && (request.method === "GET" || request.method === "POST")) {
      const authResult = await getAuthUser(request, env);
      if (authResult.error) return authResult.error;
      const roleError = checkRole(authResult.user, ["rider"]);
      if (roleError) return roleError;
      try {
        if (request.method === "GET") {
          const result = await env.DB.prepare(`SELECT id, order_id, latitude, longitude, message, status, acknowledged_at, resolved_at, created_at FROM rider_sos_events WHERE rider_id = ? ORDER BY created_at DESC LIMIT 50`).bind(authResult.user.id).all();
          return response({ success: true, sos_events: result.results || [] });
        }
        const body = await request.json();
        const orderId = String(body.order_id || "").trim() || null;
        const latitude = body.latitude == null ? null : Number(body.latitude);
        const longitude = body.longitude == null ? null : Number(body.longitude);
        const message = String(body.message || "Emergency assistance requested").trim();
        if (message.length > 1000 || (latitude !== null && (!Number.isFinite(latitude) || latitude < -90 || latitude > 90)) || (longitude !== null && (!Number.isFinite(longitude) || longitude < -180 || longitude > 180)) || ((latitude === null) !== (longitude === null))) {
          return response({ success: false, message: "Invalid SOS message or GPS coordinates" }, 400);
        }
        if (orderId) {
          const owned = await env.DB.prepare("SELECT id FROM orders WHERE id = ? AND rider_id = ? LIMIT 1").bind(orderId, authResult.user.id).first();
          if (!owned) return response({ success: false, message: "Order is not assigned to this rider" }, 403);
        }
        const id = crypto.randomUUID();
        await env.DB.prepare(`INSERT INTO rider_sos_events (id, rider_id, order_id, latitude, longitude, message, status) VALUES (?, ?, ?, ?, ?, ?, 'open')`).bind(id, authResult.user.id, orderId, latitude, longitude, message || null).run();
        return response({ success: true, message: "SOS alert sent to Admin", sos_id: id }, 201);
      } catch (error) {
        return response({ success: false, message: "Could not submit SOS alert" }, 500);
      }
    }

    // PHASE 11: RIDER ONLINE/OFFLINE AUDIT
    if (url.pathname === "/api/rider/status" && request.method === "POST") {
      const authResult = await getAuthUser(request, env);
      if (authResult.error) return authResult.error;
      const roleError = checkRole(authResult.user, ["rider"]);
      if (roleError) return roleError;
      const accessError = await checkRiderOperationalAccess(authResult.user, env);
      if (accessError) return accessError;
      try {
        const body = await request.json();
        if (typeof body.online !== "boolean") return response({ success: false, message: "online must be true or false" }, 400);
        if (!body.online) {
          const active = await env.DB.prepare("SELECT id FROM orders WHERE rider_id = ? AND status IN ('picked_up') LIMIT 1").bind(authResult.user.id).first();
          if (active) return response({ success: false, code: "ACTIVE_DELIVERY", message: "Complete the active delivery before going offline" }, 409);
        }
        const now = new Date().toISOString();
        await env.DB.batch([
          env.DB.prepare("UPDATE rider_profiles SET online = ?, updated_at = ? WHERE rider_id = ?").bind(body.online ? 1 : 0, now, authResult.user.id),
          env.DB.prepare("INSERT INTO rider_status_events (id, rider_id, online, source, created_at) VALUES (?, ?, ?, 'android', ?)").bind(crypto.randomUUID(), authResult.user.id, body.online ? 1 : 0, now)
        ]);
        return response({ success: true, online: body.online, message: body.online ? "You are online" : "You are offline" });
      } catch (error) {
        return response({ success: false, message: "Could not update rider status" }, 500);
      }
    }

    // PHASE 11: CUSTOMER RATES A COMPLETED RIDER DELIVERY
    if (url.pathname === "/api/orders/rider-rating" && request.method === "POST") {
      const authResult = await getAuthUser(request, env);
      if (authResult.error) return authResult.error;
      const roleError = checkRole(authResult.user, ["customer"]);
      if (roleError) return roleError;
      try {
        const body = await request.json();
        const orderId = String(body.order_id || "").trim();
        const rating = Number(body.rating);
        const comment = String(body.comment || "").trim();
        if (!orderId || !Number.isInteger(rating) || rating < 1 || rating > 5 || comment.length > 1000) return response({ success: false, message: "Order ID, rating from 1 to 5, and comment up to 1000 characters are required" }, 400);
        const order = await env.DB.prepare("SELECT id, rider_id, status FROM orders WHERE id = ? AND customer_id = ? LIMIT 1").bind(orderId, authResult.user.id).first();
        if (!order || !order.rider_id) return response({ success: false, message: "Order or assigned rider not found" }, 404);
        if (String(order.status).toLowerCase() !== "delivered") return response({ success: false, message: "Only delivered orders can be rated" }, 409);
        const id = crypto.randomUUID();
        await env.DB.prepare("INSERT INTO rider_ratings (id, order_id, rider_id, customer_id, rating, comment) VALUES (?, ?, ?, ?, ?, ?)").bind(id, orderId, order.rider_id, authResult.user.id, rating, comment || null).run();
        await env.DB.prepare(`UPDATE rider_profiles SET rating_avg = (SELECT AVG(rating) FROM rider_ratings WHERE rider_id = ?), rating_count = (SELECT COUNT(*) FROM rider_ratings WHERE rider_id = ?), updated_at = ? WHERE rider_id = ?`).bind(order.rider_id, order.rider_id, new Date().toISOString(), order.rider_id).run();
        return response({ success: true, message: "Rider rating submitted", rating_id: id }, 201);
      } catch (error) {
        if (String(error?.message || "").toLowerCase().includes("unique")) return response({ success: false, message: "This order has already been rated" }, 409);
        return response({ success: false, message: "Could not submit rider rating" }, 500);
      }
    }

    // PHASE 11: ADMIN PAYOUT QUEUE AND REVIEW
    if (url.pathname === "/api/admin/rider-payout-requests" && (request.method === "GET" || request.method === "POST")) {
      const authResult = await getAuthUser(request, env);
      if (authResult.error) return authResult.error;
      const roleError = checkRole(authResult.user, ["admin"]);
      if (roleError) return roleError;
      try {
        if (request.method === "GET") {
          const result = await env.DB.prepare(`SELECT p.*, u.name AS rider_name, u.phone AS rider_phone, u.email AS rider_email FROM rider_payout_requests p JOIN users u ON u.id = p.rider_id ORDER BY CASE p.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END, p.created_at DESC LIMIT 200`).all();
          return response({ success: true, payouts: result.results || [] });
        }
        const body = await request.json();
        const payoutId = String(body.payout_id || "").trim();
        const action = String(body.action || "").toLowerCase();
        const adminNote = String(body.admin_note || "").trim();
        const paymentReference = String(body.payment_reference || "").trim();
        if (!payoutId || !["approve", "pay", "reject"].includes(action) || adminNote.length > 1000 || paymentReference.length > 100) return response({ success: false, message: "Invalid payout review request" }, 400);
        const payout = await env.DB.prepare("SELECT id, status FROM rider_payout_requests WHERE id = ? LIMIT 1").bind(payoutId).first();
        if (!payout) return response({ success: false, message: "Payout request not found" }, 404);
        const now = new Date().toISOString();
        if (action === "approve") {
          if (payout.status !== "pending") return response({ success: false, message: "Only pending payouts can be approved" }, 409);
          await env.DB.prepare("UPDATE rider_payout_requests SET status = 'approved', admin_note = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'").bind(adminNote || null, authResult.user.id, now, now, payoutId).run();
        } else if (action === "pay") {
          if (!["pending", "approved"].includes(payout.status) || !paymentReference) return response({ success: false, message: "A pending/approved payout and payment reference are required" }, 409);
          const allocations = await env.DB.prepare("SELECT earning_id FROM rider_payout_allocations WHERE payout_request_id = ?").bind(payoutId).all();
          if (!allocations.results?.length) return response({ success: false, message: "Payout has no earning allocations" }, 409);
          const statements = [env.DB.prepare("UPDATE rider_payout_requests SET status = 'paid', admin_note = ?, reviewed_by = ?, reviewed_at = ?, paid_at = ?, payment_reference = ?, updated_at = ? WHERE id = ? AND status IN ('pending','approved')").bind(adminNote || null, authResult.user.id, now, now, paymentReference, now, payoutId)];
          for (const row of allocations.results) statements.push(env.DB.prepare("UPDATE delivery_earnings SET status = 'paid' WHERE id = ? AND status = 'pending'").bind(row.earning_id));
          await env.DB.batch(statements);
        } else {
          if (!["pending", "approved"].includes(payout.status)) return response({ success: false, message: "Only pending or approved payouts can be rejected" }, 409);
          await env.DB.batch([
            env.DB.prepare("UPDATE rider_payout_requests SET status = 'rejected', admin_note = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ? AND status IN ('pending','approved')").bind(adminNote || null, authResult.user.id, now, now, payoutId),
            env.DB.prepare("DELETE FROM rider_payout_allocations WHERE payout_request_id = ?").bind(payoutId)
          ]);
        }
        return response({ success: true, message: `Payout ${action} action completed` });
      } catch (error) {
        return response({ success: false, message: "Could not review payout request" }, 500);
      }
    }

    // PHASE 11: ADMIN COD SETTLEMENT QUEUE / REVIEW
    if (url.pathname === "/api/admin/rider-cod-settlements" && (request.method === "GET" || request.method === "POST")) {
      const authResult = await getAuthUser(request, env);
      if (authResult.error) return authResult.error;
      const roleError = checkRole(authResult.user, ["admin"]);
      if (roleError) return roleError;
      try {
        if (request.method === "GET") {
          const result = await env.DB.prepare(`SELECT c.*, u.name AS rider_name, u.phone AS rider_phone FROM rider_cod_settlements c JOIN users u ON u.id = c.rider_id ORDER BY CASE c.status WHEN 'pending' THEN 0 ELSE 1 END, c.created_at DESC LIMIT 200`).all();
          return response({ success: true, settlements: result.results || [] });
        }
        const body = await request.json();
        const id = String(body.settlement_id || "").trim();
        const action = String(body.action || "").toLowerCase();
        const note = String(body.admin_note || "").trim();
        if (!id || !["verify", "reject"].includes(action) || note.length > 1000) return response({ success: false, message: "Invalid settlement review request" }, 400);
        const now = new Date().toISOString();
        const result = await env.DB.prepare("UPDATE rider_cod_settlements SET status = ?, admin_note = ?, verified_by = ?, verified_at = ?, updated_at = ? WHERE id = ? AND status = 'pending'").bind(action === "verify" ? "verified" : "rejected", note || null, authResult.user.id, now, now, id).run();
        if (result.meta.changes !== 1) return response({ success: false, message: "Pending settlement not found or already reviewed" }, 409);
        return response({ success: true, message: action === "verify" ? "COD settlement verified" : "COD settlement rejected" });
      } catch (error) {
        return response({ success: false, message: "Could not review COD settlement" }, 500);
      }
    }

    // PHASE 11: ADMIN SOS QUEUE / REVIEW
    if (url.pathname === "/api/admin/rider-sos" && (request.method === "GET" || request.method === "POST")) {
      const authResult = await getAuthUser(request, env);
      if (authResult.error) return authResult.error;
      const roleError = checkRole(authResult.user, ["admin"]);
      if (roleError) return roleError;
      try {
        if (request.method === "GET") {
          const result = await env.DB.prepare(`SELECT s.*, u.name AS rider_name, u.phone AS rider_phone FROM rider_sos_events s JOIN users u ON u.id = s.rider_id ORDER BY CASE s.status WHEN 'open' THEN 0 WHEN 'acknowledged' THEN 1 ELSE 2 END, s.created_at DESC LIMIT 200`).all();
          return response({ success: true, sos_events: result.results || [] });
        }
        const body = await request.json();
        const id = String(body.sos_id || "").trim();
        const action = String(body.action || "").toLowerCase();
        if (!id || !["acknowledge", "resolve", "false_alarm"].includes(action)) return response({ success: false, message: "Invalid SOS review request" }, 400);
        const now = new Date().toISOString();
        const status = action === "acknowledge" ? "acknowledged" : action === "resolve" ? "resolved" : "false_alarm";
        const update = await env.DB.prepare(`UPDATE rider_sos_events SET status = ?, acknowledged_by = CASE WHEN ? = 'acknowledged' THEN ? ELSE acknowledged_by END, acknowledged_at = CASE WHEN ? = 'acknowledged' THEN ? ELSE acknowledged_at END, resolved_at = CASE WHEN ? IN ('resolved','false_alarm') THEN ? ELSE resolved_at END WHERE id = ? AND status IN ('open','acknowledged')`).bind(status, status, authResult.user.id, status, now, status, now, id).run();
        if (update.meta.changes !== 1) return response({ success: false, message: "SOS event not found or already closed" }, 409);
        return response({ success: true, message: `SOS marked ${status}` });
      } catch (error) {
        return response({ success: false, message: "Could not review SOS event" }, 500);
      }
    }

    // PHASE 11: RIDER RATINGS HISTORY
    if (url.pathname === "/api/rider/ratings" && request.method === "GET") {
      const authResult = await getAuthUser(request, env);
      if (authResult.error) return authResult.error;
      const roleError = checkRole(authResult.user, ["rider"]);
      if (roleError) return roleError;
      try {
        const result = await env.DB.prepare(`SELECT r.id, r.order_id, r.rating, r.comment, r.created_at, u.name AS customer_name FROM rider_ratings r LEFT JOIN users u ON u.id = r.customer_id WHERE r.rider_id = ? ORDER BY r.created_at DESC LIMIT 100`).bind(authResult.user.id).all();
        return response({ success: true, ratings: result.results || [] });
      } catch (error) {
        return response({ success: false, message: "Could not fetch rider ratings" }, 500);
      }
    }

    // ADMIN: DASHBOARD SUMMARY (read-only)
    if (url.pathname === "/api/admin/dashboard" && request.method === "GET") {
      const authResult = await getAuthUser(request, env);
      if (authResult.error) return authResult.error;
      const roleError = checkRole(authResult.user, ["admin"]);
      if (roleError) return roleError;

      try {
        const [users, customers, riders, stores, products, orders, pendingEarnings] =
          await Promise.all([
            env.DB.prepare("SELECT COUNT(*) AS total FROM users").first(),
            env.DB.prepare("SELECT COUNT(*) AS total FROM users WHERE role = 'customer'").first(),
            env.DB.prepare("SELECT COUNT(*) AS total FROM users WHERE role = 'rider'").first(),
            env.DB.prepare("SELECT COUNT(*) AS total FROM stores").first(),
            env.DB.prepare("SELECT COUNT(*) AS total FROM products WHERE active = 1").first(),
            env.DB.prepare(`
              SELECT COUNT(*) AS total,
                SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
                SUM(CASE WHEN status = 'delivered' THEN 1 ELSE 0 END) AS delivered,
                SUM(CASE WHEN status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
                COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN total_paise ELSE 0 END), 0) AS paid_revenue_paise
              FROM orders
            `).first(),
            env.DB.prepare(`
              SELECT COALESCE(SUM(amount_paise), 0) AS total
              FROM delivery_earnings WHERE status = 'pending'
            `).first()
          ]);

        return response({
          success: true,
          stats: {
            totalUsers: users?.total || 0,
            totalCustomers: customers?.total || 0,
            totalRiders: riders?.total || 0,
            totalStores: stores?.total || 0,
            activeProducts: products?.total || 0,
            totalOrders: orders?.total || 0,
            pendingOrders: orders?.pending || 0,
            deliveredOrders: orders?.delivered || 0,
            cancelledOrders: orders?.cancelled || 0,
            paidRevenuePaise: orders?.paid_revenue_paise || 0,
            pendingRiderEarningsPaise: pendingEarnings?.total || 0
          }
        });
      } catch (error) {
        return response({ success: false, message: "Could not load dashboard summary" }, 500);
      }
    }

    // ADMIN: UPDATE ORDER STATUS (admin-only)
    if (url.pathname === "/api/admin/orders/status" && request.method === "POST") {
      const authResult = await getAuthUser(request, env);
      if (authResult.error) return authResult.error;
      const roleError = checkRole(authResult.user, ["admin"]);
      if (roleError) return roleError;

      try {
        const body = await request.json();
        const orderId = String(body.orderId || "").trim();
        const requestedStatus = String(body.status || "").trim().toUpperCase();
        const allowedStatuses = {
          PREPARING: "preparing",
          READY_FOR_PICKUP: "ready_for_pickup",
          OUT_FOR_DELIVERY: "out_for_delivery"
        };
        const dbStatus = allowedStatuses[requestedStatus];
        if (!orderId || !dbStatus) {
          return response({ success: false, message: "Invalid order ID or status" }, 400);
        }

        const existing = await env.DB.prepare(
          "SELECT id, status, pickup_code_hash FROM orders WHERE id = ?"
        ).bind(orderId).first();
        if (!existing) {
          return response({ success: false, message: "Order not found" }, 404);
        }
        const currentStatus = String(existing.status || "").toLowerCase();
        if (["delivered", "cancelled", "picked_up"].includes(currentStatus)) {
          return response({ success: false, message: "This order status cannot be changed from the Admin quick-status action" }, 409);
        }

        const now = new Date().toISOString();
        let pickupCode = null;
        let pickupCodeHash = existing.pickup_code_hash || null;

        // Every explicit Admin READY_FOR_PICKUP action rotates the code.
        // Only the SHA-256 hash is stored; plaintext is returned once to Admin.
        if (dbStatus === "ready_for_pickup") {
          pickupCode = String(
            crypto.getRandomValues(new Uint32Array(1))[0] % 1000000
          ).padStart(6, "0");
          const hashBuffer = await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(pickupCode)
          );
          pickupCodeHash = Array.from(new Uint8Array(hashBuffer))
            .map((b) => b.toString(16).padStart(2, "0"))
            .join("");
        }

        await env.DB.prepare(
          "UPDATE orders SET status = ?, pickup_code_hash = ?, updated_at = ? WHERE id = ?"
        ).bind(dbStatus, pickupCodeHash, now, orderId).run();

        await env.DB.prepare(`
          INSERT INTO order_events
          (id, order_id, actor_id, old_status, new_status, note, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).bind(
          crypto.randomUUID(),
          orderId,
          authResult.user.id,
          currentStatus,
          dbStatus,
          dbStatus === "ready_for_pickup"
            ? "Admin marked order ready for pickup; pickup code generated or rotated"
            : "Admin updated order status",
          now
        ).run();

        return response({
          success: true,
          order: { id: orderId, status: dbStatus },
          ...(pickupCode ? { pickup_code: pickupCode } : {}),
          message: pickupCode
            ? "Order ready for pickup; new pickup code generated"
            : "Order status updated"
        });
      } catch (error) {
        return response({ success: false, message: "Could not update order status" }, 500);
      }
    }

    // ADMIN: LIST ORDERS (read-only)
    if (url.pathname === "/api/admin/orders" && request.method === "GET") {
      const authResult = await getAuthUser(request, env);
      if (authResult.error) return authResult.error;
      const roleError = checkRole(authResult.user, ["admin"]);
      if (roleError) return roleError;

      try {
        const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 50));
        const result = await env.DB.prepare(`
          SELECT o.id, o.customer_id, cu.name AS customer_name,
            cu.phone AS customer_phone, o.store_id, s.name AS store_name,
            o.rider_id, ru.name AS rider_name, o.status,
            o.subtotal_paise, o.delivery_fee_paise, o.total_paise,
            o.payment_status, o.payment_method, o.created_at, o.updated_at,
            o.delivery_latitude, o.delivery_longitude
          FROM orders o
          LEFT JOIN users cu ON cu.id = o.customer_id
          LEFT JOIN stores s ON s.id = o.store_id
          LEFT JOIN users ru ON ru.id = o.rider_id
          ORDER BY o.created_at DESC
          LIMIT ?
        `).bind(limit).all();

        const orders = [];
        for (const order of (result.results || [])) {
          const itemResult = await env.DB.prepare(`
            SELECT product_id, product_name, quantity, unit_price_paise
            FROM order_items
            WHERE order_id = ?
          `).bind(order.id).all();

          orders.push({
            ...order,
            items: itemResult.results || []
          });
        }

        return response({ success: true, count: orders.length, orders });
      } catch (error) {
        return response({ success: false, message: "Could not fetch admin orders" }, 500);
      }
    }

    // ADMIN: LIST STORES (read-only)
    if (url.pathname === "/api/admin/stores" && request.method === "GET") {
      const authResult = await getAuthUser(request, env);
      if (authResult.error) return authResult.error;
      const roleError = checkRole(authResult.user, ["admin"]);
      if (roleError) return roleError;

      try {
        const result = await env.DB.prepare(`
          SELECT s.id, s.owner_id, u.name AS owner_name, u.email AS owner_email,
            u.phone AS owner_phone, s.name, s.address, s.latitude, s.longitude,
            s.status, s.created_at
          FROM stores s
          LEFT JOIN users u ON u.id = s.owner_id
          ORDER BY s.created_at DESC
          LIMIT 200
        `).all();
        return response({ success: true, count: (result.results || []).length, stores: result.results || [] });
      } catch (error) {
        return response({ success: false, message: "Could not fetch stores" }, 500);
      }
    }

    // ADMIN: LIST PRODUCTS (read-only)
    if (url.pathname === "/api/admin/products" && request.method === "GET") {
      const authResult = await getAuthUser(request, env);
      if (authResult.error) return authResult.error;
      const roleError = checkRole(authResult.user, ["admin"]);
      if (roleError) return roleError;

      try {
        const result = await env.DB.prepare(`
          SELECT p.id, p.store_id, s.name AS store_name, p.name,
            p.description, p.price_paise, p.stock, p.image_key,
            p.active, p.created_at
          FROM products p
          LEFT JOIN stores s ON s.id = p.store_id
          ORDER BY p.created_at DESC
          LIMIT 300
        `).all();
        return response({ success: true, count: (result.results || []).length, products: result.results || [] });
      } catch (error) {
        return response({ success: false, message: "Could not fetch products" }, 500);
      }
    }

    // ADMIN: ASSIGN RIDER TO ORDER (D1)
    if (url.pathname === "/api/admin/orders/assign-rider" && request.method === "POST") {
      const authResult = await getAuthUser(request, env);
      if (authResult.error) return authResult.error;
      const roleError = checkRole(authResult.user, ["admin"]);
      if (roleError) return roleError;

      try {
        const body = await request.json();
        const orderId = String(body.orderId || "").trim();
        const riderId = String(body.riderId || "").trim();
        if (!orderId || !riderId) {
          return response({ success: false, message: "orderId and riderId are required" }, 400);
        }

        const order = await env.DB.prepare(
          "SELECT id, status, rider_id FROM orders WHERE id = ?"
        ).bind(orderId).first();
        if (!order) return response({ success: false, message: "Order not found" }, 404);
        const orderStatus = String(order.status || "").toLowerCase();
        if (["delivered", "cancelled"].includes(orderStatus)) {
          return response({ success: false, message: "Delivered or cancelled orders cannot be assigned" }, 409);
        }

        const rider = await env.DB.prepare(
          "SELECT id, name, role, status FROM users WHERE id = ?"
        ).bind(riderId).first();
        if (!rider || rider.role !== "rider") {
          return response({ success: false, message: "Selected rider was not found" }, 404);
        }
        if (String(rider.status || "").toLowerCase() !== "active") {
          return response({ success: false, message: "Selected rider is not active" }, 409);
        }

        const now = new Date().toISOString();
        await env.DB.prepare(
          "UPDATE orders SET rider_id = ?, updated_at = ? WHERE id = ?"
        ).bind(riderId, now, orderId).run();

        await env.DB.prepare(`
          INSERT INTO order_events
          (id, order_id, actor_id, old_status, new_status, note, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).bind(
          crypto.randomUUID(), orderId, authResult.user.id,
          orderStatus || null, orderStatus || null,
          "Rider assigned: " + riderId, now
        ).run();

        return response({
          success: true,
          message: "Rider assigned successfully",
          order: { id: orderId, rider_id: riderId },
          rider: { id: rider.id, name: rider.name }
        });
      } catch (error) {
        return response({ success: false, message: "Could not assign rider" }, 500);
      }
    }

    // ADMIN: LIST RIDERS (read-only)
    if (url.pathname === "/api/admin/riders" && request.method === "GET") {
      const authResult = await getAuthUser(request, env);
      if (authResult.error) return authResult.error;
      const roleError = checkRole(authResult.user, ["admin"]);
      if (roleError) return roleError;

      try {
        const result = await env.DB.prepare(`
          SELECT id, name, email, phone, role, status,
            current_latitude, current_longitude, created_at
          FROM users
          WHERE role = 'rider'
          ORDER BY created_at DESC
          LIMIT 200
        `).all();
        return response({ success: true, count: (result.results || []).length, riders: result.results || [] });
      } catch (error) {
        return response({ success: false, message: "Could not fetch riders" }, 500);
      }
    }

    // ADMIN: LIST CUSTOMERS (read-only)
    if (url.pathname === "/api/admin/customers" && request.method === "GET") {
      const authResult = await getAuthUser(request, env);
      if (authResult.error) return authResult.error;
      const roleError = checkRole(authResult.user, ["admin"]);
      if (roleError) return roleError;

      try {
        const result = await env.DB.prepare(`
          SELECT id, name, email, phone, role, status, created_at
          FROM users
          WHERE role = 'customer'
          ORDER BY created_at DESC
          LIMIT 300
        `).all();
        return response({ success: true, count: (result.results || []).length, customers: result.results || [] });
      } catch (error) {
        return response({ success: false, message: "Could not fetch customers" }, 500);
      }
    }

    return response({
      success: false,
      message: "API endpoint not found"
    }, 404);
  }
};