require("dotenv").config();

const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const admin = require("firebase-admin");

const app = express();
const PORT = process.env.PORT || 3000;
const allowedOrigins = (process.env.ALLOWED_ORIGINS || "")
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);

// Firebase Admin credentials stay in Render environment variables.
let firebaseReady = false;
try {
  const rawServiceAccount = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;
  if (!rawServiceAccount) {
    throw new Error("FIREBASE_SERVICE_ACCOUNT_JSON is not configured");
  }

  const serviceAccount = JSON.parse(rawServiceAccount);
  admin.initializeApp({
    credential: admin.credential.cert(serviceAccount)
  });
  firebaseReady = true;
} catch (error) {
  console.error("Firebase Admin initialization failed:", error.message);
  process.exit(1);
}

const db = admin.firestore();

app.use(helmet());
app.use(cors({
  origin(origin, callback) {
    // Non-browser requests (health checks, server-to-server) have no Origin.
    if (!origin || allowedOrigins.includes(origin)) return callback(null, true);
    return callback(new Error("Origin not allowed by CORS"));
  }
}));
app.use(express.json({ limit: "1mb" }));

app.get("/api/health", (_req, res) => {
  res.json({
    ok: true,
    service: "CodeBihin OPS API",
    status: "online",
    firebase: firebaseReady,
    timestamp: new Date().toISOString()
  });
});

// Every protected API must use this middleware.
// An authenticated Firebase user is not automatically an OPS administrator.
async function requireAdmin(req, res, next) {
  try {
    const header = req.headers.authorization || "";
    const match = header.match(/^Bearer\s+(.+)$/i);
    if (!match) {
      return res.status(401).json({ ok: false, error: "Authentication required" });
    }

    const decoded = await admin.auth().verifyIdToken(match[1]);
    const adminSnapshot = await db.collection("admins").doc(decoded.uid).get();

    if (!adminSnapshot.exists) {
      return res.status(403).json({ ok: false, error: "Administrator access not assigned" });
    }

    const adminData = adminSnapshot.data();
    if (adminData.active !== true) {
      return res.status(403).json({ ok: false, error: "Administrator account is inactive" });
    }

    req.user = {
      uid: decoded.uid,
      email: decoded.email || null,
      role: adminData.role || "viewer",
      permissions: Array.isArray(adminData.permissions) ? adminData.permissions : []
    };
    next();
  } catch (error) {
    console.error("Admin authentication failed:", error.message);
    return res.status(401).json({ ok: false, error: "Invalid or expired authentication token" });
  }
}

app.get("/api/auth/me", requireAdmin, (req, res) => {
  res.json({ ok: true, admin: req.user });
});

app.use((err, _req, res, _next) => {
  console.error(err.message);
  if (err.message === "Origin not allowed by CORS") {
    return res.status(403).json({ ok: false, error: "Origin not allowed" });
  }
  return res.status(500).json({ ok: false, error: "Internal server error" });
});

app.listen(PORT, () => {
  console.log(`CodeBihin OPS API listening on port ${PORT}`);
  console.log("Firebase Admin SDK connected");
});
